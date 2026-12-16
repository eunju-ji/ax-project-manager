import type { NextRequest } from 'next/server';
import { browserUser, noSession } from '@/lib/ax-manager/accounts';
import { validAccountId } from '@/lib/ax-manager/accountsRead';
import { removeGithubAccount } from '@/lib/ax-manager/githubRepo';
export const dynamic = 'force-dynamic';

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await browserUser(req);
  if (!user) return noSession();
  if (!validAccountId(params.id))
    return Response.json({ error: '잘못된 계정 ID입니다.' }, { status: 400 });
  const rows = await removeGithubAccount(user.id, params.id);
  return rows.length
    ? new Response(null, { status: 204 })
    : Response.json({ error: '연결된 계정을 찾을 수 없습니다.' }, { status: 404 });
}
