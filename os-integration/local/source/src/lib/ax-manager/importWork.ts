import { connectedPersonId } from './personNames';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { workspaceData } from './work';
import { sheetId, sheetUrl } from './sheetLocation';

/** Only provider adapters that read the current source with the user's credentials supply these records. */
export interface ImportedTask {
  provider: 'google' | 'github';
  sourceId: string;
  sourceLabel?: string;
  url: string;
  title: string;
  projectName: string;
  assignee?: string;
  assigneeIsActor?: boolean;
  stage?: string;
  startDate?: string;
  dueDate?: string;
  completedAt?: string;
  completed?: boolean;
  description?: string;
}

type TaskRow = { task_id: string; [field: string]: unknown };
type Dataset = {
  projects: { project_id: string; name: string }[];
  persons: { person_id: string; display_name: string }[];
  workspacePersons?: { person_id: string; user_id: string }[];
  tasks: TaskRow[];
  sources: { source_key: string; [field: string]: unknown }[];
  links: Record<string, unknown>[];
  history: Record<string, unknown>[];
  suppressions?: {
    scope?: string;
    target_id?: string;
    released_at?: string;
    source_keys?: string[];
  }[];
};

type Actor = { id: string; name: string };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const limit = (value: string, length: number) => Array.from(value.trim()).slice(0, length).join('');
const problem = (message: string) => Object.assign(new Error(message), { status: 409 });

function resolveProject(data: Dataset, name: string) {
  const matches = data.projects.filter((project) => project.name === name);
  if (matches.length > 1)
    throw problem('같은 이름의 프로젝트가 여러 개 있습니다. 프로젝트 이름을 확인해 주세요.');
  if (matches.length) return matches[0].project_id;
  const project = { project_id: 'P-import-' + hash(name), name, kind: 'core' };
  data.projects.push(project);
  return project.project_id;
}

function resolveAssignee(data: Dataset, task: ImportedTask, actor: Actor) {
  if (!task.assigneeIsActor) return 'unknown';
  const identifier = connectedPersonId(data.persons, actor.id);
  const person = data.persons.find((p) => p.person_id === identifier);
  if (person) {
    if (identifier === 'person-os-' + actor.id) person.display_name = actor.name;
  }
  else data.persons.push({ person_id: identifier, display_name: actor.name });
  const mappings = (data.workspacePersons ??= []);
  const mapped = mappings.find((p) => p.user_id === actor.id);
  if (mapped) mapped.person_id = identifier;
  else mappings.push({ user_id: actor.id, person_id: identifier });
  return identifier;
}

function sourceTask(data: Dataset, incoming: ImportedTask, actor: Actor, now: string, id: string) {
  const projectName = incoming.projectName.trim();
  const sourceUrl = new URL(incoming.url);
  const host = incoming.provider === 'google' ? 'docs.google.com' : 'github.com';
  if (
    !incoming.title.trim() ||
    !projectName ||
    projectName.length > 180 ||
    sourceUrl.origin !== 'https://' + host ||
    sourceUrl.username ||
    sourceUrl.password
  )
    throw problem('선택한 업무의 프로젝트, 제목 또는 출처를 확인해 주세요.');
  return {
    task_id: id,
    version: 1,
    project_id: resolveProject(data, projectName),
    title: limit(incoming.title, 120),
    description: limit(incoming.description ?? '', 200),
    status: incoming.completed ? 'completed' : 'in_progress',
    plan_source: 'activity',
    category: '제작·구현',
    assignee_id: resolveAssignee(data, incoming, actor),
    stage: ['리서치', '기획', '프로토타입', '개발·테스트', '출시·운영'].includes(
      incoming.stage ?? '',
    )
      ? incoming.stage
      : null,
    start_date: incoming.startDate ?? null,
    due_date: incoming.dueDate ?? null,
    completed_at: incoming.completedAt ?? null,
    created_at: now,
  };
}

function appendTask(
  data: Dataset,
  incoming: ImportedTask,
  actor: Actor,
  now: string,
  key: string,
  id: string,
) {
  const task = sourceTask(data, incoming, actor, now, id);
  data.tasks.push(task);
  data.sources.push({
    source_key: key,
    title: incoming.sourceLabel ? limit(incoming.sourceLabel, 180) : task.title,
    kind: incoming.provider === 'github' ? 'issue' : 'sheet',
    service: incoming.provider === 'github' ? 'github' : 'sheets',
    uri: incoming.url,
    created_at: now,
    availability: 'available',
  });
  data.links.push({
    link_id: 'L-' + id,
    target_id: id,
    target_type: 'task',
    evidence_key: key,
    evidence_type: 'source',
    status: 'confirmed',
    role: '참고',
    decided_at: now,
  });
  data.history.push({
    change_id: 'H-' + id,
    entity_type: 'tasks',
    entity_id: id,
    actor_id: actor.id,
    applied_at: now,
    result: 'applied',
    before: null,
    after: { ...task },
    reason: incoming.provider + ' import',
  });
}

export function mergeTeamWork(
  snapshot: object,
  incoming: ImportedTask[],
  actor: Actor,
  now: string,
) {
  const data = structuredClone(snapshot) as Dataset;
  const sources = new Set(data.sources.map((source) => source.source_key));
  const suppressed = new Set(
    (data.suppressions ?? []).filter((s) => !s.released_at).flatMap((s) => s.source_keys ?? []),
  );
  let added = 0;
  let enriched = false;
  for (const item of incoming) {
    if (
      item.provider === 'google' &&
      (!item.sourceId.startsWith(sheetId + '/') || !item.url.startsWith(sheetUrl + '/edit#gid='))
    )
      throw problem('지정된 AX팀 프로젝트 관리장의 태스크만 가져올 수 있습니다.');
    const digest = hash(item.provider + ':' + item.sourceId);
    const key = item.provider + ':' + digest;
    if (suppressed.has(key)) continue;
    const id = 'T-import-' + digest;
    if (sources.has(key)) {
      const task = data.tasks.find((t) => t.task_id === id);
      if (!task || !item.assigneeIsActor || task.assignee_id !== 'unknown') continue;
      // Only fill the original unassigned import. A later human decision takes precedence.
      const lastAssignment = data.history.findLast(
        (h) =>
          h.entity_type === 'tasks' &&
          h.entity_id === id &&
          h.result === 'applied' &&
          h.after &&
          typeof h.after === 'object' &&
          'assignee_id' in h.after,
      );
      if (lastAssignment?.change_id !== 'H-' + id) continue;
      task.assignee_id = resolveAssignee(data, item, actor);
      task.version = Number(task.version || 1) + 1;
      data.history.push({
        change_id: 'H-assign-' + id,
        entity_type: 'tasks',
        entity_id: id,
        actor_id: actor.id,
        applied_at: now,
        result: 'applied',
        reason: item.provider + ' verified assignee',
        before: { assignee_id: 'unknown' },
        after: { assignee_id: task.assignee_id },
      });
      enriched = true;
      continue;
    }
    appendTask(data, item, actor, now, key, id);
    sources.add(key);
    added++;
  }
  return { data, added, enriched, skipped: incoming.length - added };
}

export function importTeamWork(
  userId: string,
  workspaceId: string,
  tasks: ImportedTask[],
  verifyConnection?: (tx: UserScopedTx) => Promise<void>,
) {
  return withUserScope(userId, async (tx) => {
    const { dataset, isExample } = await workspaceData(tx, userId, workspaceId, true);
    if (isExample && tasks.some((task) => task.provider === 'google'))
      throw problem('예시 작업공간에서는 팀 관리장 태스크를 가져올 수 없습니다.');
    await verifyConnection?.(tx);
    const [actor] =
      await tx.execute<Actor>(sql`SELECT id, coalesce(nullif(btrim(display_name),''), name) AS name
      FROM users WHERE id = ${userId}::uuid`);
    if (!actor) throw problem('OS 사용자를 확인할 수 없습니다.');
    const { data, added, enriched, skipped } = mergeTeamWork(
      dataset,
      tasks,
      actor,
      new Date().toISOString(),
    );
    if (added || enriched)
      await tx.execute(sql`UPDATE ax_manager_workspaces SET
      dataset = ${JSON.stringify(data)}::jsonb, updated_at = now() WHERE workspace_id = ${workspaceId}::uuid`);
    return { added, skipped };
  });
}
