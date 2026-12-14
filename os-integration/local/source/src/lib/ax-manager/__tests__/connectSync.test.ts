import { expect, it, vi, beforeEach } from 'vitest';
import { linkAccount } from '../accountsRepo';
import { saveGithubAccount } from '../githubRepo';

const mocks = vi.hoisted(() => ({ transaction: vi.fn(), wake: vi.fn() }));
vi.mock('@/lib/db/withUserScope', () => ({ withUserScope: mocks.transaction }));
vi.mock('@/lib/security/tokenCipher', () => ({ encryptToken: () => 'test' }));
vi.mock('../syncWake', () => ({ wakeManagerSync: mocks.wake }));
beforeEach(() => vi.clearAllMocks());

const connections = [
  (team: boolean) => linkAccount('member', 'google-sub', 'a@example.test', 'test', team),
  (team: boolean) =>
    saveGithubAccount(
      'member',
      { githubId: '7', login: 'work' },
      {
        access: 'test',
        refresh: null,
        expiresAt: null,
      },
      team,
    ),
];
it.each(connections)(
  'wakes collection immediately after team enrollment commits',
  async (connect) => {
    let commit!: () => void;
    mocks.transaction.mockReturnValueOnce(
      new Promise<void>((done) => {
        commit = done;
      }),
    );
    const pending = connect(true);
    expect(mocks.wake).not.toHaveBeenCalled();
    commit();
    await pending;
    expect(mocks.wake).toHaveBeenCalledTimes(1);
  },
);
it.each(connections)(
  'does not start collection after private consent or a failed save',
  async (connect) => {
    mocks.transaction.mockResolvedValueOnce([]);
    await connect(false);
    mocks.transaction.mockRejectedValueOnce(new Error('rollback'));
    await expect(connect(true)).rejects.toThrow('rollback');
    expect(mocks.wake).not.toHaveBeenCalled();
  },
);
