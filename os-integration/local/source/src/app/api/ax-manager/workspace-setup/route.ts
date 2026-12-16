import type { NextRequest } from 'next/server';
import { getServerAdminContext } from '@/lib/auth/admin';
import { requireWriteScope } from '@/lib/auth/requireWriteScope';
import { listSetupChoices, provisionWorkspace } from '@/lib/ax-manager/workspaceSetup';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export async function GET(request: NextRequest) {
  const admin = await getServerAdminContext(request);
  if (!admin) return Response.json({ error: 'OS 관리자 권한이 필요합니다.' }, { status: 403 });
  return Response.json({ workspaces: await listSetupChoices(admin.userId) });
}

export async function POST(request: NextRequest) {
  const admin = await getServerAdminContext(request);
  if (!admin) return Response.json({ error: 'OS 관리자 권한이 필요합니다.' }, { status: 403 });
  const denied = requireWriteScope(admin.session);
  if (denied) return denied;
  const osUrl = process.env.NEXTAUTH_URL;
  if (!osUrl || request.headers.get('origin') !== new URL(osUrl).origin)
    return Response.json({ error: '요청 출처를 확인하세요.' }, { status: 403 });
  const body: unknown = await request.json().catch(() => null);
  if (
    !body ||
    typeof body !== 'object' ||
    !('workspaceId' in body) ||
    typeof body.workspaceId !== 'string' ||
    !uuid.test(body.workspaceId)
  ) {
    return Response.json({ error: '워크스페이스를 선택하세요.' }, { status: 400 });
  }
  const { status, ...result } = await provisionWorkspace(admin.userId, body.workspaceId);
  return Response.json(result, { status });
}
