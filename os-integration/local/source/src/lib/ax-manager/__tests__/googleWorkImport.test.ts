import { beforeEach, describe, expect, it, vi } from 'vitest';
const { execute, membership, refresh, fetchRows, publish } = vi.hoisted(() => ({
  execute: vi.fn(),
  membership: vi.fn(),
  refresh: vi.fn(),
  fetchRows: vi.fn(),
  publish: vi.fn(),
}));
vi.mock('@/lib/db/withUserScope', () => ({
  withUserScope: (_user: string, fn: (tx: unknown) => Promise<unknown>) => fn({ execute }),
}));
vi.mock('../work', () => ({ workspaceData: membership }));
vi.mock('../importWork', () => ({ importTeamWork: publish }));
vi.mock('@/lib/security/tokenCipher', () => ({
  decryptToken: () => 'mock-original',
  encryptToken: () => 'mock-rotated-enc',
}));
vi.mock('@/lib/integrations/google/oauthTokens', () => ({ refreshGoogleAccessToken: refresh }));
vi.mock('../googleTaskRows', async (original) => ({
  ...(await original<object>()),
  fetchGoogleRows: fetchRows,
}));
import { googleTeamWork } from '../googleWorkImport';
import { sheetUrl } from '../sheetLocation';

describe('selected Google task sharing', () => {
  const task = {
    title: '기획',
    projectName: '공통',
    url: sheetUrl + '/edit#gid=1',
  };
  beforeEach(() => {
    vi.resetAllMocks();
    membership.mockResolvedValue({});
    refresh.mockResolvedValue({ accessToken: 'mock-access', refreshToken: 'mock-original' });
    fetchRows.mockResolvedValue({ items: [{ selection: 'verified', task }], omitted: 0 });
  });
  it('checks workspace membership before requesting Google data', async () => {
    membership.mockRejectedValueOnce(Object.assign(Error('workspace_not_found'), { status: 404 }));
    await expect(
      googleTeamWork('outsider', 'workspace', 'account', ['verified']),
    ).rejects.toMatchObject({ status: 404 });
    expect(refresh).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
  it('requires ownership of the requested account', async () => {
    execute.mockResolvedValueOnce([]);
    await expect(
      googleTeamWork('user', 'workspace', 'other-account', ['verified']),
    ).rejects.toMatchObject({ status: 404 });
    expect(fetchRows).not.toHaveBeenCalled();
  });
  it('keeps both previews and imports of real ledger rows out of example workspaces', async () => {
    membership.mockResolvedValue({ isExample: true });
    for (const selected of [undefined, ['verified']])
      await expect(googleTeamWork('user', 'example', 'account', selected)).rejects.toMatchObject({
        status: 409,
      });
    expect(fetchRows).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
  it('refetches and does not commit changed selections', async () => {
    execute.mockResolvedValueOnce([{ email: 'a@example.org', cipher: 'mock-cipher' }]);
    await expect(googleTeamWork('user', 'workspace', 'account', ['stale'])).rejects.toMatchObject({
      status: 409,
    });
    expect(publish).not.toHaveBeenCalled();
  });
  it('blocks a concurrent account disconnect before shared data is committed', async () => {
    execute
      .mockResolvedValueOnce([{ email: 'a@example.org', cipher: 'mock-cipher' }])
      .mockResolvedValueOnce([]);
    publish.mockImplementationOnce((_user, _space, _tasks, check) => check({ execute }));
    await expect(
      googleTeamWork('user', 'workspace', 'account', ['verified']),
    ).rejects.toMatchObject({ status: 409 });
    expect(publish).toHaveBeenCalledWith('user', 'workspace', [task], expect.any(Function));
  });
  it('previews only a verified assignee under the OS profile name', async () => {
    execute
      .mockResolvedValueOnce([{ email: 'member@example.org', cipher: 'mock-cipher' }])
      .mockResolvedValue([{ id: 'account' }]);
    fetchRows.mockResolvedValueOnce({
      items: [true, false].map((verified) => ({
        selection: String(verified),
        task: { ...task, assignee: 'provider-label', assigneeIsActor: verified },
      })),
      omitted: 0,
    });
    const result = await googleTeamWork('user', 'workspace', 'account', undefined, 'OS 팀원');
    expect(result).toMatchObject({ items: [{ owner: 'OS 팀원' }, { owner: undefined }] });
    expect(JSON.stringify(result)).not.toContain('provider-label');
  });
  it('returns only preview information and safely preserves token rotation', async () => {
    execute
      .mockResolvedValueOnce([{ email: 'a@example.org', cipher: 'mock-cipher' }])
      .mockResolvedValue([{ id: 'account' }]);
    refresh.mockResolvedValueOnce({ accessToken: 'mock-access', refreshToken: 'mock-rotated' });
    const result = await googleTeamWork('user', 'workspace', 'account');
    expect(result).toMatchObject({ items: [{ title: '기획', selection: 'verified' }], omitted: 0 });
    expect(JSON.stringify(result)).not.toMatch(/mock-access|mock-rotated|mock-cipher/);
    expect(execute).toHaveBeenCalledTimes(3);
    expect(publish).not.toHaveBeenCalled();
  });
});
