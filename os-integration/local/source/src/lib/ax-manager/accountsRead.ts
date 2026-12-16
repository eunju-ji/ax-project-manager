import { decryptToken, encryptToken } from '@/lib/security/tokenCipher';
import { refreshManagerGoogleGrant } from './googleClient';
import { accountToken, recordRead } from './accountsRepo';
import { ManagerSheetError, readManagerSheet } from './accountsSheet';

export const validAccountId = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

export async function readAccountSheet(userId: string, id: string) {
  const cipher = await accountToken(userId, id);
  if (!cipher) return Response.json({ error: '이 계정 연결을 찾을 수 없습니다.' }, { status: 404 });
  const lastReadAt = new Date().toISOString();
  let nextCipher = cipher;
  let summary: Awaited<ReturnType<typeof readManagerSheet>> | undefined;
  let error = 'Google 계정을 다시 연결한 뒤 조회하세요.';
  try {
    const clear = decryptToken(cipher);
    const token = await refreshManagerGoogleGrant(clear);
    if (token) {
      if (token.nextGrant !== clear) nextCipher = encryptToken(token.nextGrant);
      error = '관리장 서버에서 Google Sheets 응답을 확인하지 못했습니다. 잠시 후 다시 조회하세요.';
      summary = await readManagerSheet(token.accessToken);
    }
  } catch (cause) {
    if (cause instanceof ManagerSheetError) error = cause.message;
  }
  const rows = await recordRead(userId, id, cipher, nextCipher, {
    time: lastReadAt,
    result: summary ? '조회 성공' : error,
    title: summary?.sheetTitle ?? null,
    count: summary?.rowCount ?? null,
  });
  if (!rows.length)
    return Response.json(
      { error: '연결 상태가 변경되었습니다. 계정 목록을 새로 고치세요.' },
      { status: 409 },
    );
  return summary
    ? Response.json({ ...summary, lastReadAt })
    : Response.json({ error, lastReadAt }, { status: 502 });
}
