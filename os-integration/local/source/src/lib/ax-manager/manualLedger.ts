import type { ExclusionReason, QuestionKind } from './ledgerTypes';

// Preserve saved evidence and review choices for outstanding manual decisions.
export type Outcome = 'linked' | 'ignored' | 'question';
export type Receipt = {
  rulesVersion?: string;
  key: string;
  revision: string;
  date: string;
  outcome?: Outcome;
  reason?: ExclusionReason;
  reviewId?: string;
  /** Legacy receipts can predate the outcome field. */
  deferred?: boolean;
  fingerprint?: string;
  sourceKey?: string;
};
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

export const str = (s: unknown) => (typeof s === 'string' ? s : '');
export const norm = (s: unknown) =>
  str(s).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

// The projection also accepts older snapshots with additional tables and columns.
export type Row = Record<string, unknown>;
export type Table = 'projects' | 'persons' | 'tasks' | 'worklogs' | 'sources' | 'links' | 'reviews';
type ProjectSignal = { name: string; type: string; key: string; revision: string };
export type Snapshot = Record<
  Table | 'runs' | 'sourceEvents' | 'history' | 'suppressions',
  Row[]
> & {
  autoEvidence?: Receipt[];
  autoProjectSignals?: ProjectSignal[];
  workspacePersons?: { user_id: string; person_id: string }[];
  excluded?: { projects?: string[]; persons?: string[]; chat_spaces?: string[] };
};

const columns = {
  projects: 'project_id',
  persons: 'person_id',
  tasks: 'task_id',
  worklogs: 'worklog_id',
  sources: 'source_key',
  links: 'link_id',
  reviews: 'review_id',
};

export function guarded(data: Snapshot, row: Row, table: Table, field: string) {
  if (table === 'worklogs' && field === 'performer_id' && Array.isArray(row.performer_ids)) return true;
  const key = row[columns[table]];
  return data.history.some((h) => {
    if (
      h.entity_id !== key ||
      h.entity_type !== table ||
      h.actor_id === 'system' ||
      h.result === 'rejected' ||
      // Manual import attributes activity to the importing member. The provider supplied its values.
      (!h.before && (h.reason === 'github import' || h.reason === 'google import'))
    )
      return false;
    const before = h.before as Row | null,
      after = h.after as Row | null;
    return JSON.stringify(before?.[field]) !== JSON.stringify(after?.[field]);
  });
}

export const consolidationReview = (r: Row) => str(r.source_group).startsWith('consolidate:');
