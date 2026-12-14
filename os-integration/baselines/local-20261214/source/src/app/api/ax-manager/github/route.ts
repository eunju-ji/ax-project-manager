import type { NextRequest } from 'next/server';
import { browserUser, noSession } from '@/lib/ax-manager/accounts';
import { githubConfigured } from '@/lib/ax-manager/githubApi';
import { githubAccounts } from '@/lib/ax-manager/githubRepo';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const user = await browserUser(req);
  if (!user) return noSession();
  return Response.json(
    { configured: githubConfigured(), accounts: await githubAccounts(user.id) },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}
