import type { NextRequest } from 'next/server';
import { browserUser, noSession } from '@/lib/ax-manager/accounts';
import { validAccountId } from '@/lib/ax-manager/accountsRead';
import {
  handleSheetApproval,
  reviewRequest,
  SheetApprovalError,
} from '@/lib/ax-manager/gwsSheetApproval';

export const dynamic = 'force-dynamic';
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await browserUser(req);
  if (!user) return noSession();
  const input = reviewRequest.safeParse(await req.json().catch(() => null));
  if (!validAccountId(params.id) || !input.success)
    return Response.json({ error: '승인 요청이 올바르지 않습니다.' }, { status: 400 });
  try {
    return Response.json(await handleSheetApproval(user.id, params.id, input.data), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof SheetApprovalError
            ? error.message
            : '현재 계정의 변경 내용을 다시 확인하세요.',
      },
      { status: 409 },
    );
  }
}
