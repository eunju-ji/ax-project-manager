import { expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { enrollTeamAccount } from '../autoConsent';

vi.mock('../workspaceSetup', () => ({ TeamJoinError: Error }));
vi.mock('@/lib/integrations/google/oauthTokens', () => ({ DRIVE_READONLY_SCOPE: 'test' }));

it.each(['google', 'github'] as const)('keeps %s membership dormant without clearing existing cursors', async (provider) => {
  const dialect = new PgDialect();
  const calls: string[] = [];
  const execute = async (query: SQL) => {
    calls.push(dialect.sqlToQuery(query).sql);
    return [{ id: 'team' }];
  };
  await enrollTeamAccount({execute} as unknown as Parameters<typeof enrollTeamAccount>[0], 'member', 'account', provider);
  expect(calls[1]).toContain("'collect','infinity'");
  expect(calls[1]).toContain("ready_at='infinity'");
  expect(calls[1]).not.toMatch(/cursor|cycle_start|new_collections/);
  expect(calls).toHaveLength(provider === 'google' ? 3 : 2);
});
