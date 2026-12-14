import { claimJudgment, finishJudgment, workerAuthorized } from '@/lib/ax-manager/judgmentRelay';
import { isModelTask } from '@/lib/ax-manager/workerPrompts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };

export async function POST(req: Request) {
  if (!workerAuthorized(req.headers.get('authorization')))
    return new Response(null, { status: 401, headers });
  // The paired Node client sends a known-length JSON body.
  const size = Number(req.headers.get('content-length'));
  if (!Number.isInteger(size) || size < 2 || size > 600_000)
    return new Response(null, { status: 413, headers });
  const body = await req.json().catch(() => null);
  if (body?.action === 'claim') {
    const job = claimJudgment();
    return job ? Response.json(job, { headers }) : new Response(null, { status: 204, headers });
  }
  if (
    typeof body?.id !== 'string' ||
    (body.kind !== undefined && !isModelTask(body.kind)) ||
    !(
      body.action === 'failed' ||
      (body.action === 'complete' &&
        typeof body.output === 'string' &&
        body.output.length <= 128_000)
    )
  )
    return new Response(null, { status: 400, headers });
  const accepted = finishJudgment(
    body.id,
    body.action === 'complete' ? body.output : undefined,
    body.kind,
  );
  return new Response(null, { status: accepted ? 204 : 409, headers });
}
