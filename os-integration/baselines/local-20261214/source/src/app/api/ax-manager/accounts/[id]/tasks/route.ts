import type { NextRequest } from 'next/server';
import { browserUser, configuration, noSession, notConfigured } from '@/lib/ax-manager/accounts';
import { validAccountId } from '@/lib/ax-manager/accountsRead';
import { googleTeamWork } from '@/lib/ax-manager/googleWorkImport';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const reply = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await browserUser(req);
  if (!user) return noSession();
  if (!configuration().configured) return notConfigured();
  const input = await req.json().catch(() => null);
  if (
    !validAccountId(params.id) ||
    typeof input?.workspaceId !== 'string' ||
    !validAccountId(input.workspaceId)
  )
    return reply({ error: '업무 계정과 팀 작업공간을 확인해 주세요.' }, 400);
  if (input.action !== 'preview' && input.action !== 'share')
    return reply({ error: '잘못된 요청입니다.' }, 400);
  if (
    input.action === 'share' &&
    (!Array.isArray(input.selected) ||
      !input.selected.length ||
      input.selected.length > 200 ||
      !input.selected.every((v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)))
  )
    return reply({ error: '한 번에 최대 200개의 태스크를 선택해 주세요.' }, 400);
  try {
    return reply(
      await googleTeamWork(
        user.id,
        input.workspaceId,
        params.id,
        input.action === 'share' ? input.selected : undefined,
        user.name,
      ),
    );
  } catch (error) {
    if (error instanceof Error && 'status' in error && typeof error.status === 'number') {
      return reply(
        {
          error:
            error.message === 'workspace_not_found'
              ? '이 작업공간을 사용할 수 없습니다.'
              : error.message,
        },
        error.status,
      );
    }
    return reply(
      { error: '태스크를 불러오지 못했습니다. 연결 상태를 확인한 뒤 다시 시도하세요.' },
      502,
    );
  }
}
