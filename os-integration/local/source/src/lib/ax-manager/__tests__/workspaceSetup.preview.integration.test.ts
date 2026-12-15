import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db/client';
import { withUserScope } from '@/lib/db/withUserScope';
import { getWorkView, listWorkspaces } from '../work';
import { listSetupChoices, provisionWorkspace } from '../workspaceSetup';
import { enrollTeamAccount } from '../autoConsent';

// This suite temporarily binds a team workspace. Run it explicitly against a preview
// database without a real team binding and never remove a preexisting binding.
describe.skipIf(!process.env.AX_MANAGER_PREVIEW_INTEGRATION)('shared AX workspace', () => {
  it('excludes seeded example workspaces from production reads', async () => {
    const target = new URL(process.env.DATABASE_URL!);
    expect(target.hostname).toBe('127.0.0.1');
    expect(target.pathname).toBe('/ontology_preview');
    const [user] = await db.execute<{ id: string }>(
      sql`SELECT id FROM users WHERE email='preview@example.test'`,
    );
    const example = (await listWorkspaces(user.id)).find((w) => w.isExample)!;
    expect(example).toBeDefined();
    try {
      vi.stubEnv('NODE_ENV', 'production');
      expect((await listWorkspaces(user.id)).some((w) => w.isExample)).toBe(false);
      await expect(getWorkView(user.id, example.id)).rejects.toMatchObject({ status: 404 });
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('respects the existing roster, atomically binds one empty workspace and preserves retries', async () => {
    const target = new URL(process.env.DATABASE_URL!);
    expect(target.hostname).toBe('127.0.0.1');
    expect(target.pathname).toBe('/ontology_preview');
    const owner = randomUUID(),
      member = randomUUID(),
      outsider = randomUUID();
    const first = randomUUID(),
      second = randomUUID();
    try {
      await db.execute(sql`INSERT INTO users(id,email,name) VALUES
        (${owner},${owner + '@example.invalid'},'workspace-test-owner'),
        (${member},${member + '@example.invalid'},'workspace-test-member')`);
      await withUserScope(owner, async (tx) => {
        await tx.execute(sql`INSERT INTO workspaces(id,name,owner_id) VALUES
          (${first}, 'AX workspace test 1',${owner}),(${second},'AX workspace test 2',${owner})`);
        await tx.execute(sql`INSERT INTO workspace_members(workspace_id,user_id,role) VALUES
          (${first},${owner},'admin'),(${second},${owner},'admin')`);
        await tx.execute(sql`INSERT INTO workspace_members(workspace_id,user_id,role) VALUES
          (${first},${member},'member'),(${second},${member},'member')`);
      });
      expect((await listSetupChoices(owner)).map((w) => w.id)).toEqual([first, second]);
      expect(await listSetupChoices(member)).toHaveLength(0);
      expect(await provisionWorkspace(member, first)).toMatchObject({ status: 403 });
      const results = await Promise.all([
        provisionWorkspace(owner, first),
        provisionWorkspace(owner, second),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const chosen = results[0].status === 201 ? first : second;
      expect(await listWorkspaces(member)).toMatchObject([{ id: chosen, isExample: false }]);
      for (const id of [owner, member]) {
        await expect(getWorkView(id, chosen)).rejects.toMatchObject({ status: 404 });
        await withUserScope(id, async (tx) => {
          const [account] = await tx.execute<{ id: string }>(sql`
            INSERT INTO ax_manager_github_accounts(user_id,github_id,login,token_enc)
            VALUES (${id},${id},'test-login','local-test-only') RETURNING id`);
          await enrollTeamAccount(tx, id, account.id, 'github');
        });
      }
      expect(await getWorkView(member, chosen)).toMatchObject({
        projects: [],
        reviews: [],
        isExample: false,
      });
      const { role: ownerRole, version: ownerVersion, ...ownerData } = await getWorkView(owner, chosen);
      const { role: memberRole, version: memberVersion, ...memberData } = await getWorkView(member, chosen);
      expect([ownerRole, memberRole]).toEqual(['admin', 'member']);
      expect(ownerVersion).not.toBe(memberVersion);
      expect(ownerData).toEqual(memberData);
      expect(await listWorkspaces(outsider)).toHaveLength(0);
      await expect(getWorkView(outsider, chosen)).rejects.toMatchObject({ status: 404 });
      await withUserScope(member, (tx) =>
        tx.execute(sql`UPDATE ax_manager_workspaces
        SET dataset=jsonb_set(dataset,'{projects}',${JSON.stringify([{ project_id: 'p1', name: '팀 프로젝트' }])}::jsonb)
        WHERE workspace_id=${chosen}`),
      );
      expect(await provisionWorkspace(owner, chosen)).toMatchObject({ status: 200 });
      expect(await getWorkView(owner, chosen)).toMatchObject({
        projects: [{ name: '팀 프로젝트' }],
      });
      await withUserScope(owner, (tx) =>
        tx.execute(
          sql`DELETE FROM workspace_members WHERE workspace_id=${chosen} AND user_id=${member}`,
        ),
      );
      await expect(getWorkView(member, chosen)).rejects.toMatchObject({ status: 404 });
    } finally {
      await withUserScope(owner, (tx) =>
        tx.execute(
          sql`DELETE FROM workspaces WHERE id IN (${first},${second}) AND owner_id=${owner}`,
        ),
      );
      await db.execute(sql`DELETE FROM users WHERE id IN (${owner},${member})`);
    }
  });
});
