import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db/client';
import { withUserScope } from '@/lib/db/withUserScope';
import { importTeamWork, type ImportedTask } from '../importWork';
import { correctWork, getWorkView } from '../work';
import { provisionWorkspace } from '../workspaceSetup';
import { enrollTeamAccount } from '../autoConsent';
import { sheetId, sheetUrl } from '../sheetLocation';

describe.skipIf(process.env.AX_MANAGER_PREVIEW_INTEGRATION !== '1')(
  'shared AX imports on local PostgreSQL',
  () => {
    it('shows selected sources from two members in one project, preserves a correction and excludes nonmembers', async () => {
      const dbUrl = new URL(process.env.DATABASE_URL!);
      expect(dbUrl.hostname).toBe('127.0.0.1');
      expect(dbUrl.pathname).toBe('/ontology_preview');
      const [owner] = await db.execute<{ id: string }>(
        sql`SELECT id FROM users WHERE email='preview@example.test'`,
      );
      const teammate = randomUUID();
      const outsider = randomUUID();
      const workspace = randomUUID();
      const githubAccount = randomUUID();
      const email = teammate + '@example.test';
      const projectName = '회원 공동 프로젝트';
      const sheet: ImportedTask = {
        provider: 'google',
        sourceId: sheetId + '/1/fixed-task-id',
        projectName,
        title: '기획안',
        assigneeIsActor: true,
        url: sheetUrl + '/edit#gid=1',
      };
      const issue: ImportedTask = {
        provider: 'github',
        sourceId: 'issue-node-41',
        projectName,
        title: '검토하기',
        assigneeIsActor: true,
        url: 'https://github.com/example/test/issues/41',
      };
      try {
        await withUserScope(owner.id, async (tx) => {
          await tx.execute(
            sql`INSERT INTO users(id,name,email) VALUES (${teammate},'테스트 팀원',${email})`,
          );
          await tx.execute(
            sql`INSERT INTO workspaces(id,name,owner_id) VALUES (${workspace},'AX import test',${owner.id})`,
          );
          await tx.execute(sql`INSERT INTO workspace_members(workspace_id,user_id,role)
          VALUES (${workspace},${owner.id},'admin')`);
          await tx.execute(sql`INSERT INTO workspace_members(workspace_id,user_id,role)
          VALUES (${workspace},${teammate},'member')`);
        });
        expect(await provisionWorkspace(owner.id, workspace)).toMatchObject({ status: 201 });
        for (const user of [owner.id, teammate]) {
          await withUserScope(user, async (tx) => {
            const [account] = await tx.execute<{ id: string }>(sql`
              INSERT INTO ax_manager_github_accounts(user_id,github_id,login,token_enc)
              VALUES (${user},${user === owner.id ? githubAccount : teammate},'import-test','local-test-only') RETURNING id`);
            await enrollTeamAccount(tx, user, account.id, 'github');
          });
        }
        const results = await Promise.all([
          importTeamWork(owner.id, workspace, [sheet]),
          importTeamWork(teammate, workspace, [issue]),
        ]);
        expect(results.map((result) => result.added)).toEqual([1, 1]);
        const view = await getWorkView(teammate, workspace);
        const projects = view.projects;
        expect(projects).toHaveLength(1);
        expect(projects[0].name).toBe(projectName);
        expect(projects[0].tasks.map((t) => t.title).sort()).toEqual(
          [issue.title, sheet.title].sort(),
        );
        const task = projects[0].tasks.find((t) => t.title === sheet.title)!;
        await correctWork(teammate, workspace, {
          entity: 'task',
          op: 'update',
          id: task.id,
          version: 1,
          fields: { title: '팀이 정정한 제목' },
        });
        expect(await importTeamWork(owner.id, workspace, [sheet])).toEqual({
          added: 0,
          skipped: 1,
        });
        const otherView = await getWorkView(owner.id, workspace);
        expect(JSON.stringify(otherView.projects)).toContain('팀이 정정한 제목');
        await expect(importTeamWork(outsider, workspace, [issue])).rejects.toMatchObject({
          status: 404,
        });
        await expect(getWorkView(outsider, workspace)).rejects.toMatchObject({ status: 404 });
      } finally {
        await withUserScope(owner.id, async (tx) => {
          await tx.execute(
            sql`DELETE FROM workspaces WHERE id=${workspace}::uuid AND owner_id=${owner.id}::uuid`,
          );
          await tx.execute(sql`DELETE FROM ax_manager_github_accounts
            WHERE user_id=${owner.id} AND github_id=${githubAccount}`);
          await tx.execute(sql`DELETE FROM users WHERE id=${teammate}::uuid AND email=${email}`);
        });
      }
    });
  },
);
