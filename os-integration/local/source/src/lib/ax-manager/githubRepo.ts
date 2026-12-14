import { sql } from 'drizzle-orm';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { decryptToken, encryptToken } from '@/lib/security/tokenCipher';
import {
  exchangeGithub,
  GithubFailure,
  githubHasRepositories,
  type GithubTokens,
} from './githubApi';
import { wakeManagerSync } from './syncWake';
import { enrollTeamAccount } from './autoConsent';

export function githubAccounts(userId: string) {
  return withUserScope(userId, (tx) =>
    tx.execute<{ id: string; login: string }>(sql`
    SELECT a.id, a.login, j.warnings,
      (j.outcome='조회 완료' AND cardinality(j.known_collections)=0) AS "needsRepository",
      CASE WHEN j.lease_until > now() AND j.lease IS NOT NULL THEN '업데이트 중' WHEN j.id IS NOT NULL THEN coalesce(j.outcome,'업데이트 시작 대기') END AS collection
    FROM ax_manager_github_accounts a LEFT JOIN ax_manager_sync_jobs j ON j.github_id=a.id
    WHERE a.user_id = ${userId} ORDER BY login`),
  );
}

export async function saveGithubAccount(
  userId: string,
  identity: { githubId: string; login: string },
  tokens: GithubTokens,
  team = false,
) {
  const cipher = encryptToken(JSON.stringify(tokens));
  const account = await withUserScope(userId, async (tx) => {
    const saved = await tx.execute<{ id: string }>(sql`
    INSERT INTO ax_manager_github_accounts(user_id,github_id,login,token_enc)
    VALUES (${userId},${identity.githubId},${identity.login},${cipher})
    ON CONFLICT(user_id,github_id) DO UPDATE SET login=EXCLUDED.login, token_enc=EXCLUDED.token_enc RETURNING id`);
    if (team) await enrollTeamAccount(tx, userId, saved[0].id, 'github');
    else
      await tx.execute(
        sql`DELETE FROM ax_manager_sync_jobs WHERE github_id=${saved[0].id} AND user_id=${userId}`,
      );
    return saved;
  });
  if (team) wakeManagerSync();
  return account;
}

export function removeGithubAccount(userId: string, id: string) {
  return withUserScope(userId, (tx) =>
    tx.execute(sql`
    DELETE FROM ax_manager_github_accounts WHERE user_id=${userId} AND id=${id} RETURNING id`),
  );
}

export async function checkRepositoryAccess(user: string, id: string) {
  const account = await activeGithubAccount(user, id);
  if (!(await githubHasRepositories(account.access))) return { ready: false, syncing: false };
  const result = await withUserScope(user, async (tx) => {
    await account.verifyConnection(tx);
    const [job] = await tx.execute<{ id: string; idle: boolean; seen: boolean }>(sql`
      SELECT id, (cursor IS NULL AND cycle_start IS NULL AND lease IS NULL) AS idle,
        (cardinality(known_collections)>0) AS seen FROM ax_manager_sync_jobs
      WHERE user_id=${user} AND github_id=${id} AND kind='collect' FOR UPDATE`);
    if (!job || job.seen) return { ready: true, syncing: false };
    if (job.idle)
      await tx.execute(sql`UPDATE ax_manager_sync_jobs SET ready_at=now(),
      outcome='수집 대기' WHERE id=${job.id}`);
    return { ready: true, syncing: true };
  });
  if (result.syncing) wakeManagerSync();
  return result;
}

export function activeGithubAccount(userId: string, id: string) {
  return withUserScope(userId, async (tx) => {
    const [row] = await tx.execute<{ githubId: string; cipher: string }>(sql`
      SELECT github_id AS "githubId",token_enc AS cipher FROM ax_manager_github_accounts
      WHERE user_id=${userId} AND id=${id} FOR UPDATE`);
    if (!row) throw new GithubFailure(404, '연결된 GitHub 계정을 찾을 수 없습니다.');
    let currentCipher = row.cipher;
    let tokens = JSON.parse(decryptToken(currentCipher)) as GithubTokens;
    if (tokens.expiresAt !== null && tokens.expiresAt < Date.now() + 60_000) {
      if (!tokens.refresh) throw new GithubFailure(401, 'GitHub 계정을 다시 연결하세요.');
      tokens = await exchangeGithub({ grant_type: 'refresh_token', refresh_token: tokens.refresh });
      currentCipher = encryptToken(JSON.stringify(tokens));
      await tx.execute(sql`UPDATE ax_manager_github_accounts SET token_enc=${currentCipher}
        WHERE user_id=${userId} AND id=${id}`);
    }
    return {
      access: tokens.access,
      githubId: row.githubId,
      verifyConnection: async (target: UserScopedTx) => {
        const locked = await target.execute(sql`SELECT id FROM ax_manager_github_accounts
        WHERE user_id=${userId} AND id=${id} AND token_enc=${currentCipher} FOR SHARE`);
        if (!locked.length)
          throw new GithubFailure(409, '계정 연결 상태가 바뀌었습니다. 이슈를 다시 확인하세요.');
      },
    };
  });
}
