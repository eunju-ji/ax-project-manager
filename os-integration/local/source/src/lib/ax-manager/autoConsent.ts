import { sql } from 'drizzle-orm';
import type { UserScopedTx } from '@/lib/db/withUserScope';
import { DRIVE_READONLY_SCOPE } from '@/lib/integrations/google/oauthTokens';
import { TeamJoinError } from './workspaceSetup';
import { fileEditScope } from './sheetLocation';

export const teamAudience = 'ax-manager-team-automation-v1';
export const teamScopes = [
  DRIVE_READONLY_SCOPE,
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.messages.readonly',
  fileEditScope,
];

// Only called after the user accepts the team-specific consent flow. Older private
// import connections must never be silently enrolled in automatic team sharing.
export async function enrollTeamAccount(
  tx: UserScopedTx,
  user: string,
  account: string,
  provider: 'google' | 'github',
) {
  const [team] = await tx.execute<{ id: string }>(sql`
    SELECT w.workspace_id AS id FROM ax_manager_workspaces w
    JOIN workspace_members m ON m.workspace_id=w.workspace_id
    WHERE m.user_id=${user} AND m.role IN ('admin','member') AND NOT w.is_example
    FOR SHARE OF m,w`);
  if (!team)
    throw new TeamJoinError(
      '팀 관리자에게 Ontology 로그인 이메일로 초대를 요청한 뒤 업무 계정을 연결하세요.',
    );
  const column = provider === 'google' ? sql`google_id` : sql`github_id`;
  for (const kind of provider === 'google' ? ['collect', 'publish'] : ['collect']) {
    // Membership checks still use the collect row. It is never scheduled.
    if (kind === 'collect') {
      await tx.execute(sql`INSERT INTO ax_manager_sync_jobs(workspace_id,user_id,${column},kind,ready_at,outcome)
        VALUES (${team.id},${user},${account},'collect','infinity','자동 수집 중지')
        ON CONFLICT (${column},kind) DO UPDATE SET ready_at='infinity',outcome='자동 수집 중지'`);
      continue;
    }
    await tx.execute(sql`INSERT INTO ax_manager_sync_jobs(workspace_id,user_id,${column},kind)
      VALUES (${team.id},${user},${account},${kind})
      ON CONFLICT (${column}, kind) DO UPDATE SET
        lease=NULL, lease_until=NULL, ready_at=now(), outcome=NULL, warnings='{}',
        cursor=NULL, cycle_start=NULL, new_collections='{}'`);
  }
}
