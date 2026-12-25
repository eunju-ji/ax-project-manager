// End-of-round consolidation. After an account closes its collection round, each project
// it changed gets one model pass that proposes merges, moves, renames and closings.
// Stale plans and closing candidates are decided in code and run even without the model.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { requestModel } from './autoJudgmentModel';
import {
  guarded,
  hiddenTask,
  reviewFields,
  saveRow,
  type Row,
  type Snapshot,
} from './autoJudgment';
import { digest, secret, str } from './judgmentChecks';
import { proposalChoices, type ProposalType } from './judgmentOutcome';
import { JudgmentRejected } from './judgmentRejected';
import type { QuestionKind } from './ledgerTypes';
import {
  finalProject,
  mergeProjects,
  mergeTasks,
  moveTask,
  renameTask,
  resumeWaiting,
  setProjectState,
} from './projectOps';

export const AUTO_APPLY_CONFIDENCE = 0.8;
const DAY = 86_400_000;
const STALE_PLAN_DAYS = 7;
const IDLE_PROJECT_DAYS = 14;
const AUTOMATIC = 'system';
const PROGRESS_CHOICES = ['진행 중', '취소', '계속 예정'];

const ref = z.string().trim().min(1).max(120);
export const consolidation = z
  .object({
    actions: z
      .array(
        z
          .object({
            type: z.enum([
              'merge_tasks',
              'merge_projects',
              'move_task',
              'rename_task',
              'close_project',
            ]),
            ids: z.array(ref).min(1).max(12),
            into: ref.optional(),
            title: z.string().trim().min(1).max(120).optional(),
            summary: z.string().trim().min(1).max(160).optional(),
            confidence: z.number().min(0).max(1),
            reason: z.string().trim().min(1).max(200),
          })
          .strict(),
      )
      .max(24),
  })
  .strict();
export type ConsolidationAction = z.infer<typeof consolidation>['actions'][number];

const liveTask = (t: Row) => !t.merged_into && !t.split_into && t.plan_source !== 'reference';
const liveProject = (data: Snapshot, p: Row) =>
  !p.merged_into && !data.excluded?.projects?.includes(str(p.project_id));
const projectRow = (data: Snapshot, id: string) =>
  data.projects.find((p) => p.project_id === id && liveProject(data, p));
const tasksOf = (data: Snapshot, projectId: string) =>
  data.tasks.filter(
    (t) => t.project_id === projectId && liveTask(t) && !hiddenTask(data, t.task_id),
  );
const elapsed = (now: string, since: unknown) => Date.parse(now) - Date.parse(str(since));
const openQuestion = (data: Snapshot, kind: QuestionKind, subject: string) =>
  data.reviews.find(
    (r) => r.status === 'open' && r.question_kind === kind && r.subject_id === subject,
  );

const TASK_LIMIT = 60;
const ROTATING_TASKS = 20;

function selectTasks(data: Snapshot, projectId: string, tasks: Row[]) {
  if (tasks.length <= TASK_LIMIT) return { rows: tasks, nextCursor: undefined };
  const previous = [...data.runs].reverse().find((r) =>
    r.trigger === 'consolidate' && Object.prototype.hasOwnProperty.call(r.task_cursors ?? {}, projectId));
  const offset = Number((previous?.task_cursors as Row)?.[projectId] ?? 0) % tasks.length;
  const rotate = tasks.concat(tasks.slice(0, ROTATING_TASKS)).slice(offset, offset + ROTATING_TASKS);
  const byId = new Map(tasks.map((t) => [t.task_id, t]));
  const work = new Map(data.worklogs.map((w) => [w.worklog_id, w.task_id]));
  const selected = new Set<Row>();
  for (let i = data.history.length - 1; i >= 0 && selected.size < 20; i--) {
    const h = data.history[i];
    if (h.result === 'rejected') continue;
    const id = h.entity_type === 'tasks' ? h.entity_id :
      h.entity_type === 'worklogs' ? work.get(h.entity_id) : undefined;
    const t = byId.get(id);
    if (t) selected.add(t);
  }
  for (const t of rotate) selected.add(t);
  // Rare shared title words retrieve peers. Similarity alone never decides a merge.
  const terms = (t: Row) => new Set(str(t.title).normalize('NFKC').toLowerCase()
    .match(/[\p{L}\p{N}]{2,}/gu) ?? []);
  const focus = new Set([...selected].flatMap((t) => [...terms(t)]));
  const candidates = tasks.filter((t) => !selected.has(t)).map((t) => ({
    t, terms: [...terms(t)].filter((w) => focus.has(w)),
  }));
  const counts = new Map<string, number>();
  for (const c of candidates) for (const w of c.terms) counts.set(w, (counts.get(w) ?? 0) + 1);
  const scored = candidates.map((c) => ({
    t: c.t, score: c.terms.reduce((n, w) => n + 1 / counts.get(w)!, 0),
  })).sort((a, b) => b.score - a.score);
  return { rows: [...selected, ...scored.slice(0, TASK_LIMIT - selected.size).map((c) => c.t)],
    nextCursor: (offset + ROTATING_TASKS) % tasks.length };
}

// Stored summaries only. Source bodies never enter the consolidation prompt.
export function consolidationInput(data: Snapshot, projectIds: string[]) {
  const ids = new Set(projectIds.map((id) => finalProject(data, id)));
  const scoped = data.projects.filter((p) => ids.has(str(p.project_id)) && liveProject(data, p));
  return {
    projects: scoped.map((p) => {
      const { rows: tasks, nextCursor } = selectTasks(data, str(p.project_id), tasksOf(data, str(p.project_id)));
      const taskIds = new Set(tasks.map((t) => t.task_id));
      return {
        id: p.project_id,
        name: str(p.name).slice(0, 120),
        aliases: p.aliases ?? [],
        lifecycle: p.lifecycle,
        state: p.state,
        goal: str(p.description).slice(0, 200) || undefined,
        partial: nextCursor !== undefined,
        nextCursor,
        tasks: tasks.map((t) => ({
          id: t.task_id,
          title: str(t.title).slice(0, 120),
          summary: str(t.summary).slice(0, 160),
          status: t.status,
          start: t.start_date,
          due: t.due_date,
          assignedAt: t.assigned_at,
          completedAt: t.completed_at,
        })),
        work: data.worklogs
          .filter((w) => taskIds.has(w.task_id))
          .slice(-40)
          .map((w) => ({
            taskId: w.task_id,
            title: str(w.title).slice(0, 100),
            date: w.performed_at,
          })),
      };
    }),
    candidateProjects: [...new Set((data.autoProjectSignals ?? []).map((s) => s.name))].slice(-40),
    otherProjects: data.projects
      .filter((p) => !ids.has(str(p.project_id)) && liveProject(data, p))
      .slice(0, 100)
      .map((p) => ({
        id: p.project_id,
        name: str(p.name).slice(0, 120),
        aliases: p.aliases ?? [],
        goal: str(p.purpose || p.description).slice(0, 120) || undefined,
        kind: p.kind ?? 'core',
      })),
  };
}

// Only ids that were in this project's prompt can be acted on.
function valid(data: Snapshot, a: ConsolidationAction, projectId: string, input: ReturnType<typeof consolidationInput>) {
  const scope = input.projects.find((p) => p.id === projectId);
  if (!scope) return null;
  const shown = new Set(scope.tasks.map((t) => t.id));
  const projects = new Set([projectId, ...input.otherProjects.map((p) => p.id)]);
  const inProject = new Set(tasksOf(data, projectId).map((t) => str(t.task_id)));
  const ids = a.ids.filter((id) => id !== a.into);
  const text = [a.title, a.summary, a.reason].filter(Boolean).join('\n');
  if (!ids.length || secret.test(text)) return null;
  const tasksOk = ids.every((id) => shown.has(id) && inProject.has(id));
  const project = (id?: string) => !!id && projects.has(id) && !!projectRow(data, id);
  const hq = (id: string) => projectRow(data, id)?.kind === 'hq';
  switch (a.type) {
    case 'merge_tasks':
      return tasksOk && !!a.into && shown.has(a.into) && inProject.has(a.into) ? ids : null;
    case 'move_task':
      return tasksOk && project(a.into) && a.into !== projectId ? ids : null;
    case 'rename_task':
      return tasksOk && ids.length === 1 && a.title && a.summary ? ids : null;
    // An admin's 본부 프로젝트 can absorb others but is never merged away or closed automatically.
    case 'merge_projects':
      return !scope.partial && ids.every(project) && !ids.some(hq) && project(a.into) &&
        [...ids, a.into!].includes(projectId) &&
        [...ids, a.into!].every((id) => id === projectId || tasksOf(data, id).length <= TASK_LIMIT)
        ? ids
        : null;
    // A waiting project (진행 안 함) is already out of the open list; closing it is a person's call.
    case 'close_project':
      return !scope.partial && ids.length === 1 && ids[0] === projectId && project(projectId) &&
        !hq(ids[0]) && projectRow(data, projectId)?.state !== 'waiting' ? ids : null;
  }
}

function change(data: Snapshot, a: ConsolidationAction, ids: string[], now: string) {
  // The history names the change and the model's reason (D14).
  const note = '자동 처리: ' + a.reason;
  if (a.type === 'merge_tasks') return mergeTasks(data, ids, a.into!, AUTOMATIC, now, note);
  if (a.type === 'move_task')
    return ids.reduce((d, id) => moveTask(d, id, a.into!, AUTOMATIC, now, note), data);
  if (a.type === 'rename_task')
    return renameTask(data, ids[0], a.title!, a.summary!, AUTOMATIC, now, note);
  return ids.reduce((d, id) => mergeProjects(d, id, a.into!, AUTOMATIC, now, note), data);
}

const AUTO_ACTION_LIMIT = 200;

// A confident change is applied and listed in the review box as handled automatically. The
// values it replaced are kept so a person can undo a move or rename (D14).
function apply(data: Snapshot, a: ConsolidationAction, ids: string[], now: string, run?: string) {
  const task = (id: string) => data.tasks.find((t) => t.task_id === id);
  const before =
    a.type === 'move_task'
      ? Object.fromEntries(ids.map((id) => [id, { project_id: task(id)?.project_id ?? null }]))
      : a.type === 'rename_task'
        ? { [ids[0]]: { title: task(ids[0])?.title ?? null, summary: task(ids[0])?.summary ?? null } }
        : {};
  const record = {
    action_id: proposalKey(a, ids),
    type: a.type,
    ids,
    into: a.into,
    title: a.title,
    summary: a.summary,
    label: proposalTitle(data, a, ids),
    reason: a.reason,
    confidence: a.confidence,
    question_kind: a.type === 'merge_projects' ? 'new-project' : 'attribution',
    before,
    applied_at: now,
    run_id: run,
  };
  const next = change(data, a, ids, now);
  next.autoActions = [...(next.autoActions ?? []), record].slice(-AUTO_ACTION_LIMIT);
  return next;
}

function nameOf(data: Snapshot, id?: string) {
  if (!id) return '';
  const row =
    data.tasks.find((t) => t.task_id === id) ?? data.projects.find((p) => p.project_id === id);
  return str(row?.title ?? row?.name) || id;
}

function proposalTitle(data: Snapshot, a: ConsolidationAction, ids: string[]) {
  const names = ids.map((id) => nameOf(data, id)).join(', ');
  const into = nameOf(data, a.into);
  const title = {
    merge_tasks: `태스크 합치기: ${names} → ${into}`,
    merge_projects: `프로젝트 합치기: ${names} → ${into}`,
    move_task: `태스크 이동: ${names} → ${into}`,
    rename_task: `이름 변경: ${names} → ${a.title}`,
    close_project: `프로젝트 종료 확인: ${names}`,
  }[a.type];
  return title.slice(0, 120);
}

const reviewKey = (key: string) => 'RV-auto-' + digest(key);

// The same proposal always maps to the same review, so an answer is never overridden.
function proposalKey(a: ConsolidationAction, ids: string[]) {
  return reviewKey(
    JSON.stringify(['consolidate', a.type, [...ids].sort(), a.into ?? '', a.title ?? '']),
  );
}

type Evidence = {
  source_key: string;
  kind?: unknown;
  service?: unknown;
  uri?: unknown;
  date?: unknown;
};
const MAX_EVIDENCE = 5;

function evidenceRow(data: Snapshot, key: string): Evidence {
  const s = data.sources.find((row) => row.source_key === key);
  return { source_key: key, kind: s?.kind, service: s?.service, uri: s?.uri, date: s?.created_at };
}

// The most recent confirmed sources linked to these tasks or their work history.
export function taskEvidence(data: Snapshot, taskIds: string[]): Evidence[] {
  const tasks = new Set(taskIds);
  const worklogs = new Set(
    data.worklogs.filter((w) => tasks.has(str(w.task_id))).map((w) => w.worklog_id),
  );
  const keys = new Set(
    data.links
      .filter(
        (l) =>
          l.status === 'confirmed' &&
          ((l.target_type === 'task' && tasks.has(str(l.target_id))) ||
            (l.target_type === 'worklog' && worklogs.has(l.target_id))),
      )
      .map((l) => str(l.evidence_key))
      .filter(Boolean),
  );
  return [...keys]
    .map((key) => evidenceRow(data, key))
    .sort((a, b) => str(b.date).localeCompare(str(a.date)))
    .slice(0, MAX_EVIDENCE);
}

function involvedTasks(data: Snapshot, a: ConsolidationAction, ids: string[]) {
  if (a.type === 'merge_projects' || a.type === 'close_project')
    return data.tasks
      .filter(
        (t) =>
          [...ids, a.into].includes(str(t.project_id)) &&
          liveTask(t) &&
          !hiddenTask(data, t.task_id),
      )
      .map((t) => str(t.task_id));
  return [...ids, ...(a.type === 'merge_tasks' && a.into ? [a.into] : [])];
}

type Ask = {
  key: string;
  evidence: Evidence[];
  kind: QuestionKind;
  task?: string;
  project?: string;
  title: string;
  proposal: string;
  confidence: number;
  extra?: Row;
  choices?: string[];
};

// A question already asked under the same key (open or answered) is not asked again.
function ask(data: Snapshot, q: Ask, now: string, run?: string) {
  const key = q.key;
  if (data.reviews.some((r) => r.review_id === key)) return;
  const basis = q.evidence.map((e) => e.source_key);
  const fields = reviewFields({
    question: { kind: q.kind, choices: q.choices },
    group: 'consolidate:' + (q.task ?? q.project),
    task: q.task,
    project: q.project,
    title: q.title,
    proposal: q.proposal,
    basis,
    evidence: q.evidence,
    extra: q.extra,
  });
  saveRow(data, 'reviews', key, fields, {
    run,
    now,
    basis,
    confidence: q.confidence,
    reason: 'AX 관리장 회차 끝 정리',
  });
}

function askAbout(
  data: Snapshot,
  a: ConsolidationAction,
  ids: string[],
  now: string,
  run?: string,
) {
  const onProject = a.type === 'merge_projects' || a.type === 'close_project';
  const kind: QuestionKind =
    a.type === 'close_project'
      ? 'close-project'
      : a.type === 'merge_projects'
        ? 'new-project'
        : 'attribution';
  let next = structuredClone(data);
  ask(
    next,
    {
      key: proposalKey(a, ids),
      evidence: taskEvidence(data, involvedTasks(data, a, ids)),
      kind,
      task: onProject ? undefined : ids[0],
      project: onProject ? ids[0] : undefined,
      title: proposalTitle(data, a, ids),
      proposal: a.reason,
      confidence: a.confidence,
      // A proposal is answered by accepting it or keeping things as they are (D02).
      choices:
        a.type === 'close_project' ? undefined : [...proposalChoices[a.type as ProposalType]],
      extra: {
        proposed_action: { type: a.type, ids, into: a.into, title: a.title, summary: a.summary },
      },
    },
    now,
    run,
  );
  // A closing proposal is asked and the project waits in `closing` for the answer.
  if (a.type === 'close_project' && projectRow(next, ids[0])?.state === 'active')
    next = setProjectState(next, ids[0], 'closing', AUTOMATIC, now);
  return next;
}

const appliedBefore = (data: Snapshot, a: ConsolidationAction, ids: string[]) =>
  (data.autoActions ?? []).some((r) => r.action_id === proposalKey(a, ids));

const CHANGED_FIELDS: Partial<Record<ConsolidationAction['type'], string[]>> = {
  move_task: ['project_id'],
  rename_task: ['title', 'summary'],
};

function personPlaced(data: Snapshot, a: ConsolidationAction, ids: string[]) {
  const fields = CHANGED_FIELDS[a.type] ?? [];
  return ids.some((id) => {
    const t = data.tasks.find((row) => row.task_id === id);
    return !!t && fields.some((field) => guarded(data, t, 'tasks', field));
  });
}

export function applyConsolidation(
  data: Snapshot,
  actions: ConsolidationAction[],
  projectId: string,
  now: string,
  run?: string,
  input = consolidationInput(data, [projectId]),
): Snapshot {
  const partial = input.projects.some((p) => p.id === projectId && p.partial);
  const projectTaskIds = new Set(data.tasks.filter((t) => t.project_id === projectId).map((t) => t.task_id));
  let slots = 3 - data.reviews.filter((r) => r.status === 'open' && r.proposed_action &&
    projectTaskIds.has(r.subject_id)).length;
  let next = data;
  for (const a of actions) {
    const ids = valid(next, a, projectId, input);
    if (!ids) continue;
    // A change over a task a person edited is never applied automatically; it is asked instead.
    let personal = personPlaced(next, a, ids);
    if (a.type === 'merge_tasks') {
      const members = new Set([...ids, a.into!]);
      const overlaps = next.reviews.some((r) => {
        const prior = r.proposed_action as ConsolidationAction | undefined;
        return prior?.type === 'merge_tasks' && [prior.into, ...prior.ids]
          .filter((id) => id && members.has(id)).length >= 2;
      });
      if (overlaps) continue;
      personal ||= next.tasks.some((t) => members.has(str(t.task_id)) &&
        Object.keys(t).some((field) => guarded(next, t, 'tasks', field)));
    }
    if (partial && (slots <= 0 || a.confidence < AUTO_APPLY_CONFIDENCE)) continue;
    const confident = !partial && a.type !== 'close_project' && a.confidence >= AUTO_APPLY_CONFIDENCE;
    // A change applied before (even if undone) is not applied or asked again.
    if (confident && appliedBefore(next, a, ids)) continue;
    const automatic = confident && !personal;
    // A proposal already asked (open or answered) waits for, or keeps, the person's answer.
    if (automatic && next.reviews.some((r) => r.review_id === proposalKey(a, ids))) continue;
    if (partial) slots--;
    next = automatic ? apply(next, a, ids, now, run) : askAbout(next, a, ids, now, run);
  }
  return next;
}

const PLAN_CHECK_DAYS = 14;
const kstDay = (v: unknown) => {
  const s = str(v);
  if (!s || Number.isNaN(Date.parse(s))) return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(s)
    ? s
    : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date(s));
};
// Calendar days between two Korean dates (YYYY-MM-DD).
const dayGap = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const mdDay = (d: string) => Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10));

// A start date a person or a plan gave. A start filled from actual work (plan_basis
// '실제 작업일', auto_plan) is not a planned start.
function plannedStart(t: Row) {
  const start = kstDay(t.start_date);
  if (!start) return '';
  const auto = (t.auto_plan && typeof t.auto_plan === 'object' ? t.auto_plan : null) as Row | null;
  const filled = auto ? str(auto.start_date) : t.plan_basis === '실제 작업일' ? str(t.start_date) : '';
  return filled && filled === str(t.start_date) ? '' : start;
}

const visibleWork = (data: Snapshot, projectId: string) => {
  const taskIds = new Set(data.tasks.filter((t) => t.project_id === projectId).map((t) => t.task_id));
  const hidden = new Set(
    (data.suppressions ?? [])
      .filter((s) => s.hidden === true && !s.released_at && s.target_type === 'worklog')
      .map((s) => s.target_id),
  );
  return data.worklogs.filter(
    (w) => (w.project_id === projectId || taskIds.has(w.task_id)) && !hidden.has(w.worklog_id),
  );
};

// A person decided the state (an answer or a correction). Creating the project is not deciding it.
const stateSetByPerson = (data: Snapshot, p: Row) =>
  data.history.some(
    (h) =>
      h.entity_type === 'projects' &&
      h.entity_id === p.project_id &&
      h.actor_id !== 'system' &&
      h.result !== 'rejected' &&
      !!h.before &&
      JSON.stringify((h.before as Row).state) !== JSON.stringify((h.after as Row | null)?.state),
  );

// A one-off plan with no work recorded at all: no visible worklog (an undated one counts as
// work) and no completed task. 본부 프로젝트 are included.
function planOnlyProject(data: Snapshot, p: Row) {
  const projectId = str(p.project_id);
  if (!liveProject(data, p) || p.lifecycle !== 'oneoff' || p.state !== 'active') return null;
  if (stateSetByPerson(data, p)) return null;
  const tasks = tasksOf(data, projectId).filter((t) => t.status !== 'cancelled');
  if (!tasks.length || tasks.some((t) => t.status === 'completed')) return null;
  if (visibleWork(data, projectId).length) return null;
  return tasks;
}

// The day the plan check counts from: '' while a planned start is today or later, or when no
// date a plan or a person gave is known. Collection and judgment times never count.
export function planCheckBasis(p: Row, tasks: Row[], today: string) {
  const starts = tasks.map(plannedStart).filter(Boolean).sort();
  if (starts.length && today <= starts[0]) return '';
  return [
    ...tasks.flatMap((t) => [t.planned_reason_at, t.assigned_at, t.plan_confirmed_at, t.empty_work_ack_at]),
    p.plan_checked_at,
    p.progress_confirmed_at,
  ]
    .map(kstDay)
    .filter((d) => d && d <= today)
    .sort()
    .at(-1) ?? '';
}

const settle = (next: Snapshot, r: Row, now: string, run?: string) =>
  saveRow(
    next,
    'reviews',
    str(r.review_id),
    { status: 'resolved', decision: '근거 확인' },
    { run, now, basis: [], confidence: 1, reason: 'AX 관리장 회차 끝 정리' },
  );

function planEvidence(data: Snapshot, tasks: Row[]) {
  const keys = [
    ...new Set(
      tasks.flatMap((t) => [str(t.planned_reason_source_key), str(t.assignment_proof)]).filter(Boolean),
    ),
  ];
  const rows = keys.map((key) => evidenceRow(data, key));
  return (rows.length ? rows : taskEvidence(data, tasks.map((t) => str(t.task_id)))).slice(0, MAX_EVIDENCE);
}

// A one-off plan with no work for more than fourteen days after its last confirmed plan date
// (Korean calendar days) gets one plan-check question. An open one is settled once work, a
// newer plan date or another state makes it moot. Waits for the first backfill like stalePlans.
export function planChecks(data: Snapshot, now: string, backfillDone: boolean, run?: string) {
  // Work recorded by a person or shown again since the last round brings a waiting project back.
  let resumed = data;
  for (const p of data.projects) resumed = resumeWaiting(resumed, str(p.project_id), now);
  if (!backfillDone) return resumed;
  const next = structuredClone(resumed);
  const today = kstDay(now);
  for (const p of next.projects) {
    const projectId = str(p.project_id);
    const tasks = planOnlyProject(next, p);
    const basis = tasks ? planCheckBasis(p, tasks, today) : '';
    const due = !!basis && dayGap(basis, today) > PLAN_CHECK_DAYS;
    const open = next.reviews.filter(
      (r) => r.status === 'open' && r.question_kind === 'plan-check' && r.subject_id === projectId,
    );
    for (const r of open) if (!due) settle(next, r, now, run);
    if (!due || open.length) continue;
    // A question settled by evidence that later went away (hidden work, a moved start) is
    // asked again under the same basis day; an answered one is not.
    const keyOf = (n: number) =>
      reviewKey(JSON.stringify(n ? ['plan-check', projectId, basis, n] : ['plan-check', projectId, basis]));
    let n = 0;
    while (next.reviews.some((r) => r.review_id === keyOf(n) && r.status === 'resolved')) n++;
    ask(
      next,
      {
        key: keyOf(n),
        evidence: planEvidence(next, tasks!),
        kind: 'plan-check',
        project: projectId,
        title: ('계획 확인: ' + str(p.name)).slice(0, 120),
        proposal: `${mdDay(basis)} 계획 확인 후 ${dayGap(basis, today)}일 동안 작업 내역이 없습니다. 이 계획을 계속 추진하나요?`,
        confidence: 1,
        extra: { plan_basis_day: basis },
      },
      now,
      run,
    );
  }
  return next;
}

// Questions planned tasks that have had no evidence for seven days. Waits until every
// connected account finished its first backfill, so missing history is not mistaken for idleness.
// A waiting project is not asked, a one-off plan with no work is asked one plan-check instead,
// and a planned start today or later is waited for.
export function stalePlans(data: Snapshot, now: string, backfillDone: boolean, run?: string) {
  if (!backfillDone) return data;
  const next = structuredClone(data);
  const today = kstDay(now);
  const project = (t: Row) => data.projects.find((p) => p.project_id === t.project_id);
  for (const t of next.tasks) {
    if (!liveTask(t) || hiddenTask(data, t.task_id)) continue;
    const taskId = str(t.task_id);
    // An in-progress or completed task is not asked the seven-day question (an answer of
    // 진행 중 included); a progress question still open about it is settled.
    if (t.status === 'in_progress' || t.status === 'completed') {
      for (const r of next.reviews.filter(
        (r) => r.status === 'open' && r.question_kind === 'progress' && r.subject_id === taskId,
      ))
        saveRow(
          next,
          'reviews',
          str(r.review_id),
          { status: 'resolved', decision: '근거 확인' },
          {
            run,
            now,
            basis: [],
            confidence: 1,
            reason: 'AX 관리장 회차 끝 정리',
          },
        );
      continue;
    }
    const since = str(t.plan_confirmed_at) || str(t.assigned_at);
    if (t.status !== 'planned' || !since || !(elapsed(now, since) > STALE_PLAN_DAYS * DAY))
      continue;
    const home = project(t);
    // A waiting project and a one-off plan with no work (asked one plan check instead) get no
    // task progress question; one still open from before is settled.
    if (home?.state === 'waiting' || (home && planOnlyProject(data, home))) {
      for (const r of next.reviews.filter(
        (r) => r.status === 'open' && r.question_kind === 'progress' && r.subject_id === taskId,
      ))
        settle(next, r, now, run);
      continue;
    }
    const start = plannedStart(t);
    if (start && today <= start) continue;
    if (openQuestion(next, 'progress', taskId)) continue;
    ask(
      next,
      {
        key: reviewKey(JSON.stringify(['progress', taskId, since])),
        // The assignment that made this a plan is the evidence the person checks.
        evidence: str(t.assignment_proof)
          ? [evidenceRow(next, str(t.assignment_proof))]
          : taskEvidence(next, [taskId]),
        kind: 'progress',
        task: taskId,
        title: ('진행 확인: ' + str(t.title)).slice(0, 120),
        proposal: `배정 후 ${STALE_PLAN_DAYS}일 동안 작업 근거가 없습니다.`,
        confidence: 1,
        choices: PROGRESS_CHOICES,
      },
      now,
      run,
    );
  }
  return next;
}

// The last work day comes only from dated worklogs a person can see: an undated record or one
// a review answer hid is not work on that day.
function lastWork(data: Snapshot, projectId: string) {
  const taskIds = new Set(
    data.tasks.filter((t) => t.project_id === projectId).map((t) => t.task_id),
  );
  const hidden = new Set(
    (data.suppressions ?? [])
      .filter((s) => s.hidden === true && !s.released_at && s.target_type === 'worklog')
      .map((s) => s.target_id),
  );
  const dates = data.worklogs
    .filter((w) => w.project_id === projectId || taskIds.has(w.task_id))
    .filter((w) => w.performed_at_precision !== 'unknown' && !hidden.has(w.worklog_id))
    .map((w) => str(w.performed_at))
    .filter((d) => !Number.isNaN(Date.parse(d)))
    .sort();
  return dates.at(-1);
}

// A 본부 프로젝트 the system moved to `closing` before hq projects were excluded goes back to
// active and its closing question is settled. A state a person set is left alone.
function reopenHq(data: Snapshot, p: Row, now: string, run?: string): Snapshot {
  const projectId = str(p.project_id);
  if (p.state !== 'closing' || p.merged_into || guarded(data, p, 'projects', 'state')) return data;
  const next = setProjectState(data, projectId, 'active', AUTOMATIC, now);
  for (const r of next.reviews.filter(
    (r) => r.status === 'open' && r.question_kind === 'close-project' && r.subject_id === projectId,
  ))
    saveRow(
      next,
      'reviews',
      str(r.review_id),
      { status: 'resolved', decision: '근거 확인' },
      { run, now, basis: [], confidence: 1, reason: 'AX 관리장 회차 끝 정리' },
    );
  return next;
}

// One-off projects whose live tasks are all done, or idle for fourteen days, move to
// `closing` and get a close-project question. A state a person set is left alone. Only an
// admin closes a 본부 프로젝트 (hq), so it is never a candidate.
export function closeCandidates(data: Snapshot, now: string, run?: string): Snapshot {
  let next = structuredClone(data);
  for (const p of data.projects) {
    const projectId = str(p.project_id);
    if (p.kind === 'hq') {
      next = reopenHq(next, p, now, run);
      continue;
    }
    if (!liveProject(data, p)) continue;
    if (p.lifecycle !== 'oneoff' || p.state !== 'active') continue;
    if (guarded(data, p, 'projects', 'state')) continue;
    const tasks = tasksOf(data, projectId).filter((t) => t.status !== 'cancelled');
    if (!tasks.length) continue;
    const done = tasks.every((t) => t.status === 'completed');
    const last = lastWork(data, projectId);
    const idle = !!last && elapsed(now, last) > IDLE_PROJECT_DAYS * DAY;
    if (!done && !idle) continue;
    if (!openQuestion(next, 'close-project', projectId))
      ask(
        next,
        {
          key: reviewKey(JSON.stringify(['close-project', projectId, last ?? '', done])),
          evidence: taskEvidence(
            data,
            tasks.map((t) => str(t.task_id)),
          ),
          kind: 'close-project',
          project: projectId,
          title: ('프로젝트 종료 확인: ' + str(p.name)).slice(0, 120),
          proposal: done
            ? '남은 태스크가 모두 완료되었습니다.'
            : `마지막 작업 후 ${IDLE_PROJECT_DAYS}일이 지났습니다.`,
          confidence: 1,
        },
        now,
        run,
      );
    next = setProjectState(next, projectId, 'closing', AUTOMATIC, now);
  }
  return next;
}

const TABLES = [
  'projects',
  'tasks',
  'persons',
  'worklogs',
  'sources',
  'sourceEvents',
  'links',
  'reviews',
  'runs',
  'history',
  'suppressions',
] as const;
function withTables(data: Snapshot): Snapshot {
  const next = structuredClone(data);
  for (const t of TABLES) next[t] ??= [];
  return next;
}

// Projects touched by the automatic judgment runs of the round that started at `since`.
export function roundProjects(data: Snapshot, since: string | null): string[] {
  if (!since || !data.projects) return [];
  const runs = new Set(
    (data.runs ?? [])
      .filter((r) => r.trigger === 'team_auto' && str(r.collected_at) >= since)
      .map((r) => r.run_id),
  );
  const ids = new Set<string>();
  const taskProjects = new Map((data.tasks ?? []).map((t) => [t.task_id, t.project_id]));
  const workProjects = new Map((data.worklogs ?? []).map((w) =>
    [w.worklog_id, taskProjects.get(w.task_id) ?? w.project_id]));
  for (const h of data.history ?? []) {
    if (!runs.has(h.run_id) || h.result === 'rejected') continue;
    if (h.entity_type === 'worklogs') {
      const project = str(workProjects.get(h.entity_id));
      if (project) ids.add(project);
    }
    if (h.entity_type === 'projects') ids.add(str(h.entity_id));
    if (h.entity_type === 'tasks') {
      const project = str(taskProjects.get(h.entity_id));
      if (project) ids.add(project);
    }
  }
  return [...ids].map((id) => finalProject(data, id)).filter((id, i, all) => all.indexOf(id) === i);
}

// A model failure never fails the round: proposals are skipped and the code-only steps run.
export async function consolidate(
  data: Snapshot,
  projectIds: string[],
  now: string,
  backfillDone: boolean,
): Promise<Snapshot> {
  const run = randomUUID();
  const start = withTables(data);
  let next = structuredClone(start);
  let model: 'applied' | 'unavailable' | 'partial' = 'applied';
  const cursors: Record<string, number> = Object.create(null);
  for (const projectId of new Set(projectIds.map((id) => finalProject(start, id)))) {
    if (!projectRow(next, projectId)) continue;
    try {
      const input = consolidationInput(next, [projectId]);
      const result = await requestModel(
        'consolidate',
        input,
        consolidation,
      );
      next = applyConsolidation(next, result.actions, projectId, now, run, input);
      const cursor = input.projects[0].nextCursor;
      if (cursor !== undefined) cursors[projectId] = cursor;
    } catch (error) {
      console.warn('[ax-manager] 회차 끝 정리 AI 제안 건너뜀', projectId, String(error));
      if (error instanceof JudgmentRejected) {
        model = 'partial';
        continue;
      }
      model = 'unavailable';
      break;
    }
  }
  next = planChecks(
    stalePlans(closeCandidates(next, now, run), now, backfillDone, run),
    now,
    backfillDone,
    run,
  );
  if (!Object.keys(cursors).length && isDeepStrictEqual(next, start)) return data;
  next.runs.push({
    run_id: run,
    state: 'complete',
    trigger: 'consolidate',
    collected_at: now,
    consolidation: model,
    ...(Object.keys(cursors).length > 0 && { task_cursors: cursors }),
    model_provider: process.env.AX_MANAGER_AI_PROVIDER || 'ollama',
    rules_version: 'ax-team-v8',
  });
  return next;
}
