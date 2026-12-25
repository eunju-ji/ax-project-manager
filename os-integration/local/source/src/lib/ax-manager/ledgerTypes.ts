export const TASK_STATUSES = ['planned', 'in_progress', 'completed', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const EXCLUSION_REASONS = [
  'private',
  'not-team',
  'share-only',
  'notice',
  'duplicate',
  'before-window',
  'reference',
] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

// Kinds the judgment model may ask. The model output schema uses this list only.
export const QUESTION_KINDS = [
  'progress',
  'source-owner',
  'attribution',
  'new-project',
  'completion',
  'close-project',
] as const;
// Kinds only the end-of-round consolidation code asks (never the model).
export const CONSOLIDATION_QUESTION_KINDS = ['plan-check'] as const;
export type QuestionKind =
  | (typeof QUESTION_KINDS)[number]
  | (typeof CONSOLIDATION_QUESTION_KINDS)[number];

export const PROJECT_LIFECYCLES = ['ongoing', 'oneoff'] as const;
export type ProjectLifecycle = (typeof PROJECT_LIFECYCLES)[number];

// waiting (대기): a plan answered 진행 안 함. Out of the open list and every count, not closed.
export const PROJECT_STATES = ['active', 'closing', 'paused', 'closed', 'waiting'] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];
