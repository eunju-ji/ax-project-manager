import { beforeEach, describe, expect, it, vi } from 'vitest';
const { execute, refresh } = vi.hoisted(() => ({
  execute: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('@/lib/db/withUserScope', () => ({
  withUserScope: (_user: string, fn: (tx: unknown) => Promise<unknown>) => fn({ execute }),
}));
vi.mock('@/lib/security/tokenCipher', () => ({
  decryptToken: () => 'mock-original',
  encryptToken: () => 'mock-rotated-enc',
}));
vi.mock('@/lib/integrations/google/oauthTokens', () => ({ refreshGoogleAccessToken: refresh }));
import { googleConnection } from '../googleWorkImport';

const row = { email: 'a@example.org', cipher: 'mock-cipher', sub: '1', chat_spaces: [] };

describe('Google work account connection', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    refresh.mockResolvedValue({ accessToken: 'mock-access', refreshToken: 'mock-original' });
  });
  it('requires ownership of the requested account', async () => {
    execute.mockResolvedValueOnce([]);
    await expect(googleConnection('user', 'other-account')).rejects.toMatchObject({
      status: 404,
    });
    expect(refresh).not.toHaveBeenCalled();
  });
  it('saves a rotated grant and blocks a concurrent account disconnect', async () => {
    execute
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ id: 'account' }])
      .mockResolvedValueOnce([]);
    refresh.mockResolvedValueOnce({ accessToken: 'mock-access', refreshToken: 'mock-rotated' });
    const conn = await googleConnection('user', 'account');
    expect(conn.access).toBe('mock-access');
    expect(execute).toHaveBeenCalledTimes(2);
    await expect(conn.verify({ execute } as never)).rejects.toMatchObject({ status: 409 });
  });
});
