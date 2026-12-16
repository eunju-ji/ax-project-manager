import { sql } from 'drizzle-orm';
import { withUserScope } from '@/lib/db/withUserScope';
import { encryptToken } from '@/lib/security/tokenCipher';
import { wakeManagerSync } from './syncWake';
import { enrollTeamAccount } from './autoConsent';
import { joinSharedManager } from './workspaceSetup';

export function listAccounts(userId: string) {
  return withUserScope(userId, (tx) =>
    tx.execute(sql`
    SELECT a.id, a.email, a.provider, last_read_at AS "lastReadAt", last_read_result AS "lastReadResult",
      EXISTS (SELECT 1 FROM workspace_members m
        JOIN ax_manager_workspaces w ON w.workspace_id = m.workspace_id
        WHERE m.workspace_id = c.workspace_id AND m.user_id = a.user_id
          AND m.role = 'admin' AND NOT w.is_example) AS "canConfigureSheet",
      sheet_title AS "sheetTitle", row_count AS "rowCount", c.warnings,
      CASE WHEN c.lease_until > now() AND c.lease IS NOT NULL THEN '업데이트 중' WHEN c.id IS NOT NULL THEN coalesce(c.outcome,'업데이트 시작 대기') END AS collection,
      CASE WHEN p.id IS NOT NULL THEN coalesce(p.outcome,'시트 반영 대기') END AS publication
    FROM ax_manager_google_accounts a
    LEFT JOIN ax_manager_sync_jobs c ON c.google_id=a.id AND c.kind='collect'
    LEFT JOIN ax_manager_sync_jobs p ON p.google_id=a.id AND p.kind='publish'
    WHERE a.user_id = ${userId} ORDER BY a.email, a.id`),
  );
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
      provider: 'google' | 'gws-work';
    }>(sql`SELECT provider FROM ax_manager_google_accounts
    WHERE user_id = ${userId} AND id = ${id}`),
  );
  return row?.provider;
}

export async function accountToken(userId: string, id: string) {
  const [row] = await withUserScope(userId, (tx) =>
    tx.execute(sql`SELECT refresh_token_enc
    FROM ax_manager_google_accounts WHERE user_id = ${userId} AND id = ${id} AND provider='google'`),
  );
  return row?.refresh_token_enc as string | undefined;
}

export function recordRead(
  userId: string,
  id: string,
  oldCipher: string,
  newCipher: string,
  outcome: { time: string; result: string; title: string | null; count: number | null },
) {
  return withUserScope(userId, (tx) =>
    tx.execute(sql`UPDATE ax_manager_google_accounts
    SET last_read_at = ${outcome.time}, last_read_result = ${outcome.result},
      sheet_title = ${outcome.title}, row_count = ${outcome.count}, refresh_token_enc = ${newCipher}
    WHERE user_id = ${userId} AND id = ${id} AND refresh_token_enc = ${oldCipher} RETURNING id`),
  );
}
