import { sql } from 'drizzle-orm';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';

const emptyDataset = {
  projects: [],
  persons: [],
  workspacePersons: [],
  tasks: [],
  worklogs: [],
  sources: [],
  sourceEvents: [],
  links: [],
  reviews: [],
  runs: [],
  history: [],
  suppressions: [],
};

function managedWorkspaceMembership(userId: string) {
  return sql`FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
    WHERE m.user_id = ${userId}::uuid AND (m.role = 'admin' OR w.owner_id = m.user_id)`;
}

export class TeamJoinError extends Error {}

// Called inside the account transaction after the callback verifies AX_TF editor access.
export async function joinSharedManager(tx: UserScopedTx) {
  const [result] = await tx.execute<{ joined: boolean }>(
    sql`SELECT public.ax_manager_join_verified_member() AS joined`,
  );
  if (!result.joined)
    throw new TeamJoinError(
      '자동 참여할 팀 관리장이 지정되지 않았습니다. 관리자에게 AX팀 워크스페이스 설정을 확인해 주세요.',
    );
}

export function listSetupChoices(userId: string) {
  return withUserScope(userId, (tx) =>
    tx.execute<{ id: string; name: string }>(sql`
    SELECT w.id, w.name ${managedWorkspaceMembership(userId)}
      AND NOT EXISTS (SELECT 1 FROM ax_manager_workspaces d WHERE d.workspace_id = w.id)
    ORDER BY w.name, w.id`),
  );
}

// The route also requires OS administrator privileges. Keep workspace authorization and
// insertion in one transaction so removing a member cannot race authorization.
export function provisionWorkspace(userId: string, workspaceId: string) {
  return withUserScope(userId, async (tx) => {
    const [workspace] = await tx.execute<{ id: string }>(sql`
      SELECT w.id ${managedWorkspaceMembership(userId)}
      AND w.id = ${workspaceId}::uuid FOR SHARE OF w, m`);
    if (!workspace) return { status: 403, error: '이 워크스페이스를 관리할 권한이 없습니다.' };

    const [added] =
      await tx.execute(sql`INSERT INTO ax_manager_workspaces (workspace_id, dataset, is_example)
      VALUES (${workspaceId}::uuid, ${JSON.stringify(emptyDataset)}::jsonb, false)
      ON CONFLICT DO NOTHING RETURNING workspace_id`);
    if (added) return { status: 201, workspaceId };
    // A retry against the same workspace must preserve the original team dataset.
    const [existing] = await tx.execute(sql`SELECT workspace_id FROM ax_manager_workspaces
      WHERE workspace_id = ${workspaceId}::uuid AND NOT is_example`);
    if (existing) return { status: 200, workspaceId };
    return {
      status: 409,
      error: '이미 연결된 관리장이 있습니다. OS 워크스페이스 설정을 확인하세요.',
    };
  });
}
