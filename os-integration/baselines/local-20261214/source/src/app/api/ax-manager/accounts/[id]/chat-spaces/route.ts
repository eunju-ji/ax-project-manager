import type { NextRequest } from 'next/server';
import { browserUser, noSession } from '@/lib/ax-manager/accounts';
import { validAccountId } from '@/lib/ax-manager/accountsRead';
import {
  listChatSpaces,
  saveChatSpaces,
  spaceSelection,
  SpaceSelectionError,
} from '@/lib/ax-manager/chatSpaces';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const invalid = () =>
  Response.json({ error: '공간 선택 요청을 확인하세요.' }, { status: 400, headers });
function failure(error: unknown) {
  return error instanceof SpaceSelectionError
    ? Response.json({ error: error.message }, { status: error.status, headers })
    : Response.json(
        { error: 'Chat 공간을 확인하지 못했습니다. 계정 연결을 확인하고 다시 시도하세요.' },
        { status: 502, headers },
      );
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await browserUser(req);
  if (!user) return noSession();
  if (!validAccountId(params.id)) return invalid();
  try {
    return Response.json(await listChatSpaces(user.id, params.id), { headers });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await browserUser(req);
  if (!user) return noSession();
  const input = spaceSelection.safeParse(await req.json().catch(() => null));
  if (!validAccountId(params.id) || !input.success) return invalid();
  try {
    return Response.json(await saveChatSpaces(user.id, params.id, input.data), { headers });
  } catch (error) {
    return failure(error);
  }
}
