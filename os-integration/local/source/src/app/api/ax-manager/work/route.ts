import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { getServerUserContext } from '@/lib/auth/admin';
import { requireWriteScope } from '@/lib/auth/requireWriteScope';
import { correctWork, getWorkView, listWorkspaces, workspaceData } from '@/lib/ax-manager/work';
import { sheetId } from '@/lib/ax-manager/sheetLocation';
import { withUserScope } from '@/lib/db/withUserScope';
import { nativeTabs, projectSheet, tabNames } from '@/lib/ax-manager/autoSheetProjection';
import { collectionReport, reportHeaders, reportTitle } from '@/lib/ax-manager/collectionReport';
import { collectionStatus } from '@/lib/ax-manager/collectionStatus';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const error = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status });
function handleFailure(e: unknown) {
  if (
    e instanceof Error &&
    'status' in e &&
    typeof e.status === 'number' &&
    [400, 403, 404, 409].includes(e.status)
  ) {
    return error(e.message, e.status);
  }
  return error('manager_request_failed', 500);
}

export async function GET(request: NextRequest) {
  const ctx = await getServerUserContext(request);
  if (!ctx) return error('unauthenticated', 401);
  const id = request.nextUrl.searchParams.get('workspaceId');
  try {
    if (id === null) {
      const workspaces = await listWorkspaces(ctx.userId);
      return NextResponse.json({
        workspaces,
        canSetUpTeam: ctx.session.role === 'admin' && ctx.session.via !== 'api-key',
        usesCodex: ['codex', 'codex-worker'].includes(process.env.AX_MANAGER_AI_PROVIDER ?? ''),
        outputSheetId: workspaces.some((w) => !w.isExample && w.hasTeamAccount) ? sheetId : '',
      });
    }
    if (!uuid.test(id)) return error('invalid_workspace', 400);
    if (request.nextUrl.searchParams.get('view') === 'sheet') {
      const limit = request.nextUrl.searchParams.get('through');
      if (limit !== null && !/^[1-9]\d{0,8}$/.test(limit)) return error('invalid_limit', 400);
      return await withUserScope(ctx.userId, async (tx) => {
        const { dataset, revision } = await workspaceData(tx, ctx.userId, id, false);
        const jobs = await tx.execute<{
          provider: string;
          state: string;
          outcome: string;
          warnings: string[];
        }>(
          sql`SELECT CASE WHEN google_id IS NULL THEN 'GitHub' ELSE 'Google' END AS provider,
            CASE WHEN outcome = '사용자 요청으로 중지' THEN '중지'
              WHEN cursor IS NULL AND cycle_start IS NULL AND last_success IS NOT NULL
              AND ready_at > now() THEN '종료' ELSE '진행 대기 또는 처리 중' END AS state,
            outcome, warnings FROM ax_manager_sync_jobs
            WHERE workspace_id=${id} AND user_id=${ctx.userId} AND kind='collect' ORDER BY id`,
        );
        const jobVersion = createHash('sha256')
          .update(JSON.stringify(jobs))
          .digest('hex')
          .slice(0, 16);
        const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
        const headers = {
          ETag:
            '"' +
            id +
            '/sheet/' +
            revision +
            '/' +
            day +
            '/' +
            jobVersion +
            '/' +
            (limit ?? '') +
            '"',
          'Cache-Control': 'private, no-cache',
        };
        if (request.headers.get('if-none-match') === headers.ETag)
          return new NextResponse(null, { status: 304, headers });
        const sheet = projectSheet(dataset);
        return NextResponse.json(
          [
            ...tabNames.map((name) => ({
              name,
              columns: nativeTabs[name].map((label, index) => ({ index, label })),
              rows: sheet[name].map((row) =>
                row.cells.map((value) => (value == null ? '' : String(value))),
              ),
            })),
            {
              name: reportTitle,
              columns: reportHeaders.map((label, index) => ({ index, label })),
              rows: [
                ...jobs.map((j) => [
                  '내 계정',
                  j.provider + ' ' + j.state,
                  '',
                  '',
                  '',
                  j.state === '종료' ? '이번 수집 종료' : collectionStatus(j.outcome),
                ]),
                ...collectionReport(dataset, limit ? Number(limit) : undefined).map((row) =>
                  row.map(String),
                ),
              ],
            },
          ],
          { headers },
        );
      });
    }
    const result = await getWorkView(ctx.userId, id, request.headers.get('if-none-match'));
    const headers = { ETag: result.version, 'Cache-Control': 'private, no-cache' };
    return 'unchanged' in result
      ? new NextResponse(null, { status: 304, headers })
      : NextResponse.json(result, { headers });
  } catch (e) {
    return handleFailure(e);
  }
}

export async function POST(request: NextRequest) {
  const ctx = await getServerUserContext(request);
  if (!ctx) return error('unauthenticated', 401);
  const denied = requireWriteScope(ctx.session);
  if (denied) return denied;
  const osUrl = process.env.NEXTAUTH_URL;
  if (!osUrl || request.headers.get('origin') !== new URL(osUrl).origin)
    return error('invalid_origin', 403);
  const id = request.nextUrl.searchParams.get('workspaceId') || '';
  if (!uuid.test(id)) return error('invalid_workspace', 400);
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return error('invalid_json', 400);
  }
  try {
    return NextResponse.json(await correctWork(ctx.userId, id, input));
  } catch (e) {
    return handleFailure(e);
  }
}
