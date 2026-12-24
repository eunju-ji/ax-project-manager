// @vitest-environment node
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listChatSpaces, saveChatSpaces } from '../chatSpaces';
import { collectSourcePage } from '../autoSources';

const m = vi.hoisted(() => ({ execute: vi.fn(), verify: vi.fn() }));
vi.mock('@/lib/db/withUserScope', () => ({
  withUserScope: (_user: string, run: Function) => run({ execute: m.execute }),
}));
vi.mock('../googleWorkImport', () => ({
  googleConnection: async () => ({ access: 'google-access', verify: m.verify }),
}));
const eligible = { name: 'spaces/one', displayName: 'AX 업무', spaceType: 'SPACE' };
const privateRoom = { name: 'spaces/dm', displayName: 'private', spaceType: 'DIRECT_MESSAGE' };
const dialect = new PgDialect();
let grant: string;
let selected: string[];
beforeEach(() => {
  vi.clearAllMocks();
  grant = 'grant-1';
  selected = [];
  m.execute.mockImplementation(async (query) => {
    const { sql, params } = dialect.sqlToQuery(query);
    if (sql.includes('SELECT grant_id AS grant,')) {
      return params.includes('owner') && params.includes('account') ? [{ grant, selected }] : [];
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
  it('drops stale, deselected and private google message tasks before any provider call', async () => {
    const get = vi.fn();
    vi.stubGlobal('fetch', get);
    for (const allowed of [undefined, new Set(['spaces/one'])]) {
      const tasks = [
        { kind: 'messages', space: 'other', spaceType: 'SPACE' },
        { kind: 'messages', space: 'one', spaceType: 'DIRECT_MESSAGE' },
        { kind: 'messages', space: 'one' },
        ...(!allowed
          ? [{ kind: 'spaces' }, { kind: 'messages', space: 'one', spaceType: 'SPACE' }]
          : []),
      ];
      const cursor = JSON.stringify({ version: 1, provider: 'google', tasks });
      const page = await collectSourcePage(
        'google',
        'token',
        cursor,
        null,
        undefined,
        undefined,
        allowed,
      );
      expect(page).toEqual({ records: [], next: null });
    }
    expect(get).not.toHaveBeenCalled();
  });
});
