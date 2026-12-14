// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectSourcePage, type Evidence } from '../autoSources';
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

describe('automatic account sources', () => {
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
          name: id === 'secret' ? '.env.local' : '기획안',
          modifiedTime: stamp,
          mimeType: 'application/vnd.google-apps.document',
          lastModifyingUser: { displayName: '민지' },
        }));
        return json({ nextPageToken: 'drive-next', files });
      }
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
    expect(first.records.map((r) => r.service)).toEqual(['Google Drive', 'Gmail', 'Google Chat']);
    expect(first.records.map((r) => r.actor)).toEqual(['민지', '지현', '민선']);
    expect(first.records[1].text).toBe('내일 검토 예정');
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
    expect(delta.records.at(-1)?.text).toBe('검토 완료');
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
      'github:commit:2:' + sha,
    ]);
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
    const first = await page(catalog.next);
    const reset = await page(first.next);
    const replay = await page(reset.next);
    expect(replay).toEqual(first);
    const gmail = await page(replay.next);
    await expect(page(gmail.next)).rejects.toMatchObject({
      status: 429,
    });
    const chat = await page(gmail.next);
    const end = await page(chat.next);
    expect(end.next).toBeNull();
    expect(end.warnings?.length).toBe(1);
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

  it('deduplicates the same delivered mail across different account thread IDs and receipt dates', async () => {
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
    expect(original.key).toBe(copy.key);
    expect(original.revision).toBe(copy.revision);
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
    expect(records.map((r) => r.text.includes(late))).toEqual([true, true, false]);
    expect(records[2].text).toBe('도입부');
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
    expect(first.records.some((r) => r.key === 'github:commit:12:' + feature)).toBe(true);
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
      if (url.pathname === '/drive/v3/files/workbook') return json({ driveId: 'sharedDrive' });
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
