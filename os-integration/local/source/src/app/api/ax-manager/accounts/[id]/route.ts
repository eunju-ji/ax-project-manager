import type { NextRequest } from 'next/server';
import { browserUser, noSession } from '@/lib/ax-manager/accounts';
import { disconnect } from '@/lib/ax-manager/accountsRepo';
import { validAccountId } from '@/lib/ax-manager/accountsRead';
export const dynamic = 'force-dynamic';

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await browserUser(req);
  if (!user) return noSession();
  if (!validAccountId(params.id))
    return Response.json({ error: '잘못된 계정 ID입니다.' }, { status: 400 });
  const removed = await disconnect(user.id, params.id);
  return removed.length
    ? Response.json({ ok: true })
    : Response.json({ error: '이미 해제된 연결입니다.' }, { status: 404 });
}
