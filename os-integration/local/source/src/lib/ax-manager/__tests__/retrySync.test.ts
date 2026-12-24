// '다시 시도' wakes only idle jobs the member did not stop, and only once (2026-12-24).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const execute = vi.hoisted(() => vi.fn());
const wake = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/withUserScope', () => ({
  withUserScope: (_user: string, run: (tx: unknown) => unknown) => run({ execute }),
}));
vi.mock('@/lib/security/tokenCipher', () => ({ encryptToken: (v: string) => v }));
vi.mock('../syncWake', () => ({ wakeManagerSync: wake }));
vi.mock('../autoConsent', () => ({ enrollTeamAccount: vi.fn() }));
vi.mock('../workspaceSetup', () => ({ joinSharedManager: vi.fn() }));
const { retrySync } = await import('../accountsRepo');

const text = (query: SQL) => new PgDialect().sqlToQuery(query).sql;

describe('retrySync', () => {
  beforeEach(() => {
    execute.mockReset();
    wake.mockReset();
  });

  it('leaves stopped jobs alone and does not move a job that is already due', async () => {
    execute.mockResolvedValue([{ idle: 1, woke: 1 }]);
    expect(await retrySync('u1', 'a1', 'google')).toBe(1);
    const query = text(execute.mock.calls[0][0]);
    expect(query).toContain('사용자 요청으로 중지');
    expect(query).toContain('[stopped]%');
    expect(query).toMatch(/ready_at > now\(\)/);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('accepts a repeated press without waking the worker again', async () => {
    execute.mockResolvedValue([{ idle: 1, woke: 0 }]);
    expect(await retrySync('u1', 'a1', 'github')).toBe(1);
    expect(wake).not.toHaveBeenCalled();
  });

  it('reports nothing to run for a stopped, running or removed account', async () => {
    execute.mockResolvedValue([{ idle: 0, woke: 0 }]);
    expect(await retrySync('u1', 'a1', 'google')).toBe(0);
    expect(wake).not.toHaveBeenCalled();
  });
});
