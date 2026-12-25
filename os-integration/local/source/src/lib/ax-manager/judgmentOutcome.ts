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
/** Questions from one file, sheet tab or thread share a group. A sheet tab is its own group
 * (`drive:<file>:tab:<gid>`); the file's other records share the file group. */
export function sourceGroup(key: string): string {
  return /^drive:[^:]+:tab:[^:]+/.exec(key)?.[0] ?? /^drive:[^:]+/.exec(key)?.[0] ?? key;
}
/** The key's group and, for a sheet tab, the file group that answers before tab groups used. */
export function sourceGroups(key: string): string[] {
  const group = sourceGroup(key),
    file = /^drive:[^:]+/.exec(key)?.[0];
  return file && file !== group ? [group, file] : [group];
}
export const inGroup = (key: string, group: string) => !!group && sourceGroups(key).includes(group);

export const PLAN_ONLY = '계획 문서(작업으로 세지 않음)';
export const NOT_TEAM = '이 팀 업무 아님';
// Each kind accepts only these answers. Choices a model writes are not used (D03).
export const defaultChoices: Record<QuestionKind, string[]> = {
  progress: ['진행 중', '취소', '계속 예정'],
  'source-owner': ['작성자의 실제 수행', PLAN_ONLY, NOT_TEAM],
  attribution: ['기존 업무에 연결', '다른 프로젝트', '별도 업무'],
  'new-project': ['기존 프로젝트의 태스크', '새 프로젝트', '무시'],
  completion: ['완료', '진행 중'],
  'close-project': ['종료', '계속 진행', '보류'],
  'plan-check': ['계속 예정', '진행 중', '진행 안 함'],
};
/** 진행 안 함 on a 본부 프로젝트 plan check is an admin's answer (hq projects are an admin's). */
export const PLAN_STOP = '진행 안 함';
export const HQ_PLAN_STOP_DENIED =
  '본부 프로젝트를 진행 안 함(대기)으로 바꾸는 것은 관리자만 할 수 있습니다. 관리자에게 요청하세요.';
export type ProposalType = 'merge_tasks' | 'move_task' | 'rename_task' | 'merge_projects';
/** A consolidation proposal is answered by accepting (first) or keeping things as they are. */
export const proposalChoices: Record<ProposalType, [string, string]> = {
  merge_tasks: ['합치기', '따로 두기'],
  move_task: ['옮기기', '그대로 두기'],
  rename_task: ['이름 바꾸기', '그대로 두기'],
  merge_projects: ['합치기', '따로 두기'],
};
// Labels of questions asked before the current choices. An old answer keeps its meaning.
const LEGACY_KIND: Partial<Record<QuestionKind, Record<string, string>>> = {
  'source-owner': { '계획일 뿐': PLAN_ONLY },
  'close-project': { 완료: '종료' },
};
const LEGACY_PROPOSAL: Record<ProposalType, Record<string, string>> = {
  merge_tasks: { '기존 업무에 연결': '합치기', '다른 프로젝트': '따로 두기', '별도 업무': '따로 두기' },
  move_task: { '다른 프로젝트': '옮기기', '기존 업무에 연결': '그대로 두기', '별도 업무': '그대로 두기' },
  rename_task: {
    '기존 업무에 연결': '이름 바꾸기',
    '다른 프로젝트': '이름 바꾸기',
    '별도 업무': '그대로 두기',
  },
  merge_projects: { '기존 프로젝트의 태스크': '합치기', '새 프로젝트': '따로 두기', 무시: '따로 두기' },
};
const proposalType = (action: unknown): ProposalType | undefined => {
  const type = (action as { type?: unknown } | null)?.type;
  return typeof type === 'string' && type in proposalChoices ? (type as ProposalType) : undefined;
};
/** The allowed answers of a question: its proposal's or its kind's fixed list. */
export function allowedChoices(kind: unknown, action?: unknown): string[] {
  const type = proposalType(action);
  if (type) return [...proposalChoices[type]];
  return [...(defaultChoices[kind as QuestionKind] ?? [])];
}
/** The current label for an answer, mapping old labels; null when the answer is not allowed. */
export function canonicalChoice(kind: unknown, action: unknown, choice: string): string | null {
  const allowed = allowedChoices(kind, action);
  if (allowed.includes(choice)) return choice;
  const type = proposalType(action);
  const mapped = type ? LEGACY_PROPOSAL[type][choice] : LEGACY_KIND[kind as QuestionKind]?.[choice];
  return mapped && allowed.includes(mapped) ? mapped : null;
}
export type Question = { kind: QuestionKind; choices?: string[] };
