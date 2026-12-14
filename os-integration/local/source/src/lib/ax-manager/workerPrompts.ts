// Bundled in the judgment worker image. A ticket names a kind; the worker never
// accepts prompt text from the OS, so only these bundled prompts can run.
import { rules } from './judgmentRules';
import { consolidateRules } from './consolidateRules';
import { cardRules } from './cardRules';

export const MODEL_TASKS = ['judgment', 'consolidate', 'card'] as const;
export type ModelTask = (typeof MODEL_TASKS)[number];

const prompts: Record<ModelTask, string> = {
  judgment: rules,
  consolidate: consolidateRules,
  card: cardRules,
};

export function isModelTask(kind: unknown): kind is ModelTask {
  return typeof kind === 'string' && (MODEL_TASKS as readonly string[]).includes(kind);
}

// An absent kind is an older OS ticket and means judgment. Unknown kinds are refused.
export function promptFor(kind: unknown): string | null {
  if (kind === undefined) return rules;
  return isModelTask(kind) ? prompts[kind] : null;
}
