import type { NextRequest } from 'next/server';
import { browserUser, configuration, noSession, notConfigured } from '@/lib/ax-manager/accounts';
import { readAccountSheet, validAccountId } from '@/lib/ax-manager/accountsRead';
import { accountProvider } from '@/lib/ax-manager/accountsRepo';
import { readGwsAccountSheet } from '@/lib/ax-manager/gwsAccountRead';
import { gwsConfigured } from '@/lib/ax-manager/gwsOAuth';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await browserUser(req);
  if (!user) return noSession();
  if (!validAccountId(params.id))
    return Response.json({ error: '잘못된 계정 ID입니다.' }, { status: 400 });
  const provider = await accountProvider(user.id, params.id);
  if (!provider)
    return Response.json({ error: '이 계정 연결을 찾을 수 없습니다.' }, { status: 404 });
  if (provider === 'gws-work')
    return gwsConfigured()
      ? readGwsAccountSheet(user.id, params.id)
      : Response.json({ error: 'gws-work 연결 설정을 확인하세요.' }, { status: 503 });
  if (!configuration().configured) return notConfigured();
  return readAccountSheet(user.id, params.id);
}
