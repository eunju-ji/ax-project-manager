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
import { JudgmentRejected } from './judgmentRejected';
import type { QuestionKind } from './ledgerTypes';
import {
  finalProject,
  mergeProjects,
  mergeTasks,
  moveTask,
  renameTask,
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
const { fillCompletedPlans } = require('./upstream/server/core/correction.cjs') as {
  fillCompletedPlans: <T extends object>(data: T, now: string) => T;
};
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

// Stored summaries only. Source bodies never enter the consolidation prompt.
export function consolidationInput(data: Snapshot, projectIds: string[]): object {
  const ids = new Set(projectIds.map((id) => finalProject(data, id)));
  const scoped = data.projects.filter((p) => ids.has(str(p.project_id)) && liveProject(data, p));
  return {
    projects: scoped.map((p) => {
      const tasks = tasksOf(data, str(p.project_id));
      const taskIds = new Set(tasks.map((t) => t.task_id));
      return {
        id: p.project_id,
        name: str(p.name).slice(0, 120),
        aliases: p.aliases ?? [],
        lifecycle: p.lifecycle,
        state: p.state,
        goal: str(p.description).slice(0, 200) || undefined,
        tasks: tasks.slice(0, 60).map((t) => ({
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
function valid(data: Snapshot, a: ConsolidationAction, projectId: string) {
  const inProject = new Set(tasksOf(data, projectId).map((t) => str(t.task_id)));
  const ids = a.ids.filter((id) => id !== a.into);
  const text = [a.title, a.summary, a.reason].filter(Boolean).join('\n');
  if (!ids.length || secret.test(text)) return null;
  const tasksOk = ids.every((id) => inProject.has(id));
  const project = (id?: string) => !!id && !!projectRow(data, id);
  const hq = (id: string) => projectRow(data, id)?.kind === 'hq';
  switch (a.type) {
    case 'merge_tasks':
      return tasksOk && !!a.into && inProject.has(a.into) ? ids : null;
    case 'move_task':
      return tasksOk && project(a.into) && a.into !== projectId ? ids : null;
    case 'rename_task':
      return tasksOk && ids.length === 1 && a.title && a.summary ? ids : null;
    // An admin's 본부 프로젝트 can absorb others but is never merged away or closed automatically.
    case 'merge_projects':
      return ids.every(project) && !ids.some(hq) && project(a.into) && [...ids, a.into].includes(projectId)
        ? ids
        : null;
    case 'close_project':
      return ids.length === 1 && project(ids[0]) && !hq(ids[0]) ? ids : null;
  }
}

function apply(data: Snapshot, a: ConsolidationAction, ids: string[], now: string) {
  if (a.type === 'merge_tasks') return mergeTasks(data, ids, a.into!, AUTOMATIC, now);
  if (a.type === 'move_task')
    return ids.reduce((d, id) => moveTask(d, id, a.into!, AUTOMATIC, now), data);
  if (a.type === 'rename_task')
    return renameTask(data, ids[0], a.title!, a.summary!, AUTOMATIC, now);
  return ids.reduce((d, id) => mergeProjects(d, id, a.into!, AUTOMATIC, now), data);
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

export function applyConsolidation(
  data: Snapshot,
  actions: ConsolidationAction[],
  projectId: string,
  now: string,
  run?: string,
): Snapshot {
  let next = data;
  for (const a of actions) {
    const ids = valid(next, a, projectId);
    if (!ids) continue;
    const automatic = a.type !== 'close_project' && a.confidence >= AUTO_APPLY_CONFIDENCE;
    // A proposal already asked (open or answered) waits for, or keeps, the person's answer.
    if (automatic && next.reviews.some((r) => r.review_id === proposalKey(a, ids))) continue;
    next = automatic ? apply(next, a, ids, now) : askAbout(next, a, ids, now, run);
  }
  return next;
}

// Questions planned tasks that have had no evidence for seven days. Waits until every
// connected account finished its first backfill, so missing history is not mistaken for idleness.
export function stalePlans(data: Snapshot, now: string, backfillDone: boolean, run?: string) {
  if (!backfillDone) return data;
  const next = structuredClone(data);
  for (const t of next.tasks) {
    if (!liveTask(t) || hiddenTask(data, t.task_id)) continue;
    const taskId = str(t.task_id);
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

function lastWork(data: Snapshot, projectId: string) {
  const taskIds = new Set(
    data.tasks.filter((t) => t.project_id === projectId).map((t) => t.task_id),
  );
  const dates = data.worklogs
    .filter((w) => w.project_id === projectId || taskIds.has(w.task_id))
    .map((w) => str(w.performed_at))
    .filter((d) => !Number.isNaN(Date.parse(d)))
    .sort();
  return dates.at(-1);
}

// One-off projects whose live tasks are all done, or idle for fourteen days, move to
// `closing` and get a close-project question. A state a person set is left alone.
export function closeCandidates(data: Snapshot, now: string, run?: string): Snapshot {
  let next = structuredClone(data);
  for (const p of data.projects) {
    const projectId = str(p.project_id);
    if (!liveProject(data, p) || p.lifecycle !== 'oneoff' || p.state !== 'active') continue;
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
  for (const h of data.history ?? []) {
    if (!runs.has(h.run_id)) continue;
    if (h.entity_type === 'projects') ids.add(str(h.entity_id));
    if (h.entity_type === 'tasks') {
      const project = str(data.tasks?.find((t) => t.task_id === h.entity_id)?.project_id);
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
  for (const projectId of new Set(projectIds.map((id) => finalProject(start, id)))) {
    if (!projectRow(next, projectId)) continue;
    try {
      const result = await requestModel(
        'consolidate',
        consolidationInput(next, [projectId]),
        consolidation,
      );
      next = applyConsolidation(next, result.actions, projectId, now, run);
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
  next = stalePlans(closeCandidates(next, now, run), now, backfillDone, run);
  fillCompletedPlans(next, now);
  if (isDeepStrictEqual(next, start)) return data;
  next.runs.push({
    run_id: run,
    state: 'complete',
    trigger: 'consolidate',
    collected_at: now,
    consolidation: model,
    model_provider: process.env.AX_MANAGER_AI_PROVIDER || 'ollama',
    rules_version: 'ax-team-v7',
  });
  return next;
}
