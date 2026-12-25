import { sql } from 'drizzle-orm';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { decryptToken, encryptToken } from '@/lib/security/tokenCipher';
import { refreshManagerGoogleGrant } from './googleClient';

const importFailure = (message: string, status: number) =>
  Object.assign(new Error(message), { status });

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
