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

export const QUESTION_KINDS = [
  'progress',
  'source-owner',
  'attribution',
  'new-project',
  'completion',
  'close-project',
] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

export const PROJECT_LIFECYCLES = ['ongoing', 'oneoff'] as const;
export type ProjectLifecycle = (typeof PROJECT_LIFECYCLES)[number];

export const PROJECT_STATES = ['active', 'closing', 'paused', 'closed'] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];
