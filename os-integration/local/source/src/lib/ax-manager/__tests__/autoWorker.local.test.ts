// @vitest-environment node
import { sheetId } from '../sheetLocation';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { readFile, writeFile } from 'node:fs/promises';
import { afterAll, expect, it, vi } from 'vitest';
import { linkAccount, disconnect } from '../accountsRepo';
import { listChatSpaces, saveChatSpaces } from '../chatSpaces';
import { removeGithubAccount, saveGithubAccount } from '../githubRepo';
import { linkGwsAccount } from '../gwsWorkAuth';
import { publishTeamSheet } from '../autoSheet';
import { getWorkView, correctWork, listWorkspaces, workspaceData } from '../work';
import { projectSheet } from '../autoSheetProjection';
import { withUserScope } from '@/lib/db/withUserScope';
import { sql } from 'drizzle-orm';
import { runNextSync } from '../autoWorker';
import { enqueueDemo, runDemo } from '../prDemo';
import type { Evidence } from '../autoSources';
import { client } from '@/lib/db/client';
import { mockGoogle } from './mockSheetService';
import { startLocalJudgmentWorker } from './startLocalJudgmentWorker';

it.skipIf(!process.env.AX_AUTO_TEST_DB)('publishes one collected PR video to an OS reader only while the task has confirmed evidence', async () => {
  const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
  const owner = randomUUID(), reader = randomUUID(), workspace = randomUUID();
  const repo = 'eunju-ji/data_lab', ref = 'pull/2', head = 'a'.repeat(40);
  const updated = '2026-12-10T01:00:00Z';
  const dataset = {
    projects: [{ project_id: 'p', name: 'Data Lab' }],
    tasks: [{ task_id: 't', project_id: 'p', title: '문서 선택' }],
    sources: [{ source_key: 's', uri: 'https://github.com/' + repo + '/' + ref }],
    links: [{ target_type: 'task', target_id: 't', evidence_type: 'source', evidence_key: 's', status: 'confirmed' }],
    runs: [],
  };
  vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
  vi.stubEnv('AX_MANAGER_DEMO_REPOSITORIES', repo);
  const bytes = Buffer.from('1a45dfa300007765626d0000000000', 'hex');
  vi.stubGlobal('fetch', vi.fn(async (url: URL | string, init: RequestInit) => {
    if (String(url).startsWith('https://api.github.com/')) return Response.json({
      head: {sha: head}, updated_at: updated, body_html: '<video src="https://private-user-images.githubusercontent.com/demo"></video>',
    });
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
    return new Response(new Uint8Array(bytes));
  }));
  try {
    await admin`INSERT INTO users(id,name,email) VALUES(${owner},'owner','demo-owner@example.test'),(${reader},'reader','demo-reader@example.test')`;
    await admin`INSERT INTO workspaces(id,name,owner_id) VALUES(${workspace},'Demo',${owner})`;
    await admin`INSERT INTO workspace_members VALUES(${workspace},${owner},'admin')`;
    await admin`INSERT INTO ax_manager_workspaces(workspace_id,dataset) VALUES(${workspace},${admin.json(dataset)})`;
    await admin.unsafe("ALTER FUNCTION ax_manager_join_verified_member() SET ax_manager.join_workspace = '" + workspace + "'");
    await saveGithubAccount(owner, {githubId:'17',login:'one'}, {access:'test',refresh:null,expiresAt:null}, true);
    const [job] = await admin`SELECT id FROM ax_manager_sync_jobs WHERE user_id=${owner}`;
    for (let i=0;i<2;i++) await withUserScope(owner, tx => enqueueDemo(tx, workspace, job.id, {repo,ref,head,updated}));
    expect(await runDemo()).toBe(true);
    expect(await runDemo()).toBe(false);
    const [visible] = await withUserScope(reader, tx=>tx.execute(sql`SELECT * FROM ax_manager_visible_demos()`));
    expect(visible?.task_id).toBe('t');
    const [video] = await withUserScope(reader, tx=>tx.execute(sql`SELECT encode(video,'hex') AS hex FROM ax_manager_read_demo(${visible.id}::uuid)`));
    expect(video.hex).toBe(bytes.toString('hex'));
    await admin`UPDATE ax_manager_workspaces SET dataset=dataset-'links' WHERE workspace_id=${workspace}`;
    expect(await withUserScope(reader, tx=>tx.execute(sql`SELECT * FROM ax_manager_read_demo(${visible.id}::uuid)`))).toHaveLength(0);
  } finally {
    await admin.unsafe("ALTER FUNCTION ax_manager_join_verified_member() SET ax_manager.join_workspace = '45cf4af0-b211-4ed7-b0c5-9916385674f3'");
    await admin`DELETE FROM workspace_members WHERE workspace_id=${workspace}`;
    await admin`DELETE FROM workspaces WHERE id=${workspace}`;
    await admin`DELETE FROM users WHERE id IN (${owner},${reader})`;
    await admin.end();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

const mocks = vi.hoisted(() => ({
  source: vi.fn(),
  model: vi.fn(),
  consolidateModel: vi.fn(),
  gwsConnection: vi.fn(),
  gwsPublish: vi.fn(),
}));
vi.mock('../autoSources', async (original) => ({
  ...(await original<typeof import('../autoSources')>()),
  collectSourcePage: mocks.source,
}));
vi.mock('../gwsSources', () => ({
  collectGwsSourcePage: (...args: unknown[]) => mocks.source('gws-work', ...args),
}));
vi.mock('../gwsWorkAuth', async (original) => ({
  ...(await original<typeof import('../gwsWorkAuth')>()),
  gwsWorkConnection: mocks.gwsConnection,
}));
vi.mock('../gwsSheet', () => ({ publishGwsTeamSheet: mocks.gwsPublish }));
vi.mock('../autoJudgmentModel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../autoJudgmentModel')>()),
  requestJudgment: mocks.model,
  requestModel: mocks.consolidateModel,
}));
vi.mock('@/lib/integrations/google/oauthTokens', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/integrations/google/oauthTokens')>()),
  refreshGoogleAccessToken: async () => ({
    accessToken: 'local-test-only',
    grantedScope: 'https://www.googleapis.com/auth/drive.file',
  }),
}));

it.skipIf(!process.env.AX_AUTO_TEST_DB).each(['google', 'gws-work'])(
  'syncs a %s member and a GitHub member into the existing team and republishes a human correction',
  async (source) => {
    vi.clearAllMocks();
    const uri = new URL(process.env.AX_AUTO_TEST_DB!);
    expect([uri.hostname, uri.pathname]).toEqual(['127.0.0.1', '/ax_manager_auto_test']);
    vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
    vi.stubEnv('AX_MANAGER_OUTPUT_SHEET_ID', sheetId);
    vi.stubEnv('AX_MANAGER_GWS_MCP_URL', 'https://example.test/mcp');
    const sheet = mockGoogle();
    const admin = postgres(uri.href, { max: 1 });
    const a = randomUUID(),
      b = randomUUID(),
      workspace = randomUUID();
    const dataset = {
      projects: [{ project_id: 'p-one', name: '검색 서비스', kind: 'core' }],
      tasks: [],
      persons: [],
      worklogs: [],
      sources: [],
      sourceEvents: [],
      links: [],
      reviews: [],
      history: [],
      suppressions: [],
      runs: [],
    };
    let stopWorker: (() => void) | undefined;
    try {
      await admin`INSERT INTO users(id,name,email) VALUES(${a},'A','a@example.test'),(${b},'B','b@example.test')`;
      await admin`INSERT INTO workspaces(id,name,owner_id) VALUES(${workspace},'AX 테스트',${a})`;
      await admin`INSERT INTO workspace_members VALUES(${workspace},${a},'admin'),(${workspace},${b},'member')`;
      await admin`INSERT INTO ax_manager_workspaces(workspace_id,dataset) VALUES(${workspace},${admin.json(dataset)})`;
      await linkAccount(a, 'google-a', 'a@example.test', 'test-refresh');
      expect(await runNextSync()).toBe(false);
      if (source === 'google') {
        await linkAccount(a, 'google-a', 'a@example.test', 'test-refresh', true);
      } else {
        const gws = await linkGwsAccount(
          a,
          {
            sub: 'google-a',
            googleSubject: 'google-a',
            email: 'a@example.test',
            connectionId: 'account-a',
            epoch: 1,
          },
          {
            clientId: 'test-client',
            resource: 'https://example.test/mcp',
            refreshToken: 'test-refresh',
          },
        );
        expect(gws).toBeDefined();
        mocks.gwsConnection.mockResolvedValue({
          email: 'a@example.test',
          principal: 'users/google-a',
          googleSubject: 'google-a',
          epoch: 1,
          connectionId: 'account-a',
          access: 'local-test-only',
          verify: async () => {},
        });
        mocks.gwsPublish.mockImplementation(async (data, access, target, connection, state) => {
          expect(connection).toBe('account-a');
          if (!state)
            return { published: false, state: { pending: true }, outcome: '시트 승인 대기' };
          await publishTeamSheet(data, access, target);
          return { published: true, state: {}, outcome: '시트 반영 완료' };
        });
      }
      await saveGithubAccount(
        b,
        { githubId: '42', login: 'team-b' },
        { access: 'fake-test', refresh: null, expiresAt: null },
        true,
      );

      const due = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      mocks.source.mockImplementation(async (provider: string) => ({
        records: [
          {
            key: provider === source ? 'drive:123' : 'github:issue:123',
            revision: '1',
            actorPrincipal: provider === source ? 'self' : '42',
            actor: provider === source ? 'Google 별칭' : 'team-b',
            title: '검색 서비스 · 검색 필터 검증',
            text:
              '검색 서비스의 검색 필터 검증 태스크에 대한 기록이다. 검색 필터 동작 확인 결과를 기록했다. 같은 태스크의 후속 검증 기한은 ' +
              due +
              '이다.',
            url:
              provider === source
                ? 'https://docs.google.com/document/d/123'
                : 'https://github.com/team/search/issues/12',
            date: new Date().toISOString().slice(0, 10) + 'T01:00:00Z',
            service: provider === source ? 'drive' : 'github',
          } satisfies Evidence,
        ],
        next: null,
      }));
      mocks.model.mockImplementation(async (context: { tasks: { id: string }[] }) => ({
        ignored: [],
        tasks: [
          {
            projectId: 'p-one',
            taskId: context.tasks[0]?.id,
            title: '검색 필터 검증',
            summary: '필터 기능의 검증 결과 정리',
            category: '검증',
            confidence: 0.99,
            proofs: [{ ref: 0, quote: '검색 필터 동작 확인' }],
            plan: {
              due,
              weekly: '검색 조건별 결과를 점검하고 후속 검증을 준비함',
              proof: { ref: 0, quote: '후속 검증 기한은 ' + due },
            },
            work: [
              {
                title: '필터 동작 점검',
                summary: '필터 동작을 검사함',
                proof: { ref: 0, quote: '검색 필터 동작 확인' },
              },
            ],
          },
        ],
      }));
      if (process.env.AX_TEST_LIVE_CODEX === '1') {
        stopWorker = await startLocalJudgmentWorker();
        const live =
          await vi.importActual<typeof import('../autoJudgmentModel')>('../autoJudgmentModel');
        mocks.model.mockImplementation(live.requestJudgment);
      }
      // All due team collection jobs finish before their combined result is published.
      for (let i = 0; i < 3; i++) expect(await runNextSync()).toBe(true);
      const finished = await admin`SELECT
          since IS NOT NULL AND ready_at=public.ax_manager_next_collection(since) AS scheduled
        FROM ax_manager_sync_jobs WHERE workspace_id=${workspace} AND kind='collect'`;
      expect(finished.map((row) => row.scheduled)).toEqual([true, true]);
      expect(await runNextSync()).toBe(false);
      if (source === 'gws-work') {
        const [publication] =
          await admin`SELECT sheet_version, sheet_publisher_job FROM ax_manager_workspaces WHERE workspace_id=${workspace}`;
        expect(publication.sheet_version).toBeNull();
        expect(publication.sheet_publisher_job).toBeTruthy();
        expect(mocks.gwsPublish).toHaveBeenCalledTimes(1);
        const secondAccount = await linkGwsAccount(
          b,
          {
            sub: 'google-b',
            googleSubject: 'google-b',
            email: 'b@example.test',
            connectionId: 'account-b',
            epoch: 1,
          },
          {
            clientId: 'test-client',
            resource: 'https://example.test/mcp',
            refreshToken: 'other-refresh',
          },
        );
        await admin`UPDATE ax_manager_sync_jobs SET ready_at=now()+interval '1 hour' WHERE google_id=${secondAccount} AND kind='collect'`;
        // A real model may take longer than the publisher's 30-second polling interval.
        // Exercise specifically the other member's turn while the first proposal is pending.
        await admin`UPDATE ax_manager_sync_jobs SET ready_at=now()-interval '1 day' WHERE google_id=${secondAccount} AND kind='publish'`;
        expect(await runNextSync()).toBe(true);
        expect(mocks.gwsPublish).toHaveBeenCalledTimes(1);
        const [other] =
          await admin`SELECT outcome FROM ax_manager_sync_jobs WHERE google_id=${secondAccount} AND kind='publish'`;
        expect(other.outcome).toContain('다른 팀원');
        expect(await disconnect(a, secondAccount)).toHaveLength(0);
        await disconnect(b, secondAccount);
      }
      let view = await getWorkView(a, workspace);
      expect(view.projects).toHaveLength(1);
      expect(
        view.projects[0].tasks,
        JSON.stringify(view.projects[0].tasks.map((t) => t.title)),
      ).toHaveLength(1);
      expect(mocks.model.mock.calls[1][0].tasks).toHaveLength(1);
      expect(mocks.model.mock.calls.map(([input]) => input.records[0].actor).sort()).toEqual([
        'A',
        'B',
      ]);
      expect(mocks.model.mock.calls[0][0].records[0]).not.toHaveProperty('actorPrincipal');
      const { role, version, ...memberData } = await getWorkView(b, workspace);
      const { role: adminRole, version: adminVersion, ...adminData } = view;
      expect([role, adminRole]).toEqual(['member', 'admin']);
      expect(version).not.toBe(adminVersion);
      expect(adminData.correctionData.persons.length).toBeGreaterThan(0);
      const sharedPersons = adminData.correctionData.persons.map(({aliases, ...person}) => {
        expect(Array.isArray(aliases)).toBe(true);
        return person;
      });
      expect(memberData).toEqual({
        ...adminData, correctionData: {...adminData.correctionData, persons: sharedPersons},
      });
      const task = view.correctionData.tasks[0];
      await correctWork(b, workspace, {
        entity: 'task',
        op: 'update',
        id: task.id,
        version: task.version,
        fields: { title: '검색 필터 최종 검증' },
      });
      expect(await runNextSync()).toBe(true);
      expect(sheet.rows('태스크').slice(3)).toHaveLength(1);
      expect(sheet.rows('태스크')[3].values[1].userEnteredValue?.stringValue).toBe(
        '검색 필터 최종 검증',
      );
      await admin`UPDATE ax_manager_sync_jobs SET ready_at=now() WHERE kind='collect'`;
      expect(await runNextSync()).toBe(true);
      expect(await runNextSync()).toBe(true);
      view = await getWorkView(a, workspace);
      expect(view.projects[0].tasks[0].title).toBe('검색 필터 최종 검증');
      expect(mocks.model).toHaveBeenCalledTimes(2);
      if (process.env.AX_AUTO_TEST_VIEW)
        await writeFile(
          process.env.AX_AUTO_TEST_VIEW,
          JSON.stringify({
            ...view,
            correctionReady: false,
            role: 'viewer',
            demoNotice: '로컬 검증용 예시 · Google 및 GitHub 자료와 AI 응답은 모의 데이터입니다.',
          }),
          'utf8',
        );
      const [google] =
        await admin`SELECT id FROM ax_manager_google_accounts WHERE user_id=${a} AND provider=${source}`;
      if (source === 'gws-work') {
        const [job] =
          await admin`SELECT id FROM ax_manager_sync_jobs WHERE google_id=${google.id} AND kind='publish'`;
        // The sheet API can take minutes. An overlapping UI correction must
        // commit immediately and schedule a new projection of the edited data.
        await admin`UPDATE ax_manager_workspaces SET sheet_version=NULL WHERE workspace_id=${workspace}`;
        await admin`UPDATE ax_manager_sync_jobs SET ready_at=now() WHERE id=${job.id}`;
        mocks.gwsPublish.mockImplementationOnce(async () => {
          const latest = view.correctionData.tasks[0];
          await correctWork(b, workspace, {
            entity: 'task',
            op: 'update',
            id: latest.id,
            version: latest.version,
            fields: { title: '시트 게시 중 팀원이 수정한 제목' },
          });
          return { published: true, state: {}, outcome: '시트 반영 완료' };
        });
        expect(await runNextSync()).toBe(true);
        expect((await getWorkView(b, workspace)).projects[0].tasks[0].title).toBe(
          '시트 게시 중 팀원이 수정한 제목',
        );
        expect(await runNextSync()).toBe(true);
        await admin`UPDATE ax_manager_workspaces SET sheet_publisher_job=${job.id} WHERE workspace_id=${workspace}`;
        await admin`DELETE FROM workspace_members WHERE user_id=${a} AND workspace_id=${workspace}`;
        await admin`UPDATE ax_manager_sync_jobs SET ready_at=now() WHERE id=${job.id}`;
        expect(await runNextSync()).toBe(true);
        const [team] =
          await admin`SELECT sheet_publisher_job FROM ax_manager_workspaces WHERE workspace_id=${workspace}`;
        expect(team.sheet_publisher_job).toBeNull();
        expect((await getWorkView(b, workspace)).projects).toHaveLength(1);
      }
      await disconnect(a, google.id);
      expect(await admin`SELECT id FROM ax_manager_sync_jobs WHERE user_id=${a}`).toHaveLength(0);
    } finally {
      await admin`DELETE FROM workspace_members WHERE workspace_id=${workspace}`;
      await admin`DELETE FROM workspaces WHERE id=${workspace}`;
      await admin`DELETE FROM users WHERE id IN (${a},${b})`;
      stopWorker?.();
      await admin.end();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  },
  process.env.AX_TEST_LIVE_CODEX === '1' ? 420000 : 30000,
);
it.skipIf(!process.env.AX_AUTO_TEST_DB)(
  'enrolls verified first accounts only in the designated existing team with restricted runtime privileges',
  async () => {
    const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
    const a = randomUUID(),
      b = randomUUID(),
      team = randomUUID(),
      example = randomUUID();
    vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
    vi.stubEnv('AX_MANAGER_GWS_MCP_URL', 'https://example.test/mcp');
    const join = (user: string) =>
      linkGwsAccount(
        user,
        {
          sub: user,
          googleSubject: user,
          connectionId: user,
          email: user + '@example.test',
          epoch: 1,
        },
        { clientId: 'client', resource: 'https://example.test/mcp', refreshToken: 'grant' },
        true,
      );
    try {
      await admin`INSERT INTO users(id) VALUES(${a}),(${b})`;
      const [permissions] = await admin`SELECT
        has_table_privilege('app_rls','workspaces','INSERT') AS create_workspace,
        has_table_privilege('app_rls','workspace_members','INSERT') AS add_member`;
      expect(permissions).toMatchObject({ create_workspace: false, add_member: false });
      await expect(join(b)).rejects.toThrow('지정되지 않았습니다');
      await admin`INSERT INTO workspaces(id,name,owner_id) VALUES(${team},'AX',${a}),(${example},'Example',${a})`;
      await admin`INSERT INTO ax_manager_workspaces(workspace_id,dataset,is_example)
        VALUES(${team},'{"projects":[]}',false),(${example},'{}',true)`;
      await admin`INSERT INTO workspace_members VALUES(${team},${a},'admin')`;
      await expect(join(b)).rejects.toThrow('지정되지 않았습니다');
      await admin.unsafe(
        `ALTER FUNCTION public.ax_manager_join_verified_member() SET ax_manager.join_workspace = '${example}'`,
      );
      await expect(join(b)).rejects.toThrow('지정되지 않았습니다');
      expect(await admin`SELECT user_id FROM workspace_members WHERE user_id=${b}`).toHaveLength(0);
      expect(
        await admin`SELECT id FROM ax_manager_google_accounts WHERE user_id=${b}`,
      ).toHaveLength(0);
      await admin.unsafe(
        `ALTER FUNCTION public.ax_manager_join_verified_member() SET ax_manager.join_workspace = '${team}'`,
      );
      const google = () =>
        linkAccount(b, 'google-b', 'b@example.test', 'test-refresh', 'verified-join');
      await Promise.all([join(a), google()]);
      await Promise.all([google(), google()]);
      const members = await admin`SELECT workspace_id, user_id, role FROM workspace_members
        WHERE user_id IN (${a},${b}) ORDER BY role`;
      expect([...members]).toEqual([
        { workspace_id: team, user_id: a, role: 'admin' },
        { workspace_id: team, user_id: b, role: 'member' },
      ]);
      expect(
        (await admin`SELECT dataset FROM ax_manager_workspaces WHERE workspace_id=${team}`)[0]
          .dataset,
      ).toEqual({ projects: [] });
      expect(
        await admin`SELECT id FROM ax_manager_sync_jobs WHERE user_id IN (${a},${b})`,
      ).toHaveLength(4);
    } finally {
      await admin.unsafe(
        "ALTER FUNCTION public.ax_manager_join_verified_member() SET ax_manager.join_workspace = '45cf4af0-b211-4ed7-b0c5-9916385674f3'",
      );
      await admin`DELETE FROM workspace_members WHERE user_id IN (${a},${b})`;
      await admin`DELETE FROM workspaces WHERE owner_id IN (${a},${b})`;
      await admin`DELETE FROM users WHERE id IN (${a},${b})`;
      await admin.end();
      vi.unstubAllEnvs();
    }
  },
);
it.skipIf(!process.env.AX_AUTO_TEST_DB)(
  'uses the next Seoul slot, including exact boundaries and year rollover',
  async () => {
    const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
    try {
      const rows = await admin`SELECT started, public.ax_manager_next_collection(started) AS next
      FROM (VALUES ('2026-12-31 11:29:59+09'::timestamptz), ('2026-12-31 11:30+09'),
        ('2026-12-31 15:00+09'), ('2026-12-31 20:00+09')) samples(started) ORDER BY started`;
      expect(rows.map((row) => row.next.toISOString())).toEqual([
        '2026-12-31T02:30:00.000Z',
        '2026-12-31T06:00:00.000Z',
        '2026-12-31T11:00:00.000Z',
        '2027-01-01T02:30:00.000Z',
      ]);
    } finally {
      await admin.end();
    }
  },
);

it.skipIf(!process.env.AX_AUTO_TEST_DB)(
  'resumes a failed incremental page and starts a fresh cycle on reconnection',
  async () => {
    vi.clearAllMocks();
    const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
    const user = randomUUID(),
      workspace = randomUUID();
    vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
    const connect = () =>
      saveGithubAccount(
        user,
        { githubId: '17', login: 'one' },
        { access: 'test', refresh: null, expiresAt: null },
        true,
      );
    const job = async () =>
      (
        await admin`SELECT cursor, since, cycle_start, ready_at <= now() AS due,
    ready_at = public.ax_manager_next_collection(since) AS scheduled FROM ax_manager_sync_jobs
    WHERE user_id=${user} AND kind='collect'`
      )[0];
    try {
      await admin`INSERT INTO users(id,name) VALUES(${user},'One')`;
      await admin`INSERT INTO workspaces(id,name,owner_id) VALUES(${workspace},'Team',${user})`;
      await admin`INSERT INTO workspace_members VALUES(${workspace},${user},'admin')`;
      await admin`INSERT INTO ax_manager_workspaces(workspace_id,dataset) VALUES(${workspace},'{}')`;
      mocks.source
        .mockResolvedValueOnce({ records: [], next: 'page-2' })
        .mockRejectedValueOnce(new Error('temporarily offline'))
        .mockResolvedValueOnce({ records: [], next: null })
        .mockResolvedValueOnce({ records: [], next: 'page-3' });
      await connect();
      expect((await job()).due).toBe(true);
      expect(await runNextSync()).toBe(true);
      const firstPage = await job();
      expect(firstPage).toMatchObject({ cursor: 'page-2', due: true, since: null });
      expect(await runNextSync()).toBe(true);
      expect(await job()).toMatchObject({
        cursor: 'page-2',
        cycle_start: firstPage.cycle_start,
        due: false,
        since: null,
      });
      await admin`UPDATE ax_manager_sync_jobs SET ready_at=now() WHERE user_id=${user}`;
      expect(await runNextSync()).toBe(true);
      expect(await job()).toMatchObject({
        since: firstPage.cycle_start,
        cursor: null,
        due: false,
        scheduled: true,
      });
      expect(await runNextSync()).toBe(false);
      await connect();
      expect(await runNextSync()).toBe(true);
      expect(mocks.source.mock.calls[3][3]).toEqual(firstPage.cycle_start.toISOString());
      await connect();
      expect(await job()).toMatchObject({
        cursor: null,
        cycle_start: null,
        since: firstPage.cycle_start,
        due: true,
      });
    } finally {
      await admin`DELETE FROM workspace_members WHERE workspace_id=${workspace}`;
      await admin`DELETE FROM workspaces WHERE id=${workspace}`;
      await admin`DELETE FROM users WHERE id=${user}`;
      await admin.end();
      vi.unstubAllEnvs();
    }
  },
);

it.skipIf(!process.env.AX_AUTO_TEST_DB)(
  'transitions idle five-minute jobs without postponing first connections or interrupting a page',
  async () => {
    const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
    const user = randomUUID(),
      workspace = randomUUID();
    const migration = 'src/lib/db/migrations/0147_ax_manager_collection_schedule';
    const down = await readFile(migration + '.down.sql', 'utf8');
    const up = await readFile(migration + '.sql', 'utf8');
    try {
      await admin.begin(async (tx) => {
        await tx.unsafe(down);
        await tx`INSERT INTO users(id) VALUES(${user})`;
        await tx`INSERT INTO workspaces(id,name,owner_id) VALUES(${workspace},'Legacy',${user})`;
        await tx`INSERT INTO ax_manager_workspaces(workspace_id,dataset) VALUES(${workspace},'{}')`;
        await tx`INSERT INTO ax_manager_github_accounts(user_id,github_id,login,token_enc)
        SELECT ${user}, login, login, 'test' FROM unnest(ARRAY['idle','reconnected','running']) login`;
        await tx`INSERT INTO ax_manager_sync_jobs(workspace_id,user_id,github_id,kind,last_success,ready_at,outcome,cursor,cycle_start,lease)
        SELECT ${workspace},${user},id,'collect','2026-12-31 10:00+09','2026-12-31 10:05+09',
          CASE login WHEN 'idle' THEN '조회 완료' WHEN 'running' THEN '수집 중' END,
          CASE WHEN login='running' THEN 'page-2' END, CASE WHEN login='running' THEN now() END,
          CASE WHEN login='running' THEN gen_random_uuid() END
        FROM ax_manager_github_accounts WHERE user_id=${user}`;
        await tx.unsafe(up);
        const rows = await tx`SELECT login,ready_at,cursor,lease IS NOT NULL AS leased
        FROM ax_manager_sync_jobs j JOIN ax_manager_github_accounts a ON j.github_id=a.id
        WHERE j.user_id=${user} ORDER BY login`;
        expect(rows.map((r) => [r.login, r.ready_at.toISOString(), r.cursor, r.leased])).toEqual([
          ['idle', '2026-12-31T04:00:00.000Z', null, false],
          ['reconnected', '2026-12-31T01:05:00.000Z', null, false],
          ['running', '2026-12-31T01:05:00.000Z', 'page-2', true],
        ]);
        await tx`DELETE FROM workspaces WHERE id=${workspace}`;
        await tx`DELETE FROM users WHERE id=${user}`;
      });
    } finally {
      await admin.end();
    }
  },
);

it.skipIf(!process.env.AX_AUTO_TEST_DB)(
  'stores spaces per owner and clears old leases and grant choices',
  async () => {
    const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
    const owner = randomUUID(),
      other = randomUUID(),
      workspace = randomUUID();
    vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          spaces: [
            { name: 'spaces/team', spaceType: 'SPACE', displayName: 'Team' },
            { name: 'spaces/private', spaceType: 'DIRECT_MESSAGE' },
          ],
        }),
      ),
    );
    const connect = () => linkAccount(owner, 'sub', 'team@example.test', 'local-test-only', true);
    try {
      await admin`INSERT INTO users(id,name) VALUES(${owner},'Owner'),(${other},'Other')`;
      await admin`INSERT INTO workspaces(id,name,owner_id) VALUES(${workspace},'Team',${owner})`;
      await admin`INSERT INTO workspace_members VALUES(${workspace},${owner},'admin')`;
      await admin`INSERT INTO ax_manager_workspaces(workspace_id,dataset) VALUES(${workspace},'{}')`;
      const [{ id }] = await connect();
      const before = await listChatSpaces(owner, id);
      expect(before.selected).toEqual([]);
      expect(before.spaces).toEqual([{ name: 'spaces/team', displayName: 'Team' }]);
      await expect(listChatSpaces(other, id)).rejects.toMatchObject({ status: 404 });
      await expect(
        saveChatSpaces(other, id, { selected: ['spaces/team'], revision: before.revision }),
      ).rejects.toMatchObject({ status: 404 });
      await admin`UPDATE ax_manager_sync_jobs SET cursor='queued', lease=gen_random_uuid(), lease_until=now()+interval '10 minutes', known_collections=ARRAY['drive:doc','chat:space:private'] WHERE google_id=${id} AND kind='collect'`;
      const saved = await saveChatSpaces(owner, id, {
        selected: ['spaces/team'],
        revision: before.revision,
      });
      const [job] =
        await admin`SELECT cursor,lease,known_collections FROM ax_manager_sync_jobs WHERE google_id=${id} AND kind='collect'`;
      expect(job).toMatchObject({ cursor: null, lease: null, known_collections: ['drive:doc'] });
      expect(saved.selected).toEqual(['spaces/team']);
      await connect();
      expect((await listChatSpaces(owner, id)).selected).toEqual([]);
      await expect(
        saveChatSpaces(owner, id, { selected: ['spaces/team'], revision: saved.revision }),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await admin`DELETE FROM ax_manager_workspaces WHERE workspace_id=${workspace}`;
      await admin`DELETE FROM workspace_members WHERE workspace_id=${workspace}`;
      await admin`DELETE FROM workspaces WHERE id=${workspace}`;
      await admin`DELETE FROM users WHERE id=${owner} OR id=${other}`;
      await admin.end();
      vi.unstubAllGlobals();
    }
  },
);

it.skipIf(!process.env.AX_AUTO_TEST_DB)(
  'projects the connected OS roster before collection and revokes the last connection',
  async () => {
    const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
    const a = randomUUID(),
      b = randomUUID(),
      workspace = randomUUID();
    const actor = 'person-os-' + a;
    const dataset = {
      projects: [{ project_id: 'p', name: '팀 프로젝트', display_owner: '외부 책임자' }],
      tasks: [
        { task_id: 't', project_id: 'p', title: '외부 담당', assignee_id: 'legacy' },
        { task_id: 'u', project_id: 'p', title: '검증된 담당', assignee_id: actor },
      ],
      persons: [{ person_id: 'legacy', display_name: '동명 팀원' }],
      workspacePersons: [{ user_id: a, person_id: 'legacy' }],
      runs: [],
      reviews: [],
      sources: [],
      sourceEvents: [],
      links: [],
      worklogs: [],
      history: [],
    };
    const tokens = { access: 'test', refresh: null, expiresAt: null };
    vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
    try {
      await admin`INSERT INTO users(id,name,display_name) VALUES(${a},'A','동명 팀원'),(${b},'B','동명 팀원')`;
      await admin`INSERT INTO workspaces(id,name,owner_id) VALUES(${workspace},'Team',${a})`;
      await admin`INSERT INTO workspace_members VALUES(${workspace},${a},'admin'),(${workspace},${b},'member')`;
      await admin`INSERT INTO ax_manager_workspaces(workspace_id,dataset) VALUES(${workspace},${admin.json(dataset)})`;
      await linkAccount(a, 'private', 'private@example.test', 'test');
      expect(await listWorkspaces(a)).toMatchObject([{ id: workspace, hasTeamAccount: false }]);
      await expect(getWorkView(a, workspace)).rejects.toMatchObject({ status: 404 });
      await expect(correctWork(a, workspace, {})).rejects.toMatchObject({ status: 404 });
      const [google] = await linkAccount(a, 'first', 'alias@example.test', 'test', true);
      const [github] = await saveGithubAccount(a, { githubId: '1', login: 'alias' }, tokens, true);
      const view = await getWorkView(a, workspace);
      // A cache hit must succeed even when the application cannot SELECT the ledger column.
      await admin`REVOKE SELECT ON ax_manager_workspaces FROM app_rls`;
      try {
        await admin`GRANT SELECT (workspace_id,is_example,updated_at) ON ax_manager_workspaces TO app_rls`;
        await expect(getWorkView(a, workspace, view.version)).resolves.toEqual({
          version: view.version, unchanged: true,
        });
        await expect(getWorkView(b, workspace, view.version)).rejects.toMatchObject({status: 404});
      } finally {
        await admin`REVOKE SELECT (workspace_id,is_example,updated_at) ON ax_manager_workspaces FROM app_rls`;
        await admin`GRANT SELECT ON ax_manager_workspaces TO app_rls`;
      }
      const privateFields = {
        history: [{change_id: 'audit-marker'}], autoEvidence: [{key: 'receipt-marker'}],
        autoProjectSignals: [{name: 'private-candidate'}],
      };
      await admin`UPDATE ax_manager_workspaces SET dataset=dataset || ${admin.json(privateFields)}::jsonb,
        updated_at=clock_timestamp() WHERE workspace_id=${workspace}`;
      const refreshed = await getWorkView(a, workspace, view.version);
      expect(refreshed.version).not.toBe(view.version);
      expect(refreshed).toEqual({...view, version: refreshed.version});
      for (const write of [false, true]) {
        const raw = await withUserScope(a, tx => workspaceData(tx, a, workspace, write));
        expect(raw.dataset).toMatchObject(privateFields);
      }
      expect(view.connectedPersonIds).toEqual([actor]);
      expect(view.correctionData).toMatchObject({
        persons: expect.arrayContaining([
          expect.objectContaining({ id: 'legacy', name: '동명 팀원' }),
          expect.objectContaining({ id: actor, name: '동명 팀원' }),
        ]),
      });
      expect(view.projects[0]).toMatchObject({
        owner: '',
        tasks: [{ ownerId: 'legacy' }, { owner: '동명 팀원', ownerId: actor }],
      });
      await expect(
        correctWork(a, workspace, {
          entity: 'task',
          op: 'update',
          id: 't',
          version: 1,
          fields: { owner: 'nonexistent-person' },
        }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(getWorkView(b, workspace)).rejects.toMatchObject({ status: 404 });
      await saveGithubAccount(b, { githubId: '2', login: 'other' }, tokens, true);
      const joined = await getWorkView(a, workspace);
      expect(joined.version).not.toBe(view.version);
      expect(joined.correctionData).toMatchObject({
        persons: expect.arrayContaining([
          expect.objectContaining({ id: actor, name: '동명 팀원' }),
          expect.objectContaining({ id: 'person-os-' + b, name: '동명 팀원' }),
        ]),
      });
      await admin`UPDATE users SET display_name='새 이름' WHERE id=${a}`;
      const renamed = await getWorkView(b, workspace);
      expect(renamed.version).not.toBe(joined.version);
      const sheet = await withUserScope(b, async (tx) =>
        projectSheet((await workspaceData(tx, b, workspace, false)).dataset),
      );
      expect(sheet['프로젝트 현황'][0].cells[2]).toBe('');
      expect(sheet['태스크'].map((r) => r.cells[2])).toEqual(['동명 팀원', '새 이름']);
      const beforeDisconnect = await getWorkView(a, workspace);
      await disconnect(a, google.id);
      expect((await getWorkView(a, workspace)).version).toBe(beforeDisconnect.version);
      await removeGithubAccount(a, github.id as string);
      await expect(getWorkView(a, workspace, renamed.version)).rejects.toMatchObject({
        status: 404,
      });
      const left = await getWorkView(b, workspace);
      expect(left.connectedPersonIds).toEqual(['person-os-' + b]);
      expect(left.projects[0].tasks[0]).toMatchObject({ ownerId: 'legacy' });
      expect(left.projects[0].tasks[1]).toMatchObject({ owner: '' });
    } finally {
      await admin`DELETE FROM workspace_members WHERE workspace_id=${workspace}`;
      await admin`DELETE FROM workspaces WHERE id=${workspace}`;
      await admin`DELETE FROM users WHERE id IN (${a},${b})`;
      await admin.end();
      vi.unstubAllEnvs();
    }
  },
);

it.skipIf(!process.env.AX_AUTO_TEST_DB)(
  'keeps existing example-workspace jobs away from the real ledger',
  async () => {
    const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
    const user = randomUUID();
    const workspace = randomUUID();
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    vi.stubEnv('AX_MANAGER_OUTPUT_SHEET_ID', sheetId);
    vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
    try {
      await admin`INSERT INTO users(id) VALUES(${user})`;
      await admin`INSERT INTO workspaces(id,name,owner_id) VALUES(${workspace},'Example',${user})`;
      await admin`INSERT INTO workspace_members VALUES(${workspace},${user},'admin')`;
      await admin`INSERT INTO ax_manager_workspaces(workspace_id,dataset,is_example) VALUES(${workspace},'{}',true)`;
      const [account] = await linkAccount(user, 'test', 'example@example.test', 'grant');
      await admin`INSERT INTO ax_manager_sync_jobs(workspace_id,user_id,google_id,kind)
      VALUES(${workspace},${user},${account.id},'publish')`;
      expect(await runNextSync()).toBe(true);
      const [job] = await admin`SELECT outcome FROM ax_manager_sync_jobs WHERE user_id=${user}`;
      expect(job.outcome).toContain('예시 작업공간');
      expect(network).not.toHaveBeenCalled();
    } finally {
      await admin`DELETE FROM workspace_members WHERE workspace_id=${workspace}`;
      await admin`DELETE FROM workspaces WHERE id=${workspace}`;
      await admin`DELETE FROM users WHERE id=${user}`;
      await admin.end();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  },
);

afterAll(async () => {
  if (process.env.AX_AUTO_TEST_DB) await client.end();
});

it.skipIf(!process.env.AX_AUTO_TEST_DB)(
  'consolidates the changed projects when the round closes and survives a model outage',
  async () => {
    vi.clearAllMocks();
    const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
    const user = randomUUID(),
      workspace = randomUUID();
    vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
    const assigned = new Date(Date.now() - 10 * 86400000).toISOString();
    const dataset = {
      projects: [
        {
          project_id: 'p-one',
          name: '검색 서비스',
          kind: 'core',
          state: 'active',
          lifecycle: 'ongoing',
        },
        {
          project_id: 'p-two',
          name: '다른 일',
          kind: 'core',
          state: 'active',
          lifecycle: 'ongoing',
        },
      ],
      tasks: [
        {
          task_id: 't-plan',
          project_id: 'p-two',
          title: '예정 업무',
          status: 'planned',
          assigned_at: assigned,
        },
      ],
      persons: [],
      worklogs: [],
      sources: [],
      sourceEvents: [],
      links: [],
      reviews: [],
      history: [],
      suppressions: [],
      runs: [],
    };
    try {
      await admin`INSERT INTO users(id,name) VALUES(${user},'One')`;
      await admin`INSERT INTO workspaces(id,name,owner_id) VALUES(${workspace},'Team',${user})`;
      await admin`INSERT INTO workspace_members VALUES(${workspace},${user},'admin')`;
      await admin`INSERT INTO ax_manager_workspaces(workspace_id,dataset) VALUES(${workspace},${admin.json(dataset)})`;
      mocks.source.mockResolvedValue({
        records: [
          {
            key: 'github:issue:77',
            revision: '1',
            actorPrincipal: '17',
            actor: 'one',
            title: '검색 서비스 · 검색 필터 검증',
            text: '검색 서비스의 검색 필터 동작 확인 결과를 기록했다.',
            url: 'https://github.com/team/search/issues/77',
            date: new Date().toISOString().slice(0, 10) + 'T01:00:00Z',
            service: 'github',
          } satisfies Evidence,
        ],
        next: null,
      });
      mocks.model.mockResolvedValue({
        ignored: [],
        tasks: [
          {
            projectId: 'p-one',
            title: '검색 필터 검증',
            summary: '필터 기능의 검증 결과 정리',
            category: '검증',
            confidence: 0.99,
            proofs: [{ ref: 0, quote: '검색 필터 동작 확인' }],
            work: [
              {
                title: '필터 동작 점검',
                summary: '필터 동작을 검사함',
                proof: { ref: 0, quote: '검색 필터 동작 확인' },
              },
            ],
          },
        ],
      });
      // An old worker or an offline model: proposals are skipped, code-only steps still run.
      mocks.consolidateModel.mockRejectedValue(
        Object.assign(new Error('offline'), { status: 503 }),
      );
      await saveGithubAccount(
        user,
        { githubId: '17', login: 'one' },
        { access: 'test', refresh: null, expiresAt: null },
        true,
      );
      expect(await runNextSync()).toBe(true);
      expect(mocks.consolidateModel).toHaveBeenCalledTimes(1);
      const [kind, input] = mocks.consolidateModel.mock.calls[0];
      expect(kind).toBe('consolidate');
      expect(input.projects.map((p: { id: string }) => p.id)).toEqual(['p-one']);
      const [job] = await admin`SELECT outcome, since IS NOT NULL AS done FROM ax_manager_sync_jobs
        WHERE user_id=${user} AND kind='collect'`;
      expect(job).toMatchObject({ outcome: '조회 완료', done: true });
      const [row] =
        await admin`SELECT dataset FROM ax_manager_workspaces WHERE workspace_id=${workspace}`;
      const saved = row.dataset as {
        reviews: Record<string, unknown>[];
        runs: Record<string, unknown>[];
      };
      expect(saved.reviews.filter((r) => r.question_kind === 'progress')).toMatchObject([
        { subject_id: 't-plan', status: 'open', choices: ['진행 중', '취소', '계속 예정'] },
      ]);
      expect(saved.runs.at(-1)).toMatchObject({
        trigger: 'consolidate',
        consolidation: 'unavailable',
      });
    } finally {
      await admin`DELETE FROM workspace_members WHERE workspace_id=${workspace}`;
      await admin`DELETE FROM workspaces WHERE id=${workspace}`;
      await admin`DELETE FROM users WHERE id=${user}`;
      await admin.end();
      vi.unstubAllEnvs();
    }
  },
);

it.skipIf(!process.env.AX_AUTO_TEST_DB)(
  'reports backfill completion across members only to team members',
  async () => {
    const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
    const a = randomUUID(),
      b = randomUUID(),
      outsider = randomUUID(),
      workspace = randomUUID();
    vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
    const done = (user: string) =>
      withUserScope(user, async (tx) => {
        const [row] = await tx.execute<{ done: boolean }>(
          sql`SELECT public.ax_manager_backfill_done(${workspace}::uuid) AS done`,
        );
        return row.done;
      });
    try {
      await admin`INSERT INTO users(id,name) VALUES(${a},'A'),(${b},'B'),(${outsider},'C')`;
      await admin`INSERT INTO workspaces(id,name,owner_id) VALUES(${workspace},'Team',${a})`;
      await admin`INSERT INTO workspace_members VALUES(${workspace},${a},'admin'),(${workspace},${b},'member')`;
      await admin`INSERT INTO ax_manager_workspaces(workspace_id,dataset) VALUES(${workspace},'{}')`;
      for (const [user, id] of [
        [a, '101'],
        [b, '102'],
      ])
        await saveGithubAccount(
          user,
          { githubId: id, login: 'login-' + id },
          { access: 'test', refresh: null, expiresAt: null },
          true,
        );
      await admin`UPDATE ax_manager_sync_jobs SET since=now() WHERE user_id=${a} AND kind='collect'`;
      // Another member's unfinished first backfill is visible only as this boolean.
      expect(await done(a)).toBe(false);
      await admin`UPDATE ax_manager_sync_jobs SET since=now() WHERE user_id=${b} AND kind='collect'`;
      expect(await done(a)).toBe(true);
      expect(await done(b)).toBe(true);
      expect(await done(outsider)).toBe(false);
    } finally {
      await admin`DELETE FROM workspace_members WHERE workspace_id=${workspace}`;
      await admin`DELETE FROM workspaces WHERE id=${workspace}`;
      await admin`DELETE FROM users WHERE id IN (${a},${b},${outsider})`;
      await admin.end();
      vi.unstubAllEnvs();
    }
  },
);

it.skipIf(!process.env.AX_AUTO_TEST_DB)(
  'unconnected member gets 403 when answering a review',
  async () => {
    const admin = postgres(process.env.AX_AUTO_TEST_DB!, { max: 1 });
    const a = randomUUID(),
      b = randomUUID(),
      outsider = randomUUID(),
      workspace = randomUUID();
    vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
    const dataset = {
      projects: [{ project_id: 'p', name: '팀 프로젝트', kind: 'core', lifecycle: 'oneoff', state: 'closing' }],
      tasks: [],
      persons: [],
      worklogs: [],
      sources: [],
      sourceEvents: [],
      links: [],
      runs: [],
      history: [],
      suppressions: [],
      reviews: [
        {
          review_id: 'RV-close',
          kind: 'classification',
          question_kind: 'close-project',
          choices: ['완료', '계속 진행', '보류'],
          source_group: 'consolidate:p',
          subject_type: 'project',
          subject_id: 'p',
          proposed_title: '프로젝트 종료 확인: 팀 프로젝트',
          proposal: '남은 태스크가 모두 완료되었습니다.',
          team_safe: true,
          status: 'open',
          version: 1,
          basis_links: [],
          evidence: [],
        },
      ],
    };
    const answer = { entity: 'review', id: 'RV-close', version: 1, choice: '보류' };
    try {
      await admin`INSERT INTO users(id,name) VALUES(${a},'A'),(${b},'B'),(${outsider},'C')`;
      await admin`INSERT INTO workspaces(id,name,owner_id) VALUES(${workspace},'Team',${a})`;
      await admin`INSERT INTO workspace_members VALUES(${workspace},${a},'admin'),(${workspace},${b},'member')`;
      await admin`INSERT INTO ax_manager_workspaces(workspace_id,dataset) VALUES(${workspace},${admin.json(dataset)})`;
      await saveGithubAccount(
        a,
        { githubId: '301', login: 'login-301' },
        { access: 'test', refresh: null, expiresAt: null },
        true,
      );
      await expect(correctWork(b, workspace, answer)).rejects.toMatchObject({ status: 403 });
      await expect(correctWork(outsider, workspace, answer)).rejects.toMatchObject({ status: 404 });
      await expect(correctWork(a, workspace, answer)).resolves.toMatchObject({ ok: true, version: 2 });
      const [row] = await admin`SELECT dataset FROM ax_manager_workspaces WHERE workspace_id=${workspace}`;
      expect(row.dataset.projects[0]).toMatchObject({ state: 'paused' });
      expect(row.dataset.reviews[0]).toMatchObject({ status: 'decided', decided_by: a });
    } finally {
      await admin`DELETE FROM workspace_members WHERE workspace_id=${workspace}`;
      await admin`DELETE FROM workspaces WHERE id=${workspace}`;
      await admin`DELETE FROM users WHERE id IN (${a},${b},${outsider})`;
      await admin.end();
      vi.unstubAllEnvs();
    }
  },
);
