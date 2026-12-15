import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { getWorkView, correctWork, listWorkspaces } from '@/lib/ax-manager/work';
import { db } from '@/lib/db/client';
import { sql } from 'drizzle-orm';
import { withUserScope } from '@/lib/db/withUserScope';

// Run explicitly against the local preview cluster with .env.local loaded.
// Persist edits only in an isolated per-test workspace.
describe.skipIf(!process.env.AX_MANAGER_PREVIEW_INTEGRATION)(
  'AX manager PostgreSQL workspace',
  () => {
    it('scopes reads and writes, versions manual edits and records attribution', async () => {
      const target = new URL(process.env.DATABASE_URL!);
      expect(target.hostname).toBe('127.0.0.1');
      expect(target.pathname).toBe('/ontology_preview');
      const [user] = await db.execute<{ id: string }>(
        sql`SELECT id FROM users WHERE email='preview@example.test'`,
      );
      const seed = (await listWorkspaces(user.id)).find(
        (w) => w.id === 'ac000000-0000-4000-8000-000000000001',
      )!;
      const id = randomUUID(),
        outsider = randomUUID();
      try {
        await withUserScope(user.id, async (tx) => {
          await tx.execute(
            sql`INSERT INTO workspaces(id,name,owner_id) VALUES (${id},'integration test',${user.id})`,
          );
          await tx.execute(
            sql`INSERT INTO workspace_members(workspace_id,user_id,role) VALUES (${id},${user.id},'member')`,
          );
          await tx.execute(sql`INSERT INTO ax_manager_workspaces(workspace_id,dataset,is_example)
          SELECT ${id}::uuid,dataset,true FROM ax_manager_workspaces WHERE workspace_id=${seed.id}::uuid`);
          const [account] = await tx.execute<{ id: string }>(sql`
            INSERT INTO ax_manager_github_accounts(user_id,github_id,login,token_enc)
            VALUES (${user.id},${id},'synthetic','synthetic') RETURNING id`);
          await tx.execute(sql`INSERT INTO ax_manager_sync_jobs(workspace_id,user_id,github_id,kind)
            VALUES (${id},${user.id},${account.id},'collect')`);
        });
        await expect(getWorkView(outsider, id)).rejects.toMatchObject({ status: 404 });
        expect(await listWorkspaces(outsider)).toHaveLength(0);
        const v = await getWorkView(user.id, id);
        const tasks = v.correctionData.tasks;
        const task = tasks[0];
        expect(tasks.length).toBeGreaterThan(0);
        const request = {
          entity: 'task',
          op: 'update',
          id: task.id,
          version: task.version,
          fields: { title: '테스트 사용자 정정' },
        };
        await expect(correctWork(outsider, id, request)).rejects.toMatchObject({ status: 404 });
        const writes = await Promise.allSettled([
          correctWork(user.id, id, request),
          correctWork(user.id, id, request),
        ]);
        expect(writes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(writes.filter((r) => r.status === 'rejected')[0]).toMatchObject({
          reason: { status: 409 },
        });
        const [saved] = await withUserScope(user.id, (tx) =>
          tx.execute<{ actor: string; title: string }>(sql`
        SELECT entry->>'actor_id' AS actor,
          entry->'after'->>'title' AS title
        FROM ax_manager_workspaces, jsonb_array_elements(dataset->'history') AS entry
        WHERE workspace_id=${id}::uuid AND entry->>'actor_id'=${user.id}
          AND entry->>'entity_id'=${task.id} AND entry->'after'->>'title'=${request.fields.title}`),
        );
        expect(saved).toEqual({ actor: user.id, title: request.fields.title });
      } finally {
        await withUserScope(user.id, (tx) =>
          tx.execute(sql`DELETE FROM ax_manager_github_accounts WHERE user_id=${user.id} AND github_id=${id}`),
        );
        await withUserScope(user.id, (tx) =>
          tx.execute(
            sql`DELETE FROM workspaces WHERE id=${id}::uuid AND owner_id=${user.id}::uuid`,
          ),
        );
      }
    });
  },
);
