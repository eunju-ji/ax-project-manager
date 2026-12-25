import { z } from 'zod';
import { canonicalChoice, HQ_PLAN_STOP_DENIED, PLAN_STOP } from './judgmentOutcome';
import { AnswerCtx, answerImpact, applyAnswer, choicesOf, failure, type Ledger } from './reviewAnswer';

type Row = Record<string, unknown>;
type Data = Record<
  'reviews' | 'projects' | 'tasks' | 'sources' | 'links' | 'history' | 'runs' | 'suppressions',
  Row[]
>;
const label = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((s) => !/\p{Cc}|-----BEGIN|(?:access_token|refresh_token|password)\s*=/iu.test(s));
const create = { decision: z.literal('생성'), title: label };
const fields = z.union([
  z.object({ decision: z.literal('제외') }).strict(),
  z.object({ decision: z.literal('연결'), task_id: label }).strict(),
  z.object({ ...create, project_id: label }).strict(),
  z.object({ ...create, project_name: label }).strict(),
]);
const inputSchema = z
  .object({
    entity: z.literal('review'),
    op: z.literal('decide'),
    id: label,
    version: z.number().int().positive(),
    fields,
  })
  .strict();
// A review-box answer picks one of the question's choices (design 11-1). An optional
// task or project names the destination when the choice itself does not.
const answerSchema = z
  .object({
    entity: z.literal('review'),
    op: z.literal('decide').optional(),
    id: label,
    version: z.number().int().positive(),
    choice: label,
    task_id: label.optional(),
    project_id: label.optional(),
  })
  .strict();
const MAX_EVIDENCE = 3;
const evidenceRefs = (data: Data, r: Row) =>
  (Array.isArray(r.evidence) ? (r.evidence as Row[]) : []).slice(0, MAX_EVIDENCE).map((e) => {
    const source = data.sources?.find((s) => s.source_key === e.source_key);
    // A source already in the team ledger is team-visible. Unconfirmed evidence stays in
    // the collecting account: only its service label is shown.
    return source
      ? { title: String(source.title || e.service || ''), url: String(source.uri ?? '') }
      : { title: String(e.service ?? ''), url: '' };
  });

/** Only generated, team-safe summaries are returned. Evidence details stay in the source account. */
export function classificationReviews(dataset: object) {
  const data = dataset as Data;
  return (data.reviews ?? [])
    .filter(
      (r) =>
        r.kind === 'classification' &&
        r.team_safe === true &&
        r.status === 'open' &&
        (!r.run_id ||
          data.runs?.some((run) => run.run_id === r.run_id && run.state === 'complete')),
    )
    .map((r) => {
      const projectId =
        r.subject_type === 'project'
          ? r.subject_id
          : r.subject_type === 'task'
            ? data.tasks?.find((t) => t.task_id === r.subject_id)?.project_id
            : undefined;
      const name =
        data.projects?.find((p) => p.project_id === projectId)?.name ?? r.proposed_project;
      return {
        id: String(r.review_id),
        version: Number(r.version || 1),
        status: 'open' as const,
        subjectType:
          r.subject_type === 'task' ? 'task' : r.subject_type === 'project' ? 'project' : 'team',
        subjectId: typeof r.subject_id === 'string' ? r.subject_id : null,
        title: String(r.proposed_title),
        proposal: String(r.proposal),
        projectName: typeof name === 'string' ? name : null,
        questionKind: typeof r.question_kind === 'string' ? r.question_kind : null,
        choices: typeof r.question_kind === 'string' ? choicesOf(r) : [],
        evidence: evidenceRefs(data, r),
        // A consolidation proposal applies its own change; the page must not ask for a target.
        hasProposal: !!r.proposed_action && typeof r.proposed_action === 'object',
        // What each hiding answer would hide, so the card can say so before answering (D04).
        ...(r.question_kind === 'source-owner' ? { impact: answerImpact(data, r) } : {}),
        // Only an admin may answer 진행 안 함 for a 본부 프로젝트; the card says so beforehand.
        ...(hqPlanCheck(data, r) ? { adminOnlyChoices: [PLAN_STOP] } : {}),
      };
    });
}

const hqPlanCheck = (data: Data, r: Row) =>
  r.question_kind === 'plan-check' &&
  r.subject_type === 'project' &&
  data.projects?.find((p) => p.project_id === r.subject_id)?.kind === 'hq';

/** Returns null for legacy tasks/worklogs/completion reviews, which use their own correction engine. */
export function resolveClassification(
  dataset: object,
  input: unknown,
  actor: string,
  now: string,
  role = 'member',
) {
  const header = z.object({ entity: z.literal('review'), id: z.string() }).safeParse(input);
  if (!header.success) return null;
  const original = (dataset as Data).reviews?.find(
    (r) => r.review_id === header.data.id && r.kind === 'classification' && r.team_safe === true,
  );
  if (!original) return null;
  if (input && typeof input === 'object' && 'choice' in input)
    return answer(dataset, original, input, actor, now, role);
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw failure('업무 확인 요청의 선택 내용을 확인하세요.');
  checkOpen(original, parsed.data.version);
  const ctx = context(dataset, original, actor, now);
  const data = ctx.data,
    decision = parsed.data.fields;
  const review = data.reviews.find((r) => r.review_id === original.review_id)!;
  let target: unknown = null;
  if (decision.decision === '제외') ctx.suppressKeys(ctx.basis, review);
  else {
    if (decision.decision === '연결') {
      const task = data.tasks.find(
        (t) =>
          t.task_id === decision.task_id &&
          !t.merged_into &&
          !t.split_into &&
          t.plan_source !== 'reference',
      );
      if (!task) throw failure('연결할 업무를 다시 선택하세요.', 409);
      target = task.task_id;
    } else {
      if (
        'project_id' in decision &&
        !data.projects.some((p) => p.project_id === decision.project_id)
      )
        throw failure('프로젝트를 다시 선택하세요.', 409);
      const project =
        'project_id' in decision
          ? decision.project_id
          : ctx.findOrCreateProject(decision.project_name);
      target = ctx.findOrCreateTask(project, decision.title, review.proposal);
    }
    ctx.attachEvidence(review, String(target));
  }
  Object.assign(review, {
    status: 'decided',
    decision: decision.decision,
    resolved_task_id: target,
    version: parsed.data.version + 1,
    decided_by: actor,
    decided_at: now,
  });
  ctx.history('reviews', review.review_id, original, review, 'human classification decision');
  return {
    dataset: data,
    result: { ok: true, id: parsed.data.id, version: parsed.data.version + 1 },
  };
}

function checkOpen(original: Row, version: number) {
  if (original.status !== 'open' || Number(original.version ?? 1) !== version)
    throw failure('다른 팀원이 이 항목을 먼저 확인했습니다.', 409);
}

function context(dataset: object, original: Row, actor: string, now: string) {
  const data = structuredClone(dataset) as Ledger;
  for (const t of [
    'projects',
    'tasks',
    'worklogs',
    'sources',
    'links',
    'history',
    'suppressions',
  ] as const)
    data[t] ??= [];
  return new AnswerCtx(
    data,
    actor,
    now,
    Array.isArray(original.basis_links) ? original.basis_links : [],
  );
}

function answer(dataset: object, original: Row, input: object, actor: string, now: string, role: string) {
  const parsed = answerSchema.safeParse(input);
  if (!parsed.success || typeof original.question_kind !== 'string')
    throw failure('검토 응답을 확인하세요.');
  checkOpen(original, parsed.data.version);
  // Old labels keep their meaning; anything else is not an answer to this question (D03).
  const choice = canonicalChoice(original.question_kind, original.proposed_action, parsed.data.choice);
  if (!choice)
    throw failure(
      '이 질문에서 고를 수 없는 답입니다. 검토함을 다시 불러와 ' + choicesOf(original).join(', ') + ' 중에서 고르세요.',
    );
  if (choice === PLAN_STOP && hqPlanCheck(dataset as Data, original) && role !== 'admin')
    throw failure(HQ_PLAN_STOP_DENIED, 403);
  const ctx = context(dataset, original, actor, now);
  const { task_id, project_id } = parsed.data;
  applyAnswer(ctx, original.review_id, choice, { task_id, project_id });
  return {
    dataset: ctx.data,
    result: { ok: true, id: parsed.data.id, version: parsed.data.version + 1 },
  };
}
