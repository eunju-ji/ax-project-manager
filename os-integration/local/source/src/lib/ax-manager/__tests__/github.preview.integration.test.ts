import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, it, expect } from 'vitest';
import { db } from '@/lib/db/client';
import { withUserScope } from '@/lib/db/withUserScope';
import {
  activeGithubAccount,
  githubAccounts,
  removeGithubAccount,
  saveGithubAccount,
} from '../githubRepo';

describe.skipIf(!process.env.AX_MANAGER_PREVIEW_INTEGRATION)('AX GitHub account isolation', () => {
  it('scopes tokens and drops stale import authorization after a reconnect', async () => {
    const url = new URL(process.env.DATABASE_URL!);
    expect([url.hostname, url.pathname]).toEqual(['127.0.0.1', '/ontology_preview']);
    const [user] = await db.execute<{ id: string }>(
      sql`SELECT id FROM users WHERE email='preview@example.test'`,
    );
    const outsider = randomUUID();
    const githubId = randomUUID();
    const identity = { githubId, login: 'preview-' + githubId };
    const token = {
      access: 'ghu_synthetic',
      refresh: 'ghr_synthetic',
      expiresAt: Date.now() + 120_000,
    };
    let id: string | undefined;
    try {
      await saveGithubAccount(user.id, identity, token);
      id = (await githubAccounts(user.id)).find((x) => x.login === identity.login)!.id;
      expect(await githubAccounts(outsider)).toHaveLength(0);
      await expect(activeGithubAccount(outsider, id)).rejects.toMatchObject({ status: 404 });
      expect(await removeGithubAccount(outsider, id)).toHaveLength(0);
      const account = await activeGithubAccount(user.id, id);
      expect(account.access).toEqual(token.access);
      await withUserScope(user.id, account.verifyConnection);
      await saveGithubAccount(user.id, identity, { ...token, access: 'ghu_new' });
      await expect(withUserScope(user.id, account.verifyConnection)).rejects.toMatchObject({
        status: 409,
      });
      expect(
        (await githubAccounts(user.id)).filter((x) => x.login === identity.login),
      ).toHaveLength(1);
    } finally {
      if (id) await removeGithubAccount(user.id, id);
    }
  });
});
