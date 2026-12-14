import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { ModelTask } from './workerPrompts';

// The worker maps `kind` to a prompt it bundles and echoes the kind with its result.
// An older worker ignores `kind`, runs judgment and replies without it.
type Ticket = { id: string; kind: ModelTask; records: string; model?: string };
type Pending = { ticket: Ticket; claimed: boolean; finish: (output?: string) => void };
type Relay = { lastPoll: number; pending: Map<string, Pending> };

// The OS runs one Node server. Share the rendezvous across its route and scheduler
// bundles. Only the existing source cursor is durable; a restart retries that page.
const host = process as NodeJS.Process & { axTeamJudgmentRelay?: Relay };
const relay = () => (host.axTeamJudgmentRelay ??= { lastPoll: 0, pending: new Map() });
const unavailable = () =>
  Object.assign(new Error('팀 업무 판별 서비스 연결을 기다리고 있습니다.'), { status: 503 });

export function workerAuthorized(header: string | null) {
  const secret = process.env.AX_MANAGER_WORKER_TOKEN || '';
  if (process.env.AX_MANAGER_AI_PROVIDER !== 'codex-worker' || !/^[a-f0-9]{64}$/i.test(secret))
    return false;
  const supplied = Buffer.from(header ?? '');
  const expected = Buffer.from('Bearer ' + secret);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function workerOnline() {
  const state = relay();
  return Date.now() - state.lastPoll < 30_000 || [...state.pending.values()].some((p) => p.claimed);
}

export function requestWorkerJudgment(
  records: string,
  model?: string,
  kind: ModelTask = 'judgment',
): Promise<string> {
  const state = relay();
  if (!workerOnline() || state.pending.size >= 4) throw unavailable();
  const ticket = { id: randomUUID(), kind, records, model };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(), 210_000);
    function finish(output?: string) {
      clearTimeout(timer);
      state.pending.delete(ticket.id);
      if (output === undefined) reject(unavailable());
      else resolve(output);
    }
    state.pending.set(ticket.id, { ticket, claimed: false, finish });
  });
}

export function claimJudgment() {
  const state = relay();
  state.lastPoll = Date.now();
  for (const job of state.pending.values()) {
    if (job.claimed) continue;
    job.claimed = true;
    return job.ticket;
  }
  return null;
}

export function finishJudgment(id: string, output?: string, kind: ModelTask = 'judgment') {
  const state = relay();
  const job = state.pending.get(id);
  if (!job?.claimed) return false;
  state.lastPoll = Date.now();
  // A result produced by another prompt is never accepted as this ticket's answer.
  job.finish(kind === job.ticket.kind ? output : undefined);
  return true;
}
