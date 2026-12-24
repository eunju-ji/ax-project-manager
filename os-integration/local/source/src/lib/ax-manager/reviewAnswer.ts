// Effects of a person's answer in the AX manager review box (design 11-1).
// Every change is made by the answering member and audited in history, so later
// automatic judgment treats the changed fields as human decisions.
import { randomUUID } from 'node:crypto';
import { consolidationReview, sourceGroup, type Snapshot } from './autoJudgment';
import { norm, str } from './judgmentChecks';
import {
  allowedChoices,
  inGroup,
  NOT_TEAM,
  PLAN_ONLY,
  PLAN_STOP,
  proposalChoices,
  type ProposalType,
  type Receipt,
} from './judgmentOutcome';
import type { ProjectState, QuestionKind } from './ledgerTypes';
import { mergeProjects, mergeTasks, moveTask, renameTask, setProjectState } from './projectOps';

type Row = Record<string, unknown>;
export type Ledger = Snapshot;
type Keyed = 'projects' | 'tasks' | 'worklogs' | 'links' | 'reviews' | 'sources' | 'suppressions';
const KEY: Record<Keyed, string> = {
  projects: 'project_id',
  tasks: 'task_id',
  worklogs: 'worklog_id',
  links: 'link_id',
  reviews: 'review_id',
  sources: 'source_key',
  suppressions: 'suppression_id',
};

export const failure = (message: string, status = 400) =>
  Object.assign(new Error(message), { status });

const seoulDay = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date(iso));

const liveTask = (t: Row) => !t.merged_into && !t.split_into && t.plan_source !== 'reference';

/** One answer's working copy, actor and audit trail. */
export class AnswerCtx {
  constructor(
    public data: Ledger,
    readonly actor: string,
    readonly now: string,
    readonly basis: unknown[],
  ) {}

  history(table: string, key: unknown, before: Row | null, after: Row | null, reason: string) {
    this.data.history.push({
      change_id: randomUUID(),
      entity_type: table,
      entity_id: key,
      actor_id: this.actor,
      applied_at: this.now,
      result: 'applied',
      before,
      after: after && structuredClone(after),
      basis: this.basis,
      reason,
    });
  }

  add(table: Keyed, fields: Row, reason = 'human classification decision') {
    const key = randomUUID(),
      row = { ...fields, [KEY[table]]: key, version: 1 };
    this.data[table].push(row);
    this.history(table, key, null, row, reason);
    return key;
  }

  update(table: Keyed, row: Row, fields: Row, reason: string) {
    const changed = Object.fromEntries(
      Object.entries(fields).filter(([k, v]) => JSON.stringify(row[k]) !== JSON.stringify(v)),
    );
    if (!Object.keys(changed).length) return;
    const before = Object.fromEntries(Object.keys(changed).map((k) => [k, row[k] ?? null]));
    Object.assign(row, changed, { version: Number(row.version || 1) + 1 });
    this.history(table, row[KEY[table]], before, changed, reason);
  }

  /** Deletes rows with an audit entry and a target suppression so judgment does not recreate
   * them. Unlike a manual removal it does not block the source: its other content still counts.
   * Every deleted row, link and added suppression is written to history. */
  remove(type: 'task' | 'worklog', ids: Set<unknown>, reason: string) {
    const table = type === 'task' ? 'tasks' : 'worklogs';
    for (const row of this.data[table].filter((r) => ids.has(r[KEY[table]]))) {
      const id = row[KEY[table]];
      this.add('suppressions', this.targetSuppression(type, id, false), reason);
      this.history(table, id, row, null, reason);
    }
    this.data[table] = this.data[table].filter((r) => !ids.has(r[KEY[table]]));
    this.dropLinks((l) => l.target_type === type && ids.has(l.target_id), reason);
  }

  dropLinks(match: (l: Row) => boolean, reason: string) {
    for (const l of this.data.links.filter(match))
      this.history('links', l.link_id, l, null, reason);
    this.data.links = this.data.links.filter((l) => !match(l));
  }

  /** Hides rows from the team views without deleting them. Releasing the suppression
   * (`released_at`) shows them again. `origin` names the answer so it can be released together. */
  hide(type: 'task' | 'worklog', ids: Set<unknown>, reason: string, origin?: unknown) {
    for (const id of ids)
      this.add(
        'suppressions',
        {
          ...this.targetSuppression(type, id, true),
          ...(origin ? { origin_review: origin, created_at: this.now } : {}),
        },
        reason,
      );
  }

  targetSuppression(type: 'task' | 'worklog', id: unknown, hidden: boolean): Row {
    return {
      target_type: type,
      target_id: id,
      scope: 'source',
      human_decision: true,
      released_at: null,
      source_keys: [],
      ...(hidden ? { hidden: true } : {}),
    };
  }

  suppressKeys(keys: unknown[], review: Row, group?: string) {
    this.add('suppressions', {
      scope: 'source',
      human_decision: true,
      released_at: null,
      source_keys: keys,
      ...(group ? { source_group: group, origin_review: review.review_id, created_at: this.now } : {}),
      target_type: 'review',
      target_id: review.review_id,
    });
  }

  findOrCreateProject(name: string) {
    const found = this.data.projects.filter(
      (p) =>
        !p.merged_into &&
        (norm(p.name) === norm(name) ||
          (Array.isArray(p.aliases) && p.aliases.some((a) => norm(str(a)) === norm(name)))),
    );
    if (found.length > 1) throw failure('프로젝트를 다시 선택하세요.', 409);
    return (
      str(found[0]?.project_id) ||
      this.add('projects', {
        name,
        kind: 'core',
        lifecycle: 'oneoff',
        state: 'active',
        created_at: this.now,
      })
    );
  }

  findOrCreateTask(project: string, title: string, description: unknown) {
    const matches = this.data.tasks.filter(
      (t) => t.project_id === project && norm(t.title) === norm(title) && liveTask(t),
    );
    if (matches.length > 1)
      throw failure('같은 이름의 업무가 있습니다. 연결할 업무를 선택하세요.', 409);
    return (
      str(matches[0]?.task_id) ||
      this.add('tasks', {
        project_id: project,
        title,
        description,
        assignee_id: 'unknown',
        category: '제작·구현',
        plan_source: 'activity',
        status: 'in_progress',
        created_at: this.now,
      })
    );
  }

  /** Confirms the question's evidence on a task as a human link. */
  attachEvidence(review: Row, target: string) {
    for (const evidence of (review.evidence ?? []) as Row[]) {
      const key = evidence.source_key;
      const blocked = this.data.suppressions.some(
        (s) =>
          !s.released_at &&
          s.scope !== 'work' &&
          (s.evidence_key === key || (Array.isArray(s.source_keys) && s.source_keys.includes(key))),
      );
      if (blocked) throw failure('팀원이 제외한 근거입니다.', 409);
      if (!this.data.sources.some((s) => s.source_key === key)) {
        const row = {
          source_key: key,
          title: evidence.service,
          uri: evidence.uri,
          kind: evidence.kind,
          service:
            evidence.service === 'Google Drive' ? 'drive' : String(evidence.service).toLowerCase(),
          created_at: evidence.date,
          availability: 'available',
          version: 1,
        };
        this.data.sources.push(row);
        this.history('sources', key, null, row, 'human classification decision');
      }
      const link = this.data.links.find(
        (l) => l.target_type === 'task' && l.target_id === target && l.evidence_key === key,
      );
      const decided = {
        human_decision: true,
        status: 'confirmed',
        decided_by: this.actor,
        decided_at: this.now,
      };
      if (link) this.update('links', link, decided, 'human classification decision');
      else
        this.add('links', {
          target_type: 'task',
          target_id: target,
          evidence_type: 'source',
          evidence_key: key,
          role: '참고',
          ...decided,
        });
    }
  }

  /** Receipts waiting on these questions, or every receipt of a source group. */
  settle(match: (r: Receipt) => boolean, outcome: 'linked' | 'ignored') {
    this.data.autoEvidence = (this.data.autoEvidence ?? []).map((r) => {
      if (!match(r)) return r;
      const { reviewId: _answered, reason: _old, ...rest } = r;
      return outcome === 'linked'
        ? { ...rest, outcome, sourceKey: r.sourceKey ?? r.key }
        : { ...rest, outcome, reason: 'not-team' };
    });
  }
}

export const sameSubject = (a: Row, b: Row) =>
  (a.subject_id ?? null) === (b.subject_id ?? null) &&
  (a.subject_id != null || norm(a.proposed_project) === norm(b.proposed_project));

/** The source group an answer covers. A question asked when a sheet's tabs still shared the
 * file group is narrowed to its tab when all of its evidence comes from that one tab (D04). */
export function reviewGroup(review: Row): string {
  const stored = str(review.source_group);
  const groups = new Set(
    ((review.basis_links ?? []) as unknown[]).map((k) => sourceGroup(str(k))).filter(Boolean),
  );
  const [only] = groups;
  return groups.size === 1 && inGroup(only, stored) ? only : stored;
}

/** Open questions answered together: same source group, kind and subject. */
export function siblings(data: Ledger, review: Row): Row[] {
  if (consolidationReview(review)) return [review];
  const group = reviewGroup(review);
  return data.reviews.filter(
    (r) =>
      r === review ||
      (r.kind === 'classification' &&
        r.team_safe === true &&
        r.status === 'open' &&
        reviewGroup(r) === group &&
        r.question_kind === review.question_kind &&
        sameSubject(r, review)),
  );
}

/** The fixed answers of the question's kind or proposal. Stored model choices are not used. */
export function choicesOf(review: Row): string[] {
  return allowedChoices(review.question_kind, review.proposed_action);
}

function subjectTask(ctx: AnswerCtx, review: Row) {
  const task =
    review.subject_type === 'task'
      ? ctx.data.tasks.find((t) => t.task_id === review.subject_id && liveTask(t))
      : undefined;
  if (review.subject_type === 'task' && !task) throw failure('이미 변경된 태스크입니다.', 409);
  return task;
}

// 진행 중 marks the plan as under way (D01). An in-progress task is not asked the seven-day
// question; plan_confirmed_at only dates the answer, so a task set back to planned later is
// checked from that day. 계속 예정 keeps the plan and restarts its seven-day check.
const PROGRESS: Record<string, (ctx: AnswerCtx, task: Row) => void> = {
  '진행 중': (ctx, t) =>
    ctx.update(
      'tasks',
      t,
      { status: 'in_progress', plan_confirmed_at: ctx.now },
      '검토 답변: 진행 중',
    ),
  취소: (ctx, t) => ctx.update('tasks', t, { status: 'cancelled' }, '검토 답변: 취소'),
  '계속 예정': (ctx, t) =>
    ctx.update('tasks', t, { plan_confirmed_at: ctx.now }, '검토 답변: 계속 예정'),
};

function progress(ctx: AnswerCtx, review: Row, choice: string) {
  const task = subjectTask(ctx, review);
  if (task) PROGRESS[choice]?.(ctx, task);
}

const validDay = (v: unknown) => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? (s.includes('T') ? seoulDay(s) : s.slice(0, 10)) : '';
};

/** Default completion day (D09): the task's last visible work day, else the latest evidence
 * date of the question, else the day of the answer. The day can be edited in the task details. */
export function completionDay(ctx: AnswerCtx, review: Row, task: Row): string {
  const hidden = new Set(
    ctx.data.suppressions
      .filter((s) => s.hidden === true && !s.released_at && s.target_type === 'worklog')
      .map((s) => s.target_id),
  );
  const today = seoulDay(ctx.now);
  const latest = (values: unknown[]) =>
    values.map(validDay).filter((d) => d && d <= today).sort().at(-1);
  return (
    latest(
      ctx.data.worklogs
        .filter((w) => w.task_id === task.task_id && !hidden.has(w.worklog_id))
        .filter((w) => w.performed_at_precision !== 'unknown')
        .map((w) => w.performed_at),
    ) ??
    latest(((review.evidence ?? []) as Row[]).map((e) => e.date)) ??
    today
  );
}

function completion(ctx: AnswerCtx, review: Row, choice: string) {
  const task = subjectTask(ctx, review);
  if (!task) return;
  const done = choice === '완료';
  ctx.update(
    'tasks',
    task,
    {
      status: done ? 'completed' : 'in_progress',
      completed_at: done ? str(task.completed_at) || completionDay(ctx, review, task) : null,
    },
    '검토 답변: ' + choice,
  );
}

const CLOSE: Record<string, ProjectState> = {
  종료: 'closed',
  '계속 진행': 'active',
  보류: 'paused',
};

function closeProject(ctx: AnswerCtx, review: Row, choice: string) {
  const id = str(review.subject_id);
  if (review.subject_type === 'project' && id)
    ctx.data = setProjectState(ctx.data, id, CLOSE[choice], ctx.actor, ctx.now);
}

// Plan check on a one-off plan with no work. No answer creates work or a work day, and no
// task is completed or cancelled. 계속 예정 and 진행 중 restart the fourteen-day count from
// the answer day; 진행 안 함 moves the project to waiting (대기) and keeps its plan and history.
function planCheck(ctx: AnswerCtx, review: Row, choice: string) {
  const id = str(review.subject_id);
  const project = ctx.data.projects.find((p) => p.project_id === id && !p.merged_into);
  if (review.subject_type !== 'project' || !project)
    throw failure('이미 변경된 프로젝트입니다. 검토함을 다시 불러오세요.', 409);
  if (project.state !== 'active')
    throw failure('프로젝트 상태가 이미 바뀌었습니다. 검토함을 다시 불러오세요.', 409);
  if (choice === '계속 예정')
    ctx.update('projects', project, { plan_checked_at: ctx.now }, '검토 답변: 계속 예정');
  else if (choice === '진행 중')
    ctx.update('projects', project, { progress_confirmed_at: ctx.now }, '검토 답변: 진행 중');
  else if (choice === PLAN_STOP)
    ctx.data = setProjectState(ctx.data, id, 'waiting', ctx.actor, ctx.now, undefined, false, {
      fields: { waiting_reason: PLAN_STOP },
      reason: '검토 답변: ' + PLAN_STOP,
    });
}

/** Every evidence key that belongs to the questions' source group. */
function groupKeys(ctx: AnswerCtx, reviews: Row[], group: string) {
  const keys = new Set<string>();
  for (const r of reviews) {
    for (const k of (r.basis_links ?? []) as unknown[]) keys.add(str(k));
    for (const e of (r.evidence ?? []) as Row[]) keys.add(str(e.source_key));
  }
  for (const l of ctx.data.links)
    if (inGroup(str(l.evidence_key), group)) keys.add(str(l.evidence_key));
  for (const r of ctx.data.autoEvidence ?? []) if (inGroup(r.key, group)) keys.add(r.key);
  keys.delete('');
  return keys;
}

/** Rows whose every evidence link comes from the group. Rows without links are left alone. */
function onlyFrom(ctx: AnswerCtx, type: 'task' | 'worklog', keys: Set<string>) {
  const byTarget = new Map<unknown, string[]>();
  for (const l of ctx.data.links)
    if (l.target_type === type)
      byTarget.set(l.target_id, [...(byTarget.get(l.target_id) ?? []), str(l.evidence_key)]);
  return new Set(
    [...byTarget].filter(([, ks]) => ks.length && ks.every((k) => keys.has(k))).map(([id]) => id),
  );
}

function hiddenIds(data: Ledger, type: 'task' | 'worklog') {
  return new Set(
    data.suppressions
      .filter((s) => s.hidden === true && !s.released_at && s.target_type === type)
      .map((s) => s.target_id),
  );
}

// Worklogs only from the group, and tasks only from it whose work is all such worklogs.
function groupRows(ctx: AnswerCtx, keys: Set<string>) {
  const logs = onlyFrom(ctx, 'worklog', keys);
  const tasks = new Set(
    [...onlyFrom(ctx, 'task', keys)].filter((id) =>
      ctx.data.worklogs.every((w) => w.task_id !== id || logs.has(w.worklog_id)),
    ),
  );
  return { logs, tasks };
}

export const PLAN_REASON = '검토 답변: 계획일 뿐';

// The group's work becomes hidden plans (D05). Hidden, not deleted: releasing shows it again.
function planOnly(ctx: AnswerCtx, reviews: Row[], group: string, keys: Set<string>) {
  const logs = onlyFrom(ctx, 'worklog', keys);
  const affected = new Set(
    ctx.data.worklogs.filter((w) => logs.has(w.worklog_id)).map((w) => w.task_id),
  );
  for (const r of reviews) if (r.subject_type === 'task') affected.add(r.subject_id);
  ctx.hide('worklog', logs, PLAN_REASON, reviews[0].review_id);
  // Future work from this group is not recorded either; its plans still count.
  ctx.add(
    'suppressions',
    {
      scope: 'work',
      human_decision: true,
      released_at: null,
      source_group: group,
      source_keys: [],
      target_type: 'review',
      target_id: reviews[0].review_id,
      origin_review: reviews[0].review_id,
      created_at: ctx.now,
    },
    PLAN_REASON,
  );
  const hidden = hiddenIds(ctx.data, 'worklog');
  // A cancelled or completed task keeps its state; only its work is hidden.
  for (const t of ctx.data.tasks)
    if (
      affected.has(t.task_id) &&
      t.status !== 'cancelled' &&
      t.status !== 'completed' &&
      !ctx.data.worklogs.some((w) => w.task_id === t.task_id && !hidden.has(w.worklog_id))
    ) {
      const fields: Row = { status: 'planned' };
      if (!t.planned_reason) {
        fields.planned_reason = '검토에서 연결된 기록을 착수 전 계획으로 확인했습니다.';
        fields.planned_reason_source_key = null;
        fields.planned_judged_at = ctx.now;
      }
      ctx.update('tasks', t, fields, PLAN_REASON);
    }
}

// Hides only rows whose every evidence link is from the group. A worklog with outside or
// manual evidence stays visible, and so does any task that still has such a worklog.
function notTeam(ctx: AnswerCtx, reviews: Row[], group: string, keys: Set<string>) {
  const reason = '검토 답변: 이 팀 업무 아님';
  const { logs, tasks } = groupRows(ctx, keys);
  ctx.hide('worklog', logs, reason, reviews[0].review_id);
  ctx.hide('task', tasks, reason, reviews[0].review_id);
  // Rows that stay keep their other evidence. This group's links are rejected, not removed.
  for (const l of ctx.data.links)
    if (
      ((l.target_type === 'task' && !tasks.has(l.target_id)) ||
        (l.target_type === 'worklog' && !logs.has(l.target_id))) &&
      keys.has(str(l.evidence_key)) &&
      l.status === 'confirmed'
    )
      ctx.update(
        'links',
        l,
        { status: 'rejected', human_decision: true, decided_by: ctx.actor, decided_at: ctx.now },
        reason,
      );
  ctx.suppressKeys([...keys], reviews[0], group);
  ctx.settle((r) => keys.has(r.key) || inGroup(r.key, group), 'ignored');
  for (const r of ctx.data.reviews)
    if (r.status === 'open' && r.subject_type === 'task' && tasks.has(r.subject_id))
      ctx.update('reviews', r, { status: 'decided', decision: NOT_TEAM }, reason);
}

function sourceOwner(ctx: AnswerCtx, reviews: Row[], choice: string) {
  const group = reviewGroup(reviews[0]);
  const keys = groupKeys(ctx, reviews, group);
  if (choice === NOT_TEAM) return notTeam(ctx, reviews, group, keys);
  if (choice === PLAN_ONLY) planOnly(ctx, reviews, group, keys);
  const ids = new Set(reviews.map((r) => r.review_id));
  const linked = new Set(ctx.data.links.map((l) => l.evidence_key));
  ctx.settle((r) => ids.has(r.reviewId) && linked.has(r.sourceKey ?? r.key), 'linked');
}

/** What a source-owner answer would hide, shown on the card before answering (D04, D05).
 * Rows already hidden are not counted. */
export function answerImpact(dataset: object, review: Row) {
  const data = { ...(dataset as Ledger) };
  for (const t of ['tasks', 'worklogs', 'links', 'reviews', 'suppressions'] as const)
    data[t] ??= [];
  const ctx = new AnswerCtx(data, '', '', []);
  const keys = groupKeys(ctx, siblings(data, review), reviewGroup(review));
  const { logs, tasks } = groupRows(ctx, keys);
  const hiddenTasks = hiddenIds(data, 'task'),
    hiddenLogs = hiddenIds(data, 'worklog');
  const shown = (ids: Set<unknown>, hidden: Set<unknown>) =>
    [...ids].filter((id) => !hidden.has(id)).length;
  return {
    notTeam: { tasks: shown(tasks, hiddenTasks), worklogs: shown(logs, hiddenLogs) },
    planOnly: { worklogs: shown(onlyFrom(ctx, 'worklog', keys), hiddenLogs) },
  };
}

// Consolidation proposals: the first choice accepts the proposed change (D02).
function applyProposal(ctx: AnswerCtx, action: Row, choice: string) {
  const type = str(action.type) as ProposalType,
    ids = ((action.ids ?? []) as unknown[]).map(str),
    into = str(action.into);
  if (proposalChoices[type]?.[0] !== choice) return;
  const { actor, now } = ctx;
  if (type === 'merge_tasks') ctx.data = mergeTasks(ctx.data, ids, into, actor, now);
  else if (type === 'move_task')
    ctx.data = ids.reduce((d, id) => moveTask(d, id, into, actor, now), ctx.data);
  else if (type === 'rename_task')
    ctx.data = renameTask(ctx.data, ids[0], str(action.title), str(action.summary), actor, now);
  else ctx.data = ids.reduce((d, id) => mergeProjects(d, id, into, actor, now), ctx.data);
}

export type Target = { task_id?: string; project_id?: string };
const IGNORE = new Set(['무시', '제외', '이 팀 업무 아님']);

function projectByChoice(ctx: AnswerCtx, choice: string) {
  const found = ctx.data.projects.filter(
    (p) =>
      !p.merged_into &&
      (norm(p.name) === norm(choice) ||
        (Array.isArray(p.aliases) && p.aliases.some((a) => norm(str(a)) === norm(choice)))),
  );
  return found.length === 1 ? str(found[0].project_id) : '';
}

function chosenProject(ctx: AnswerCtx, id?: string) {
  if (!id) return '';
  if (!ctx.data.projects.some((p) => p.project_id === id && !p.merged_into))
    throw failure('프로젝트를 다시 선택하세요.', 409);
  return id;
}

// Picks the destination project for a choice, or '' to link to an existing task.
function destination(ctx: AnswerCtx, review: Row, choice: string, target: Target, home: string) {
  const named = projectByChoice(ctx, choice);
  if (named) return named;
  if (/새 프로젝트/.test(choice))
    return ctx.findOrCreateProject(str(review.proposed_project) || str(review.proposed_title));
  if (choice === '다른 프로젝트' || choice === '기존 프로젝트의 태스크') {
    const id =
      chosenProject(ctx, target.project_id) ||
      (choice === '기존 프로젝트의 태스크'
        ? projectByChoice(ctx, str(review.proposed_project))
        : '');
    if (!id) throw failure('옮길 프로젝트를 선택하세요.');
    return id;
  }
  if (choice === '별도 업무') {
    const id =
      chosenProject(ctx, target.project_id) ||
      home ||
      projectByChoice(ctx, str(review.proposed_project));
    if (!id) throw failure('업무를 둘 프로젝트를 선택하세요.');
    return id;
  }
  if (choice === '기존 업무에 연결') return '';
  throw failure('검토 응답을 확인하세요.');
}

// Returns the task the question's evidence now belongs to, if any.
function placement(ctx: AnswerCtx, review: Row, choice: string, target: Target): string | null {
  if (review.proposed_action && typeof review.proposed_action === 'object') {
    applyProposal(ctx, review.proposed_action as Row, choice);
    return null;
  }
  const ids = new Set([review.review_id]);
  if (IGNORE.has(choice)) {
    ctx.suppressKeys((review.basis_links ?? []) as unknown[], review);
    ctx.settle((r) => ids.has(r.reviewId), 'ignored');
    return null;
  }
  const task = subjectTask(ctx, review);
  const home = review.subject_type === 'project' ? str(review.subject_id) : str(task?.project_id);
  const project = destination(ctx, review, choice, target, home);
  let taskId: string;
  if (!project) {
    const chosen = target.task_id
      ? ctx.data.tasks.find((t) => t.task_id === target.task_id && liveTask(t))
      : task;
    if (!chosen) throw failure('연결할 업무를 다시 선택하세요.', target.task_id ? 409 : 400);
    taskId = str(chosen.task_id);
  } else if (task && choice !== '별도 업무') {
    ctx.data = moveTask(ctx.data, str(task.task_id), project, ctx.actor, ctx.now);
    taskId = str(task.task_id);
  } else taskId = ctx.findOrCreateTask(project, str(review.proposed_title), review.proposal);
  ctx.attachEvidence(review, taskId);
  ctx.settle((r) => ids.has(r.reviewId), 'linked');
  return taskId;
}

/** Applies one choice to the question and its open siblings, then records the decision. */
export function applyAnswer(ctx: AnswerCtx, reviewId: unknown, choice: string, target: Target) {
  const first = ctx.data.reviews.find((r) => r.review_id === reviewId)!;
  const group = siblings(ctx.data, first).map((r) => str(r.review_id));
  const current = () => ctx.data.reviews.filter((r) => group.includes(str(r.review_id)));
  const kind = first.question_kind as QuestionKind;
  const resolved = new Map<string, string | null>();
  if (kind === 'source-owner') sourceOwner(ctx, current(), choice);
  else
    for (const id of group) {
      const review = ctx.data.reviews.find((r) => r.review_id === id)!;
      if (kind === 'progress') progress(ctx, review, choice);
      else if (kind === 'completion') completion(ctx, review, choice);
      else if (kind === 'close-project') closeProject(ctx, review, choice);
      else if (kind === 'plan-check') planCheck(ctx, review, choice);
      else resolved.set(id, placement(ctx, review, choice, target));
    }
  for (const review of current()) {
    const before = structuredClone(review);
    // The answer covers the narrowed group (D04). Stored so a later record from another tab
    // of the file is not taken as already answered.
    const narrowed = consolidationReview(review) ? str(review.source_group) : reviewGroup(review);
    Object.assign(review, {
      ...(narrowed && narrowed !== review.source_group ? { source_group: narrowed } : {}),
      status: 'decided',
      decision: choice,
      answer: choice,
      ...(resolved.get(str(review.review_id))
        ? { resolved_task_id: resolved.get(str(review.review_id)) }
        : {}),
      version: Number(review.version || 1) + 1,
      decided_by: ctx.actor,
      decided_at: ctx.now,
    });
    ctx.history('reviews', review.review_id, before, review, 'human review answer');
  }
}
