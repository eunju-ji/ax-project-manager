import { NextRequest, NextResponse } from 'next/server';
import { getServerUserContext } from '@/lib/auth/admin';
import { requireWriteScope } from '@/lib/auth/requireWriteScope';
import {
  AI_CHAT_LIMITS,
  AiChatUploadError,
  parseAiChatUpload,
  queueAiChats,
} from '@/lib/ax-manager/aiChats';
import { wakeManagerSync } from '@/lib/ax-manager/syncWake';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const error = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status });

// Stops reading once the body exceeds the limit, also for chunked requests.
async function limitedText(request: NextRequest) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > AI_CHAT_LIMITS.bytes) {
      await reader.cancel().catch(() => undefined);
      throw new AiChatUploadError('too_large', 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Uploads the user's own AI chat collector output into their private judgment inbox.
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
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > AI_CHAT_LIMITS.bytes) return error('too_large', 413);
  try {
    const items = parseAiChatUpload(await limitedText(request));
    const counts = await queueAiChats(ctx.userId, id, items);
    if (counts.queued) wakeManagerSync();
    return NextResponse.json(counts);
  } catch (e) {
    if (e instanceof AiChatUploadError) return error(e.message, e.status);
    if (e instanceof Error && 'status' in e && e.status === 404) return error(e.message, 404);
    return error('manager_request_failed', 500);
  }
}
