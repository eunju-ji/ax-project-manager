import { sql } from 'drizzle-orm';
import { withUserScope } from '@/lib/db/withUserScope';
import { encryptToken } from '@/lib/security/tokenCipher';
import { wakeManagerSync } from './syncWake';
import { enrollTeamAccount } from './autoConsent';
import { joinSharedManager } from './workspaceSetup';

// collection/publication are `[code] detail` outcomes (collectionStatus.ts). Times are the
// last successful collection and the last successful sheet write of this account.
export function listAccounts(userId: string) {
  return withUserScope(userId, (tx) =>
    tx.execute(sql`
    SELECT a.id, a.email, a.provider, last_read_at AS "lastReadAt", last_read_result AS "lastReadResult",
      EXISTS (SELECT 1 FROM workspace_members m
        JOIN ax_manager_workspaces w ON w.workspace_id = m.workspace_id
        WHERE m.workspace_id = c.workspace_id AND m.user_id = a.user_id
          AND m.role = 'admin' AND NOT w.is_example) AS "canConfigureSheet",
      sheet_title AS "sheetTitle", row_count AS "rowCount", c.warnings,
      CASE WHEN c.lease_until > now() AND c.lease IS NOT NULL THEN '[running] 업데이트 중' WHEN c.id IS NOT NULL THEN coalesce(c.outcome,'[waiting] 업데이트 시작 대기') END AS collection,
      CASE WHEN p.id IS NOT NULL THEN coalesce(p.outcome,'[waiting] 시트 반영 대기') END AS publication,
      c.last_success AS "collectedAt", p.last_success AS "publishedAt"
    FROM ax_manager_google_accounts a
    LEFT JOIN ax_manager_sync_jobs c ON c.google_id=a.id AND c.kind='collect'
    LEFT JOIN ax_manager_sync_jobs p ON p.google_id=a.id AND p.kind='publish'
    WHERE a.user_id = ${userId} ORDER BY a.email, a.id`),
  );
}

/** Last successful collection per GitHub account of this user. */
export async function githubSyncTimes(userId: string) {
  const rows = await withUserScope(userId, (tx) =>
    tx.execute<{ id: string; collectedAt: string | null }>(sql`
    SELECT github_id AS id, last_success AS "collectedAt" FROM ax_manager_sync_jobs
    WHERE user_id = ${userId} AND github_id IS NOT NULL AND kind = 'collect'`),
  );
  return new Map(rows.map((r) => [String(r.id), r.collectedAt]));
}

/** Run this account's idle jobs now. Running jobs and their progress are left alone, and so
 * are jobs the member stopped. A job already due is not moved again, so pressing twice wakes
 * the worker once. Returns how many idle jobs will run. */
export async function retrySync(userId: string, id: string, provider: 'google' | 'github') {
  const column = provider === 'google' ? sql`google_id` : sql`github_id`;
  const [row] = await withUserScope(userId, (tx) =>
    tx.execute<{ idle: number | string; woke: number | string }>(sql`
    WITH idle AS (
      SELECT id, (ready_at IS NULL OR ready_at > now()) AS later FROM ax_manager_sync_jobs
      WHERE user_id = ${userId} AND ${column} = ${id}
        AND (lease IS NULL OR lease_until < now())
        AND coalesce(outcome, '') <> '사용자 요청으로 중지'
        AND coalesce(outcome, '') NOT LIKE '[stopped]%'
      FOR UPDATE),
    woke AS (
      UPDATE ax_manager_sync_jobs j SET ready_at = now() FROM idle
      WHERE j.id = idle.id AND idle.later RETURNING j.id)
    SELECT (SELECT count(*) FROM idle) AS idle, (SELECT count(*) FROM woke) AS woke`),
  );
  if (Number(row?.woke ?? 0) > 0) wakeManagerSync();
  return Number(row?.idle ?? 0);
}

export async function linkAccount(
  userId: string,
  sub: string,
  email: string,
  refreshGrant: string,
  team: boolean | 'verified-join' = false,
) {
  const cipher = encryptToken(refreshGrant);
  const account = await withUserScope(userId, async (tx) => {
    if (team === 'verified-join') await joinSharedManager(tx);
    const saved = await tx.execute<{ id: string }>(sql`
    INSERT INTO ax_manager_google_accounts (user_id, google_sub, email, refresh_token_enc)
      VALUES (${userId}, ${sub}, ${email}, ${cipher})
      ON CONFLICT (user_id, provider, google_sub) DO UPDATE SET email = EXCLUDED.email,
        refresh_token_enc = EXCLUDED.refresh_token_enc,
        grant_id = gen_random_uuid(), chat_spaces = '{}',
        last_read_at = NULL, last_read_result = NULL, sheet_title = NULL, row_count = NULL RETURNING id`);
    if (team) await enrollTeamAccount(tx, userId, saved[0].id, 'google');
    else
      await tx.execute(
        sql`DELETE FROM ax_manager_sync_jobs WHERE google_id=${saved[0].id} AND user_id=${userId}`,
      );
    return saved;
  });
  if (team) wakeManagerSync();
  return account;
}

export function disconnect(userId: string, id: string) {
  return withUserScope(userId, (tx) =>
    tx.execute(sql`DELETE FROM ax_manager_google_accounts
    WHERE user_id = ${userId} AND id = ${id} RETURNING id`),
  );
}

export async function accountProvider(userId: string, id: string) {
  const [row] = await withUserScope(userId, (tx) =>
    tx.execute<{
      provider: string;
    }>(sql`SELECT provider FROM ax_manager_google_accounts
    WHERE user_id = ${userId} AND id = ${id}`),
  );
  return row?.provider;
}
