// Pure ledger operations for merging, moving, renaming and closing work.
// Each call clones the snapshot, applies the change and appends history entries.
import { guarded, type Row, type Snapshot, type Table } from './autoJudgment';
import { str, norm } from './judgmentChecks';
import type { ProjectState } from './ledgerTypes';

const KEY = {
  persons: 'person_id',
  projects: 'project_id',
  tasks: 'task_id',
  links: 'link_id',
  reviews: 'review_id',
  worklogs: 'worklog_id',
} as const;
const AUTOMATIC = 'system';
// An optional note (e.g. the reason of an automatic consolidation) follows the change name.
const because = (reason: string, note?: string) => (note ? reason + ' · ' + note : reason);

type Ctx = { data: Snapshot; actor: string; now: string; reason: string; force?: boolean };

// A person's change may override anything. An automatic change skips fields a person set.
function apply(ctx: Ctx, table: keyof typeof KEY, row: Row, fields: Row) {
  const changed: Row = {};
  for (const [k, v] of Object.entries(fields))
    if (JSON.stringify(row[k]) !== JSON.stringify(v)) {
      if (ctx.actor === AUTOMATIC && !ctx.force && guarded(ctx.data, row, table as Table, k))
        continue;
      changed[k] = v;
    }
  if (!Object.keys(changed).length) return;
  const before = Object.fromEntries(Object.keys(changed).map((k) => [k, row[k] ?? null]));
  Object.assign(row, changed, { version: Number(row.version || 0) + 1 });
  ctx.data.history.push({
    change_id: crypto.randomUUID(),
    entity_type: table,
    entity_id: row[KEY[table]],
    before,
    after: changed,
    actor_id: ctx.actor,
    applied_at: ctx.now,
    result: 'applied',
    reason: ctx.reason,
  });
}

const find = (data: Snapshot, table: 'projects' | 'tasks', id: string) =>
  data[table].find((r) => r[KEY[table]] === id);

export function mergeTasks(
  data: Snapshot,
  from: string[],
  into: string,
  actor: string,
  now: string,
  note?: string,
): Snapshot {
  const next = structuredClone(data);
  const ctx = { data: next, actor, now, reason: because('태스크 합치기', note) };
  const target = find(next, 'tasks', into);
  if (!target) return next;
  const merged = new Set<unknown>();
  for (const id of from) {
    const t = find(next, 'tasks', id);
    if (!t || id === into) continue;
    apply(ctx, 'tasks', t, { merged_into: into });
    merged.add(id);
  }
  if (!merged.size) return next;
  // Work and evidence follow the surviving task so its status and dates stay whole.
  for (const w of next.worklogs)
    if (merged.has(w.task_id)) apply(ctx, 'worklogs', w, { task_id: into });
  const linked = new Set(
    next.links
      .filter((l) => l.target_type === 'task' && l.target_id === into)
      .map((l) => str(l.evidence_key)),
  );
  for (const l of next.links)
    if (l.target_type === 'task' && merged.has(l.target_id) && !linked.has(str(l.evidence_key))) {
      apply(ctx, 'links', l, { target_id: into });
      linked.add(str(l.evidence_key));
    }
  const sources = next.tasks.filter((t) => merged.has(t.task_id));
  const dates = (field: string) =>
    [target, ...sources].map((t) => str(t[field])).filter(Boolean).sort();
  const fields: Row = {};
  if (!target.start_date && dates('start_date').length) fields.start_date = dates('start_date')[0];
  if (!target.due_date && dates('due_date').length) fields.due_date = dates('due_date').at(-1);
  if (target.status === 'planned' && next.worklogs.some((w) => w.task_id === into))
    fields.status = 'in_progress';
  apply(ctx, 'tasks', target, fields);
  return next;
}

// One person under several records (spellings, scripts, per-source ids) becomes the
// surviving person. Their names become aliases so later evidence resolves to them.
export function mergePersons(
  data: Snapshot,
  from: string[],
  into: string,
  actor: string,
  now: string,
): Snapshot {
  const next = structuredClone(data);
  const ctx = { data: next, actor, now, reason: '사람 합치기' };
  const target = next.persons.find((p) => p.person_id === into);
  if (!target) return next;
  const merged = new Set<unknown>(from.filter((id) => id !== into));
  const names = next.persons
    .filter((p) => merged.has(p.person_id))
    .flatMap((p) => [p.display_name, ...(Array.isArray(p.aliases) ? p.aliases : [])])
    .map(str)
    .filter((n) => n && n !== target.display_name);
  for (const p of next.persons) if (merged.has(p.person_id)) apply(ctx, 'persons', p, { merged_into: into });
  const aliases = [...new Set([...(Array.isArray(target.aliases) ? target.aliases.map(str) : []), ...names])];
  if (aliases.length) apply(ctx, 'persons', target, { aliases });
  const swap = (id: unknown) => (merged.has(id) ? into : id);
  for (const t of next.tasks) {
    const people = Array.isArray(t.assigned_person_ids) ? t.assigned_person_ids : [];
    apply(ctx, 'tasks', t, {
      assignee_id: swap(t.assignee_id),
      ...(Array.isArray(t.auto_creator_ids) && t.auto_creator_ids.some(id => merged.has(id))
        ? { auto_creator_ids: [...new Set(t.auto_creator_ids.map(swap))] }
        : {}),
      ...(Array.isArray(t.explicit_assignee_ids) && t.explicit_assignee_ids.some(id => merged.has(id))
        ? { explicit_assignee_ids: [...new Set(t.explicit_assignee_ids.map(swap))] }
        : {}),
      ...(people.some((id) => merged.has(id))
        ? { assigned_person_ids: [...new Set(people.map(swap))] }
        : {}),
    });
  }
  for (const w of next.worklogs) {
    const people = w.performer_ids;
    apply({ ...ctx, force: Array.isArray(people) && people.some(id => merged.has(id)) }, 'worklogs', w, {
      performer_id: swap(w.performer_id),
      ...(Array.isArray(people) && people.some(id => merged.has(id))
        ? { performer_ids: [...new Set(people.map(swap))] } : {}),
    });
  }
  for (const m of next.workspacePersons ?? []) m.person_id = String(swap(m.person_id));
  return next;
}

// Follows merged_into to the surviving project (hop-limited).
export function finalProject(data: Snapshot, id: string) {
  let current = id;
  for (let hop = 0; hop < 8; hop++) {
    const next = find(data, 'projects', current)?.merged_into;
    if (!next) break;
    current = str(next);
  }
  return current;
}

// A merge target that was itself merged resolves to its survivor. If that survivor is
// `from` (a cycle) or `from` is already merged, the dataset is returned unchanged.
export function mergeProjects(
  data: Snapshot,
  from: string,
  intoRequested: string,
  actor: string,
  now: string,
  note?: string,
): Snapshot {
  const into = finalProject(data, intoRequested);
  const next = structuredClone(data);
  const ctx = { data: next, actor, now, reason: because('프로젝트 합치기', note) };
  if (find(data, 'projects', from)?.merged_into) return next;
  const src = find(next, 'projects', from),
    dst = find(next, 'projects', into);
  if (!src || !dst || from === into) return next;
  for (const t of next.tasks)
    if (t.project_id === from) apply(ctx, 'tasks', t, { project_id: into });
  for (const l of next.links)
    if (l.target_type === 'project' && l.target_id === from)
      apply(ctx, 'links', l, { target_id: into });
  for (const r of next.reviews)
    if (r.subject_type === 'project' && r.subject_id === from)
      apply(ctx, 'reviews', r, { subject_id: into });
  for (const w of next.worklogs)
    if (w.project_id === from) apply(ctx, 'worklogs', w, { project_id: into });
  for (const s of next.autoProjectSignals ?? [])
    if (
      norm(s.name) === norm(src.name) ||
      (src.aliases as unknown[] | undefined)?.some((a) => norm(a) === norm(s.name))
    )
      s.name = str(dst.name);
  const aliases: string[] = [];
  for (const name of [
    ...((dst.aliases as unknown[]) ?? []),
    src.name,
    ...((src.aliases as unknown[]) ?? []),
  ].map(str))
    if (name && norm(name) !== norm(dst.name) && !aliases.some((a) => norm(a) === norm(name)))
      aliases.push(name);
  apply(ctx, 'projects', dst, { aliases });
  apply(ctx, 'projects', src, { merged_into: into });
  return next;
}

export function moveTask(
  data: Snapshot,
  taskId: string,
  projectId: string,
  actor: string,
  now: string,
  note?: string,
): Snapshot {
  const next = structuredClone(data);
  const t = find(next, 'tasks', taskId);
  if (t && find(next, 'projects', projectId))
    apply({ data: next, actor, now, reason: because('태스크 이동', note) }, 'tasks', t, {
      project_id: projectId,
    });
  return next;
}

export function renameTask(
  data: Snapshot,
  taskId: string,
  title: string,
  summary: string,
  actor: string,
  now: string,
  note?: string,
): Snapshot {
  const next = structuredClone(data);
  const t = find(next, 'tasks', taskId);
  if (t)
    apply({ data: next, actor, now, reason: because('태스크 이름 변경', note) }, 'tasks', t, { title, summary });
  return next;
}

// A waiting project (진행 안 함) comes back only with real work: a dated worklog nobody hid,
// performed after the Korean day it started waiting. Plan evidence alone never brings it back.
export function resumeWaiting(data: Snapshot, projectId: string, now: string): Snapshot {
  const p = find(data, 'projects', projectId);
  const since = p?.state === 'waiting' ? koreanDay(p.waiting_at) : '';
  if (!since) return data;
  const taskIds = new Set(data.tasks.filter((t) => t.project_id === projectId).map((t) => t.task_id));
  const hidden = new Set(
    (data.suppressions ?? [])
      .filter((s) => s.hidden === true && !s.released_at && s.target_type === 'worklog')
      .map((s) => s.target_id),
  );
  const worked = data.worklogs.some(
    (w) =>
      (w.project_id === projectId || taskIds.has(w.task_id)) &&
      w.performed_at_precision !== 'unknown' &&
      !hidden.has(w.worklog_id) &&
      koreanDay(w.performed_at) > since,
  );
  return worked ? setProjectState(data, projectId, 'active', AUTOMATIC, now, undefined, true) : data;
}
const koreanDay = (v: unknown) => {
  const s = str(v);
  if (!s || Number.isNaN(Date.parse(s))) return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(s)
    ? s
    : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date(s));
};

export function setProjectState(
  data: Snapshot,
  projectId: string,
  state: ProjectState,
  actor: string,
  now: string,
  outcome?: string,
  force = false,
  extra: { fields?: Row; reason?: string } = {},
): Snapshot {
  const next = structuredClone(data);
  const p = find(next, 'projects', projectId);
  if (!p) return next;
  const reopened = p.state === 'closed' && state === 'active';
  // A waiting project (진행 안 함) goes back to active only by a person or by new dated work.
  const resumed = p.state === 'waiting' && state === 'active';
  apply(
    {
      data: next,
      actor,
      now,
      force,
      reason:
        extra.reason ??
        (reopened ? '새 근거로 다시 열림' : resumed && actor === AUTOMATIC ? '새 작업으로 다시 진행' : '프로젝트 상태 변경'),
    },
    'projects',
    p,
    {
      state,
      ...(state === 'closed' ? { closed_at: now } : {}),
      ...(state === 'waiting' && p.state !== 'waiting' ? { waiting_at: now } : {}),
      ...(outcome !== undefined ? { outcome } : {}),
      ...(reopened ? { reopened_at: now } : {}),
      ...(resumed ? { resumed_at: now } : {}),
      ...extra.fields,
    },
  );
  return next;
}
