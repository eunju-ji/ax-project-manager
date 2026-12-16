import type { ExclusionReason, QuestionKind } from './ledgerTypes';

// Receipt outcomes for AX team judgment (v6): every record is linked, excluded with a
// reason, or waiting on a question. Nothing is held without an explanation.
export type Outcome = 'linked' | 'ignored' | 'question';
export type Receipt = {
  rulesVersion?: string;
  key: string;
  revision: string;
  date: string;
  outcome?: Outcome;
  reason?: ExclusionReason;
  reviewId?: string;
  /** v5 receipts only. New judgments record `outcome` instead. */
  deferred?: boolean;
  fingerprint?: string;
  sourceKey?: string;
};
/** Result of applying one task decision: attached, routed to a question, or explained exclusion. */
export type Applied =
  | { outcome: 'linked' }
  | { outcome: 'question'; reviewId: string }
  | { outcome: 'ignored'; reason: ExclusionReason }
  // Transient state (e.g. a run still completing): write no receipt so the record is retried.
  | { outcome: 'retry' };
// v5 receipts have no outcome. A held one is re-judged once under the current rules.
export function receiptOutcome(r: Receipt): Outcome | 'held' {
  return r.outcome ?? (r.deferred ? 'held' : r.sourceKey ? 'linked' : 'ignored');
}
/** Questions from one file or thread share a group. Sheet tab blocks group by their file. */
export function sourceGroup(key: string): string {
  return /^drive:[^:]+/.exec(key)?.[0] ?? key;
}
export const defaultChoices: Record<QuestionKind, string[]> = {
  progress: ['진행 중', '취소', '계속 예정'],
  'source-owner': ['작성자의 실제 수행', '계획일 뿐', '이 팀 업무 아님'],
  attribution: ['기존 업무에 연결', '다른 프로젝트', '별도 업무'],
  'new-project': ['기존 프로젝트의 태스크', '새 프로젝트', '무시'],
  completion: ['완료', '진행 중'],
  'close-project': ['완료', '계속 진행', '보류'],
};
export type Question = { kind: QuestionKind; choices?: string[] };
