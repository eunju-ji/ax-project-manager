// Undoing what the review box did: hidden material an admin shows again (D04, D05) and
// confident consolidation changes a member puts back (D14). Every change is audited.
import { z } from 'zod';
import { str } from './judgmentChecks';
import { NOT_TEAM, PLAN_ONLY, proposalChoices, type ProposalType } from './judgmentOutcome';
import { moveTask, renameTask } from './projectOps';
import {
  AnswerCtx,
  failure,
  PLAN_REASON,
  reviewGroup,
  sameSubject,
  type Ledger,
} from './reviewAnswer';

type Row = Record<string, unknown>;
const PLAN_ANSWERS = new Set([PLAN_ONLY, '계획일 뿐']);
const HIDING_ANSWERS = new Set([NOT_TEAM, ...PLAN_ANSWERS]);

function ledger(dataset: object): Ledger {
  const data = { ...(dataset as Ledger) };
  for (const t of ['tasks', 'worklogs', 'links', 'reviews', 'suppressions', 'history'] as const)
    data[t] ??= [];
  return data;
}

// Whether the suppression was added by this answer: created at its decision time by its member.
const addedBy = (data: Ledger, s: Row, review: Row) =>
  data.history.some(
    (h) =>
      h.entity_type === 'suppressions' &&
      h.entity_id === s.suppression_id &&
      !h.before &&
      h.applied_at === review.decided_at &&
      (!review.decided_by || h.actor_id === review.decided_by),
  );

// Suppressions one hiding answer added. Rows hidden before suppressions named their answer
// are matched by evidence (every link of the row is one of the answer's excluded keys) and
// by time, so another member's older hiding stays.
function answerSuppressions(data: Ledger, review: Row) {
  const id = review.review_id;
  const own = data.suppressions.filter(
    (s) => !s.released_at && (s.origin_review === id || (s.target_type === 'review' && s.target_id === id)),
  );
  const keys = new Set(
    own.flatMap((s) => (Array.isArray(s.source_keys) ? s.source_keys.map(str) : [])),
  );
  const legacy = keys.size
    ? data.suppressions.filter((s) => {
        if (s.released_at || s.hidden !== true || s.origin_review || own.includes(s)) return false;
        if (!addedBy(data, s, review)) return false;
        const links = data.links.filter(
          (l) => l.target_type === s.target_type && l.target_id === s.target_id,
        );
        return links.length > 0 && links.every((l) => keys.has(str(l.evidence_key)));
      })
    : [];
  return [...own, ...legacy];
}

/** Answers whose hiding is still in force, for the admin's '숨긴 자료' list. */
export function hiddenSources(dataset: object) {
  const data = ledger(dataset);
  return data.reviews
    .filter(
      (r) =>
        r.question_kind === 'source-owner' &&
        typeof r.answer === 'string' &&
        HIDING_ANSWERS.has(r.answer) &&
        !r.released_at,
    )
    .map((r) => ({ review: r, suppressions: answerSuppressions(data, r) }))
    .filter(({ suppressions }) => suppressions.length > 0)
    .map(({ review: r, suppressions }) => ({
      id: str(r.review_id),
      version: Number(r.version || 1),
      title: str(r.proposed_title),
      answer: PLAN_ANSWERS.has(str(r.answer)) ? PLAN_ONLY : NOT_TEAM,
      decidedAt: str(r.decided_at),
      tasks: suppressions.filter((s) => s.hidden === true && s.target_type === 'task').length,
      worklogs: suppressions.filter((s) => s.hidden === true && s.target_type === 'worklog').length,
    }))
    .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));
}

const releaseInput = z
  .object({
    entity: z.literal('hidden'),
    op: z.literal('release'),
    id: z.string().min(1).max(120),
    version: z.number().int().positive(),
  })
  .strict();

const RELEASE_REASON = '숨긴 자료 다시 보이기';

// Questions one answer decided together (same source group, kind and subject). Releasing the
// answer releases them all, so none of them keeps excluding new records of the group.
function answeredTogether(data: Ledger, review: Row) {
  const group = reviewGroup(review);
  return data.reviews.filter(
    (r) =>
      r === review ||
      (!r.released_at &&
        r.kind === review.kind &&
        r.question_kind === review.question_kind &&
        r.answer === review.answer &&
        r.decided_at === review.decided_at &&
        r.decided_by === review.decided_by &&
        reviewGroup(r) === group &&
        sameSubject(r, review)),
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Task fields a 계획 문서 answer changed, with the values they had before. A field changed
// again since (by a person or a later judgment) is left as it is now.
function planRestores(data: Ledger, review: Row) {
  const restores: { task: Row; fields: Row }[] = [];
  data.history.forEach((h, i) => {
    if (
      h.entity_type !== 'tasks' ||
      h.reason !== PLAN_REASON ||
      h.applied_at !== review.decided_at ||
      h.actor_id !== review.decided_by
    )
      return;
    const task = data.tasks.find((t) => t.task_id === h.entity_id);
    if (!task) return;
    const before = (h.before ?? {}) as Row,
      after = (h.after ?? {}) as Row;
    const touched = (field: string) =>
      data.history
        .slice(i + 1)
        .some(
          (l) =>
            l.entity_type === 'tasks' &&
            l.entity_id === h.entity_id &&
            !same((l.before as Row | null)?.[field], (l.after as Row | null)?.[field]),
        );
    const fields = Object.fromEntries(
      Object.keys(before)
        .filter((k) => same(task[k], after[k]) && !touched(k))
        .map((k) => [k, before[k] ?? null]),
    );
    if (Object.keys(fields).length) restores.push({ task, fields });
  });
  return restores;
}

/** Shows an answer's hidden rows again and lifts its block on the source group. Admin only.
 * Links the answer rejected on rows that stayed are confirmed again, tasks a 계획 문서 answer
 * made plans get their state back, and the questions answered with it are released too.
 * Returns null for other input. */
export function releaseHidden(dataset: object, input: unknown, actor: string, now: string, role: string) {
  if ((input as Row | null)?.entity !== 'hidden') return null;
  if (role !== 'admin') throw failure('관리자만 숨긴 자료를 다시 보이게 할 수 있습니다.', 403);
  const parsed = releaseInput.safeParse(input);
  if (!parsed.success) throw failure('다시 보일 자료를 확인하세요.');
  const ctx = new AnswerCtx(structuredClone(ledger(dataset)), actor, now, []);
  const review = ctx.data.reviews.find((r) => r.review_id === parsed.data.id);
  if (!review || review.released_at || Number(review.version || 1) !== parsed.data.version)
    throw failure('이미 바뀐 항목입니다. 목록을 다시 불러오세요.', 409);
  const restores = PLAN_ANSWERS.has(str(review.answer)) ? planRestores(ctx.data, review) : [];
  for (const s of answerSuppressions(ctx.data, review))
    ctx.update('suppressions', s, { released_at: now, released_by: actor }, RELEASE_REASON);
  const rejected = new Set(
    ctx.data.history
      .filter(
        (h) =>
          h.entity_type === 'links' &&
          h.applied_at === review.decided_at &&
          (h.after as Row | null)?.status === 'rejected' &&
          str(h.reason).startsWith('검토 답변: '),
      )
      .map((h) => h.entity_id),
  );
  for (const l of ctx.data.links)
    if (rejected.has(l.link_id) && l.status === 'rejected')
      ctx.update('links', l, { status: 'confirmed', decided_by: actor, decided_at: now }, RELEASE_REASON);
  for (const { task, fields } of restores) ctx.update('tasks', task, fields, RELEASE_REASON);
  for (const r of answeredTogether(ctx.data, review))
    ctx.update('reviews', r, { released_at: now, released_by: actor }, RELEASE_REASON);
  return { dataset: ctx.data, result: { ok: true, id: parsed.data.id, version: Number(review.version) } };
}

const UNDOABLE = new Set(['move_task', 'rename_task']);
const AUTO_LIST_LIMIT = 20;

/** Confident consolidation changes, newest first, for the review box's '자동 처리됨' list. */
export function autoActionItems(dataset: object) {
  const actions = ((dataset as Ledger).autoActions ?? []) as Row[];
  return actions
    .filter((a) => !a.undone_at)
    .slice(-AUTO_LIST_LIMIT)
    .reverse()
    .map((a) => ({
      id: str(a.action_id),
      title: str(a.label),
      reason: str(a.reason),
      appliedAt: str(a.applied_at),
      undoable: UNDOABLE.has(str(a.type)),
    }));
}

const undoInput = z
  .object({ entity: z.literal('auto-action'), op: z.literal('undo'), id: z.string().min(1).max(120) })
  .strict();

// Puts a move or rename back when nothing changed the task since. Merges are listed only.
function revert(ctx: AnswerCtx, action: Row) {
  const before = (action.before ?? {}) as Record<string, Row>;
  const ids = ((action.ids ?? []) as unknown[]).map(str);
  const task = (id: string) => ctx.data.tasks.find((t) => t.task_id === id);
  const changed = () => failure('그 뒤에 태스크가 바뀌어 되돌릴 수 없습니다.', 409);
  const note = '자동 처리 되돌리기';
  if (action.type === 'move_task') {
    for (const id of ids) {
      const t = task(id),
        home = str(before[id]?.project_id);
      if (!t || !home || t.project_id !== action.into) throw changed();
      const project = ctx.data.projects.find((p) => p.project_id === home);
      if (!project || project.merged_into)
        throw failure(
          '원래 프로젝트가 다른 프로젝트에 합쳐져 되돌릴 수 없습니다. 태스크 상세에서 프로젝트를 고르세요.',
          409,
        );
      ctx.data = moveTask(ctx.data, id, home, ctx.actor, ctx.now, note);
    }
    return;
  }
  const t = task(ids[0]),
    old = before[ids[0]];
  if (!t || !old || t.title !== action.title) throw changed();
  // A summary edited after the rename stays.
  const summary = same(t.summary, action.summary) ? str(old.summary) : str(t.summary);
  ctx.data = renameTask(ctx.data, ids[0], str(old.title), summary, ctx.actor, ctx.now, note);
}

/** Undoes a confident consolidation change. The change counts as answered '그대로 두기', so the
 * next round does not apply or ask it again. Returns null for other input. */
export function undoAutoAction(dataset: object, input: unknown, actor: string, now: string) {
  if ((input as Row | null)?.entity !== 'auto-action') return null;
  const parsed = undoInput.safeParse(input);
  if (!parsed.success) throw failure('되돌릴 항목을 확인하세요.');
  const ctx = new AnswerCtx(structuredClone(ledger(dataset)), actor, now, []);
  const actions = (ctx.data.autoActions ?? []) as Row[];
  const action = actions.find((a) => a.action_id === parsed.data.id);
  if (!action || action.undone_at) throw failure('이미 되돌린 항목입니다. 목록을 다시 불러오세요.', 409);
  if (!UNDOABLE.has(str(action.type)))
    throw failure('합치기는 되돌릴 수 없습니다. 태스크 상세에서 직접 고치세요.');
  revert(ctx, action);
  const keep = proposalChoices[action.type as ProposalType][1];
  const decided = {
    kind: 'classification',
    question_kind: action.question_kind,
    source_group: 'consolidate:' + str(((action.ids ?? []) as unknown[])[0]),
    subject_type: 'task',
    subject_id: ((action.ids ?? []) as unknown[])[0] ?? null,
    proposed_title: str(action.label),
    proposal: str(action.reason),
    proposed_action: {
      type: action.type,
      ids: action.ids,
      into: action.into,
      title: action.title,
      summary: action.summary,
    },
    team_safe: true,
    status: 'decided',
    decision: keep,
    answer: keep,
    decided_by: actor,
    decided_at: now,
    basis_links: [],
    evidence: [],
    review_id: action.action_id,
    version: 1,
  };
  if (!ctx.data.reviews.some((r) => r.review_id === action.action_id)) {
    ctx.data.reviews.push(decided);
    ctx.history('reviews', action.action_id, null, decided, '자동 처리 되돌리기');
  }
  ctx.data.autoActions = actions.map((a) =>
    a === action ? { ...a, undone_at: now, undone_by: actor } : a,
  );
  return { dataset: ctx.data, result: { ok: true, id: parsed.data.id, version: null } };
}
