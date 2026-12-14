import type { Evidence } from './autoSources';
import { requestCards, type CardBatch } from './autoJudgmentModel';
import { norm } from './judgmentChecks';

// Work cards (ADR 2026-12-14): judgment reads what a work record says, not its whole body.
// Plans and decisions define projects and tasks first; execution and messages attach to them.

export type Role = 'plan' | 'decision' | 'execution' | 'communication';
export type CardKind = CardBatch['cards'][number]['kind'];

const ROLE_RANK: Record<Role, number> = { plan: 1, decision: 2, execution: 3, communication: 4 };
const meeting = /회의|미팅|회의록|minutes|meeting|싱크|sync|킥오프|kick-?off/i;
const plan = /기획|계획|wbs|로드맵|roadmap|요구사항|설계|spec|prd|일정표|마일스톤/i;
const proposal = /제안|사양|proposal|rfp|견적/i;
const report = /보고|결과|report|회고|리뷰 결과|검수|정리본/i;

export function cardKind(r: Evidence & { mimeType?: string }): CardKind {
  if (r.key.startsWith('ai:')) return 'ai_chat';
  if (r.key.startsWith('github:')) return 'code';
  if (/^(gmail|chat):/.test(r.key)) return 'message';
  if (meeting.test(r.title)) return 'meeting';
  if (proposal.test(r.title)) return 'proposal';
  if (plan.test(r.title)) return 'plan';
  if (report.test(r.title)) return 'report';
  if (/spreadsheet/.test(r.mimeType || '') && /담당|시작|마감|기한|일정|상태/.test(r.text.slice(0, 600)))
    return 'plan';
  return 'document';
}

export function recordRole(r: Evidence & { mimeType?: string }): Role {
  const kind = cardKind(r);
  if (kind === 'plan' || kind === 'proposal') return 'plan';
  if (kind === 'meeting') return 'decision';
  if (kind === 'message') return 'communication';
  return 'execution';
}

export const roleRank = (r: Evidence) => ROLE_RANK[recordRole(r)];

// Short or already structured records go to judgment as they are.
function needsModel(r: Evidence & { mimeType?: string }) {
  const kind = cardKind(r);
  if (kind === 'code' || kind === 'ai_chat') return false;
  return r.text.length > 600;
}

const KIND_LABEL: Record<CardKind, string> = {
  meeting: '회의록',
  plan: '계획',
  proposal: '제안서',
  report: '보고서',
  code: '코드',
  message: '메시지',
  ai_chat: 'AI 대화',
  document: '문서',
};

// Only quotes that really occur in the record survive, so proofs stay checkable.
function verbatim(r: Evidence, values: (string | undefined)[] | undefined) {
  const body = norm(r.title + '\n' + r.text);
  return [...new Set((values ?? []).filter((v): v is string => !!v && body.includes(norm(v))))];
}

export function renderCard(r: Evidence, card: CardBatch['cards'][number]): Evidence {
  if (card.skip)
    return { ...r, text: '[' + KIND_LABEL[card.kind] + ' · 업무 근거 없음]\n' + r.text.slice(0, 300) };
  const line = (label: string, values: string[]) =>
    values.length ? label + ': ' + values.join('\n' + label + ': ') : '';
  const lines = [
    '[' + KIND_LABEL[card.kind] + ']',
    line('목표', verbatim(r, [card.goal])),
    line('산출물', verbatim(r, [card.deliverable])),
    line('한 일', verbatim(r, card.actions)),
    line('할 일', verbatim(r, card.plans)),
    line('결정', verbatim(r, card.decisions)),
    line('완료', verbatim(r, [card.completion])),
    card.people?.length ? '사람: ' + card.people.join(', ') : '',
  ].filter(Boolean);
  // A card that kept nothing checkable falls back to the original excerpt.
  return lines.some((l) => /^(목표|산출물|한 일|할 일|결정|완료):/.test(l))
    ? { ...r, text: lines.join('\n') }
    : r;
}

export type CardStats = { records: number; modelRecords: number; calls: number; failedCalls: number; ms: number };

// Two workers build cards in parallel; each call carries up to `perCall` records.
export async function buildCards(
  records: Evidence[],
  { workers = 2, perCall = 4, cache }: { workers?: number; perCall?: number; cache?: Map<string, Evidence> } = {},
): Promise<{ records: Evidence[]; stats: CardStats }> {
  const started = Date.now();
  const out = new Map<string, Evidence>();
  const pending: Evidence[] = [];
  for (const r of records) {
    const cached = cache?.get(r.key + '|' + r.revision);
    if (cached) out.set(r.key, cached);
    else if (needsModel(r)) pending.push(r);
    else out.set(r.key, r);
  }
  const chunks: Evidence[][] = [];
  for (let i = 0; i < pending.length; i += perCall) chunks.push(pending.slice(i, i + perCall));
  let calls = 0,
    failedCalls = 0,
    next = 0;
  async function worker() {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      calls++;
      try {
        const result = await requestCards({
          records: chunk.map((r, ref) => ({ ref, title: r.title, text: r.text, date: r.date })),
        });
        for (const [ref, r] of chunk.entries()) {
          const card = result.cards.find((c) => c.ref === ref);
          const rendered = card ? renderCard(r, card) : r;
          out.set(r.key, rendered);
          cache?.set(r.key + '|' + r.revision, rendered);
        }
      } catch {
        // A failed card call never blocks judgment: the original excerpts go through.
        failedCalls++;
        for (const r of chunk) out.set(r.key, r);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, workers) }, worker));
  return {
    records: records.map((r) => out.get(r.key) ?? r),
    stats: { records: records.length, modelRecords: pending.length, calls, failedCalls, ms: Date.now() - started },
  };
}
