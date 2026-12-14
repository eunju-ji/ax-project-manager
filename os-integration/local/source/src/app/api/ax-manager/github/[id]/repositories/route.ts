import type { NextRequest } from 'next/server';
import { browserUser, noSession } from '@/lib/ax-manager/accounts';
import { validAccountId } from '@/lib/ax-manager/accountsRead';
import { githubFailure } from '@/lib/ax-manager/githubApi';
import { checkRepositoryAccess } from '@/lib/ax-manager/githubRepo';

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await browserUser(req);
  if (!user) return noSession();
  if (!validAccountId(params.id))
    return Response.json({ error: '잘못된 계정입니다.' }, { status: 400 });
  try {
    return Response.json(await checkRepositoryAccess(user.id, params.id), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    return githubFailure(e);
  }
}
