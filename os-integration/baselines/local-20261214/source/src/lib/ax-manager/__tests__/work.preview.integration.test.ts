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
        SELECT dataset->'history'->-1->>'actor_id' AS actor,
          dataset->'history'->-1->'after'->>'title' AS title
        FROM ax_manager_workspaces WHERE workspace_id=${id}::uuid`),
        );
        expect(saved).toEqual({ actor: user.id, title: request.fields.title });
      } finally {
        await withUserScope(user.id, (tx) =>
          tx.execute(
            sql`DELETE FROM workspaces WHERE id=${id}::uuid AND owner_id=${user.id}::uuid`,
          ),
        );
      }
    });
  },
);
