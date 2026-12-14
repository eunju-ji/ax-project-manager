import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { browserUser } from '@/lib/ax-manager/accounts';
import { withUserScope } from '@/lib/db/withUserScope';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const user = await browserUser(request);
  if (!user) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  const rows = await withUserScope(user.id, tx => tx.execute(sql`select * from public.ax_manager_status_overview()`));
  return NextResponse.json(rows, { headers: { 'Cache-Control': 'private, no-store' } });
}
