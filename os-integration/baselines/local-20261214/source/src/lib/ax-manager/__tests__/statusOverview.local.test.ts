// @vitest-environment node
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { db } from '@/lib/db/client';
import * as scope from '@/lib/db/withUserScope';
import { sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { GET as overview } from '@/app/api/ax-manager/overview/route';
import { GET as detail, POST as edit } from '@/app/api/ax-manager/work/route';

const auth = vi.hoisted(() => ({ id: '' }));
vi.mock('@/lib/ax-manager/accounts', () => ({ browserUser: async () => auth.id ? { id: auth.id } : null }));
vi.mock('@/lib/auth/admin', () => ({
  getServerUserContext: async () => auth.id ? { userId: auth.id, session: { role: 'user', via: 'session' } } : null,
}));

it.skipIf(!process.env.AX_OVERVIEW_LOCAL_OWNER)('opens only status for an OS user without membership and rejects direct edits', async () => {
  const adminUrl = new URL(process.env.AX_OVERVIEW_LOCAL_OWNER!);
  const appUrl = new URL(process.env.DATABASE_URL!);
  for (const url of [adminUrl, appUrl]) {
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.port).toBe('35434');
    expect(url.pathname).toBe('/ontology_preview');
  }
  expect(appUrl.username).toBe('app_rls');
  const admin = postgres(adminUrl.href, { max: 1 });
  const user = randomUUID();
  const origin = new URL(process.env.NEXTAUTH_URL!).origin;
  const req = new NextRequest(origin + '/api/ax-manager/overview');
  try {
    expect((await overview(req)).status).toBe(401);
    await admin`insert into users(id,name,email) values(${user},'Preview viewer',${user + '@example.test'})`;
    auth.id = user;
    const response = await overview(req);
    expect(response.status).toBe(200);
    const rows = await response.json();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(['due_date','project_id','project_name','task_id','task_status','task_title']);
    const [team] = await admin`select workspace_id from ax_manager_workspaces where not is_example`;
    const url = origin + '/api/ax-manager/work?workspaceId=' + team.workspace_id;
    expect((await detail(new NextRequest(url))).status).toBe(404);
    expect((await detail(new NextRequest(url + '&view=sheet'))).status).toBe(404);
    expect((await edit(new NextRequest(url, { method: 'POST', headers: { origin }, body: JSON.stringify({entity:'task',op:'update'}) }))).status).toBe(404);
    expect(await admin`select 1 from workspace_members where user_id=${user}`).toHaveLength(0);
    // Use an existing connected test member, but roll back the entire HTTP edit.
    const [member] = await admin`select j.user_id from ax_manager_sync_jobs j join workspace_members m
      on m.workspace_id=j.workspace_id and m.user_id=j.user_id where j.workspace_id=${team.workspace_id}
      and j.kind='collect' and m.role in ('admin','member') limit 1`;
    expect(member).toBeDefined();
    auth.id = member.user_id;
    const full = await detail(new NextRequest(url));
    expect(full.status).toBe(200);
    const view = await full.json();
    const task = view.correctionData.tasks[0];
    expect(task).toBeDefined();
    await expect(db.transaction(async tx => {
      await tx.execute(sql`select set_config('app.current_user_id', ${auth.id}, true)`);
      const local = vi.spyOn(scope, 'withUserScope').mockImplementation((_id, fn) => fn(tx as scope.UserScopedTx));
      try {
        const response = await edit(new NextRequest(url, { method: 'POST', headers: { origin },
          body: JSON.stringify({ entity:'task',op:'create',version:0,fields:{title:'로컬 권한 검증',project_id:task.project,owner:view.correctionData.persons[0].id} }) }));
        if (response.status !== 200) throw new Error('test edit failed: ' + (await response.json()).error);
        expect((await response.json()).ok).toBe(true);
        throw new Error('ROLLBACK_TEST_EDIT');
      } finally { local.mockRestore(); }
    })).rejects.toThrow('ROLLBACK_TEST_EDIT');
  } finally {
    auth.id = '';
    await admin`delete from users where id=${user}`;
    await admin.end();
  }
});
