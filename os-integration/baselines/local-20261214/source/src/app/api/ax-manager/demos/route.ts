import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { browserUser } from '@/lib/ax-manager/accounts';
import { withUserScope } from '@/lib/db/withUserScope';

export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const user = await browserUser(request);
  if (!user) return new Response(null, { status: 401 });
  const id = request.nextUrl.searchParams.get('id');
  const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
  const repositories = (process.env.AX_MANAGER_DEMO_REPOSITORIES || '')
      .toLowerCase()
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
  if (!repositories.length) {
    return id ? new Response(null, { status: 404, headers }) : NextResponse.json([], { headers });
  }
  const repos = JSON.stringify(repositories);
  const allowed = sql`SELECT d.* FROM public.ax_manager_visible_demos() d WHERE
    (split_part(d.pr_url,'/',4)||'/'||split_part(d.pr_url,'/',5)) IN (SELECT jsonb_array_elements_text(${repos}::jsonb))`;
  return withUserScope(user.id, async (tx) => {
    if (!id) return NextResponse.json(await tx.execute(allowed), { headers });
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))
      return new Response(null, { status: 404 });
    const [row] = await tx.execute<{ mime: string; video: Buffer }>(sql`SELECT media.* FROM
      (SELECT DISTINCT id FROM (${allowed}) visible WHERE id=${id}::uuid) entry
      CROSS JOIN LATERAL public.ax_manager_read_demo(entry.id) media`);
    if (!row) return new Response(null, { status: 404 });
    const bytes = Buffer.from(row.video);
    const mediaHeaders = { ...headers, 'Content-Type': row.mime, 'Accept-Ranges': 'bytes' };
    const range = request.headers.get('range');
    if (!range)
      return new Response(new Uint8Array(bytes), {
        headers: { ...mediaHeaders, 'Content-Length': String(bytes.length) },
      });
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const start = match?.[1] ? Number(match[1]) : Math.max(0, bytes.length - Number(match?.[2]));
    const end =
      match?.[1] && match[2] ? Math.min(bytes.length - 1, Number(match[2])) : bytes.length - 1;
    if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || start > end)
      return new Response(null, {
        status: 416,
        headers: { ...mediaHeaders, 'Content-Range': 'bytes */' + bytes.length },
      });
    return new Response(new Uint8Array(bytes.subarray(start, end + 1)), {
      status: 206,
      headers: {
        ...mediaHeaders,
        'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
        'Content-Length': String(end - start + 1),
      },
    });
  });
}
