// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectSourcePage, driveFile, type Evidence } from '../autoSources';
import { sheetId } from '../sheetLocation';

const stamp = '2024-08-13T01:00:00.000Z';
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers });

function mockFetch(handler: (url: URL) => Response) {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL, init: RequestInit) => {
      urls.push(url);
      expect(init.redirect).toBe('error');
      expect(init.headers).toMatchObject({ Authorization: 'Bearer test' });
      if (url.pathname === '/drive/v3/drives') return json({ drives: [{ id: 'sharedDrive' }] });
      return handler(url);
    }),
  );
  return urls;
}

async function run(
  provider: 'google' | 'github',
  since?: string,
  known?: ReadonlySet<string>,
  allowed?: ReadonlySet<string>,
) {
  let cursor: string | null = null;
  const records: Evidence[] = [];
  const warnings: string[] = [];
  const collections: string[] = [];
  for (let i = 0; i < 50; i++) {
    const page = await collectSourcePage(
      provider,
      'test',
      cursor,
      since,
      'targetSheet',
      known,
      allowed,
    );
    records.push(...page.records);
    warnings.push(...(page.warnings ?? []));
    collections.push(...(page.collections ?? []));
    cursor = page.next;
    if (!cursor) return { records, warnings, collections };
  }
  throw new Error('Pagination did not finish');
}

afterEach(() => vi.unstubAllGlobals());
const mailKey = (messageId: string) => createHash('sha256').update(messageId).digest('hex');

describe('automatic account sources', () => {
  it('excludes folders and shortcuts on the Drive server while keeping binary file evidence', async () => {
    const urls = mockFetch(url => url.pathname === '/drive/v3/files'
      ? json({files: [{id: 'report', driveId: 'team', name: 'Report.pdf',
          mimeType: 'application/pdf', size: '4096', modifiedTime: stamp}]})
      : json({driveId: 'team', trashed: false}));
    const page = await collectSourcePage('google', 'test', JSON.stringify({
      version: 1, provider: 'google', since: stamp, tasks: [{kind: 'drive', driveId: 'team'}],
    }));
    expect(urls[0].searchParams.get('q')).toBe([
      'trashed = false', "mimeType != 'application/vnd.google-apps.folder'",
      "mimeType != 'application/vnd.google-apps.shortcut'", `modifiedTime >= '${stamp}'`,
    ].join(' and '));
    expect(page.records).toMatchObject([{key: 'drive:report', driveFileBytes: 4096}]);
  });

  it.each([undefined, 'old-page'])('keeps the listing filter consistent across Drive pages (%s)', async token => {
    const urls = mockFetch(url => json({files: [], nextPageToken:
      url.searchParams.get('pageToken') === 'next-page' ? undefined : 'next-page'}));
    const first = await collectSourcePage('google', 'test', JSON.stringify({
      version: 1, provider: 'google', tasks: [{kind: 'drive', driveId: 'team', token}],
    }));
    await collectSourcePage('google', 'test', first.next);
    const queries = urls.map(url => url.searchParams.get('q'));
    expect(queries).toHaveLength(2);
    expect(queries[1]).toBe(queries[0]);
    expect(queries[0]?.includes('mimeType')).toBe(!token);
  });

  it('rotates a saved v1 backlog across sources and advances independent drives before repeated pages', async () => {
    const tasks = [
      { kind: 'drive', driveId: 'first', token: 'old' },
      { kind: 'drive', driveId: 'second' },
      ...Array.from({ length: 2000 }, (_, i) => ({
        kind: 'sheetTabs', file: 'sheet' + i, driveId: 'first', title: 'Sheet', date: stamp,
      })),
      { kind: 'gmail' },
      { kind: 'messages', space: 'team', spaceType: 'SPACE' },
    ];
    const urls = mockFetch(url => {
      if (url.pathname === '/drive/v3/files') return json({ files: [], nextPageToken: 'more' });
      if (url.hostname === 'gmail.googleapis.com') return json({ messages: [], nextPageToken: 'older' });
      if (url.hostname === 'chat.googleapis.com') return json({ messages: [] });
      if (url.pathname === '/drive/v3/files/sheet0') return json({ trashed: true });
      throw new Error(url.pathname);
    });
    const page = (cursor: string) => collectSourcePage('google', 'test', cursor, null, undefined,
      undefined, new Set(['spaces/team']));
    const initial = JSON.stringify({ version: 1, provider: 'google', tasks });
    const first = await page(initial);
    expect(await page(initial)).toEqual(first);
    urls.length = 0;
    let cursor = first.next!;
    for (let i = 0; i < 4; i++) cursor = (await page(cursor)).next!;
    expect(urls.map(url => url.pathname)).toEqual([
      '/gmail/v1/users/me/messages', '/v1/spaces/team/messages', '/drive/v3/files/sheet0', '/drive/v3/files',
    ]);
    expect(urls.at(-1)?.searchParams.get('driveId')).toBe('second');
    expect(JSON.parse(cursor).tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'drive', driveId: 'first', token: 'more' }),
      expect.objectContaining({ kind: 'gmail', token: 'older', dayPages: {} }),
    ]));
  });

  it('replays the original first task for an older recheck cursor before rotating', async () => {
    const urls = mockFetch(url => url.hostname === 'gmail.googleapis.com'
      ? json({ messages: [] }) : json({ trashed: true }));
    const old = JSON.stringify({ version: 1, provider: 'google', tasks: [
      { kind: 'gmail' },
      ...['first', 'second'].map(file => ({ kind: 'sheetTabs', file, title: file, date: stamp })),
    ] });
    const first = await collectSourcePage('google', 'test', old);
    expect(await collectSourcePage('google', 'test', old)).toEqual(first);
    await collectSourcePage('google', 'test', first.next);
    expect(urls.map(url => url.pathname)).toEqual([
      '/drive/v3/files/first', '/drive/v3/files/first', '/gmail/v1/users/me/messages',
    ]);
  });

  it('reads the first workbook rows before expanding other workbooks and yields to Drive and mail', async () => {
    const urls = mockFetch(url => {
      if (url.pathname === '/drive/v3/files') return json({ files: [], nextPageToken: 'more' });
      if (url.hostname === 'gmail.googleapis.com') return json({ messages: [] });
      if (url.pathname === '/drive/v3/files/book0') return json({ driveId: 'team', trashed: false });
      if (url.pathname === '/v4/spreadsheets/book0') return json({ sheets: [{ properties: {
        sheetId: 1, title: 'Report', gridProperties: { rowCount: 201, columnCount: 2 },
      } }] });
      if (url.pathname.endsWith('/values:batchGet')) return json({ valueRanges: [
        { values: [['Task']] }, { values: [['Review']] },
      ] });
      throw new Error(url.pathname);
    });
    let cursor = JSON.stringify({ version: 1, provider: 'google', lastGoogleSource: 'chat', tasks: [
      ...Array.from({ length: 2000 }, (_, i) => ({
        kind: 'sheetTabs', file: 'book' + i, driveId: 'team', title: 'Report', date: stamp,
      })),
      { kind: 'drive', driveId: 'team' }, { kind: 'gmail' },
    ] });
    const sources = [];
    let records: Evidence[] = [];
    for (let i = 0; i < 4; i++) {
      const result = await collectSourcePage('google', 'test', cursor);
      cursor = result.next!;
      sources.push(JSON.parse(cursor).lastGoogleSource);
      records = result.records;
    }
    expect(sources).toEqual(['sheets', 'drive', 'gmail', 'sheets']);
    expect(records).toMatchObject([{ key: 'drive:book0:tab:1:A1' }]);
    expect(urls.filter(url => url.pathname.endsWith('/spreadsheets/book0'))).toHaveLength(1);
    expect(JSON.parse(cursor).tasks[0]).toMatchObject({ kind: 'sheetRows', file: 'book0', first: 100 });
  });

  it('checks saved spreadsheet cursors before requesting any sheet contents', async () => {
    const urls = mockFetch((url) => {
      expect(url.pathname).toBe('/drive/v3/files/oldPersonalSheet');
      return json({});
    });
    const cursor = JSON.stringify({
      version: 1,
      provider: 'google',
      tasks: [{ kind: 'sheetTabs', file: 'oldPersonalSheet', title: '이전 시트', date: stamp }],
    });
    const result = await collectSourcePage('google', 'test', cursor);
    expect(urls).toHaveLength(1);
    expect(result.records).toEqual([]);
  });

  it('reads historical Drive, Gmail and Chat pages, excluding destinations, secrets, and unrelated headers', async () => {
    const urls = mockFetch((url) => {
      const path = url.pathname;
      if (path === '/drive/v3/files') {
        if (url.searchParams.get('pageToken') === 'drive-next') return json({ files: [] });
        expect(url.searchParams.get('corpora')).toBe('drive');
        expect(url.searchParams.get('driveId')).toBe('sharedDrive');
        const files = [sheetId, 'targetSheet', 'doc', 'secret', 'personal'].map((id) => ({
          id,
          driveId: id === 'personal' ? undefined : 'sharedDrive',
          parents: ['folderA'],
          name: id === 'secret' ? '.env.local' : '기획안',
          modifiedTime: stamp,
          mimeType: 'application/vnd.google-apps.document',
          lastModifyingUser: { displayName: '민지' },
        }));
        return json({ nextPageToken: 'drive-next', files });
      }
      if (path === '/drive/v3/files/doc') return json({ driveId: 'sharedDrive', trashed: false });
      if (path === '/drive/v3/files/doc/export')
        return new Response('시안 검토 시작\n연락 example@example.com');
      if (path.endsWith('/users/me/messages')) return json({ messages: [{ id: 'mailOne' }] });
      if (path.endsWith('/messages/mailOne')) {
        if (url.searchParams.get('format') === 'full') {
          expect(url.searchParams.get('fields')).toContain('body(size,attachmentId)');
          return json({ snippet: '내일 검토 예정' });
        }
        expect(url.searchParams.getAll('metadataHeaders')).toEqual([
          'Subject',
          'From',
          'Message-ID',
          'Content-Disposition',
        ]);
        return json({
          id: 'mailOne',
          threadId: 'threadOne',
          internalDate: String(Date.parse(stamp)),
          payload: {
            headers: [
              { name: 'Subject', value: '도입 검토' },
              { name: 'From', value: '지현 <j@example.com>' },
              { name: 'Message-ID', value: '<example@example.com>' },
            ],
          },
        });
      }
      if (path === '/v1/spaces')
        return json({
          spaces: [
            { name: 'spaces/room123', spaceType: 'SPACE' },
            { name: 'spaces/empty', spaceType: 'GROUP_CHAT' },
            { name: 'spaces/private', spaceType: 'DIRECT_MESSAGE' },
          ],
        });
      if (path === '/v1/spaces/empty/messages') return json({});
      if (path === '/v1/spaces/room123/spaceEvents')
        return json({
          spaceEvents: [
            {
              messageUpdatedEventData: {
                message: {
                  name: 'spaces/room123/messages/aaa.aaa',
                  text: '검토 완료',
                  createTime: stamp,
                  lastUpdateTime: new Date().toISOString(),
                },
              },
            },
          ],
        });
      if (path === '/v1/spaces/room123/messages')
        return json({
          messages: [
            {
              name: 'spaces/room123/messages/aaa.aaa',
              text: '배포 진행 중',
              createTime: stamp,
              sender: { displayName: '민선' },
            },
            {
              name: 'spaces/room123/messages/aaa.bbb',
              text: 'password=do-not-collect',
              createTime: stamp,
            },
          ],
        });
      throw new Error(path);
    });
    const allowed = new Set(['spaces/room123', 'spaces/empty', 'spaces/private']);
    const first = await run('google', undefined, undefined, allowed);
    expect(first.records).toHaveLength(3);
    expect(first.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ service: 'Google Drive', actor: '민지', key: 'drive:doc',
        location: 'drive:sharedDrive/folderA' }),
      expect.objectContaining({ service: 'Gmail', actor: '지현', text: '· 지현: 내일 검토 예정',
        key: 'gmail:' + mailKey('<example@example.com>') + ':2024-08-13' }),
      expect.objectContaining({ service: 'Google Chat', actor: '민선',
        key: 'chat:spaces/room123:2024-08-13', location: 'chat:spaces/room123' }),
    ]));
    expect(first.records.find(r => r.service === 'Gmail')?.location).toBeUndefined();
    expect(first.records.some((r) => r.key.includes('personal'))).toBe(false);
    expect(first.collections).toEqual(['chat:space:room123']);
    expect(urls.some((url) => url.pathname.includes('/spaces/private/'))).toBe(false);
    expect(JSON.stringify(first)).not.toContain('example.com');
    expect(urls.filter((u) => u.pathname.endsWith('/export'))).toHaveLength(1);
    expect(urls.some((u) => u.pathname.includes('/personal'))).toBe(false);
    expect((await run('google', undefined, undefined, allowed)).records).toEqual(first.records);
    const delta = await run(
      'google',
      new Date(Date.now() - 86400_000).toISOString(),
      new Set(['chat:space:room123']),
      allowed,
    );
    expect(delta.records.at(-1)?.text).toContain('검토 완료');
    expect(urls.some((u) => u.searchParams.get('q')?.includes('modifiedTime >='))).toBe(true);
    expect(urls.some((u) => u.searchParams.get('q')?.includes('after:'))).toBe(true);
    expect(urls.some((u) => u.searchParams.get('filter')?.includes('message.v1.updated'))).toBe(
      true,
    );
  });

  it('uses installation-scoped repositories, paginates issues with PRs, and backfills new repositories', async () => {
    const sha = 'a'.repeat(40);
    const urls = mockFetch((url) => {
      const path = url.pathname;
      if (path === '/user/installations') return json({ installations: [{ id: 12 }] });
      if (path === '/user/installations/12/repositories')
        return json({
          repositories: [
            { id: 2, full_name: 'team/tools', description: '팀 도구', updated_at: stamp },
          ],
        });
      if (path === '/repos/team/tools/readme')
        return json({
          path: 'docs/README.md',
          sha,
          encoding: 'base64',
          content: Buffer.from('# 기획\n업무 흐름 기획').toString('base64'),
        });
      if (path === '/repos/team/tools/issues') {
        const first = url.searchParams.get('page') === '1';
        const issue = {
          title: '검증',
          state: 'closed',
          number: first ? 7 : 9,
          updated_at: stamp,
          assignees: [{ id: 71, login: 'owner' }],
          user: { id: 22, login: 'reporter' },
          ...(first ? {} : { pull_request: { merged_at: stamp } }),
        };
        return json(
          [issue],
          200,
          first ? { Link: '<https://untrusted.example/never-fetch>; rel="next"' } : {},
        );
      }
      if (path === '/repos/team/tools/branches' || path === '/repos/team/tools/pulls/9/reviews')
        return json([]);
      if (path === '/repos/team/tools/pulls/9')
        return json({
          number: 9,
          title: '검증',
          state: 'closed',
          merged_at: stamp,
          updated_at: stamp,
          head: { ref: 'feature/검증' },
          base: { ref: 'main' },
          user: { id: 22, login: 'reporter' },
        });
      if (path === '/repos/team/tools/commits' && url.searchParams.get('page') === '2') {
        expect(url.searchParams.get('sha')).toBe(sha);
        return json([]);
      }
      if (path === '/repos/team/tools/commits')
        return json(
          [
            {
              sha,
              author: { login: 'writer' },
              commit: { message: '검증 환경 구축', committer: { date: stamp } },
            },
          ],
          200,
          url.searchParams.get('page') === '1'
            ? { Link: '<https://api.github.com/next>; rel="next"' }
            : {},
        );
      throw new Error(path);
    });
    const { records, collections } = await run('github', stamp);
    expect(collections).toEqual(['github:repo:2']);
    expect(records.map((r) => r.key)).toEqual([
      'github:repo:2',
      'github:readme:2',
      'github:issue:2:7',
      'github:pr:2:9',
      'github:commits:team/tools:2024-08-13',
    ]);
    expect(records.every((r) => r.location === 'github:team/tools')).toBe(true);
    expect(records[2]).toMatchObject({
      assignees: ['owner'],
      assigneePrincipals: ['71'],
      actorPrincipal: '22',
    });
    expect(records[3].text).toContain('merged');
    expect(records[4].actor).toBe('writer');
    expect(records[4].actorPrincipal).toBeUndefined();
    expect(urls.every((u) => u.hostname === 'api.github.com' && !u.searchParams.has('since'))).toBe(
      true,
    );
    await run('github', stamp, new Set(['github:repo:2']));
    expect(urls.some((u) => u.pathname.endsWith('/issues') && u.searchParams.has('since'))).toBe(
      true,
    );
    expect(urls.some((u) => u.pathname.endsWith('/commits') && u.searchParams.has('since'))).toBe(
      true,
    );
  });

  it('replays expired tokens, retries rate-limited pages without losing them, and reports missing permissions', async () => {
    let expired = true;
    let throttled = true;
    mockFetch((url) => {
      if (url.pathname === '/drive/v3/files') {
        if (!url.searchParams.has('pageToken')) return json({ nextPageToken: 'p', files: [] });
        if (expired) {
          expired = false;
          return json({ error: { errors: [{ reason: 'invalidPageToken' }] } }, 400);
        }
        return json({ files: [] });
      }
      if (url.hostname === 'gmail.googleapis.com') {
        if (throttled) {
          throttled = false;
          return json({}, 429);
        }
        return json({ messages: [] });
      }
      if (url.hostname === 'chat.googleapis.com') return json({}, 403);
      throw new Error(url.pathname);
    });
    const page = (cursor: string | null) =>
      collectSourcePage(
        'google',
        'test',
        cursor,
        null,
        undefined,
        undefined,
        new Set(['spaces/room123']),
      );
    const catalog = await page(null);
    await expect(page(catalog.next)).rejects.toMatchObject({ status: 429 });
    const gmail = await page(catalog.next);
    const chat = await page(gmail.next);
    expect(chat.warnings).toEqual([expect.stringContaining('spaces')]);
    const first = await page(chat.next);
    const reset = await page(first.next);
    const replay = await page(reset.next);
    expect(replay).toEqual(first);
    expect((await page(replay.next)).next).toBeNull();
  });

  it('does not fetch repository contents after an installation loses access', async () => {
    let listed = false;
    const urls = mockFetch((url) => {
      if (url.pathname === '/user/installations') return json({ installations: [{ id: 42 }] });
      if (!url.pathname.endsWith('/repositories')) throw new Error('fetched a removed repository');
      if (listed) return json({ repositories: [] });
      listed = true;
      return json({ repositories: [{ id: 5, full_name: 'team/revoked', updated_at: stamp }] });
    });
    expect((await run('github')).records.map((r) => r.key)).toEqual(['github:repo:5']);
    expect(urls.every((u) => u.pathname.startsWith('/user/installations'))).toBe(true);
  });

  it('includes the 81st unique commit and counts a repeated SHA once', async () => {
    const line = (i: number) => ({ sha: i.toString(16).padStart(40, '0'), line: 'change ' + i, date: stamp });
    const repo = 'team/repo';
    const key = 'github:commits:' + repo + ':2024-08-13';
    mockFetch((url) => {
      if (url.pathname.endsWith('/repositories')) return json({ repositories: [{ id: 7, full_name: repo }] });
      return json([79, 80].map((i) => ({ sha: line(i).sha, commit: { message: line(i).line, committer: { date: stamp } } })));
    });
    const cursor = JSON.stringify({ version: 1, provider: 'github',
      tasks: [{ kind: 'commits', repo, id: 7, install: 1, repoPage: 1, page: 5 }],
      commitDays: { [key]: Array.from({ length: 80 }, (_, i) => line(i)) } });
    const result = await collectSourcePage('github', 'test', cursor);
    expect(result.records[0].key).toBe(key);
    expect(result.records[0].title).toContain('80');
    expect(result.records[0].text).toContain('81');
    expect(result.records[0].text).toContain('change 80');
  });

  it('rebuilds the Gmail page index when a serialized group references an expired page', async () => {
    const task = { kind: 'gmail', token: undefined, group: 'thread:2024-08-13',
      dayPages: { 'thread:2024-08-13': ['expired'] } };
    const cursor = JSON.stringify({ version: 1, provider: 'google', tasks: [task, task] });
    mockFetch((url) => url.searchParams.get('pageToken') === 'expired'
      ? json({ error: { errors: [{ reason: 'invalidPageToken' }] } }, 400)
      : json({ messages: [] }));
    const restart = await collectSourcePage('google', 'test', cursor);
    expect(JSON.parse(restart.next!).tasks).toEqual([{ kind: 'gmail' }]);
    expect((await collectSourcePage('google', 'test', restart.next)).next).toBeNull();
  });

  it('groups the messages of one thread on one Korean day into one mail record', async () => {
    mockFetch((url) => {
      if (url.pathname === '/drive/v3/files' || url.pathname === '/v1/spaces') return json({});
      if (url.pathname.endsWith('/users/me/messages'))
        return url.searchParams.has('pageToken')
          ? json({ messages: [{ id: 'm1' }] })
          : json({ messages: [{ id: 'm2' }, { id: 'm3' }], nextPageToken: 'older' });
      const id = url.pathname.split('/').pop()!;
      // m3 arrives after midnight in Seoul (15:00 UTC), so it starts the next day's record.
      const at = { m1: '2024-08-13T01:00:00Z', m2: '2024-08-13T02:00:00Z', m3: '2024-08-13T15:30:00Z' }[id]!;
      return json({
        id,
        threadId: 'thread1',
        internalDate: String(Date.parse(at)),
        snippet: id === 'm1' ? '일정 조율 요청' : '일정 확정',
        labelIds: ['SENT'],
        payload: {
          headers: [
            { name: 'Message-ID', value: '<' + id + '@example.com>' },
            { name: 'Subject', value: '일정 검토' },
          ],
        },
      });
    });
    const { records } = await run('google');
    expect(records.map((r) => r.key)).toEqual([
      // Each day's key comes from that day's earliest message.
      'gmail:' + mailKey('<m1@example.com>') + ':2024-08-13',
      'gmail:' + mailKey('<m3@example.com>') + ':2024-08-14',
    ]);
    expect(records[0].text).toContain('일정 조율 요청');
    expect(records[0].text).toContain('일정 확정');
    expect(records[0]).toMatchObject({ actorPrincipal: 'self', date: '2024-08-13T02:00:00.000Z' });
    expect(records[0].location).toBeUndefined();
    // The revision is a content hash: the same day re-collected keeps it.
    expect((await run('google')).records[0].revision).toBe(records[0].revision);
  });

  it('gives the same delivered mail the same key across accounts with different thread IDs and receipt times', async () => {
    let mailbox = 1;
    mockFetch((url) => {
      if (url.pathname === '/drive/v3/files' || url.pathname === '/v1/spaces') return json({});
      if (url.pathname.endsWith('/users/me/messages'))
        return json({ messages: [{ id: 'message' + mailbox }] });
      return json({
        id: 'message' + mailbox,
        threadId: 'thread' + mailbox,
        internalDate: String(Date.parse(stamp) + mailbox * 1000),
        snippet: '공통 일정 조율',
        payload: {
          headers: [
            { name: 'Message-ID', value: '<shared@example.com>' },
            { name: 'Subject', value: '일정 검토' },
          ],
        },
      });
    });
    const original = (await run('google')).records[0];
    mailbox++;
    const copy = (await run('google')).records[0];
    expect(original.url).not.toBe(copy.url);
    expect(original.date).not.toBe(copy.date);
    expect(original.key).toBe('gmail:' + mailKey('<shared@example.com>') + ':2024-08-13');
    expect(copy.key).toBe(original.key);
    expect(copy.revision).toBe(original.revision);
  });

  it('collects one Chat record per space and Korean day, naming each speaker', async () => {
    mockFetch((url) => {
      if (url.pathname === '/drive/v3/files') return json({});
      if (url.pathname.endsWith('/users/me/messages')) return json({});
      if (url.pathname === '/v1/spaces')
        return json({ spaces: [{ name: 'spaces/room1', spaceType: 'SPACE' }] });
      if (url.pathname === '/v1/spaces/room1/messages')
        return json({
          messages: [
            {
              name: 'spaces/room1/messages/b.b',
              text: '시안 확인했습니다',
              createTime: '2024-08-13T03:00:00Z',
              sender: { displayName: '민선', name: 'users/2' },
            },
            {
              name: 'spaces/room1/messages/a.a',
              text: '시안 올렸습니다',
              createTime: '2024-08-13T01:00:00Z',
              sender: { displayName: '지현', name: 'users/1' },
            },
          ],
        });
      throw new Error(url.pathname);
    });
    const { records } = await run('google', undefined, undefined, new Set(['spaces/room1']));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      key: 'chat:spaces/room1:2024-08-13',
      text: '· 지현: 시안 올렸습니다 · 민선: 시안 확인했습니다',
      location: 'chat:spaces/room1',
      date: '2024-08-13T03:00:00.000Z',
    });
    expect(records[0].actor).toBeUndefined();
    expect(records[0].actorPrincipal).toBeUndefined();
  });

  it('counts a commit reachable from two branches once in its repository day', async () => {
    const shared = 'b'.repeat(40),
      only = 'c'.repeat(40);
    const commit = (sha: string, message: string, login: string) => ({
      sha,
      author: { login },
      commit: { message: message + '\n\n본문', committer: { date: stamp } },
    });
    mockFetch((url) => {
      const path = url.pathname;
      if (path === '/user/installations') return json({ installations: [{ id: 4 }] });
      if (path.endsWith('/repositories'))
        return json({
          repositories: [{ id: 3, full_name: 'team/web', default_branch: 'main', updated_at: stamp }],
        });
      if (path.endsWith('/readme')) return json({}, 404);
      if (path.endsWith('/issues')) return json([]);
      if (path.endsWith('/git/trees/' + shared)) return json({ tree: [] });
      if (path.endsWith('/branches'))
        return json([
          { name: 'main', commit: { sha: shared } },
          { name: 'feature/a', commit: { sha: only } },
        ]);
      if (path.endsWith('/commits'))
        return json(
          url.searchParams.get('sha') === only
            ? [commit(only, '화면 정리', 'minji'), commit(shared, '초기 구성', 'writer')]
            : [commit(shared, '초기 구성', 'writer')],
        );
      throw new Error(path);
    });
    const { records } = await run('github');
    const days = records.filter((r) => r.key.startsWith('github:commits:'));
    const last = days.at(-1)!;
    expect(new Set(days.map((r) => r.key))).toEqual(new Set(['github:commits:team/web:2024-08-13']));
    expect(last.text).toContain('커밋 2건');
    expect(last.text.split(shared.slice(0, 7))).toHaveLength(2);
    expect(last.text).toContain('작성자 writer, minji');
    expect(last.actor).toBeUndefined();
    expect(last.location).toBe('github:team/web');
  });

  it('discards stale descriptions and skips media when shared-drive membership cannot be confirmed', async () => {
    for (const metadata of [{ trashed: false }, { driveId: 'other', trashed: false },
      { driveId: 'team', trashed: true }, { driveId: 'team' }]) {
      const urls = mockFetch((url) => {
        expect(url.searchParams.get('fields')).toBe('driveId,trashed');
        expect(url.searchParams.get('supportsAllDrives')).toBe('true');
        return json(metadata);
      });
      for (const mimeType of ['application/vnd.google-apps.document', 'text/plain', 'application/pdf']) {
        const file = { id: 'moved', driveId: 'team', name: 'minutes', description: 'stale description',
          mimeType, modifiedTime: stamp };
        expect(await driveFile(file, 'test')).toEqual([]);
      }
      expect(urls.map((u) => u.pathname)).toEqual(Array(3).fill('/drive/v3/files/moved'));
    }
  });

  it('never saves a moved spreadsheet title from a listing into its worker cursor', async () => {
    const book = { driveId: 'team', modifiedTime: stamp, mimeType: 'application/vnd.google-apps.spreadsheet' };
    const urls = mockFetch((url) => {
      if (url.pathname === '/drive/v3/files') return json({ files: [
        { ...book, id: 'moved', name: 'PRIVATE_TITLE' }, { ...book, id: 'ok', name: 'team workbook' },
      ] });
      return json(url.pathname.endsWith('/ok') ? { driveId: 'team', trashed: false } : { trashed: false });
    });
    const result = await collectSourcePage('google', 'test', JSON.stringify({
      version: 1, provider: 'google', tasks: [{ kind: 'drive', driveId: 'team' }],
    }));
    expect(JSON.stringify(result)).not.toContain('PRIVATE_TITLE');
    expect(JSON.parse(result.next!).tasks).toEqual([{ kind: 'sheetTabs', file: 'ok',
      driveId: 'team', title: 'team workbook', date: stamp }]);
    expect(urls).toHaveLength(3);
  });

  it('keeps a shared-drive file creation as one dated activity record with its creator', async () => {
    mockFetch((url) => {
      if (url.pathname === '/drive/v3/files')
        return json({
          files: [
            {
              id: 'note',
              driveId: 'sharedDrive',
              name: '회의록',
              mimeType: 'text/plain',
              createdTime: '2024-08-12T16:00:00Z',
              modifiedTime: stamp,
              lastModifyingUser: { displayName: '민지' },
            },
            {
              id: 'mine',
              name: '개인 메모',
              mimeType: 'text/plain',
              modifiedTime: stamp,
            },
          ],
        });
      if (url.pathname === '/drive/v3/files/note')
        return url.searchParams.get('alt') === 'media' ? new Response('회의 결정 사항')
          : json({ driveId: 'sharedDrive', trashed: false });
      if (url.pathname === '/drive/v3/files/note/revisions')
        return json({
          revisions: [
            {
              modifiedTime: '2024-08-12T16:00:00Z',
              lastModifyingUser: { displayName: '지현', permissionId: 'p1' },
            },
          ],
        });
      if (url.pathname === '/drive/v3/files/mine') throw new Error('read a My Drive file');
      return json({});
    });
    const { records } = await run('google');
    expect(records.map((r) => r.key)).toEqual(['drive:note', 'drive:note:activity:2024-08-13']);
    expect(records[1]).toMatchObject({
      creator: { name: '지현', principal: 'p1' },
      createdAt: '2024-08-12T16:00:00Z',
      location: 'drive:sharedDrive',
    });
  });

  it('keeps task decisions deep in Drive and inline mail, and never requests attachment data at an unsafe depth', async () => {
    const late = '결정: 2026-10-14 금요일까지 새 대시보드 검토';
    const text = '문서 소개입니다. '.repeat(700) + '\n' + late + '\n' + '안내. '.repeat(400);
    const urls = mockFetch((url) => {
      if (url.pathname === '/drive/v3/files')
        return json({
          files: [
            {
              id: 'doc',
              driveId: 'sharedDrive',
              name: '설계',
              mimeType: 'application/vnd.google-apps.document',
              modifiedTime: stamp,
            },
          ],
        });
      if (url.pathname === '/drive/v3/files/doc') return json({ driveId: 'sharedDrive', trashed: false });
      if (url.pathname.endsWith('/doc/export')) return new Response(text);
      if (url.pathname === '/v1/spaces') return json({});
      if (url.pathname.endsWith('/users/me/messages'))
        return json({ messages: [{ id: 'mail' }, { id: 'mixed' }] });
      const safe = url.pathname.endsWith('/messages/mail');
      if (url.searchParams.get('format') === 'metadata')
        return json({
          id: safe ? 'mail' : 'mixed',
          threadId: 'th',
          internalDate: String(Date.parse(stamp)),
          snippet: '도입부',
          payload: { headers: [{ name: 'Subject', value: '디자인 리뷰' }] },
        });
      if (url.searchParams.get('fields')!.includes('attachmentId'))
        return json({
          snippet: '도입부',
          payload: {
            mimeType: 'multipart/mixed',
            parts: [
              {
                mimeType: 'text/plain',
                partId: '0',
                filename: '',
                body: { size: Buffer.byteLength(text) },
              },
              {
                mimeType: 'application/octet-stream',
                partId: '1',
                filename: 'private.bin',
                body: { size: 1200, ...(safe ? { attachmentId: 'separate' } : {}) },
              },
            ],
          },
        });
      expect(safe).toBe(true);
      expect(url.searchParams.get('fields')).toBe('payload(partId,parts(partId,body/data))');
      return json({
        payload: {
          parts: [
            { partId: '0', body: { data: Buffer.from(text).toString('base64url') } },
            { partId: '1' },
          ],
        },
      });
    });
    const { records } = await run('google');
    // Both messages share a thread and day, so they form one mail record.
    expect(records.map((r) => r.text.includes(late))).toEqual([true, true]);
    expect(records.find(r => r.key === 'gmail:th:2024-08-13')?.text).toContain('도입부');
    expect(records.every((r) => r.text.length <= 3200)).toBe(true);
    expect(urls.every((u) => !u.pathname.includes('/attachments/'))).toBe(true);
  });

  it('collects project Markdown, WBS, feature-branch history and PR reviews without reading source code or secret files', async () => {
    const hash = (n: number) => n.toString(16).padStart(40, '0');
    const head = hash(1),
      feature = hash(2),
      folder = hash(3),
      spec = hash(4),
      wbs = hash(5);
    const urls = mockFetch((url) => {
      const path = url.pathname;
      const tree = (name: string, sha: string) => ({
        path: name,
        type: 'tree',
        mode: '040000',
        sha,
      });
      const file = (name: string, sha: string) => ({
        path: name,
        type: 'blob',
        mode: '100644',
        sha,
      });
      const commit = (sha: string) => ({
        sha,
        author: { login: 'writer' },
        commit: { message: '작업 일정 확인', committer: { date: stamp } },
      });
      if (path === '/user/installations') return json({ installations: [{ id: 4 }] });
      if (path.endsWith('/repositories'))
        return json({
          repositories: [
            { id: 12, full_name: 'team/app', default_branch: 'main', updated_at: stamp },
          ],
        });
      if (path.endsWith('/readme')) return json({}, 404);
      if (path.endsWith('/issues')) return json([{ number: 4, pull_request: {} }]);
      if (path.endsWith('/pulls/4'))
        return json({
          number: 4,
          title: '검토 대기',
          state: 'open',
          draft: true,
          updated_at: stamp,
          head: { ref: 'feature/wbs' },
          base: { ref: 'main' },
          body: '기획 검토',
          requested_reviewers: [{ login: 'reviewer' }],
        });
      if (path.endsWith('/pulls/4/reviews'))
        return json([
          {
            id: 33,
            submitted_at: stamp,
            state: 'CHANGES_REQUESTED',
            user: { login: 'reviewer' },
            body: '마감일 변경 요청',
          },
        ]);
      if (path.endsWith('/branches'))
        return json([
          { name: 'main', commit: { sha: head } },
          { name: 'feature/wbs', commit: { sha: feature } },
        ]);
      if (path.endsWith('/git/trees/' + head))
        return json({
          tree: [
            tree('docs', folder),
            tree('src', hash(6)),
            file('WBS.csv', wbs),
            file('credentials.md', hash(7)),
          ],
        });
      if (path.endsWith('/git/trees/' + folder))
        return json({ tree: [file('기획.md', spec), file('script.ts', hash(8))] });
      if (path.endsWith('/git/blobs/' + wbs)) return new Response('업무,담당자\n배포,민지');
      if (path.endsWith('/git/blobs/' + spec))
        return new Response('# 기획\n업무 확정\n~~~ts\nsecretCode()\n~~~');
      if (path.endsWith('/commits'))
        return json([commit(url.searchParams.get('sha') === feature ? feature : head)]);
      throw new Error(path);
    });
    const first = await run('github');
    expect(
      first.records.some((r) => r.title === 'docs/기획.md' && r.text.includes('업무 확정')),
    ).toBe(true);
    expect(first.records.some((r) => r.title === 'WBS.csv')).toBe(true);
    const commits = first.records.filter((r) => r.key.startsWith('github:commits:'));
    // Each branch page re-emits the growing day record; the last one holds both commits.
    expect(new Set(commits.map((r) => r.key))).toEqual(
      new Set(['github:commits:team/app:2024-08-13']),
    );
    expect(commits.at(-1)!.text).toContain('커밋 2건');
    expect(
      first.records.some(
        (r) => r.key.startsWith('github:branch:') && r.title.includes('feature/wbs'),
      ),
    ).toBe(true);
    expect(
      first.records.some((r) => r.key === 'github:review:12:33' && r.actor === 'reviewer'),
    ).toBe(true);
    expect(
      first.records.some(
        (r) => r.key === 'github:pr:12:4' && r.text.includes('feature/wbs → main'),
      ),
    ).toBe(true);
    expect(JSON.stringify(first.records)).not.toContain('secretCode');
    const count = urls.length;
    await run('github', stamp, new Set(first.collections));
    expect(
      urls
        .slice(count)
        .some((u) => u.pathname.includes('/git/trees/') || u.searchParams.get('sha') === feature),
    ).toBe(false);
  });

  it('reads visible spreadsheet tabs past the first row/column window and excludes secret columns and both output workbooks', async () => {
    const urls = mockFetch((url) => {
      if (url.pathname === '/drive/v3/files')
        return json({
          files: [sheetId, 'targetSheet', 'workbook'].map((id) => ({
            id,
            driveId: 'sharedDrive',
            name: '공유 기획표',
            mimeType: 'application/vnd.google-apps.spreadsheet',
            modifiedTime: stamp,
          })),
        });
      if (url.pathname === '/drive/v3/files/workbook') return json({ driveId: 'sharedDrive', trashed: false });
      if (url.hostname === 'gmail.googleapis.com' || url.hostname === 'chat.googleapis.com')
        return json({});
      if (url.pathname.endsWith('/spreadsheets/workbook'))
        return json({
          sheets: [
            {
              properties: {
                sheetId: 1,
                title: '표지',
                gridProperties: { rowCount: 10, columnCount: 2 },
              },
            },
            {
              properties: {
                sheetId: 2,
                title: "팀's WBS",
                gridProperties: { rowCount: 110, columnCount: 29 },
              },
            },
            {
              properties: {
                sheetId: 3,
                title: 'credentials',
                gridProperties: { rowCount: 10, columnCount: 2 },
              },
            },
          ],
        });
      if (url.pathname.endsWith('/workbook/values:batchGet')) {
        const [header, range] = url.searchParams.getAll('ranges');
        if (range === "'팀''s WBS'!AA101:AC110") {
          expect(header).toBe("'팀''s WBS'!AA1:AC1");
          return json({
            valueRanges: [
              { values: [['업무', 'password', '담당자']] },
              { values: [['출시 검토', 'NEVER_EXPORT', '지현']] },
            ],
          });
        }
        return json({ valueRanges: [{}, {}] });
      }
      throw new Error(url.pathname);
    });
    const { records } = await run('google');
    const late = records.find((r) => r.key === 'drive:workbook:tab:2:AA101');
    expect(late?.text).toContain('출시 검토');
    expect(late?.text).toContain('지현');
    expect(late?.url).toContain('gid=2&range=AA101');
    expect(JSON.stringify(records)).not.toContain('NEVER_EXPORT');
    expect(
      urls.some(
        (u) =>
          u.href.includes('credentials') ||
          u.href.includes('targetSheet') ||
          u.href.includes(sheetId),
      ),
    ).toBe(false);
  });
});
