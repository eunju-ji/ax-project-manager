import { randomUUID } from 'node:crypto';
import type { Evidence } from './autoSources';
import { JudgmentRejected } from './judgmentRejected';
import { sameName, connectedPersonId } from './personNames';
import { requestJudgment, type Proof, type TaskDecision } from './autoJudgmentModel';
import type { ExclusionReason, QuestionKind } from './ledgerTypes';
import {
  allowsDate,
  planDecisionDay,
  canonicalRecord,
  checkOutput,
  checkProof,
  day,
  digest,
  invalid,
  kind,
  norm,
  reportFingerprint,
  secret,
  str,
  type Item,
} from './judgmentChecks';
import {
  defaultChoices,
  receiptOutcome,
  sourceGroup,
  sourceGroups,
  type Applied,
  type Question,
  type Receipt,
} from './judgmentOutcome';

import { resumeWaiting, setProjectState } from './projectOps';
import { roleRank } from './workCards';

export { sourceGroup };

// The projection also accepts older snapshots with additional tables and columns.
export type Row = Record<string, unknown>;
export type Table = 'projects' | 'persons' | 'tasks' | 'worklogs' | 'sources' | 'links' | 'reviews';
type ProjectSignal = { name: string; type: string; key: string; revision: string };
export type Snapshot = Record<
  Table | 'runs' | 'reviews' | 'sourceEvents' | 'history' | 'suppressions',
  Row[]
> & {
  autoEvidence?: Receipt[];
  autoProjectSignals?: ProjectSignal[];
  /** Confident consolidation changes applied without a question (D14). */
  autoActions?: Row[];
  workspacePersons?: { user_id: string; person_id: string }[];
  excluded?: { projects?: string[]; persons?: string[]; chat_spaces?: string[] };
};
const id = (prefix: string, ...parts: string[]) =>
  prefix + '-auto-' + digest(JSON.stringify(parts));
const rulesVersion = 'ax-team-v12';
const { performerIds } = require('./upstream/src/adapter.js') as { performerIds: (worklog: Row) => string[] };
const { fillPlansFromWork } = require('./upstream/server/core/correction.cjs') as {
  fillPlansFromWork: <T extends object>(data: T, now: string) => T;
};
type Credit = { key: string; revision: string; role: 'author' | 'assignee' };
function authoredWork(record: Item, title: string) {
  if (/^(github:commits?:|ai:)/.test(record.key)) return true;
  if (/^drive:[\w-]+:activity:/.test(record.key) && record.creator) return true;
  if (!/^(github:(doc|readme):|drive:[^:]+$)/.test(record.key)) return false;
  return (
    !/회의록|회의 기록|체크리스트|업무일지|업무보고|minutes/i.test(record.title) &&
    /문서화|문서 작성|작성|설계안|명세서|안내서|기준서|가이드|문서 수정|문서 정리/.test(title)
  );
}
function sourceCredit(
  record: Item,
  name: string | undefined,
  allowAssignee: boolean,
): Credit | null {
  const version = { key: record.key, revision: record.revision };
  if (allowAssignee && record.assignees)
    return name && record.assignees.includes(name) ? { ...version, role: 'assignee' } : null;
  const driveEvent = !allowAssignee && !name && /^drive:[\w-]+:activity:/.test(record.key);
  if ((name && name === record.actor) || driveEvent) return { ...version, role: 'author' };
  return null;
}
export const columns = {
  projects: 'project_id',
  persons: 'person_id',
  tasks: 'task_id',
  worklogs: 'worklog_id',
  sources: 'source_key',
  links: 'link_id',
  reviews: 'review_id',
};

// A GitHub repository and its README can share a URL. Only object-specific URLs identify aliases.
function sourceFor(data: Snapshot, r: Item) {
  return (
    data.sources.find((s) => s.source_key === r.key) ??
    (/^(drive:[^:]+$|github:(issue|pr|commits?):)/.test(r.key) && r.url
      ? data.sources.find((s) => s.uri === r.url)
      : undefined)
  );
}

const personName = (v: unknown) => str(v).normalize('NFKC').trim().toLowerCase();
// People known by a display name or one of their aliases (another script, a romanized
// spelling, an account login). The team has no namesakes, so a matching name is that person.
export function personsNamed(data: Snapshot, name: string) {
  return data.persons.filter(
    (p) =>
      !p.merged_into &&
      (sameName(p.display_name, name) ||
        (Array.isArray(p.aliases) && p.aliases.some((a) => sameName(a, name)))),
  );
}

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

// When a person last changed the field ('' if never).
export function personChangedAt(data: Snapshot, row: Row, table: Table, field: string) {
  const key = row[columns[table]];
  return data.history
    .filter(
      (h) =>
        h.entity_id === key &&
        h.entity_type === table &&
        h.actor_id !== 'system' &&
        h.result !== 'rejected' &&
        JSON.stringify((h.before as Row | null)?.[field]) !==
          JSON.stringify((h.after as Row | null)?.[field]),
    )
    .map((h) => str(h.applied_at))
    .sort()
    .at(-1) ?? '';
}

// A review answer can hide a task reversibly (a 'hidden' target suppression).
export function hiddenTask(data: Snapshot, id: unknown) {
  return (data.suppressions ?? []).some(
    (s) => s.hidden === true && !s.released_at && s.target_type === 'task' && s.target_id === id,
  );
}

function visibleTask(data: Snapshot, t: Row) {
  return (
    !t.merged_into &&
    !hiddenTask(data, t.task_id) &&
    !t.split_into &&
    t.plan_source !== 'reference' &&
    !data.excluded?.projects?.includes(str(t.project_id)) &&
    !data.excluded?.persons?.includes(str(t.assignee_id))
  );
}
function runsComplete(data: Snapshot, t: Row) {
  return [t.run_id, t.created_run_id]
    .filter(Boolean)
    .every((k) => data.runs.some((r) => r.run_id === k && r.state === 'complete'));
}
function activeTask(data: Snapshot, t: Row) {
  return visibleTask(data, t) && runsComplete(data, t);
}

type TeamIdentity = { name: string; description?: string | null; historyStart?: string };

function modelContext(data: Snapshot, batch: Item[], team?: TeamIdentity) {
  const sourceKeys = batch.map((r) => sourceFor(data, r)?.source_key ?? r.key);
  const hints = batch.map((r) => projectHint(data, r.location));
  const copies = batch.map((record) => {
    const fingerprint = reportFingerprint(record);
    if (!fingerprint) return [];
    const keys = new Set(
      (data.autoEvidence ?? [])
        .filter((r) => r.key !== record.key && r.fingerprint === fingerprint)
        .map((r) => r.sourceKey ?? r.key),
    );
    return [
      ...new Set(
        data.links
          .filter(
            (l) =>
              l.status === 'confirmed' && l.target_type === 'task' && keys.has(str(l.evidence_key)),
          )
          .map((l) => str(l.target_id)),
      ),
    ];
  });
  const workTasks = new Map(data.worklogs.map((w) => [w.worklog_id, w.task_id]));
  const confirmed = data.links.filter((l) => l.status === 'confirmed');
  const linkedByRef = sourceKeys.map((key) => new Set(
    confirmed.filter((l) => l.evidence_key === key).map((l) =>
      l.target_type === 'worklog' ? workTasks.get(l.target_id) :
        l.target_type === 'task' ? l.target_id : undefined),
  ));
  const linked = new Set(linkedByRef.flatMap((ids) => [...ids]));
  const active = data.tasks.filter((t) => activeTask(data, t));
  const recentLogs = new Map<unknown, Row[]>();
  for (const log of data.worklogs) {
    const logs = recentLogs.get(log.task_id) ?? [];
    logs.push(log);
    if (logs.length > 3) logs.shift();
    recentLogs.set(log.task_id, logs);
  }
  const vocabulary = active.map((t) => profileTokens(t.title, t.summary,
    (recentLogs.get(t.task_id) ?? []).map((w) => w.title)));
  const frequency = new Map<string, number>();
  for (const words of vocabulary)
    for (const word of words) frequency.set(word, (frequency.get(word) ?? 0) + 1);

  // Rank each source separately. A crowded project or a long record must not
  // consume the shortlist before another source's best existing result is seen.
  const rankings = batch.map((r, ref) => {
    const words = profileTokens(r.title, r.text);
    return active.map((task, i) => {
      let overlap = 0;
      for (const word of vocabulary[i])
        if (words.has(word)) overlap += 1 + Math.log((active.length + 1) / frequency.get(word)!);
      const direct = linkedByRef[ref].has(task.task_id) || copies[ref].includes(str(task.task_id));
      const scope = hints[ref] === task.project_id;
      return { task, direct, scope, overlap };
    }).sort((a, b) => Number(b.direct) - Number(a.direct) ||
      Number(b.scope && b.overlap > 0) - Number(a.scope && a.overlap > 0) ||
      b.overlap - a.overlap || Number(b.scope) - Number(a.scope));
  });
  const selected = new Set<Row>();
  for (let i = 0; i < active.length && selected.size < 200; i++)
    for (const ranking of rankings) {
      selected.add(ranking[i].task);
      if (selected.size === 200) break;
    }
  const tasks = [...selected];
  const projectRank = new Map<unknown, number>();
  for (const [index, task] of tasks.entries())
    if (!projectRank.has(task.project_id)) projectRank.set(task.project_id, index);
  const directTasks = new Set<unknown>([...linked, ...copies.flat()]);
  const directProjects = new Set(tasks.filter((t) => directTasks.has(t.task_id)).map((t) => t.project_id));
  const words = profileTokens(batch.map((r) => r.title + ' ' + r.text));
  const projectScore = (p: Row) => [...profileTokens(p.name, p.aliases, p.goal, p.purpose)]
    .filter((w) => words.has(w)).length;
  const projects = data.projects
    .filter((p) => !p.merged_into && !data.excluded?.projects?.includes(str(p.project_id)))
    .sort((a, b) => Number(directProjects.has(b.project_id)) - Number(directProjects.has(a.project_id)) ||
      Number(hints.includes(str(b.project_id))) - Number(hints.includes(str(a.project_id))) ||
      (projectRank.get(a.project_id) ?? Infinity) - (projectRank.get(b.project_id) ?? Infinity) ||
      projectScore(b) - projectScore(a))
    .slice(0, 100);
  const admitted = new Set(projects.map((p) => p.project_id));
  const context = {
    historyStartKorea: team?.historyStart ? day(team.historyStart) : undefined,
    classificationPolicy:
      '모든 ref는 tasks의 proofs, ignored{ref,reason}, questions 중 하나에 넣는다. 기존 업무에 연결되면 tasks로 반영하고 담당자나 기한이 불명확하면 그 필드만 생략한다. 사람 이름은 persons의 표기를 그대로 쓴다. 기술적 오류는 보류나 제외 사유가 아니다.',
    team: team
      ? { name: str(team.name).slice(0, 120), description: str(team.description).slice(0, 400) }
      : undefined,
    candidateProjects: (data.autoProjectSignals ?? [])
      .slice(-80)
      .map((s) => ({ name: s.name, signal: s.type })),
    // Profiles let judgment match a project by what it is, not by its exact name.
    projects: projects.map((p) => projectProfile(data, p)),
    // Names only: connected person ids embed OS user ids and never leave the server.
    persons: [
      ...new Map(
        data.persons
          .filter((p) => !p.merged_into && !data.excluded?.persons?.includes(str(p.person_id)))
          .filter((p) => str(p.display_name))
          .map((p) => [
            str(p.display_name).slice(0, 120),
            Array.isArray(p.aliases) && p.aliases.length
              ? { name: str(p.display_name).slice(0, 120), aliases: p.aliases.map(str).slice(0, 5) }
              : { name: str(p.display_name).slice(0, 120) },
          ]),
      ).values(),
    ].slice(0, 100),
    tasks: tasks.filter((t) => admitted.has(t.project_id)).map((t): Row => ({
      id: t.task_id,
      project: t.project_id,
      title: str(t.title).slice(0, 120),
      summary: str(t.summary).slice(0, 160) || undefined,
      status: t.status,
      plan: t.plan_source,
      owner: data.persons.find((p) => p.person_id === t.assignee_id)?.display_name,
      stage: t.stage,
      start: t.start_date,
      due: t.due_date,
      eta: t.eta || undefined,
      completedAt: t.completed_at,
      sourceMatch: linked.has(t.task_id),
      logs: (recentLogs.get(t.task_id) ?? [])
        .map((w) => ({
          id: str(w.worklog_id),
          title: str(w.title).slice(0, 100),
          date: w.performed_at,
        })),
    })),
    records: batch.map((r, ref) => ({
      ref,
      sameReportTasks: copies[ref].filter((id) => tasks.some((t) => t.task_id === id)),
      type: r.key
        .split(':')
        .slice(0, r.key.startsWith('github:') ? 2 : 1)
        .join(':'),
      title: r.title,
      text: r.text,
      date: r.date,
      createdAt: r.createdAt,
      completedAt: r.completedAt,
      service: r.service,
      creator: r.creator?.name,
      actor: r.actor,
      assignees: r.assignees,
      location: r.location,
      projectHint: hints[ref],
    })),
  };
  // Evidence is always sent whole. Existing entities share their own budget so that large
  // records never push existing tasks out (a missing task is recreated under a new title).
  // Detail goes first: recent logs, then summaries, then the lowest-ranked tasks.
  const entitySize = () => JSON.stringify({ ...context, records: undefined }).length;
  const strip = (field: 'logs' | 'summary') => {
    for (let i = context.tasks.length - 1; i >= 0; i--)
      if (context.tasks[i][field] !== undefined) {
        delete context.tasks[i][field];
        return true;
      }
    return false;
  };
  while (entitySize() > ENTITY_BUDGET) {
    if (strip('logs') || strip('summary')) continue;
    if (context.candidateProjects.length) context.candidateProjects.shift();
    else {
      // Keep the project of every surviving task. Recompute after dropping a task:
      // its project may now be removable, freeing the next task's budget.
      const needed = new Set(context.tasks.map((t) => t.project));
      const spare = context.projects.findLastIndex((p) => !needed.has(p.id) && !hints.includes(str(p.id)));
      if (spare >= 0 && context.projects.length > 1) context.projects.splice(spare, 1);
      else if (context.tasks.length > Math.max(1, batch.length) && !directTasks.has(context.tasks.at(-1)!.id)) context.tasks.pop();
      else if (context.persons.length) context.persons.pop();
      else {
        const unused = context.projects.findLastIndex((p) => !needed.has(p.id));
        if (unused >= 0 && context.projects.length > 1) context.projects.splice(unused, 1);
        else if (context.tasks.length > 1) context.tasks.pop();
        else break;
      }
    }
  }
  const sentIds = new Set(context.tasks.map((t) => t.id));
  for (const record of context.records) record.sameReportTasks = record.sameReportTasks.filter((id) => sentIds.has(id));
  return context;
}

const ENTITY_BUDGET = 16_000;

export type JudgeOptions = { batchSize?: number; order?: 'role' };

const GENERIC = new Set(
  'ax 팀 프로젝트 업무 구축 개발 작업 정리 관리 운영 기획 검토 진행 2026 1차 2차 3차'.split(' '),
);
const profileTokens = (...values: unknown[]) =>
  new Set(
    values
      .flatMap((v) => (Array.isArray(v) ? v : [v]))
      .flatMap((v) => norm(v).match(/[\p{L}\d]+/gu) ?? [])
      .filter((w) => w.length >= 2 && !GENERIC.has(w)),
  );

function projectTasks(data: Snapshot, projectId: unknown) {
  return data.tasks.filter((t) => t.project_id === projectId && activeTask(data, t));
}

export function projectProfile(data: Snapshot, p: Row) {
  const tasks = projectTasks(data, p.project_id);
  const members = [
    ...new Set(
      tasks
        .map((t) => data.persons.find((x) => x.person_id === t.assignee_id)?.display_name)
        .filter(Boolean),
    ),
  ].slice(0, 5);
  return {
    id: p.project_id,
    name: str(p.name).slice(0, 120),
    kind: p.kind ?? 'core',
    aliases: p.aliases,
    goal: str(p.purpose || p.goal).slice(0, 160) || undefined,
    members: members.length ? members : undefined,
    tasks: tasks.length ? tasks.slice(-6).map((t) => str(t.title).slice(0, 60)) : undefined,
  };
}

// A proposed new project whose name is mostly made of words an existing project already
// uses (name, aliases, goal, task titles) is that project under another name.
export function sameProject(data: Snapshot, name: string): string | undefined {
  const words = profileTokens(name);
  if (words.size < 2) return undefined;
  const scored = data.projects
    .filter((p) => !p.merged_into && !data.excluded?.projects?.includes(str(p.project_id)))
    .map((p) => {
      const vocab = profileTokens(
        p.name,
        p.aliases,
        p.purpose,
        p.goal,
        projectTasks(data, p.project_id).map((t) => t.title),
      );
      const shared = [...words].filter((w) => vocab.has(w)).length;
      return { id: str(p.project_id), shared, score: shared / words.size };
    })
    .filter((c) => c.shared >= 2 && c.score >= 0.6)
    .sort((a, b) => b.score - a.score || b.shared - a.shared);
  if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) return undefined;
  return scored[0].id;
}

// A location (shared-drive folder, repository, chat space, AI workspace) that confirmed work
// has tied to exactly one project. Shared locations give no hint.
export function projectHint(data: Snapshot, location: string | undefined) {
  if (!location) return undefined;
  const owners = data.projects.filter(
    (p) =>
      !p.merged_into &&
      Array.isArray(p.locations) &&
      p.locations.includes(location) &&
      !data.excluded?.projects?.includes(str(p.project_id)),
  );
  return owners.length === 1 ? str(owners[0].project_id) : undefined;
}

// These suffixes describe work on the named result. Preserve every identity token
// in the base, including the customer, team, reporting period and version.
function phaseBase(value: unknown) {
  return norm(value).replace(/(?:\s+(?:초안|수정본|최종본|초안 작성|초안 수정|최종 확인))+$/u, '').trim();
}

const TASK_ACTION_WORDS = new Set('작성 수정 점검 정리 검토 보고 보고서 초안 최종본 완료 처리'.split(' '));
const titleTokens = (s: unknown) =>
  new Set(norm(s).match(/[\p{L}\d]+/gu) ?? []);

// Token overlap between two task titles (0..1). Numbered words (1차, 2팀, v2) must agree,
// so rounds and teams of the same kind of work stay separate deliverables.
export function titleSimilarity(a: unknown, b: unknown) {
  const x = titleTokens(a),
    y = titleTokens(b);
  if (!x.size || !y.size) return 0;
  const numbered = (s: Set<string>) => [...s].filter((w) => /\d/.test(w)).sort().join(' ');
  if (numbered(x) !== numbered(y)) return 0;
  // Different product or tool names (Browser Use / Computer Use) name different deliverables.
  const ownNames = (a: Set<string>, b: Set<string>) =>
    [...a].some((w) => /^[a-z]/.test(w) && !b.has(w));
  if (ownNames(x, y) && ownNames(y, x)) return 0;
  const base = phaseBase(a);
  if (base === phaseBase(b) && profileTokens(base).size >= 2) return 1;
  // A shared template must not substitute one named client/team for another.
  const identityWords = (s: Set<string>) => [...s].filter((w) => !TASK_ACTION_WORDS.has(w));
  if (identityWords(x).some((w) => !y.has(w)) && identityWords(y).some((w) => !x.has(w))) return 0;
  const scopeWords = (s: Set<string>) => [...s].filter((w) => /(?:팀|본부|고객사|법인|센터|기관)$/.test(w)).sort().join(' ');
  if (scopeWords(x) !== scopeWords(y)) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}

export const SIMILAR_TITLE = 0.6;

// The single active task in a project whose title clearly matches. Several close
// candidates return 'ambiguous' so a person picks the target.
export function similarTask(
  data: Snapshot,
  projectId: string,
  title: string,
): Row | 'ambiguous' | undefined {
  const scored = data.tasks
    .filter((t) => t.project_id === projectId && activeTask(data, t))
    .map((t) => ({ t, s: titleSimilarity(t.title, title) }))
    .filter((c) => c.s >= SIMILAR_TITLE)
    .sort((a, b) => b.s - a.s);
  if (!scored.length) return undefined;
  if (scored.length > 1 && scored[0].s - scored[1].s < 0.15) return 'ambiguous';
  return scored[0].t;
}

function suppressions(data: Snapshot) {
  const keys = new Set<unknown>(),
    targets = new Set<unknown>(),
    groups = new Set<unknown>();
  for (const s of data.suppressions) {
    // A 'work' suppression (answer: plan only) blocks work records, not the source.
    if (s.released_at || s.scope === 'work') continue;
    if (s.source_group) groups.add(s.source_group);
    targets.add(s.target_id);
    for (const k of [...(Array.isArray(s.source_keys) ? s.source_keys : []), s.evidence_key]) {
      if (!k) continue;
      keys.add(k);
      for (const e of data.sourceEvents) if (e.event_key === k) keys.add(e.source_key);
    }
  }
  return { keys, targets, groups };
}

// A person answered that this source group only holds plans: no work is recorded from it.
// A sheet tab is also blocked by an older answer about its whole file.
function workBlocked(data: Snapshot, key: unknown) {
  const groups = sourceGroups(str(key));
  return data.suppressions.some(
    (s) => !s.released_at && s.scope === 'work' && groups.includes(str(s.source_group)),
  );
}

type Audit = { run?: string; now: string; basis: string[]; confidence: number; reason?: string; override?: string[] };

// Answers that exclude a source's records from the team ledger.
const HIDING_ANSWERS = new Set(['무시', '제외', '이 팀 업무 아님']);

// Shared by automatic judgment and the end-of-round consolidation. Fields a person
// changed are kept; every applied change is audited in history.
export function saveRow(data: Snapshot, table: Table, key: string, fields: Row, audit: Audit) {
  const rows = data[table],
    column = columns[table];
  const before = rows.find((row) => row[column] === key);
  const updates = Object.fromEntries(
    Object.entries(fields).filter(
      ([k, v]) =>
        v !== undefined &&
        (!before ||
          (JSON.stringify(before[k]) !== JSON.stringify(v) &&
            (audit.override?.includes(k) || !guarded(data, before, table, k)))),
    ),
  );
  if (before && !Object.keys(updates).length) return before;
  const after = {
    ...(before ?? { [column]: key, run_id: audit.run }),
    ...updates,
    version: Number(before?.version || 0) + 1,
  };
  if (before) rows[rows.indexOf(before)] = after;
  else rows.push(after);
  // Old rows may contain service body/cache fields. Only audit columns this operation controls.
  const previous =
    before && Object.fromEntries(Object.keys(updates).map((k) => [k, before[k] ?? null]));
  data.history.push({
    change_id: randomUUID(),
    entity_type: table,
    entity_id: key,
    actor_id: 'system',
    applied_at: audit.now,
    result: 'applied',
    run_id: audit.run,
    reason: audit.reason ?? 'AX 팀 업무 자동 판별',
    basis: audit.basis,
    confidence: audit.confidence,
    before: previous ?? null,
    after: { ...updates },
  });
  return after;
}

// End-of-round consolidation questions are about ledger structure, not one source's
// classification. Source re-judgment never decides or reuses them.
export const consolidationReview = (r: Row) => str(r.source_group).startsWith('consolidate:');

// The one shape of an open, team-visible review question.
export function reviewFields(q: {
  question: Question;
  group: string;
  task?: string;
  project?: string;
  title: string;
  proposal: string;
  projectName?: string;
  basis: string[];
  evidence: Row[];
  extra?: Row;
}): Row {
  return {
    kind: 'classification',
    question_kind: q.question.kind,
    choices: q.question.choices ?? defaultChoices[q.question.kind],
    source_group: q.group,
    subject_type: q.task ? 'task' : q.project ? 'project' : 'team',
    subject_id: q.task ?? q.project ?? null,
    proposed_title: q.title,
    proposal: q.proposal,
    proposed_project: q.projectName,
    team_safe: true,
    status: 'open',
    basis_links: q.basis,
    evidence: q.evidence,
    ...q.extra,
  };
}

class Merge {
  constructor(
    readonly data: Snapshot,
    readonly batch: Item[],
    readonly run: string,
    readonly now: string,
  ) {}

  previousTitle(table: 'worklogs' | 'tasks', row: Row, title: string) {
    return this.data.history.some(
      (h) =>
        h.entity_type === table &&
        h.entity_id === row[columns[table]] &&
        norm((h.before as Row | null)?.title) === norm(title),
    );
  }

  remember(name: string, signals: NonNullable<TaskDecision['project']>['signals']) {
    const kept = (this.data.autoProjectSignals ??= []);
    for (const s of signals) {
      const r = this.batch[s.ref];
      if (
        !kept.some(
          (other) =>
            norm(other.name) === norm(name) && other.type === s.type && other.key === r.key,
        )
      )
        kept.push({ name, type: s.type, key: r.key, revision: r.revision });
    }
  }

  review(
    title: string,
    proposal: string,
    records: Item[],
    confidence: number,
    task?: string,
    project?: string,
    projectName?: string,
    question: Question = { kind: project || task ? 'attribution' : 'new-project' },
  ): string {
    const basis = [...new Set(records.map((r) => r.key))].sort();
    // Each kind has fixed answers. Choices the model wrote are not used (D03).
    const choices = defaultChoices[question.kind];
    // A private source's subject is never reused as a public review label.
    for (const value of [title, proposal, projectName, ...choices])
      if (value) {
        checkOutput(value, this.batch);
        if (records.some((r) => kind(r) === 'message' && norm(r.title) === norm(value)))
          throw invalid();
      }
    // A released hiding answer (the admin showed its rows again) is not reused; a new
    // question about the same records gets its own id.
    const released = this.data.reviews.find(
      (r) => r.review_id === id('RV', ...basis, norm(title)) && r.released_at,
    );
    const key = id('RV', ...basis, norm(title), ...(released ? [str(released.released_at)] : []));
    // Questions about different deliverables stay separate even from one source.
    const subject = task ?? project ?? null;
    const sameSubject = (r: Row) =>
      (r.subject_id ?? null) === subject &&
      (subject !== null || norm(r.proposed_project) === norm(projectName));
    const existing = this.data.reviews.find(
      (r) =>
        r.kind === 'classification' &&
        !consolidationReview(r) &&
        !r.released_at &&
        (r.review_id === key ||
          (sameSubject(r) &&
            Array.isArray(r.basis_links) &&
            r.basis_links.length === basis.length &&
            basis.every((k) => (r.basis_links as unknown[]).includes(k)))),
    );
    if (existing) return str(existing.review_id);
    const group = sourceGroup(basis[0]);
    // A person already answered this source's question. The answer stands for later revisions.
    // An answer about a whole sheet file, from before tabs were groups, covers its tabs. A
    // released hiding answer no longer applies.
    const groups = sourceGroups(basis[0]);
    const answered = this.data.reviews.find(
      (r) =>
        r.kind === 'classification' &&
        typeof r.answer === 'string' &&
        !r.released_at &&
        groups.includes(str(r.source_group)) &&
        r.question_kind === question.kind &&
        sameSubject(r),
    );
    if (answered) return str(answered.review_id);
    const evidence = records.map((r) => ({
      source_key: str(sourceFor(this.data, r)?.source_key) || r.key,
      kind: kind(r),
      service: r.service,
      uri: r.url,
      date: r.date,
    }));
    // One open question per source group, kind and subject. Later items from the source join it.
    const grouped = this.data.reviews.find(
      (r) =>
        r.kind === 'classification' &&
        r.status === 'open' &&
        r.team_safe === true &&
        r.source_group === group &&
        r.question_kind === question.kind &&
        sameSubject(r),
    );
    if (grouped) {
      const keys = [...new Set([...(grouped.basis_links as string[]), ...basis])].sort();
      const known = Array.isArray(grouped.evidence) ? (grouped.evidence as Row[]) : [];
      this.save(
        'reviews',
        str(grouped.review_id),
        {
          basis_links: keys,
          evidence: [
            ...known,
            ...evidence.filter((e) => !known.some((k) => k.source_key === e.source_key)),
          ],
        },
        keys,
        confidence,
      );
      return str(grouped.review_id);
    }
    this.save(
      'reviews',
      key,
      reviewFields({
        question: { kind: question.kind },
        group,
        task,
        project,
        title,
        proposal,
        projectName,
        basis,
        // These minimal service references stay server-side unless a human confirms the connection.
        evidence,
      }),
      basis,
      confidence,
    );
    return key;
  }

  /** A question a person already answered: apply the stored answer to these new records.
   * Returns null when the question is still open. */
  answered(reviewId: string, records: Item[]): Applied | null {
    const review = this.data.reviews.find((r) => r.review_id === reviewId);
    if (!review || review.status === 'open' || typeof review.answer !== 'string') return null;
    if (HIDING_ANSWERS.has(review.answer)) return { outcome: 'ignored', reason: 'not-team' };
    const target = str(review.resolved_task_id);
    const task =
      target && this.data.tasks.find((t) => t.task_id === target && activeTask(this.data, t));
    if (!task) return { outcome: 'ignored', reason: 'duplicate' };
    const basis = [...new Set(records.map((r) => r.key))];
    for (const r of records) this.link('task', target, r, basis, 1);
    return { outcome: 'linked' };
  }

  // A task with no owner takes the person who did most of its recorded work.
  ownerFromWork(taskKey: string, basis: string[], confidence: number) {
    const task = this.data.tasks.find((t) => t.task_id === taskKey);
    if (!task || (task.assignee_id && task.assignee_id !== 'unknown')) return;
    if (guarded(this.data, task, 'tasks', 'assignee_id')) return;
    const count = new Map<string, number>();
    for (const w of this.data.worklogs) {
      if (w.task_id !== taskKey) continue;
      for (const person of performerIds(w)) count.set(person, (count.get(person) ?? 0) + 1);
    }
    const top = [...count].sort((x, y) => y[1] - x[1])[0]?.[0];
    if (top) this.save('tasks', taskKey, { assignee_id: top }, basis, confidence);
  }

  // The connected member behind a record they authored, under their OS name.
  memberPerson(r: Item, confidence: number) {
    const m = r.member;
    if (!m?.author) return undefined;
    return this.person(m.name, [{ ...r, actor: m.name }], [r.key], confidence, true);
  }

  learnAlias(projectKey: string, name: string, basis: string[], confidence: number) {
    const project = this.data.projects.find((p) => p.project_id === projectKey);
    if (!project || norm(project.name) === norm(name)) return;
    const aliases = Array.isArray(project.aliases) ? project.aliases.map(str) : [];
    if (aliases.some((a) => norm(a) === norm(name))) return;
    this.save('projects', projectKey, { aliases: [...aliases, name].slice(-20) }, basis, confidence);
  }

  // Confirmed work teaches which locations a project uses (projectHint reads them back).
  learnLocations(projectKey: string, records: Item[], basis: string[], confidence: number) {
    const project = this.data.projects.find((p) => p.project_id === projectKey);
    if (!project) return;
    const known = Array.isArray(project.locations) ? project.locations.map(str) : [];
    const added = [...new Set(records.map((r) => str(r.location)).filter(Boolean))].filter(
      (l) => !known.includes(l),
    );
    if (added.length)
      this.save('projects', projectKey, { locations: [...known, ...added].slice(-60) }, basis, confidence);
  }

  save(table: Table, key: string, fields: Row, basis: string[], confidence: number, override?: string[]) {
    return saveRow(this.data, table, key, fields, {
      run: this.run,
      now: this.now,
      basis,
      confidence,
      override,
    });
  }

  person(
    name: string | undefined,
    records: Item[],
    basis: string[],
    confidence: number,
    workAuthor = false,
  ) {
    if (!name) return undefined;
    const matches = records.flatMap((record) => {
      const credit = sourceCredit(record, name, !workAuthor);
      if (!credit) return [];
      const uniqueRole =
        credit.role !== 'assignee' ||
        record.assignees?.filter((assignee) => assignee === name).length === 1;
      return [
        uniqueRole && record.member?.name === name && record.member[credit.role]
          ? record.member
          : null,
      ];
    });
    const member = matches[0];
    if (!matches.length) return undefined;
    if (!member && matches.every((match) => !match)) {
      const identities = records
        .filter((r) => sourceCredit(r, name, !workAuthor))
        .map((r) => {
          const assigned = !workAuthor && r.assignees?.includes(name);
          const principal = assigned
            ? r.assigneePrincipals?.[r.assignees!.indexOf(name)]
            : r.actorPrincipal;
          return id(
            'person-source',
            r.service,
            principal && principal !== 'self' ? principal : r.key + ':' + name,
          );
        });
      const key = identities[0];
      if (
        !key ||
        identities.some((identity) => identity !== key) ||
        this.data.excluded?.persons?.includes(key)
      )
        return undefined;
      const r = records.find((r) => sourceCredit(r, name, !workAuthor))!;
      const principal =
        !workAuthor && r.assignees?.includes(name)
          ? r.assigneePrincipals?.[r.assignees.indexOf(name)]
          : r.actorPrincipal;
      return this.sourcePerson(
        key,
        name,
        principal?.includes('@') ? principal : undefined,
        basis,
        confidence,
      );
    }
    if (!member || matches.some((match) => match?.userId !== member.userId)) return undefined;
    const key = connectedPersonId(this.data.persons, member.userId);
    if (this.data.excluded?.persons?.includes(key)) return undefined;
    const known = this.data.persons.find((p) => p.person_id === key);
    const aliases = [
      ...new Set(
        [...(Array.isArray(known?.aliases) ? known.aliases.map(str) : []), member.alias]
          .filter((a): a is string => !!a && personName(a) !== personName(member.name)),
      ),
    ];
    this.save(
      'persons',
      key,
      { display_name: key === 'person-os-' + member.userId ? member.name : known?.display_name ?? member.name, ...(aliases.length ? { aliases } : {}) },
      basis,
      confidence,
    );
    const mappings = (this.data.workspacePersons ??= []);
    const mapped = mappings.find((m) => m.user_id === member.userId);
    if (mapped) mapped.person_id = key;
    else mappings.push({ user_id: member.userId, person_id: key });
    this.absorbNamesakes(key, [member.name, ...aliases], basis, confidence);
    return key;
  }

  // An unconnected colleague is one person per email. Without an email, reuse the
  // team's only person with exactly the same display name; ambiguity keeps them apart.
  sourcePerson(
    key: string,
    name: string,
    email: string | undefined,
    basis: string[],
    confidence: number,
  ) {
    const emailDigest = email ? digest(email.trim().toLowerCase()) : undefined;
    if (!this.data.persons.some((p) => p.person_id === key)) {
      // The same email, else the same name or alias is the same person (no namesakes):
      // the connected member first, then the first person already known by that name.
      const named = personsNamed(this.data, name);
      const connected = new Set<unknown>((this.data.workspacePersons ?? []).map((m) => m.person_id));
      const target =
        (emailDigest ? this.data.persons.find((p) => !p.merged_into && p.email_digest === emailDigest) : undefined) ??
        named.find((p) => connected.has(p.person_id)) ??
        named[0];
      if (target) {
        const merged = str(target.person_id);
        return this.data.excluded?.persons?.includes(merged) ? undefined : merged;
      }
    }
    // A person merged into another resolves to the survivor.
    let survivor = key;
    for (let hop = 0; hop < 8; hop++) {
      const next = this.data.persons.find((p) => p.person_id === survivor)?.merged_into;
      if (!next) break;
      survivor = str(next);
    }
    if (survivor !== key) return this.data.excluded?.persons?.includes(survivor) ? undefined : survivor;
    this.save('persons', key, { display_name: name, email_digest: emailDigest }, basis, confidence);
    return key;
  }

  // Persons made from the member's name or alias before the member was known are the
  // member: their work moves over so one person shows up once.
  absorbNamesakes(key: string, names: string[], basis: string[], confidence: number) {
    const from = new Set<unknown>(
      names
        .flatMap((n) => personsNamed(this.data, n))
        .filter((p) => p.person_id !== key && !str(p.person_id).startsWith('person-os-'))
        .map((p) => p.person_id),
    );
    if (!from.size) return;
    for (const id of from) this.save('persons', str(id), { merged_into: key }, basis, confidence);
    for (const t of this.data.tasks) {
      const people = Array.isArray(t.assigned_person_ids) ? t.assigned_person_ids : [];
      const fields: Row = {};
      if (from.has(t.assignee_id) && !guarded(this.data, t, 'tasks', 'assignee_id')) fields.assignee_id = key;
      if (people.some((id) => from.has(id)))
        fields.assigned_person_ids = [...new Set(people.map((id) => (from.has(id) ? key : id)))];
      if (Array.isArray(t.auto_creator_ids) && t.auto_creator_ids.some(id => from.has(id)))
        fields.auto_creator_ids = [...new Set(t.auto_creator_ids.map(id => from.has(id) ? key : id))];
      if (Array.isArray(t.explicit_assignee_ids) && t.explicit_assignee_ids.some(id => from.has(id)))
        fields.explicit_assignee_ids = [...new Set(t.explicit_assignee_ids.map(id => from.has(id) ? key : id))];
      if (Object.keys(fields).length) this.save('tasks', str(t.task_id), fields, basis, confidence);
    }
    for (const w of this.data.worklogs) {
      if (Array.isArray(w.performer_ids) && w.performer_ids.some(id => from.has(id))) {
        const people = [...new Set(w.performer_ids.map(id => from.has(id) ? key : id))];
        this.save('worklogs', str(w.worklog_id), { performer_ids: people, performer_id: people[0] }, basis, confidence, ['performer_ids', 'performer_id']);
      } else if (from.has(w.performer_id) && !guarded(this.data, w, 'worklogs', 'performer_id'))
        this.save('worklogs', str(w.worklog_id), { performer_id: key }, basis, confidence);
    }
  }

  // A plan proof that names its assignee is an explicit assignment by that person's name.
  assignedPerson(action: TaskDecision, name: string, confidence: number) {
    const plan = action.plan;
    if (!plan || !name || (!plan.assignedAt && !plan.assignee && !plan.assignees?.length)) return undefined;
    if (!norm(plan.proof.quote).includes(norm(name))) return undefined;
    const r = this.batch[plan.proof.ref];
    checkOutput(name, this.batch);
    const source = {
      ...r,
      actor: name,
      actorPrincipal: undefined,
      member: undefined,
      assignees: undefined,
    };
    return this.person(name, [source], [r.key], confidence, true);
  }

  // New evidence on a closed project brings it back. This holds even if a person closed it.
  reopenProject(key: string) {
    if (this.data.projects.find((p) => p.project_id === key)?.state !== 'closed') return;
    const next = setProjectState(this.data, key, 'active', 'system', this.now, undefined, true);
    this.data.projects = next.projects;
    this.data.history = next.history;
  }

  // A waiting project comes back only with real dated work after it started waiting (projectOps).
  resumeWaiting(key: string) {
    const next = resumeWaiting(this.data, key, this.now);
    if (next === this.data) return;
    this.data.projects = next.projects;
    this.data.history = next.history;
  }

  // Follow project merges to the surviving project.
  mergedProject(key: string, explicit = false) {
    const seen = new Set<string>();
    let current = key;
    while (!seen.has(current)) {
      seen.add(current);
      const project = this.data.projects.find((p) => p.project_id === current);
      if (!project || (explicit && this.data.excluded?.projects?.includes(current))) throw invalid();
      if (!project.merged_into) return current;
      current = str(project.merged_into);
    }
    throw invalid();
  }

  // Follow merges to the surviving task, wherever it now lives.
  mergedTarget(t: Row) {
    let current = t;
    for (let hop = 0; hop < 8 && current.merged_into; hop++) {
      const next = this.data.tasks.find((dst) => dst.task_id === current.merged_into);
      if (!next) break;
      current = next;
    }
    return current;
  }

  // Any attached work starts a planned task, whichever account or page supplied it.
  startPlanned(taskKey: string, basis: string[], confidence: number) {
    const task = this.data.tasks.find((t) => t.task_id === taskKey);
    if (task?.status === 'planned' && !guarded(this.data, task, 'tasks', 'status'))
      this.save('tasks', taskKey, { status: 'in_progress' }, basis, confidence);
  }

  enrichMember(record: Item, receipt: Receipt, blocked: Set<unknown>) {
    const member = record.member;
    if (!receipt.sourceKey) return;
    const basis = [record.key];
    for (const link of this.data.links) {
      if (
        link.status !== 'confirmed' ||
        link.evidence_key !== receipt.sourceKey ||
        blocked.has(link.target_id)
      )
        continue;
      const isLog = link.target_type === 'worklog';
      if (!isLog && link.target_type !== 'task') continue;
      const table = isLog ? 'worklogs' : 'tasks',
        field = isLog ? 'performer_id' : 'assignee_id';
      const row = this.data[table].find((r) => r[columns[table]] === link.target_id);
      const task = isLog ? this.data.tasks.find((t) => t.task_id === row?.task_id) : row;
      if (
        !row ||
        !task ||
        !activeTask(this.data, task) ||
        blocked.has(task.task_id) ||
        guarded(this.data, row, table, field)
      )
        continue;
      if (this.data.excluded?.persons?.includes(str(row[field]))) continue;
      if (!isLog) {
        const creator = this.creator(record, 1);
        if (creator) {
          const ids = new Set(
            Array.isArray(row.assigned_person_ids) ? row.assigned_person_ids : [],
          );
          ids.add(creator);
          this.save(
            'tasks',
            str(row.task_id),
            {
              assigned_person_ids: [...ids],
              auto_creator_ids: [...new Set([...(Array.isArray(row.auto_creator_ids) ? row.auto_creator_ids : []), creator])],
              assignee_id:
                !row.assignee_id || row.assignee_id === 'unknown' ? creator : row.assignee_id,
            },
            basis,
            1,
          );
        }
      }
      const currentMapping = this.data.workspacePersons?.find((p) => p.person_id === row[field]);
      if (currentMapping) continue;
      const credit = row[isLog ? 'auto_performer_credit' : 'auto_assignee_credit'] as
        | Credit
        | null
        | undefined;
      if (
        (!row[field] || row[field] === 'unknown') &&
        isLog &&
        record.actor &&
        (authoredWork(record, str(row.title)) ||
          (credit?.role === 'author' &&
            credit.key === record.key &&
            credit.revision === record.revision))
      ) {
        const person = this.person(record.actor, [record], basis, 1, true);
        if (person)
          this.save(
            table,
            str(link.target_id),
            {
              [field]: person,
              auto_performer_credit: { key: record.key, revision: record.revision, role: 'author' },
            },
            basis,
            1,
          );
        continue;
      }
      // A name-only decision from an older snapshot cannot establish which role it credited.
      if (
        !credit ||
        credit.key !== record.key ||
        credit.revision !== record.revision ||
        !member?.[credit.role] ||
        (isLog && credit.role !== 'author') ||
        (credit.role === 'assignee' && record.assignees?.length !== 1)
      )
        continue;
      const person = this.person(member.name, [record], basis, 1, isLog);
      if (person) this.save(table, str(link.target_id), { [field]: person }, basis, 1);
    }
  }

  recordFileActivity(r: Item, receipt: Receipt | undefined, blocked: Set<unknown>) {
    if (
      !receipt?.sourceKey ||
      workBlocked(this.data, r.key) ||
      receipt.revision !== r.revision ||
      !(Number(r.driveFileBytes) > 0) ||
      !/^drive:[\w-]+$/.test(r.key) ||
      !r.createdAt ||
      !/\.(?:xlsx?|pptx?|docx?|pdf)$/i.test(r.title) ||
      /양식|템플릿|샘플|참고자료|template/i.test(r.title)
    )
      return;
    const linked = new Set(
      this.data.links
        .filter(
          (l) =>
            l.evidence_key === receipt.sourceKey &&
            l.status === 'confirmed' &&
            l.target_type === 'task' &&
            l.role === '산출물',
        )
        .map((l) => l.target_id),
    );
    const tasks = this.data.tasks.filter((t) => linked.has(t.task_id) && activeTask(this.data, t));
    if (tasks.length !== 1) return;
    const task = tasks[0];
    if (
      blocked.has(task.task_id) ||
      this.data.worklogs.some((w) => w.task_id === task.task_id) ||
      this.data.history.some(
        (h) =>
          h.entity_type === 'worklogs' && !h.after && (h.before as Row)?.task_id === task.task_id,
      )
    )
      return;
    // A reference document can be linked to a task. Require agreement with the deliverable title.
    const title = norm(r.title).replace(/[\s_.-]/g, '');
    const project = norm(
      str(this.data.projects.find((p) => p.project_id === task.project_id)?.name),
    ).replace(/[\s_.-]/g, '');
    const terms = str(task.title)
      .split(/[\s·]+/)
      .map(norm)
      .filter(
        (w) =>
          w.length >= 2 && !project.includes(w) && !['작성', '검증', '자료', '파일'].includes(w),
      );
    if (new Set(terms.filter((w) => title.includes(w))).size < 2) return;
    const modified = Date.parse(r.date) > Date.parse(r.createdAt);
    const when = modified ? r.date : r.createdAt;
    if (!Number.isFinite(Date.parse(when))) return;
    const person =
      modified && r.actor ? this.person(r.actor, [r], [r.key], 1, true) : this.creator(r, 1);
    const key = id('WL', str(task.task_id), r.key, when);
    const text = r.title + ' 파일 ' + (modified ? '수정' : '등록');
    this.save(
      'worklogs',
      key,
      {
        task_id: task.task_id,
        title: text,
        summary: text,
        performed_at: when,
        performed_at_precision: 'date',
        performer_id: person ?? 'unknown',
      },
      [r.key],
      1,
    );
    this.link('worklog', key, r, [r.key], 1);
    this.startPlanned(str(task.task_id), [r.key], 1);
    this.resumeWaiting(str(task.project_id));
  }

  creator(r: Item, confidence: number) {
    const name =
      r.creator?.name ??
      (/^drive:[\w-]+:activity:create$/.test(r.key) ? r.actor : undefined);
    if (!name) return undefined;
    const source = r.creator
      ? {
          ...r,
          actor: name,
          actorPrincipal: r.creator.principal,
          member: r.creator.userId
            ? { userId: r.creator.userId, name, author: true, assignee: false }
            : undefined,
        }
      : r;
    return this.person(name, [source], [r.key], confidence, true);
  }

  link(type: 'task' | 'worklog', target: string, r: Item, basis: string[], confidence: number) {
    const existing = sourceFor(this.data, r);
    const key = str(existing?.source_key) || r.key;
    if (!existing) {
      const srcKind = kind(r);
      // Chat titles can be generated from message text. Use a neutral service label for messages.
      const title =
        ['message', 'commit'].includes(srcKind) || !r.title || norm(r.title) === norm(r.text)
          ? r.service
          : r.title;
      this.save(
        'sources',
        key,
        {
          title,
          kind: srcKind,
          service: r.service === 'Google Drive' ? 'drive' : r.service.toLowerCase(),
          uri: r.url,
          created_at: r.date,
          availability: 'available',
        },
        basis,
        confidence,
      );
    }
    if (
      !this.data.links.some(
        (l) => l.target_type === type && l.target_id === target && l.evidence_key === key,
      )
    ) {
      this.save(
        'links',
        id('L', type, target, key),
        {
          target_type: type,
          target_id: target,
          evidence_key: key,
          evidence_type: 'source',
          status: 'confirmed',
          role: kind(r) === 'message' ? '참고' : '산출물',
          decided_at: this.now,
        },
        basis,
        confidence,
      );
    }
  }

  apply(
    action: TaskDecision,
    context: ReturnType<typeof modelContext>,
    blocked: Set<unknown>,
  ): Applied {
    const refs = new Set(action.proofs.map((p) => p.ref));
    const records = action.proofs.map((p) => checkProof(p, this.batch));
    const basis = [...new Set(records.map((r) => r.key))],
      confidence = action.confidence;
    const attached: Applied = { outcome: 'linked' };
    const ask = (kind: QuestionKind, task?: string, project?: string, name?: string): Applied => {
      const reviewId = this.review(
        action.title,
        action.summary,
        records,
        confidence,
        task,
        project,
        name,
        {
          kind,
        },
      );
      return this.answered(reviewId, records) ?? { outcome: 'question', reviewId };
    };
    const verify = (proof: Proof) => {
      if (!refs.has(proof.ref)) throw invalid();
      return checkProof(proof, this.batch);
    };
    for (const proof of [...(action.project?.signals ?? []), ...action.work.map((w) => w.proof)])
      verify(proof);
    if (action.completion) {
      const event = verify(action.completion.proof);
      if (!event.completedAt && !norm(event.text).includes(norm(action.completion.proof.quote)))
        throw invalid();
    }
    if (action.plan) {
      const { start, due, eta, assignedAt, proof } = action.plan,
        r = verify(proof);
      if (
        (!planDecisionDay(action.plan.decidedAt, proof, r) && !start && !due && !eta && !action.plan.wbsCode && !assignedAt && !action.plan.assignee && !action.plan.assignees?.length) ||
        (start && due && start > due) ||
        [start, due, eta, assignedAt].some((d) => d && !allowsDate(d, proof, r))
      )
        throw invalid();
      for (const field of [action.plan.wbsCode, ...(action.plan.groups ?? [])]) {
        if (field && ![r.title, r.text].some((s) => s.includes(field))) throw invalid();
        if (field) checkOutput(field, this.batch);
      }
    }
    for (const value of [
      action.title,
      action.summary,
      action.owner,
      action.project?.name,
      action.plan?.basis,
      action.plan?.weekly,
      action.plan?.assignee,
      ...(action.plan?.assignees ?? []),
      action.completion?.basis,
      ...action.work.flatMap((w) => [w.title, w.summary, w.actor]),
    ])
      if (value) checkOutput(value, this.batch);
    let task = this.data.tasks.find((t) => t.task_id === action.taskId && activeTask(this.data, t));
    if (action.taskId && (!task || !context.tasks.some((t) => t.id === action.taskId)))
      throw invalid();
    const sourceKeys = new Set(
      records.map((r) => str(sourceFor(this.data, r)?.source_key) || r.key),
    );
    if (!task && records.length === 1 && /^github:(issue|pr):/.test(records[0].key)) {
      const prior = this.data.links.filter(
        (l) =>
          l.target_type === 'task' &&
          l.status === 'confirmed' &&
          sourceKeys.has(str(l.evidence_key)),
      );
      const linked = this.data.tasks.filter(
        (t) => activeTask(this.data, t) && prior.some((l) => l.target_id === t.task_id),
      );
      if (linked.length === 1) task = linked[0];
    }
    const requestedProject = action.projectId ? this.mergedProject(action.projectId, true) : undefined;
    if (requestedProject && !context.projects.some((p) => p.id === requestedProject)) throw invalid();
    const humanTargets = new Set(
      this.data.links
        .filter(
          (l) =>
            l.human_decision === true &&
            l.target_type === 'task' &&
            l.status === 'confirmed' &&
            sourceKeys.has(str(l.evidence_key)),
        )
        .map((l) => l.target_id),
    );
    if (humanTargets.size) {
      // A person already connected this source. Their link stands as its outcome.
      if (humanTargets.size !== 1 || (task && !humanTargets.has(task.task_id))) return attached;
      task = this.data.tasks.find((t) => humanTargets.has(t.task_id) && activeTask(this.data, t));
      if (!task || (requestedProject && requestedProject !== task.project_id)) return attached;
    }
    // Records from one location that only one project uses belong to that project
    // when the model named none.
    const hinted = [...new Set(records.map((r) => projectHint(this.data, r.location)))];
    const locationProject =
      !task && !action.projectId && !action.project && hinted.length === 1 ? hinted[0] : undefined;
    let projectKey = str(task?.project_id) || requestedProject || locationProject;
    if (requestedProject && requestedProject !== projectKey) throw invalid();
    // Moderate evidence can attach to a known task, or establish a deliverable
    // in a known project when the source proves a plan or work actually done.
    const groundedInProject =
      !!(action.projectId || locationProject) && (!!action.plan || action.work.length > 0);
    const directMatch = !action.completion && (task || groundedInProject);
    if (confidence < (directMatch ? 0.7 : 0.8)) {
      if (task && action.completion && !guarded(this.data, task, 'tasks', 'status')) {
        const subject = str(task.task_id);
        const existing = this.data.reviews.find(
          (r) => r.kind === 'completion' && r.subject_id === subject,
        );
        if (existing) return { outcome: 'question', reviewId: str(existing.review_id) };
        this.save(
          'reviews',
          id('RV', subject),
          {
            kind: 'completion',
            subject_type: 'task',
            subject_id: subject,
            status: 'open',
            proposal: action.completion.basis,
            basis_links: basis,
          },
          basis,
          confidence,
        );
        return { outcome: 'question', reviewId: id('RV', subject) };
      }
      return action.project && !projectKey
        ? ask('new-project', undefined, undefined, action.project.name)
        : ask('attribution', str(task?.task_id) || undefined, projectKey || undefined);
    }
    let newProject = false;
    if (!projectKey && action.project) {
      const p = action.project;
      const matches = this.data.projects.filter(
        (row) =>
          !row.merged_into &&
          (norm(row.name) === norm(p.name) ||
            (Array.isArray(row.aliases) &&
              row.aliases.some((alias) => norm(str(alias)) === norm(p.name)))),
      );
      if (matches.length > 1) return ask('attribution', undefined, undefined, p.name);
      projectKey = str(matches[0]?.project_id);
      // Same goal under another name: attach to the existing project and remember the name.
      if (!projectKey) {
        const same = sameProject(this.data, p.name);
        if (same) {
          projectKey = same;
          this.learnAlias(same, p.name, basis, confidence);
        }
      }
      if (!projectKey) {
        const previous = (this.data.autoProjectSignals ?? []).filter(
          (s) => norm(s.name) === norm(p.name) && !basis.includes(s.key),
        );
        const types = new Set([...previous, ...p.signals].map((s) => s.type));
        const clearGoal =
          p.signals.some((s) => s.type === 'goal' || s.type === 'assignment') &&
          (!!action.plan || action.work.length > 0);
        if (
          !p.signals.length ||
          (!clearGoal &&
            (types.size < 2 ||
              previous.length + new Set(p.signals.map((s) => norm(s.quote))).size < 2))
        ) {
          this.remember(p.name, p.signals);
          return ask('new-project', undefined, undefined, p.name);
        }
        for (const key of previous.map((s) => s.key)) if (!basis.includes(key)) basis.push(key);
        projectKey = id('PR', norm(p.name));
        newProject = !this.data.projects.some((row) => row.project_id === projectKey);
        if (!newProject) {
          // A rename or merge can retire a project's name, but never its generated ID.
          projectKey = this.mergedProject(projectKey, true);
          if (!context.projects.some((project) => project.id === projectKey)) throw invalid();
        }
      }
    }
    if (!projectKey) return ask('new-project');
    if (!newProject) projectKey = this.mergedProject(projectKey);
    if (this.data.excluded?.projects?.includes(projectKey))
      return { outcome: 'ignored', reason: 'not-team' };
    if (!task) {
      const named = this.data.tasks.filter(
        (t) =>
          t.project_id === projectKey &&
          (norm(t.title) === norm(action.title) || this.previousTitle('tasks', t, action.title)),
      );
      const matches = [...new Set(named.map((t) => this.mergedTarget(t)))];
      if (matches.length > 1) return ask('attribution', undefined, projectKey);
      // A task from a run still in progress becomes visible later. Retry without a receipt.
      if (matches.some((t) => visibleTask(this.data, t) && !runsComplete(this.data, t)))
        return { outcome: 'retry' };
      if (matches.some((t) => !activeTask(this.data, t)))
        return ask('attribution', undefined, projectKey);
      task = matches[0];
      if (!task) {
        const similar = similarTask(this.data, projectKey, action.title);
        if (similar === 'ambiguous') return ask('attribution', undefined, projectKey);
        task = similar;
      }
      if (task && task.project_id !== projectKey) {
        projectKey = str(task.project_id);
        if (this.data.excluded?.projects?.includes(projectKey))
          return { outcome: 'ignored', reason: 'not-team' };
      }
    }
    const taskKey = str(task?.task_id) || id('T', projectKey, norm(action.title));
    // A person removed this task. Their decision stands for repeated evidence.
    if (blocked.has(taskKey)) return { outcome: 'ignored', reason: 'duplicate' };
    // Evidence is about to attach. Only now does a closed project come back.
    this.reopenProject(projectKey);
    let planDates = true;
    // A person's schedule stays until a source dated after their change states a new one.
    const planOverride: string[] = [];
    const planDate = action.plan ? str(verify(action.plan.proof).date) : '';
    const keepsPerson = (field: string, value: unknown) => {
      if (!task || !guarded(this.data, task, 'tasks', field)) return false;
      if (value && planDate > personChangedAt(this.data, task, 'tasks', field)) {
        planOverride.push(field);
        return false;
      }
      return true;
    };
    if (action.plan) {
      const start = keepsPerson('start_date', action.plan.start)
        ? task!.start_date
        : (action.plan.start ?? task?.start_date);
      const due = keepsPerson('due_date', action.plan.due)
        ? task!.due_date
        : (action.plan.due ?? task?.due_date);
      // Human-set dates win. Drop the model's conflicting dates and apply the rest.
      if (start && due && str(start) > str(due)) planDates = false;
    }
    if (newProject && action.project)
      this.save(
        'projects',
        projectKey,
        {
          name: action.project.name,
          kind: action.project.kind,
          lifecycle:
            action.project.lifecycle ?? (action.project.kind === 'ops' ? 'ongoing' : 'oneoff'),
          state: 'active',
        },
        basis,
        confidence,
      );
    const creators = records
      .map((r) => this.creator(r, confidence))
      .filter((p): p is string => !!p);
    // An explicit assignment names the owner. A note's creator only joins assigned_person_ids.
    const planNames = [...new Set([action.plan?.assignee, ...(action.plan?.assignees ?? [])].filter((name): name is string => !!name))];
    if (!planNames.length && action.plan?.assignedAt && action.owner) planNames.push(action.owner);
    const planAssignees = planNames.map(name => this.assignedPerson(action, name, confidence)).filter((id): id is string => !!id);
    const assigned = planAssignees[0];
    // Without an assignment or a named owner, the connected member who made or edited the
    // evidence (AI chat, a file, a commit) is the owner rather than leaving it unknown.
    // An explicit assignment (issue assignees) decides on its own, even when it names an outsider.
    const assignmentNamed = records.some((r) => r.assignees?.length);
    const ownWork = assignmentNamed
      ? undefined
      : records.find((r) => r.member?.author && authoredWork(r, action.work[0]?.title ?? action.title)) ??
      records.find((r) => r.member?.author);
    const owner =
      assigned ??
      creators[0] ??
      this.person(action.owner, records, basis, confidence) ??
      (ownWork ? this.memberPerson(ownWork, confidence) : undefined);
    const assignments = records.filter((r) => /^github:(issue|pr):/.test(r.key) && r.assignees);
    const assignedIds = assignments.flatMap((r) =>
      (r.assignees ?? [])
        .map((name) => this.person(name, [r], [r.key], confidence))
        .filter((x): x is string => !!x),
    );
    const credits = records
      .map((r) => sourceCredit(r, action.owner, true))
      .filter((c) => c !== null);
    const previousCredit = task?.auto_assignee_credit as Credit | undefined;
    const revisedAssignment =
      previousCredit &&
      records.some(
        (r) =>
          r.key === previousCredit.key &&
          r.revision !== previousCredit.revision &&
          (previousCredit.role === 'assignee' || credits.some((c) => c.key === r.key)),
      );
    const latest = records
      .map((r) => r.date)
      .sort()
      .at(-1)!;
    const fields: Row = task
      ? {}
      : {
          title: action.title,
          project_id: projectKey,
          assignee_id: owner || 'unknown',
          plan_source: 'activity',
          // An assignment or plan without work is planned until work evidence arrives.
          status: action.plan && !action.work.length ? 'planned' : 'in_progress',
          category: action.category,
          created_at: records.map((r) => r.createdAt || r.date).sort()[0],
        };
    if (latest >= str(task?.auto_summary_date))
      Object.assign(fields, {
        summary: action.summary,
        stage: action.stage,
        assignee_id: owner ?? (revisedAssignment ? 'unknown' : fields.assignee_id),
        auto_assignee_credit:
          owner || revisedAssignment || !task?.assignee_id || task.assignee_id === 'unknown'
            ? credits.length === 1
              ? credits[0]
              : null
            : undefined,
        auto_summary_date: latest,
      });
    if (!guarded(this.data, task ?? {}, 'tasks', 'assignee_id')) {
      const refreshAssignment = latest >= str(task?.auto_summary_date) &&
        (assigned || assignments.length || revisedAssignment);
      const previousExplicit = Array.isArray(task?.explicit_assignee_ids) ? task.explicit_assignee_ids : [];
      const previousPeople = Array.isArray(task?.assigned_person_ids) ? task.assigned_person_ids : [];
      const creatorIds = [...new Set([...(Array.isArray(task?.auto_creator_ids) ? task.auto_creator_ids : []), ...creators])];
      if (creators.length) fields.auto_creator_ids = creatorIds;
      if (refreshAssignment) {
        const current = [...new Set([...planAssignees, ...assignedIds])];
        fields.explicit_assignee_ids = current;
        fields.assigned_person_ids = [...new Set([
          ...previousPeople.filter(id => !previousExplicit.includes(id)), ...creatorIds, ...current,
        ])];
      } else if (creators.length) {
        fields.assigned_person_ids = [...new Set([...previousPeople, ...creatorIds])];
      }
      if (creators.length && task && (!task.assignee_id || task.assignee_id === 'unknown'))
        fields.assignee_id = assigned ?? creators[0];
    }
    if (action.plan && verify(action.plan.proof).date >= str(task?.auto_plan_date)) {
      const proofRecord = verify(action.plan.proof);
      const decisionDay = planDecisionDay(action.plan.decidedAt, action.plan.proof, proofRecord);
      const publicPlan = ['Google Drive', 'GitHub', 'SharePoint'].includes(proofRecord.service) &&
        ['file', 'issue', 'pull_request', 'commit'].includes(kind(proofRecord));
      const proofKey = str(sourceFor(this.data, proofRecord)?.source_key) || proofRecord.key;
      Object.assign(fields, {
        start_date: planDates ? action.plan.start : undefined,
        due_date: planDates ? action.plan.due : undefined,
        due_basis: planDates && action.plan.due ? basis.join(', ') : undefined,
        // Private evidence contributes structured facts only. The source quote stays transient.
        planned_reason: [
          publicPlan && action.plan.basis,
          planDates && action.plan.start && '착수 ' + action.plan.start,
          planDates && action.plan.due && '마감 ' + action.plan.due,
          action.plan.eta && '종료 예정 ' + action.plan.eta,
          action.plan.assignedAt && '배정일 ' + action.plan.assignedAt,
          ...planAssignees.map(id => this.data.persons.find(p => p.person_id === id)?.display_name)
            .filter(Boolean).map(name => '담당 ' + name),
          publicPlan && action.plan.wbsCode && 'WBS ' + action.plan.wbsCode,
        ].filter(Boolean).join(' · ').slice(0, 160) || (decisionDay ? '자료에서 업무 계획을 확인했습니다.' : ''),
        planned_reason_at: decisionDay ?? planDecisionDay(action.plan.assignedAt, action.plan.proof, proofRecord) ?? null,
        planned_reason_source_key: publicPlan ? proofKey : null,
        weekly_summary: action.plan.weekly,
        auto_plan_date: proofRecord.date,
      });
      const sameReason = task && task.planned_reason === fields.planned_reason &&
        task.planned_reason_source_key === fields.planned_reason_source_key && publicPlan;
      if (sameReason && !fields.planned_reason_at && task?.planned_reason_at)
        fields.planned_reason_at = task.planned_reason_at;
      if (fields.planned_reason && (!sameReason || !task?.planned_judged_at))
        fields.planned_judged_at = this.now;
      // A stated new finish date is the expected end. The planned due date stays as planned.
      if (action.plan.eta && !keepsPerson('eta', action.plan.eta))
        Object.assign(fields, {
          eta: action.plan.eta,
          eta_basis: str(sourceFor(this.data, verify(action.plan.proof))?.source_key) ||
            verify(action.plan.proof).key,
        });
      if (action.plan.assignedAt || assigned) {
        const r = verify(action.plan.proof);
        Object.assign(fields, {
          assigned_at: action.plan.assignedAt ?? day(r.date),
          assignment_proof: str(sourceFor(this.data, r)?.source_key) || r.key,
        });
      }
      if (action.plan.wbsCode)
        Object.assign(fields, {
          wbs_code: action.plan.wbsCode,
          wbs_groups: action.plan.groups,
          plan_source: 'wbs',
          plan_ref: verify(action.plan.proof).key,
        });
    }
    if (
      action.completion &&
      verify(action.completion.proof).date >= str(task?.auto_status_date) &&
      !(
        task &&
        ['status', 'completed_at', 'completion_basis'].some((k) =>
          guarded(this.data, task, 'tasks', k),
        )
      )
    ) {
      const done = action.completion.status === 'completed',
        event = verify(action.completion.proof),
        completed = day(event.completedAt || event.date);
      if (done && !completed) throw invalid();
      Object.assign(fields, {
        status: done ? 'completed' : 'in_progress',
        completed_at: done ? task?.completed_at || completed : null,
        completion_basis: done ? action.completion.basis : null,
        auto_status_date: event.date,
      });
    }
    // A PR merged into main completes the task it belongs to (code rule, not the model's call).
    const mergedPr = records
      .filter((r) => /^github:pr:/.test(r.key) && day(str(r.completedAt)))
      .sort((a, b) => str(b.completedAt).localeCompare(str(a.completedAt)))[0];
    if (
      mergedPr &&
      !action.completion &&
      task?.status !== 'completed' &&
      !(task && ['status', 'completed_at'].some((k) => guarded(this.data, task, 'tasks', k)))
    )
      Object.assign(fields, {
        status: 'completed',
        completed_at: day(str(mergedPr.completedAt)),
        completion_basis: 'main 병합',
        auto_status_date: mergedPr.date,
      });
    this.save('tasks', taskKey, fields, basis, confidence, planOverride);
    records.forEach((r) => this.link('task', taskKey, r, basis, confidence));
    this.learnLocations(projectKey, records, basis, confidence);
    for (const review of this.data.reviews) {
      if (
        review.kind === 'classification' &&
        review.status === 'open' &&
        !consolidationReview(review) &&
        norm(review.proposed_title) === norm(action.title) &&
        Array.isArray(review.basis_links) &&
        review.basis_links.every((key) => basis.includes(key))
      )
        this.save(
          'reviews',
          str(review.review_id),
          { status: 'decided', decision: '자동 연결', resolved_task_id: taskKey },
          basis,
          confidence,
        );
    }
    for (const w of action.work) {
      const r = verify(w.proof),
        performed = day(r.date);
      if (!performed) continue;
      const logKey = id('W', taskKey, performed, norm(w.title));
      if (blocked.has(logKey)) continue;
      const sourceKey = sourceFor(this.data, r)?.source_key ?? r.key;
      if (workBlocked(this.data, r.key) || workBlocked(this.data, sourceKey)) continue;
      const oldIds = new Set(
        this.data.links
          .filter(
            (l) =>
              l.target_type === 'worklog' &&
              l.evidence_key === sourceKey &&
              l.status === 'confirmed',
          )
          .map((l) => l.target_id),
      );
      const sameSourceDate = this.data.worklogs.filter(
        (l) =>
          l.run_id !== this.run &&
          oldIds.has(l.worklog_id) &&
          l.task_id === taskKey &&
          day(str(l.performed_at)) === performed,
      );
      const sameEvidenceOnce =
        action.work.filter((other) => other.proof.ref === w.proof.ref).length === 1;
      if (
        w.worklogId &&
        !(
          (context.tasks.find((t) => t.id === taskKey)?.logs as { id: string }[] | undefined) ??
          []
        ).some((l) => l.id === w.worklogId)
      )
        throw invalid();
      const known = this.data.worklogs.find(
        (l) =>
          l.worklog_id === (w.worklogId || logKey) ||
          (l.task_id === taskKey &&
            (norm(l.title) === norm(w.title) || this.previousTitle('worklogs', l, w.title)) &&
            day(str(l.performed_at)) === performed),
      );
      const existing =
        known ?? (sameEvidenceOnce && sameSourceDate.length === 1 ? sameSourceDate[0] : undefined);
      const key = str(existing?.worklog_id) || logKey;
      const directAuthor =
        authoredWork(r, w.title) ||
        (r.key.startsWith('drive:') &&
          !!r.createdAt &&
          r.createdAt === r.date &&
          !/회의록|회의 기록|minutes/i.test(r.title));
      const claimedActor = w.actor ?? (directAuthor ? r.actor : undefined);
      const authorCredit = sourceCredit(r, claimedActor, false);
      const actorName =
        claimedActor ?? (authorCredit && r.member?.author ? r.member.name : undefined);
      let actor = this.person(actorName, [r], [r.key], confidence, true);
      // The connected member's own work (an uploaded AI chat, a file they made) is theirs
      // even when the model spells the name differently.
      if (!actor && directAuthor && r.member?.author) actor = this.memberPerson(r, confidence);
      if (!actor && w.actor && /^(drive:|github:doc:)/.test(r.key)) {
        const escaped = w.actor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const explicit = new RegExp(
          '(?:작성자|수행자|작업자)\\s*[:：]\\s*' +
            escaped +
            '(?![\\p{L}\\p{N}])|' +
            escaped +
            '(?:이|가|은|는)\\s+[^.!?\\n]{0,32}(?:작성했다|구현했다|검증했다|수행했다)',
          'u',
        );
        if (explicit.test(w.proof.quote)) {
          checkOutput(w.actor, this.batch);
          actor = this.person(
            w.actor,
            [{ ...r, actor: w.actor, actorPrincipal: undefined, member: undefined }],
            [r.key],
            confidence,
            true,
          );
        }
      }
      const priorAuthor = existing?.auto_performer_credit as Credit | undefined;
      const revisedAuthor = priorAuthor?.key === r.key && priorAuthor.revision !== r.revision;
      this.save(
        'worklogs',
        key,
        {
          title: w.title,
          summary: w.summary,
          performed_at: performed,
          performed_at_precision: 'date',
          performer_id: actor ?? (revisedAuthor ? 'unknown' : existing?.performer_id) ?? 'unknown',
          auto_performer_credit:
            actor || revisedAuthor || !existing?.performer_id || existing.performer_id === 'unknown'
              ? authorCredit
              : undefined,
          task_id: taskKey,
        },
        [r.key],
        confidence,
      );
      this.link('worklog', key, r, [r.key], confidence);
      this.startPlanned(taskKey, [r.key], confidence);
    }
    this.resumeWaiting(projectKey);
    if (!records.some((r) => r.assignees?.length)) this.ownerFromWork(taskKey, basis, confidence);
    return attached;
  }
}

type RefOutcome = {
  applied: boolean;
  // The model's answer for this record failed validation; it is judged again on its own.
  failed?: boolean;
  reviewId?: string;
  reason?: ExclusionReason;
  retry?: boolean;
};

// Every ref must be declared in task proofs, an explained exclusion or a question.
// The receipt prefers a pending question, then a link, then the exclusion reason.
function applyDecision(
  merge: Merge,
  decision: Awaited<ReturnType<typeof requestJudgment>>,
  context: ReturnType<typeof modelContext>,
  blocked: ReturnType<typeof suppressions>,
): RefOutcome[] {
  const batch = merge.batch;
  const declared = new Set([
    ...decision.tasks.flatMap((t) => t.proofs.map((p) => p.ref)),
    ...(decision.questions ?? []).flatMap((q) => q.proofs.map((p) => p.ref)),
  ]);
  const outcomes: RefOutcome[] = batch.map(() => ({ applied: false }));
  // One wrong item fails only the records it names. Everything else in the batch applies.
  const fail = (refs: number[]) => refs.forEach((ref) => outcomes[ref] && (outcomes[ref].failed = true));
  const isolated = <T>(refs: number[], step: () => T): T | undefined => {
    // Steps append audit entries, and reopening a project can replace the array.
    // Retain its original reference and boundary so either path can roll back.
    const { history, ...tables } = merge.data;
    const historyLength = history.length;
    const saved = { ...structuredClone(tables), history };
    try {
      return step();
    } catch (error) {
      if (!(error instanceof JudgmentRejected)) throw error;
      for (const key of Object.keys(merge.data)) if (!(key in saved)) delete (merge.data as Row)[key];
      history.length = historyLength;
      Object.assign(merge.data, saved);
      fail(refs);
      return undefined;
    }
  };
  for (const i of decision.ignored)
    if (batch[i.ref] && !declared.has(i.ref)) outcomes[i.ref].reason ??= i.reason;
  for (const [ref] of batch.entries())
    if (!declared.has(ref) && !outcomes[ref].reason) fail([ref]);
  for (const question of decision.questions ?? []) {
    const refs = question.proofs.map((p) => p.ref);
    if (
      refs.some((ref) => !batch[ref]) ||
      (question.taskId && !context.tasks.some((t) => t.id === question.taskId)) ||
      (question.projectId && !context.projects.some((p) => p.id === question.projectId))
    ) {
      fail(refs);
      continue;
    }
    const asked = isolated(refs, () => {
    const referenced = question.proofs.map((p) => checkProof(p, batch));
    const reviewId = merge.review(
      question.title,
      question.summary,
      referenced,
      0,
      question.taskId,
      question.projectId,
      question.projectName,
      // The model's choices are not used: each kind has fixed answers (D03).
      { kind: question.kind },
    );
    // An answered question settles new records by its answer instead of waiting again.
    return { reviewId, settled: merge.answered(reviewId, referenced) };
    });
    if (!asked) continue;
    const { reviewId, settled } = asked;
    for (const p of question.proofs) {
      const o = outcomes[p.ref];
      if (!settled) o.reviewId ??= reviewId;
      else if (settled.outcome === 'linked') o.applied = true;
      else if (settled.outcome === 'ignored') o.reason ??= settled.reason;
    }
  }
  for (const candidate of decision.candidates ?? [])
    isolated([], () => {
      checkOutput(candidate.name, batch);
      for (const signal of candidate.signals) checkProof(signal, batch);
      merge.remember(candidate.name, candidate.signals);
    });
  for (const task of decision.tasks) {
    // A single unambiguous task for an exact duplicate report stays attached even
    // if the model paraphrases its title. Distinct deliverables still get separate tasks.
    const matched = task.proofs.map((p) => context.records[p.ref]?.sameReportTasks ?? []);
    const reuse =
      !task.taskId &&
      !task.project &&
      matched.every((ids) => ids.length === 1 && ids[0] === matched[0][0]) &&
      decision.tasks.filter((other) =>
        other.proofs.some((p) => task.proofs.some((q) => q.ref === p.ref)),
      ).length === 1
        ? context.tasks.find(
            (t) => t.id === matched[0][0] && (!task.projectId || t.project === task.projectId),
          )
        : undefined;
    const refs = task.proofs.map((p) => p.ref);
    if (refs.some((ref) => !batch[ref])) {
      fail(refs.filter((ref) => batch[ref]));
      continue;
    }
    const result = isolated(refs, () =>
      merge.apply(reuse ? { ...task, taskId: str(reuse.id) } : task, context, blocked.targets),
    );
    if (!result) continue;
    for (const p of task.proofs) {
      const o = outcomes[p.ref];
      if (result.outcome === 'linked') o.applied = true;
      else if (result.outcome === 'question') o.reviewId ??= result.reviewId;
      else if (result.outcome === 'retry') o.retry = true;
      else o.reason ??= result.reason;
    }
  }
  // A record another item applied, asked or excluded is settled even if one of its items failed.
  for (const o of outcomes) if (o.failed && (o.applied || o.reviewId || o.reason)) o.failed = false;
  return outcomes;
}

// Records whose answer still failed after a recheck. The caller retries them record by record.
const unsettledByResult = new WeakMap<object, string[]>();
export const unsettledKeys = (result: object) => unsettledByResult.get(result) ?? [];

/** Run against one authorized team's snapshot. Return one new snapshot only after every batch validates. */
export async function judgeTeam(
  dataset: object,
  records: Evidence[],
  team?: TeamIdentity,
  retryValidation = false,
  options: JudgeOptions = {},
): Promise<object> {
  const data = structuredClone(dataset) as Snapshot;
  const ranks = new Map(records.map((r) => [r.key, roleRank(r)]));
  for (const t of [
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
  ] as const)
    data[t] ??= [];
  const blocked = suppressions(data);
  const receipts = new Map((data.autoEvidence ?? []).map((r) => [r.key, r]));
  const incoming = new Map<string, Item>();
  for (const r of records) {
    if (
      !r.key ||
      !r.revision ||
      (!r.title && !r.text) ||
      secret.test(r.title + '\n' + r.text) ||
      blocked.keys.has(r.key) ||
      blocked.keys.has(sourceFor(data, r)?.source_key) ||
      sourceGroups(r.key).some((g) => blocked.groups.has(g)) ||
      data.excluded?.chat_spaces?.some((s) => r.key.includes(s) || r.url.includes(s))
    )
      continue;
    const prior = incoming.get(r.key);
    if (!prior || r.date > prior.date || (r.date === prior.date && r.revision > prior.revision))
      incoming.set(r.key, canonicalRecord(r));
  }
  const changed = [...incoming.values()].filter((r) => {
    const old = receipts.get(r.key);
    if (!old) return true;
    const outcome = receiptOutcome(old);
    // Legacy final receipts did not distinguish a human exclusion from a model decision.
    if (!old.outcome && outcome === 'ignored') return false;
    return (
      (old.revision !== r.revision && r.date >= old.date) ||
      (outcome === 'held' && old.revision === r.revision && old.rulesVersion !== rulesVersion)
    );
  });
  const now = new Date().toISOString(),
    run = randomUUID();
  const beforeEnrichment = data.history.length;
  const mergeIdentity = new Merge(data, [], run, now);
  for (const r of incoming.values()) {
    const receipt = receipts.get(r.key);
    if ((r.member || r.actor || r.creator) && receipt?.revision === r.revision)
      mergeIdentity.enrichMember(r, receipt, blocked.targets);
    if (!changed.length) mergeIdentity.recordFileActivity(r, receipt, blocked.targets);
  }
  if (!changed.length && data.history.length === beforeEnrichment) return dataset;
  // Reading order (ADR 2026-12-14): plans and decisions before execution and messages, and
  // records of one project together, so a batch sees one project's work at once.
  const hintOf = (r: Item) => projectHint(data, r.location) ?? r.location ?? '~';
  const items = [...changed].sort((a, b) =>
    options.order === 'role'
      ? (ranks.get(a.key) ?? 3) - (ranks.get(b.key) ?? 3) ||
        hintOf(a).localeCompare(hintOf(b)) ||
        a.date.localeCompare(b.date) ||
        a.key.localeCompare(b.key)
      : a.date.localeCompare(b.date) || a.key.localeCompare(b.key),
  );
  if (data.autoProjectSignals)
    data.autoProjectSignals = data.autoProjectSignals.filter(
      (s) =>
        !blocked.keys.has(s.key) &&
        (!incoming.has(s.key) || incoming.get(s.key)?.revision === s.revision),
    );
  data.runs.push({
    run_id: run,
    state: 'complete',
    trigger: 'team_auto',
    collected_at: now,
    model_provider: process.env.AX_MANAGER_AI_PROVIDER || 'ollama',
    model: process.env.AX_MANAGER_AI_MODEL || 'provider-default',
    rules_version: rulesVersion,
  });
  const batchSize = retryValidation ? 2 : options.batchSize ?? 8;
  // Records whose answer failed validation are judged again one at a time with feedback.
  const queue: { batch: typeof items; feedback: boolean }[] = [];
  const unsettled = new Set<string>();
  for (let offset = 0; offset < items.length; offset += batchSize)
    queue.push({ batch: items.slice(offset, offset + batchSize), feedback: retryValidation });
  for (let q = 0; q < queue.length; q++) {
    const { batch, feedback } = queue[q],
      context = modelContext(data, batch, team);
    let decision: Awaited<ReturnType<typeof requestJudgment>>;
    try {
      decision = await requestJudgment(
        feedback
          ? {
              ...context,
              validationFeedback:
                '인용은 해당 ref의 title 또는 text에 그대로 있어야 한다. 모든 ref를 tasks의 proofs, ignored{ref,reason}, questions 중 하나에 넣는다. 기술적 오류는 보류가 아니다.',
            }
          : context,
      );
    } catch (error) {
      if (!(error instanceof JudgmentRejected)) throw error;
      for (const record of batch) {
        if (feedback) unsettled.add(record.key);
        else queue.push({batch: [record], feedback: true});
      }
      continue;
    }
    const merge = new Merge(data, batch, run, now);
    const outcomes = applyDecision(merge, decision, context, blocked);
    for (const [ref, r] of batch.entries()) {
      const result = outcomes[ref];
      if (result.failed) {
        if (!feedback) queue.push({ batch: [r], feedback: true });
        else unsettled.add(r.key);
        continue;
      }
      // Transient: keep the previous receipt (or none) so the next collection re-judges it.
      if (result.retry) {
        unsettled.add(r.key);
        continue;
      }
      const prior = receipts.get(r.key);
      receipts.set(r.key, {
        key: r.key,
        rulesVersion,
        ...(result.applied
          ? {
              fingerprint: reportFingerprint(r),
              sourceKey: str(sourceFor(data, r)?.source_key) || r.key,
            }
          : prior?.revision === r.revision && prior.sourceKey
            ? { sourceKey: prior.sourceKey, fingerprint: prior.fingerprint }
            : {}),
        revision: r.revision,
        date: r.date,
        ...(result.reviewId
          ? { outcome: 'question', reviewId: result.reviewId }
          : result.applied
            ? { outcome: 'linked' }
            : { outcome: 'ignored', reason: result.reason }),
      });
    }
    // One record can describe several deliverables. Close a previous question
    // only when all its sources have a final decision with one common outcome.
    const finalKeys = new Set(
      batch.filter((_, i) => !outcomes[i].reviewId && !outcomes[i].retry && !outcomes[i].failed).map((r) => r.key),
    );
    for (const review of data.reviews) {
      const basis = review.basis_links;
      if (
        review.kind !== 'classification' ||
        review.status !== 'open' ||
        !review.team_safe ||
        consolidationReview(review) ||
        !Array.isArray(basis) ||
        !basis.length ||
        !basis.every((key) => finalKeys.has(key)) ||
        guarded(data, review, 'reviews', 'status')
      )
        continue;
      const sourceKeys = basis.map((key) => receipts.get(key)?.sourceKey);
      const matches = sourceKeys.map(
        (key) =>
          new Set(
            data.links
              .filter(
                (l) =>
                  key &&
                  l.target_type === 'task' &&
                  l.status === 'confirmed' &&
                  l.evidence_key === key,
              )
              .map((l) => str(l.target_id)),
          ),
      );
      const target = matches[0].size === 1 ? [...matches[0]][0] : '';
      const task = target && data.tasks.find((t) => t.task_id === target && activeTask(data, t));
      const linked =
        task &&
        matches.every((ids) => ids.size === 1 && ids.has(target)) &&
        (!review.subject_id ||
          review.subject_id === target ||
          review.subject_id === task.project_id);
      if (!linked && !sourceKeys.every((key) => !key)) continue;
      const confidence = decision.tasks
        .filter((action) => action.proofs.some((p) => basis.includes(batch[p.ref]?.key)))
        .map((action) => action.confidence);
      merge.save(
        'reviews',
        str(review.review_id),
        {
          status: 'decided',
          decision: linked ? '자동 연결' : '자동 제외',
          resolved_task_id: linked ? target : undefined,
        },
        basis,
        confidence.length ? Math.min(...confidence) : 0,
      );
    }
  }
  data.autoEvidence = [...receipts.values()];
  for (const r of incoming.values())
    mergeIdentity.recordFileActivity(r, receipts.get(r.key), blocked.targets);
  fillPlansFromWork(data, now);
  // A caller checking one record keeps the old contract: a failed answer rejects.
  if (retryValidation && unsettled.size) throw invalid('자료별 재검증 실패');
  if (unsettled.size) unsettledByResult.set(data, [...unsettled]);
  return data;
}
