import { sql } from 'drizzle-orm';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { decryptToken, encryptToken } from '@/lib/security/tokenCipher';
import { refreshManagerGoogleGrant } from './googleClient';
import { workspaceData } from './work';
import { importTeamWork } from './importWork';
import { fetchGoogleRows, importFailure } from './googleTaskRows';

type AccountRow = { email: string; cipher: string; sub: string; chat_spaces: string[] };
export async function googleConnection(user: string, account: string) {
  const [row] = await withUserScope(user, (tx) =>
    tx.execute<AccountRow>(sql`
    SELECT email, google_sub AS sub, refresh_token_enc AS cipher, chat_spaces FROM ax_manager_google_accounts
    WHERE user_id = ${user}::uuid AND id = ${account}::uuid AND provider='google'`),
  );
  if (!row) throw importFailure('이 Google 계정 연결을 찾을 수 없습니다.', 404);
  const clear = decryptToken(row.cipher);
  const token = await refreshManagerGoogleGrant(clear);
  if (!token) throw importFailure('이 Google 계정을 다시 연결해 주세요.', 403);
  let cipher = row.cipher;
  if (token.nextGrant !== clear) {
    cipher = encryptToken(token.nextGrant);
    const saved = await withUserScope(user, (tx) =>
      tx.execute(sql`UPDATE ax_manager_google_accounts
      SET refresh_token_enc = ${cipher} WHERE user_id = ${user}::uuid AND id = ${account}::uuid
      AND refresh_token_enc = ${row.cipher} RETURNING id`),
    );
    if (!saved.length)
      throw importFailure('Google 계정 연결이 변경되었습니다. 다시 조회해 주세요.', 409);
  }
  const verify = async (tx: UserScopedTx) => {
    const found = await tx.execute(sql`SELECT id FROM ax_manager_google_accounts
      WHERE id=${account}::uuid AND user_id=${user}::uuid AND refresh_token_enc=${cipher} FOR SHARE`);
    if (!found.length)
      throw importFailure('Google 계정 연결이 변경되었습니다. 다시 조회해 주세요.', 409);
  };
  return {
    email: row.email,
    principal: 'users/' + row.sub,
    access: token.accessToken,
    fileScoped: token.fileScoped,
    scopes: token.scopes,
    chatSpaces: row.chat_spaces,
    verify,
  };
}

export async function googleTeamWork(
  user: string,
  workspace: string,
  account: string,
  selected?: string[],
  osName?: string,
) {
  const team = await withUserScope(user, (tx) => workspaceData(tx, user, workspace, false));
  if (team.isExample)
    throw importFailure('예시 작업공간에서는 팀 관리장 태스크를 가져올 수 없습니다.', 409);
  const conn = await googleConnection(user, account);
  const { items, omitted } = await fetchGoogleRows(conn.access, conn.email);
  if (!selected) {
    await withUserScope(user, conn.verify);
    return {
      omitted,
      items: items.map(({ selection, task, previewUrl }) => ({
        selection,
        title: task.title,
        project: task.projectName,
        owner: task.assigneeIsActor ? osName : undefined,
        description: task.description,
        stage: task.stage,
        start: task.startDate,
        due: task.dueDate,
        completed: task.completed,
        completion: task.completedAt,
        url: previewUrl,
      })),
    };
  }
  const wanted = new Set(selected);
  const found = items.filter((item) => wanted.has(item.selection));
  if (found.length !== wanted.size)
    throw importFailure('선택한 행이 변경되었습니다. 다시 불러온 뒤 공유하세요.', 409);
  return importTeamWork(
    user,
    workspace,
    found.map((item) => item.task),
    conn.verify,
  );
}
