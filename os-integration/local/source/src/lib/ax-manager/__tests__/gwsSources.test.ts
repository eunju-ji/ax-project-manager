// @vitest-environment node
import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { collectGwsSourcePage } from '../gwsSources';
import { callGwsTool, GwsError } from '../gwsTransport';
import { sheetId } from '../sheetLocation';

vi.mock('../gwsTransport', async (original) => ({
  ...(await original<typeof import('../gwsTransport')>()),
  callGwsTool: vi.fn(),
}));
const call = vi.mocked(callGwsTool);
const date = '2025-01-02T03:04:05.000Z';
const meta = {
  state: 'fresh',
  binding: { googleSubject: '123', connectionId: 'c', epoch: 1 },
  issues: [],
};
const page = (items: unknown[], nextCursor: string | null = null) => ({
  ok: true,
  data: { items, nextCursor, coverage: { state: nextCursor ? 'page' : 'completeForQuery' }, meta },
});
const value = (v: unknown) => ({ ok: true, data: { value: v, meta } });
const currentFile = (fileId: string) => value({ fileId, driveId: 'team-drive', trashed: false });
const saved = (task: Record<string, unknown>) =>
  JSON.stringify({ version: 'gws-work/1', tasks: [task] });
const mailKey = (messageId: string) => createHash('sha256').update(messageId).digest('hex');
const operations = () => call.mock.calls.map((args) => args[2].operation);
const self = { kind: 'user', personName: 'people/123', isCurrentUser: true };
beforeEach(() => call.mockReset());

it('reads Drive only through shared drives, never the recent-files list or My Drive root', async () => {
  call.mockResolvedValueOnce(page([]));
  const fresh = await collectGwsSourcePage('a', null, date);
  // The first page lists shared drives; nothing queues the My Drive root or recent files.
  expect(operations()).toEqual(['drive.drives.list']);
  expect(JSON.parse(fresh.next!).tasks).toEqual([{ kind: 'gmail' }]);
  call.mockReset();
  // A cursor saved before this policy may hold personal pages from the retired listing.
  const legacy = JSON.stringify({
    version: 'gws-work/1',
    tasks: [
      { kind: 'drive', token: 'recent' },
      { kind: 'folderActivity', folder: 'root' },
      { kind: 'activity', file: 'personal' },
      { kind: 'fileText', file: 'personal', title: '메모', date, mime: 'text/plain' },
      { kind: 'tabs', file: 'personalSheet', title: '개인 시트', date },
    ],
  });
  call.mockResolvedValueOnce(page([]));
  const p = await collectGwsSourcePage('a', legacy);
  expect(operations()).toEqual(['drive.drives.list']);
  expect(p.records).toEqual([]);
  expect(p.next).toBeNull();
});

it('skips a saved folder that is no longer a shared-drive root before querying activity', async () => {
  call.mockResolvedValueOnce(value({ fileId: 'old', driveId: null, trashed: false }));
  const result = await collectGwsSourcePage('a', saved({ kind: 'folderActivity', folder: 'old' }));
  expect(result).toMatchObject({ records: [], next: null });
  expect(operations()).toEqual(['drive.files.get']);
});

it('records one activity per shared-drive file and Korean day, and reads changed contents', async () => {
  call.mockResolvedValueOnce(page([{ driveId: 'team-drive' }]));
  const folders = await collectGwsSourcePage('a', saved({ kind: 'drives' }));
  expect(JSON.parse(folders.next!).tasks).toEqual([
    { kind: 'folderActivity', folder: 'team-drive' },
  ]);
  const target = (fileId: string, title: string, mimeType = 'application/pdf') => ({
    fileId,
    title,
    mimeType,
  });
  call.mockResolvedValueOnce(currentFile('team-drive')).mockResolvedValueOnce(
    page([
      { at: '2025-01-02T09:00:00.000Z', action: 'edit', actors: [self], targets: [target('one', '보고서')] },
      { at: date, action: 'edit', actors: [self], targets: [target('one', '보고서')] },
      { at: '2025-01-02T01:00:00.000Z', action: 'create', actors: [self], targets: [target('one', '보고서')] },
      // 16:00 UTC is the next day in Seoul.
      { at: '2025-01-01T16:00:00.000Z', action: 'comment', actors: [self], targets: [target('one', '보고서')] },
      {
        at: date,
        action: 'edit',
        actors: [{ kind: 'user', personName: 'people/9', isCurrentUser: false }],
        targets: [
          target('doc', '계획', 'application/vnd.google-apps.document'),
          target('private', 'PRIVATE_TITLE', 'application/vnd.google-apps.spreadsheet'),
          target('manager', '팀 관리장', 'application/vnd.google-apps.spreadsheet'),
          target(sheetId, '출력 시트', 'application/vnd.google-apps.spreadsheet'),
        ],
      },
      { at: date, action: 'move', actors: [self], targets: [target('moved', '이동')] },
    ]),
  );
  call.mockResolvedValueOnce(currentFile('one')).mockResolvedValueOnce(currentFile('doc'))
    .mockResolvedValueOnce(value({ fileId: 'private', driveId: null, trashed: false }));
  const p = await collectGwsSourcePage('a', folders.next, null, 'manager', undefined, { sub: '123' });
  expect(call.mock.calls.filter((args) => args[2].operation === 'drive.files.get')
    .map((args) => args[2].input)).toEqual(['team-drive', 'one', 'doc', 'private'].map((fileId) => ({ fileId })));
  expect(JSON.stringify(p)).not.toContain('PRIVATE_TITLE');
  expect(p.records.map((r) => r.key).sort()).toEqual([
    'drive:doc:activity:2025-01-02',
    'drive:one:activity:2025-01-02',
  ]);
  const one = p.records.find((r) => r.key === 'drive:one:activity:2025-01-02')!;
  expect(one).toMatchObject({
    date: '2025-01-02T09:00:00.000Z',
    createdAt: '2025-01-02T01:00:00.000Z',
    actorPrincipal: 'self',
    location: 'drive:team-drive',
    creator: { name: 'people/123', principal: 'people/123', self: true },
    url: 'https://drive.google.com/open?id=one',
  });
  expect(one.text).toContain('작성 1회');
  expect(one.text).toContain('수정 2회');
  expect(one.text).toContain('댓글 1회');
  const doc = p.records.find((r) => r.key.startsWith('drive:doc:'))!;
  expect(doc.actorPrincipal).toBeUndefined();
  expect(doc.creator).toBeUndefined();
  expect(doc.text).toContain('people/9');
  // Contents are queued for the edited Google Doc only, tagged with its shared drive.
  const tasks = JSON.parse(p.next!).tasks;
  expect(tasks).toContainEqual({
    kind: 'fileText',
    file: 'doc',
    title: '계획',
    date,
    drive: 'team-drive',
    mime: 'application/vnd.google-apps.document',
  });
  expect(JSON.stringify(tasks)).not.toMatch(/manager|"one"/);
});

it('uses Gmail search checkpoints, then collects one record per thread and Korean day', async () => {
  const gmailCursor = JSON.stringify({
    version: 'gws-work/1',
    since: date,
    tasks: [{ kind: 'gmail', token: 'cursorA' }],
  });
  call.mockResolvedValueOnce(page([{ threadId: 't1' }], 'cursorB'));
  const p = await collectGwsSourcePage('access', gmailCursor);
  expect(call).toHaveBeenCalledWith('access', 'artiws_gws_read', {
    operation: 'gmail.threads.list',
    input: {
      mailbox: {
        kind: 'search',
        query: 'after:' + Date.parse(date) / 1000,
        includeSpamTrash: false,
      },
      limit: 8,
      cursor: 'cursorA',
    },
  });
  const m = {
    messageId: 'm1',
    threadId: 't1',
    subject: '검토',
    from: [{ displayName: '담당자' }],
    receivedAt: new Date(Date.parse(date) - 60_000).toISOString(),
    snippet: '미리보기',
    rfcMessageId: '<same@invalid>',
    labelIds: ['SENT'],
    body: { state: 'loaded', plainText: '검토 결과를 승인했습니다.' },
  };
  call.mockResolvedValueOnce(
    value({
      threadId: 't1',
      messagesLoaded: true,
      messageCount: 4,
      messages: [
        m,
        {
          ...m,
          messageId: 'm4',
          rfcMessageId: '<next@invalid>',
          receivedAt: '2025-01-02T05:00:00.000Z',
          body: { state: 'loaded', plainText: '일정도 확정했습니다.' },
        },
        { ...m, messageId: 'm2', rfcMessageId: null, subject: 'API key = abc', labelIds: [] },
        { ...m, messageId: 'm3', rfcMessageId: null, labelIds: ['DRAFT'] },
      ],
    }),
  );
  const a = await collectGwsSourcePage('access', p.next);
  expect(a.records).toHaveLength(1);
  expect(a.records[0]).toMatchObject({
    key: 'gmail:' + mailKey(m.rfcMessageId) + ':2025-01-02',
    actorPrincipal: 'self',
    actor: '담당자',
    date: '2025-01-02T05:00:00.000Z',
  });
  expect(a.records[0].text).toContain(m.body.plainText);
  expect(a.records[0].text).toContain('일정도 확정했습니다.');
  expect(a.records[0].text).not.toContain('API key');
  expect(JSON.parse(a.next!).tasks).toEqual([{ kind: 'gmail', token: 'cursorB' }]);
  // Another mailbox holds the same mail under its own thread ID and receipt time.
  call.mockResolvedValueOnce(
    value({
      threadId: 't9',
      messagesLoaded: true,
      messageCount: 1,
      messages: [{ ...m, messageId: 'x1', threadId: 't9', receivedAt: '2025-01-02T03:04:09.000Z' }],
    }),
  );
  const other = await collectGwsSourcePage('access', saved({ kind: 'thread', thread: 't9' }));
  expect(other.records[0].key).toBe(a.records[0].key);
  expect(other.records[0].url).not.toBe(a.records[0].url);
  // Without a Message-ID the account's thread ID is the only identity.
  call.mockResolvedValueOnce(
    value({
      threadId: 't2',
      messagesLoaded: true,
      messageCount: 1,
      messages: [{ ...m, messageId: 'y1', threadId: 't2', rfcMessageId: null }],
    }),
  );
  const bare = await collectGwsSourcePage('access', saved({ kind: 'thread', thread: 't2' }));
  expect(bare.records[0].key).toBe('gmail:t2:2025-01-02');
});

it('backfills only selected named spaces, follows empty pages, and matches the bound subject', async () => {
  const allowed = new Set(['spaces/team', 'spaces/dm', 'spaces/group']);
  call.mockResolvedValueOnce(
    page([
      { name: 'spaces/dm', spaceType: 'DIRECT_MESSAGE' },
      { name: 'spaces/group', spaceType: 'GROUP_CHAT' },
      { name: 'spaces/other', spaceType: 'SPACE' },
      { name: 'spaces/team', spaceType: 'SPACE' },
    ]),
  );
  const p = await collectGwsSourcePage(
    'access',
    saved({ kind: 'spaces' }),
    null,
    undefined,
    undefined,
    undefined,
    allowed,
  );
  expect(p.collections).toEqual(['chat:space:team']);
  expect(p.next).not.toContain('/dm');
  call.mockResolvedValueOnce(page([], 'continue'));
  const empty = await collectGwsSourcePage(
    'access',
    p.next,
    null,
    undefined,
    undefined,
    undefined,
    allowed,
  );
  const m = {
    name: 'spaces/team/messages/x.y',
    spaceName: 'spaces/team',
    text: '결과를 공유했습니다.',
    createTime: date,
    updateTime: null,
    deleteTime: null,
    deletionState: 'present',
    sender: { resourceName: 'users/123', displayName: '팀원' },
  };
  call.mockResolvedValueOnce(
    page([
      m,
      { ...m, name: 'spaces/team/messages/x.z', text: '검토도 마쳤습니다.' },
      { ...m, name: 'spaces/private/messages/x.y', spaceName: 'spaces/private' },
    ]),
  );
  const a = await collectGwsSourcePage(
    'access',
    empty.next,
    undefined,
    undefined,
    undefined,
    { sub: '123' },
    allowed,
  );
  expect(a.next).toBeNull();
  expect(a.records).toHaveLength(1);
  expect(a.records[0]).toMatchObject({
    key: 'chat:spaces/team:2025-01-02',
    actor: '팀원',
    actorPrincipal: 'self',
    location: 'chat:spaces/team',
    url: 'https://chat.google.com/room/team',
  });
  expect(a.records[0].text).toBe('· 팀원: 결과를 공유했습니다. · 팀원: 검토도 마쳤습니다.');
});

it('leaves the actor unset when several people spoke in a space that day', async () => {
  const m = {
    name: 'spaces/team/messages/a',
    spaceName: 'spaces/team',
    text: '시안 올렸습니다',
    createTime: date,
    updateTime: null,
    deleteTime: null,
    deletionState: 'present',
    sender: { resourceName: 'users/123', displayName: '나', isSelf: true },
  };
  const first = page([m], 'older');
  const last = page([{ ...m, name: 'spaces/team/messages/b', text: '확인했습니다',
    sender: { resourceName: 'users/9', displayName: '민선', isSelf: false } }]);
  call.mockResolvedValueOnce(first).mockResolvedValueOnce(last)
    .mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  const read = (cursor: string) => collectGwsSourcePage('a', cursor, null, undefined, undefined,
    undefined, new Set(['spaces/team']));
  const discovery = await read(saved({ kind: 'messages', space: 'spaces/team', spaceType: 'SPACE' }));
  expect(discovery.records).toEqual([]);
  expect(discovery.next).not.toContain(m.text);
  const indexed = await read(discovery.next!);
  expect(indexed.records).toEqual([]);
  const p = await read(indexed.next!);
  expect(p.next).toBeNull();
  expect(p.records).toHaveLength(1);
  expect(p.records[0].actor).toBeUndefined();
  expect(p.records[0].actorPrincipal).toBeUndefined();
  expect(p.records[0].text).toContain('민선: 확인했습니다');
});

it('rejects changed accounts and malformed reads, warns on partials and restarts expired cursors', async () => {
  const t = saved({ kind: 'drives', token: 'old' });
  call.mockRejectedValueOnce(new GwsError('STALE_QUERY'));
  const replay = await collectGwsSourcePage('a', t);
  expect(JSON.parse(replay.next!).tasks).toEqual([{ kind: 'drives' }]);
  call.mockResolvedValueOnce(page([]));
  await expect(
    collectGwsSourcePage('a', t, null, undefined, undefined, { sub: 'other' }),
  ).rejects.toThrow('ACCOUNT_CHANGED');
  for (const identity of [
    { sub: '123', connectionId: 'other' },
    { sub: '123', connectionId: 'c', epoch: 0 },
  ]) {
    call.mockResolvedValueOnce(page([]));
    await expect(
      collectGwsSourcePage('a', t, null, undefined, undefined, identity),
    ).rejects.toThrow('ACCOUNT_CHANGED');
  }
  call.mockResolvedValueOnce({ ok: true, data: {} });
  await expect(collectGwsSourcePage('a', t)).rejects.toThrow();
  const partial = page([]);
  partial.data.coverage.state = 'partial';
  call.mockResolvedValueOnce(partial);
  expect((await collectGwsSourcePage('a', t)).warnings).toHaveLength(1);
  call.mockRejectedValueOnce(new GwsError('RATE_LIMITED'));
  await expect(collectGwsSourcePage('a', t)).rejects.toThrow('RATE_LIMITED');
});

it('rebuilds the Chat index when a serialized group references an expired page', async () => {
  const task = { kind: 'messages', space: 'spaces/team', spaceType: 'SPACE' };
  const group = { ...task, token: undefined, group: '2025-01-02', dayPages: { '2025-01-02': ['expired'] } };
  const cursor = JSON.stringify({ version: 'gws-work/1', tasks: [group, group] });
  call.mockRejectedValueOnce(new GwsError('STALE_QUERY')).mockResolvedValueOnce(page([]));
  const read = (c: string) => collectGwsSourcePage('a', c, null, undefined, undefined, undefined, new Set(['spaces/team']));
  const restart = await read(cursor);
  expect(JSON.parse(restart.next!).tasks).toEqual([task]);
  expect((await read(restart.next!)).next).toBeNull();
});

it('retains recent edits of older chat messages on an incremental scan', async () => {
  const m = {
    name: 'spaces/team/messages/x',
    spaceName: 'spaces/team',
    text: '최종안 승인',
    createTime: '2024-01-01T00:00:00Z',
    updateTime: date,
    deleteTime: null,
    deletionState: 'present',
    sender: { displayName: '팀원', resourceName: 'users/77', isSelf: false },
  };
  call.mockResolvedValueOnce(
    page([m, { ...m, name: 'spaces/team/messages/y', text: '예전 글', updateTime: null }]),
  );
  const p = await collectGwsSourcePage(
    'a',
    saved({ kind: 'messages', space: 'spaces/team', spaceType: 'SPACE', since: date }),
    null,
    undefined,
    undefined,
    undefined,
    new Set(['spaces/team']),
  );
  expect(call.mock.calls[0][2].input).not.toHaveProperty('since');
  expect(p.records.map((r) => r.key)).toEqual(['chat:spaces/team:2025-01-02']);
  expect(p.records[0].text).toBe('· 팀원: 최종안 승인');
});

it('reads original plain text via a server-bound handle', async () => {
  call
    .mockResolvedValueOnce(currentFile('doc'))
    .mockResolvedValueOnce(value({ handleId: 'opaque' }))
    .mockResolvedValueOnce(
      value({ offset: 0, dataBase64: Buffer.from('다음 주에 승인 예정').toString('base64') }),
    );
  const p = await collectGwsSourcePage(
    'a',
    saved({
      kind: 'fileText',
      file: 'doc',
      mime: 'application/vnd.google-apps.document',
      title: '계획',
      date,
      drive: 'team-drive',
    }),
  );
  expect(operations()).toEqual(['drive.files.get', 'drive.files.export', 'content.read']);
  expect(p.records[0].text).toBe('다음 주에 승인 예정');
  expect(p.records[0].location).toBe('drive:team-drive');
});

it('screens secret columns and hidden rows, and skips a newly selected destination from an existing cursor', async () => {
  const task = { kind: 'tabs', file: 'sheet1', title: '팀 계획', date, drive: 'team-drive' };
  const pin = { fileId: 'sheet1', stable: true, trashed: false },
    completeness = { state: 'complete' };
  call.mockResolvedValueOnce(currentFile('sheet1')).mockResolvedValueOnce(
    value({
      pin,
      completeness,
      sheets: [
        {
          sheetId: 7,
          title: '계획',
          kind: 'grid',
          hidden: false,
          rowCount: 1000,
          columnCount: 26,
          dataExtent: { endRow: 3, endColumn: 2 },
        },
      ],
    }),
  );
  const p = await collectGwsSourcePage('a', saved(task));
  const r = (row: number, cells: string[], hiddenByUser = false) => ({
    row,
    hiddenByUser,
    hiddenByFilter: false,
    cells: cells.map((s) => ({ v: { k: 'text', s } })),
  });
  call.mockResolvedValueOnce(currentFile('sheet1')).mockResolvedValueOnce(
    value({
      pin,
      completeness,
      sheet: { sheetId: 7, hidden: false },
      columns: [{ hiddenByUser: false }, { hiddenByUser: false }],
      rows: [
        r(0, ['업무', '비밀번호']),
        r(1, ['최종 검토', 'omit-this']),
        r(2, ['hidden-row', ''], true),
      ],
    }),
  );
  const result = await collectGwsSourcePage('a', p.next);
  expect(result.records[0].text).toContain('최종 검토');
  expect(result.records[0].text).not.toMatch(/omit-this|hidden-row/);
  expect(result.records[0].key).toBe('drive:sheet1:tab:7:A1');
  expect(result.records[0].location).toBe('drive:team-drive');
  expect((await collectGwsSourcePage('a', p.next, null, 'sheet1')).records).toEqual([]);
  expect(call).toHaveBeenCalledTimes(4);
});

it.each([
  { kind: 'fileText', mime: 'text/plain' },
  { kind: 'tabs' },
  { kind: 'rows', tab: 7, label: '계획', first: 0, end: 1, left: 0, right: 1 },
])('skips $kind after a file moves out of the original shared drive', async (task) => {
  const cursor = saved({ ...task, file: 'one', drive: 'team-drive', date, title: '계획' });
  for (const driveId of [null, undefined, 'other-drive']) {
    const metadata = { fileId: 'one', trashed: false, ...(driveId === undefined ? {} : { driveId }) };
    call.mockReset().mockResolvedValueOnce(value(metadata));
    const result = await collectGwsSourcePage('a', cursor);
    expect(result.records).toEqual([]);
    expect(result.warnings ?? []).toHaveLength(driveId === undefined ? 1 : 0);
    expect(operations()).toEqual(['drive.files.get']);
  }
});

it('preserves other sources when content is unsupported, and fails closed on a sheet binding change', async () => {
  const cursor = JSON.stringify({
    version: 'gws-work/1',
    tasks: [
      {
        kind: 'fileText',
        file: 'one',
        date,
        title: '보고서',
        mime: 'text/plain',
        drive: 'team-drive',
      },
      { kind: 'gmail' },
    ],
  });
  call.mockRejectedValueOnce(new GwsError('NOT_IMPLEMENTED'));
  const p = await collectGwsSourcePage('a', cursor);
  expect(p.warnings).toHaveLength(1);
  expect(p.records).toEqual([]);
  expect(JSON.parse(p.next!).tasks).toEqual([{ kind: 'gmail' }]);
  call.mockResolvedValueOnce(
    value({
      pin: { fileId: 'one', stable: true, trashed: false },
      completeness: { state: 'complete' },
      sheets: [],
    }),
  );
  await expect(
    collectGwsSourcePage(
      'a',
      saved({ kind: 'tabs', file: 'one', title: '검토', date, drive: 'team-drive' }),
      null,
      undefined,
      undefined,
      { sub: 'different' },
    ),
  ).rejects.toThrow('ACCOUNT_CHANGED');
});
