import type { NextRequest } from 'next/server';
import { browserUser, noSession } from '@/lib/ax-manager/accounts';
import { validAccountId } from '@/lib/ax-manager/accountsRead';
import { retrySync } from '@/lib/ax-manager/accountsRepo';
export const dynamic = 'force-dynamic';

// '다시 시도' on a failed account: run its idle jobs now instead of at the next schedule.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await browserUser(req);
  if (!user) return noSession();
  if (!validAccountId(params.id))
    return Response.json({ error: '잘못된 계정 ID입니다.' }, { status: 400 });
  return (await retrySync(user.id, params.id, 'google'))
    ? Response.json({ ok: true })
    : Response.json({ error: '이미 업데이트 중이거나 연결이 해제된 계정입니다.' }, { status: 409 });
}
