// @vitest-environment node
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listChatSpaces, saveChatSpaces } from '../chatSpaces';
import { collectSourcePage } from '../autoSources';
import { collectGwsSourcePage } from '../gwsSources';

const m = vi.hoisted(() => ({ execute: vi.fn(), verify: vi.fn(), read: vi.fn() }));
vi.mock('@/lib/db/withUserScope', () => ({
  withUserScope: (_user: string, run: Function) => run({ execute: m.execute }),
}));
vi.mock('../googleWorkImport', () => ({
  googleConnection: async () => ({ access: 'google-access', verify: m.verify }),
}));
vi.mock('../gwsWorkAuth', () => ({
  gwsWorkConnection: async () => ({
    access: 'gws-access',
    verify: m.verify,
    googleSubject: 'sub',
    connectionId: 'conn',
    epoch: 1,
  }),
}));
vi.mock('../gwsTransport', async (original) => ({
  ...(await original<typeof import('../gwsTransport')>()),
  callGwsTool: m.read,
}));
const eligible = { name: 'spaces/one', displayName: 'AX 업무', spaceType: 'SPACE' };
const privateRoom = { name: 'spaces/dm', displayName: 'private', spaceType: 'DIRECT_MESSAGE' };
const dialect = new PgDialect();
let provider: 'google' | 'gws-work';
let grant: string;
let selected: string[];
beforeEach(() => {
  vi.clearAllMocks();
  provider = 'google';
  grant = 'grant-1';
  selected = [];
  m.execute.mockImplementation(async (query) => {
    const { sql, params } = dialect.sqlToQuery(query);
    if (sql.includes('SELECT provider,')) {
      return params.includes('owner') && params.includes('account')
        ? [{ provider, grant, selected }]
        : [];
    }
    if (sql.includes('UPDATE ax_manager_google_accounts')) selected = JSON.parse(String(params[0]));
    return [];
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('account Chat space consent', () => {
  it('paginates metadata only, validates the selection again on save and invalidates the collection lease', async () => {
    const get = vi.fn(async (url: URL) =>
      Response.json(
        url.searchParams.has('pageToken')
          ? { spaces: [eligible] }
          : {
              spaces: [privateRoom, { ...privateRoom, spaceType: 'GROUP_CHAT' }],
              nextPageToken: 'two',
            },
      ),
    );
    vi.stubGlobal('fetch', get);
    await expect(listChatSpaces('other', 'account')).rejects.toMatchObject({ status: 404 });
    expect(get).not.toHaveBeenCalled();
    const initial = await listChatSpaces('owner', 'account');
    expect(initial.spaces).toEqual([{ name: eligible.name, displayName: eligible.displayName }]);
    expect(initial.selected).toEqual([]);
    for (const name of [privateRoom.name, 'spaces/unavailable']) {
      await expect(
        saveChatSpaces('owner', 'account', { selected: [name], revision: initial.revision }),
      ).rejects.toMatchObject({ status: 400 });
    }
    const saved = await saveChatSpaces('owner', 'account', {
      selected: [eligible.name],
      revision: initial.revision,
    });
    expect(saved.selected).toEqual([eligible.name]);
    expect(saved.revision).not.toBe(initial.revision);
    const queries = m.execute.mock.calls.map(([q]) => dialect.sqlToQuery(q));
    expect(queries.find((q) => q.sql.includes('UPDATE ax_manager_sync_jobs'))).toMatchObject({
      sql: expect.stringMatching(/lease=NULL[\s\S]*WHERE user_id=.*google_id=.*kind='collect'/),
      params: ['[]', 'owner', 'account'],
    });
    expect(get.mock.calls.every(([url]) => url.pathname === '/v1/spaces')).toBe(true);
    await expect(
      saveChatSpaces('owner', 'account', { selected: [], revision: initial.revision }),
    ).rejects.toMatchObject({ status: 409 });
    grant = 'reconnected';
    await expect(
      saveChatSpaces('owner', 'account', { selected: [], revision: saved.revision }),
    ).rejects.toMatchObject({ status: 409 });
    get.mockRejectedValue(new Error('unavailable'));
    const offline = await listChatSpaces('owner', 'account');
    expect(offline.error).toBeTruthy();
    expect(
      (await saveChatSpaces('owner', 'account', { selected: [], revision: offline.revision }))
        .selected,
    ).toEqual([]);
  });
  it('rejects a gws-work space catalog from a different account binding or epoch', async () => {
    provider = 'gws-work';
    const reply = (epoch: number) => ({
      ok: true,
      data: {
        items: [eligible, privateRoom],
        nextCursor: null,
        coverage: { state: 'completeForQuery' },
        meta: {
          state: 'fresh',
          issues: [],
          binding: { googleSubject: 'sub', connectionId: 'conn', epoch },
        },
      },
    });
    m.read.mockResolvedValueOnce(reply(1)).mockResolvedValueOnce(reply(2));
    const catalog = await listChatSpaces('owner', 'account');
    expect(catalog.spaces).toEqual([{ name: eligible.name, displayName: eligible.displayName }]);
    await expect(
      saveChatSpaces('owner', 'account', { selected: [eligible.name], revision: catalog.revision }),
    ).rejects.toMatchObject({ status: 409 });
    expect(selected).toEqual([]);
  });
  it.each(['google', 'gws-work'])(
    'drops stale, deselected and private %s message tasks before any provider call',
    async (kind) => {
      const google = kind === 'google';
      const get = vi.fn();
      vi.stubGlobal('fetch', get);
      const space = (id: string) => (google ? id : 'spaces/' + id);
      for (const allowed of [undefined, new Set(['spaces/one'])]) {
        const tasks = [
          { kind: 'messages', space: space('other'), spaceType: 'SPACE' },
          { kind: 'messages', space: space('one'), spaceType: 'DIRECT_MESSAGE' },
          { kind: 'messages', space: space('one') },
          ...(!allowed
            ? [{ kind: 'spaces' }, { kind: 'messages', space: space('one'), spaceType: 'SPACE' }]
            : []),
        ];
        const cursor = JSON.stringify({
          version: google ? 1 : 'gws-work/1',
          provider: kind,
          tasks,
        });
        const page = google
          ? await collectSourcePage('google', 'token', cursor, null, undefined, undefined, allowed)
          : await collectGwsSourcePage(
              'token',
              cursor,
              null,
              undefined,
              undefined,
              undefined,
              allowed,
            );
        expect(page).toEqual({ records: [], next: null });
      }
      expect(get).not.toHaveBeenCalled();
      expect(m.read).not.toHaveBeenCalled();
    },
  );
});
