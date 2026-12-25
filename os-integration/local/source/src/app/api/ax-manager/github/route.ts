import type { NextRequest } from 'next/server';
import { browserUser, noSession } from '@/lib/ax-manager/accounts';
import { githubConfigured } from '@/lib/ax-manager/githubApi';
import { githubAccounts } from '@/lib/ax-manager/githubRepo';
import { githubSyncTimes } from '@/lib/ax-manager/accountsRepo';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const user = await browserUser(req);
  if (!user) return noSession();
  const [accounts, times] = await Promise.all([
    githubAccounts(user.id),
    githubSyncTimes(user.id),
  ]);
  return Response.json(
    {
      configured: githubConfigured(),
      accounts: accounts.map((a) => ({ ...a, collectedAt: times.get(String(a.id)) ?? null })),
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}
