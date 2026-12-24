import type { NextRequest } from 'next/server';
import { browserUser, configuration, noSession } from '@/lib/ax-manager/accounts';
import { listAccounts } from '@/lib/ax-manager/accountsRepo';
import { outputSheet } from '@/lib/ax-manager/outputSheet';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const user = await browserUser(req);
  if (!user) return noSession();
  return Response.json(
    {
      ...configuration(),
      osEmail: user.email,
      accounts: (await listAccounts(user.id))
        .filter((a) => a.provider === 'google')
        .map((a) =>
          a.publication && !outputSheet() ? { ...a, publication: '자동 게시 꺼짐' } : a,
        ),
    },
    {
      headers: { 'Cache-Control': 'private, no-store' },
    },
  );
}
