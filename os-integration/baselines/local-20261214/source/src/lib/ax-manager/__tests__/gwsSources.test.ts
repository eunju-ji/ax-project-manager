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
const saved = (task: Record<string, unknown>) =>
  JSON.stringify({ version: 'gws-work/1', tasks: [task] });
const file = (fileId: string, name = '보고서', mimeType = 'application/pdf') => ({
  fileId,
  name,
  mimeType,
  modifiedAt: date,
  trashed: false,
  capabilities: { canDownload: true },
  description: '검토 완료',
});
beforeEach(() => call.mockReset());

it('screens Drive before reading contents or activities, and retains the team file identity', async () => {
  call.mockResolvedValueOnce(
    page([file(sheetId), file('destination'), file('secret', '비밀번호'), file('one')]),
  );
  const p = await collectGwsSourcePage('access', null, null, 'destination');
  expect(p.records.map((r) => r.key)).toEqual(['drive:one']);
  expect(JSON.parse(p.next!).tasks).toContainEqual({ kind: 'activity', file: 'one' });
  expect(p.next).not.toContain('비밀번호');
  call.mockResolvedValueOnce(
    page([
      {
        at: date,
        action: 'edit',
        actors: [{ kind: 'user', personName: 'people/123', isCurrentUser: true }],
        targets: [
          { fileId: 'one', title: '보고서' },
          { fileId: 'destination', title: '관리장' },
        ],
      },
    ]),
  );
  expect(JSON.parse(p.next!).tasks[0].kind).toBe('gmail');
  const a = await collectGwsSourcePage(
    'access',
    saved({ kind: 'activity', file: 'one' }),
    null,
    'destination',
    undefined,
    { sub: '123' },
  );
  expect(a.records).toHaveLength(1);
  expect(a.records[0]).toMatchObject({
    actorPrincipal: 'self',
    date,
    url: 'https://drive.google.com/open?id=one',
  });
});

it('uses Gmail search checkpoints, then deduplicates the RFC message across team mailboxes', async () => {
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
    receivedAt: date,
    snippet: '미리보기',
    rfcMessageId: '<same@invalid>',
    labelIds: ['SENT'],
    body: { state: 'loaded', plainText: '검토 결과를 승인했습니다.' },
  };
  call.mockResolvedValueOnce(
    value({
      threadId: 't1',
      messagesLoaded: true,
      messageCount: 3,
      messages: [
        m,
        { ...m, messageId: 'm2', subject: 'API key = abc', labelIds: [] },
        { ...m, messageId: 'm3', labelIds: ['DRAFT'] },
      ],
    }),
  );
  const a = await collectGwsSourcePage('access', p.next);
  expect(a.records).toHaveLength(1);
  expect(a.records[0]).toMatchObject({
    key: 'gmail:' + createHash('sha256').update(m.rfcMessageId).digest('hex'),
    actorPrincipal: 'self',
    text: m.body.plainText,
  });
  expect(JSON.parse(a.next!).tasks).toEqual([{ kind: 'gmail', token: 'cursorB' }]);
});

it('collects incremental activity on unchanged files across My Drive and shared drives', async () => {
  call.mockResolvedValueOnce(page([]));
  const cycle = await collectGwsSourcePage('a', null, date);
  expect(JSON.parse(cycle.next!).tasks).toEqual(
    expect.arrayContaining([{ kind: 'folderActivity', folder: 'root' }, { kind: 'drives' }]),
  );
  call.mockResolvedValueOnce(page([{ driveId: 'team-drive' }]));
  const folders = await collectGwsSourcePage('a', saved({ kind: 'drives' }));
  call.mockResolvedValueOnce(
    page([
      {
        at: date,
        action: 'comment',
        actors: [],
        targets: [
          { fileId: 'one', title: '검토 자료' },
          { fileId: 'manager', title: '팀 관리장' },
        ],
      },
    ]),
  );
  const notes = await collectGwsSourcePage('a', folders.next, null, 'manager');
  expect(call.mock.calls.at(-1)?.[2].input).toMatchObject({ folderId: 'team-drive' });
  expect(notes.records.map((r) => r.url)).toEqual(['https://drive.google.com/open?id=one']);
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
    page([m, { ...m, name: 'spaces/private/messages/x.y', spaceName: 'spaces/private' }]),
  );
  const a = await collectGwsSourcePage(
    'access',
    empty.next,
    undefined,
    undefined,
    undefined,
    {
      sub: '123',
    },
    allowed,
  );
  expect(a.next).toBeNull();
  expect(a.records).toHaveLength(1);
  expect(a.records[0]).toMatchObject({
    key: 'chat:' + m.name,
    actorPrincipal: 'self',
    url: 'https://chat.google.com/room/team/x/y',
  });
});

it('rejects changed accounts and malformed reads, warns on partials and restarts expired cursors', async () => {
  const t = saved({ kind: 'drive', token: 'old' });
  call.mockRejectedValueOnce(new GwsError('STALE_QUERY'));
  const replay = await collectGwsSourcePage('a', t);
  expect(JSON.parse(replay.next!).tasks).toEqual([{ kind: 'drive' }]);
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
  call.mockResolvedValueOnce(page([m, { ...m, name: 'spaces/team/messages/y', updateTime: null }]));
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
  expect(p.records.map((r) => r.key)).toEqual(['chat:spaces/team/messages/x']);
});

it('reads original plain text via a server-bound handle', async () => {
  call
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
    }),
  );
  expect(call.mock.calls.map((args) => args[2].operation)).toEqual([
    'drive.files.export',
    'content.read',
  ]);
  expect(p.records[0].text).toBe('다음 주에 승인 예정');
});

it('screens secret columns and hidden rows, and skips a newly selected destination from an existing cursor', async () => {
  const task = { kind: 'tabs', file: 'sheet1', title: '팀 계획', date };
  const pin = { fileId: 'sheet1', stable: true, trashed: false },
    completeness = { state: 'complete' };
  call.mockResolvedValueOnce(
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
  call.mockResolvedValueOnce(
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
  expect((await collectGwsSourcePage('a', p.next, null, 'sheet1')).records).toEqual([]);
  expect(call).toHaveBeenCalledTimes(2);
});

it('preserves other sources when content is unsupported, and fails closed on a sheet binding change', async () => {
  const cursor = JSON.stringify({
    version: 'gws-work/1',
    tasks: [
      { kind: 'fileText', file: 'one', date, title: '보고서', mime: 'text/plain' },
      { kind: 'gmail' },
    ],
  });
  call.mockRejectedValueOnce(new GwsError('NOT_IMPLEMENTED'));
  const p = await collectGwsSourcePage('a', cursor);
  expect(p.warnings).toHaveLength(1);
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
      saved({ kind: 'tabs', file: 'one', title: '검토', date }),
      null,
      undefined,
      undefined,
      { sub: 'different' },
    ),
  ).rejects.toThrow('ACCOUNT_CHANGED');
});
