import { connectedPersonId } from './personNames';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { classificationReviews, resolveClassification } from './autoJudgmentReview';
import { autoActionItems, hiddenSources, releaseHidden, undoAutoAction } from './reviewUndo';

// Share only the ledger IDs. The referenced source and its contents remain private.
function worklogReviewIds(dataset: object, visible: Set<string>) {
  const data = dataset as {
    reviews?: {review_id:string; subject_type:string; subject_id:string; status:string; kind:string; basis_links?:string[]}[];
    worklogs?: {worklog_id:string; task_id:string}[];
    links?: {target_type:string; target_id:string; status:string; evidence_key:string}[];
  };
  const tasks = new Map((data.worklogs ?? []).map(w => [w.worklog_id, w.task_id]));
  const byEvidence = new Map<string, Set<string>>();
  for (const link of data.links ?? []) {
    if (link.target_type !== 'worklog' || link.status !== 'confirmed') continue;
    const ids = byEvidence.get(link.evidence_key) ?? new Set<string>();
    ids.add(link.target_id);
    byEvidence.set(link.evidence_key, ids);
  }
  const result: Record<string,string[]> = {};
  for (const review of data.reviews ?? []) {
    if (!visible.has(review.review_id) || review.status !== 'open' || review.subject_type !== 'task' ||
        !['completion','classification'].includes(review.kind)) continue;
    const matching = new Set((review.basis_links ?? []).flatMap(key => [...(byEvidence.get(key) ?? [])]));
    for (const id of matching) if (tasks.get(id) === review.subject_id) (result[id] ??= []).push(review.review_id);
  }
  return result;
}

// These functions are the existing AX manager's projection and correction engine.
// The correction engine checks entity versions and appends human before/after history.
const { makeView } = require('./upstream/server/core/view.cjs') as {
  makeView: (dataset: object) => Record<string, unknown> & {
    projects: Array<{ id: string; name: string; state?: string; tasks: Array<{ id: string; title: string; subtasks: {id:string}[] }> }>;
    correctionData: { persons: Array<{id:string; aliases?:string[]}>; tasks: Array<{ id: string; version: number }> };
  };
};
const { fillPlansFromWork } = require('./upstream/server/core/correction.cjs') as {
  fillPlansFromWork: <T extends object>(data: T, now: string) => T;
};
const { correct } = require('./upstream/server/core/correction.cjs') as {
  correct: (
    dataset: object,
    input: unknown,
    actor: string,
    id: string,
    time: string,
    partialWorklog?: boolean,
    role?: string,
    connectedReview?: boolean,
  ) => { dataset: object; result: { ok: boolean; id: string; version: number | null } };
};
type Workspace = {
  id: string;
  name: string;
  role: 'admin' | 'member';
  isExample: boolean;
  hasTeamAccount: boolean;
};

function visibleWorkspaces() {
  return process.env.NODE_ENV === 'production' ? sql`AND NOT d.is_example` : sql``;
}

export function listWorkspaces(userId: string) {
  return withUserScope(userId, (tx) =>
    tx.execute<Workspace>(sql`
    SELECT w.id, w.name, m.role, d.is_example AS "isExample",
      EXISTS(SELECT 1 FROM ax_manager_sync_jobs j
        WHERE j.workspace_id = w.id AND j.user_id = m.user_id AND j.kind = 'collect') AS "hasTeamAccount"
    FROM ax_manager_workspaces d JOIN workspaces w ON w.id = d.workspace_id
    JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = ${userId}::uuid
    WHERE m.role IN ('admin', 'member') ${visibleWorkspaces()}
    ORDER BY d.is_example, w.name, w.id`),
  );
}

async function readWorkspace(
  tx: UserScopedTx,
  userId: string,
  workspaceId: string,
  mode: 'write' | 'full' | 'view' | 'version',
) {
  const write = mode === 'write';
  // Leave the audit trail and collection receipts in PostgreSQL on screen reads.
  // Removing absent keys also works for snapshots from before automatic collection.
  const datasetColumn = mode === 'version' ? sql`'{}'::jsonb` :
    mode === 'view' ? sql`(d.dataset - ARRAY['history','autoEvidence','autoProjectSignals']::text[]) ||
      jsonb_build_object('planHistory', (
        WITH legacy AS MATERIALIZED (
          SELECT task->>'task_id' AS id FROM jsonb_array_elements(d.dataset->'tasks') task
          WHERE (task->>'status' = 'planned' OR task->>'planned_reason' <> '' OR task->>'empty_work_ack' = 'planned')
            AND coalesce(task->>'planned_reason_at', task->>'planned_judged_at', task->>'plan_confirmed_at',
                         task->>'empty_work_ack_at') IS NULL
        )
        SELECT CASE WHEN EXISTS (SELECT 1 FROM legacy) THEN (
          SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'entity_type', 'tasks', 'entity_id', legacy.id, 'result', 'applied',
            'run_id', h->'run_id', 'created_run_id', h->'created_run_id', 'applied_at', h->'applied_at',
            'reason', CASE WHEN h->>'reason' IN ('검토 답변: 계획일 뿐', '착수 전 예정 업무 확인') THEN h->>'reason' END,
            'after', jsonb_build_object('status', h#>'{after,status}', 'empty_work_ack', h#>'{after,empty_work_ack}')
          ))), '[]'::jsonb)
          FROM jsonb_array_elements(d.dataset->'history') h JOIN legacy ON legacy.id = h->>'entity_id'
          WHERE h->>'entity_type' = 'tasks' AND h->>'result' = 'applied'
            AND ((h#>>'{after,status}' = 'planned' AND h#>>'{before,status}' IS DISTINCT FROM 'planned')
              OR (h->>'reason' = '착수 전 예정 업무 확인' AND h#>>'{after,empty_work_ack}' = 'planned'))
        ) ELSE '[]'::jsonb END
      ))` : sql`d.dataset`;
  const [row] = await tx.execute<{
    dataset: object;
    isExample: boolean;
    revision: string;
    name: string;
    description: string | null;
    role: 'admin' | 'member';
    members: { id: string; name: string }[];
  }>(sql`
    SELECT ${datasetColumn} AS dataset, d.is_example AS "isExample", d.updated_at::text AS revision, w.name,w.description,
      m.role, roster.members
    FROM ax_manager_workspaces d JOIN workspaces w ON w.id=d.workspace_id
    JOIN workspace_members m ON m.workspace_id = d.workspace_id
    CROSS JOIN LATERAL (
      SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.user_id, 'name', c.profile_name)
        ORDER BY c.user_id), '[]'::jsonb) AS members
      FROM public.ax_manager_connected_members(d.workspace_id) c
    ) roster
    WHERE d.workspace_id = ${workspaceId}::uuid AND m.user_id = ${userId}::uuid
    AND m.role IN ('admin', 'member') ${visibleWorkspaces()}
    AND ((d.is_example AND NOT ${write}) OR EXISTS (
      SELECT 1 FROM ax_manager_sync_jobs j WHERE j.workspace_id = d.workspace_id
        AND j.user_id = m.user_id AND j.kind = 'collect' ${write ? sql`FOR SHARE OF j` : sql``}
    ))
    ${write ? sql`FOR UPDATE OF d FOR SHARE OF m` : sql``}`);
  if (!row) throw Object.assign(new Error('workspace_not_found'), { status: 404 });
  if (row.isExample) return row;
  const rosterVersion = createHash('sha256').update(JSON.stringify(row.members)).digest('hex');
  const revision = row.revision + '/' + rosterVersion;
  if (mode === 'version') return { ...row, revision };
  const raw = row.dataset as { projects?: { display_owner?: string }[]; persons?: {person_id: string; display_name: string}[] };
  const connected = row.members.filter(m => connectedPersonId(raw.persons ?? [], m.id) === 'person-os-' + m.id).map((m) => ({
    person_id: 'person-os-' + m.id,
    display_name: m.name,
  }));
  const workspacePersons = row.members.map((m) => ({
    user_id: m.id,
    person_id: connectedPersonId(raw.persons ?? [], m.id),
  }));
  // A ledger snapshot may contain imported people or an unverified project label.
  // Keep the original task/worklog references so reconnecting restores verified credit.
  const dataset = {
    ...raw,
    ...(raw.projects && { projects: raw.projects.map(({ display_owner: _label, ...p }) => p) }),
    // The profile name wins; a stored record keeps its aliases, version and merge.
    persons: [...[...(raw.persons ?? []), ...connected].reduce((all, p) =>
      all.set(p.person_id, { ...all.get(p.person_id), ...p }), new Map<string, object>()).values()],
    workspacePersons,
  };
  return { ...row, dataset, revision };
}

export function workspaceData(tx: UserScopedTx, userId: string, workspaceId: string, write: boolean) {
  return readWorkspace(tx, userId, workspaceId, write ? 'write' : 'full');
}

type WorkView = ReturnType<typeof makeView> & {
  connectedPersonIds: string[];
  viewerConnected: boolean;
  isExample: boolean;
  role: string;
  correctionReady: boolean;
  version: string;
  classificationReviews: Array<
    ReturnType<typeof classificationReviews>[number] | ReturnType<typeof missingWorkReviews>[number]
  >;
  autoActions: ReturnType<typeof autoActionItems>;
  hiddenSources: ReturnType<typeof hiddenSources>;
};
// A v6 task (planned/cancelled status or an assignment date) is asked by the progress question instead.
// A task a person confirmed under way on its progress question (D01) is not asked again either.
const v6Task = (t: {status?: string; assigned_at?: string; plan_confirmed_at?: string}) =>
  t.status === 'planned' || t.status === 'cancelled' || !!t.assigned_at || !!t.plan_confirmed_at;
export function missingWorkReviews(dataset: object, view = makeView(dataset)) {
  const {tasks} = dataset as {tasks: {task_id:string;status?:string;version?:number;empty_work_ack?:string;assigned_at?:string;plan_confirmed_at?:string}[]};
  const byId = new Map(tasks.map(t => [t.task_id, t]));
  // A waiting project (진행 안 함) is out of the open list; its plans are not asked for work.
  return view.projects.filter(p => p.state !== 'waiting').flatMap(p => p.tasks.flatMap(t => {
    const row = byId.get(t.id);
    if (!row || t.subtasks.length || v6Task(row) || (row.empty_work_ack === 'planned' && row.status !== 'completed')) return [];
    return [{id:'missing-work:'+t.id, version:row.version || 1, status:'open' as const,
      subjectType:'task' as const, subjectId:t.id, title:t.title, projectName:p.name,
      proposal:'작업 내역이 없습니다. 실제로 진행했다면 작업을 기록해 주세요.',
      missingWork:true, canConfirmPlan:row.status !== 'completed'}];
  }));
}
export function getWorkView(userId: string, workspaceId: string): Promise<WorkView>;
export function getWorkView(
  userId: string,
  workspaceId: string,
  etag: string | null,
): Promise<WorkView | { version: string; unchanged: true }>;
export function getWorkView(userId: string, workspaceId: string, etag?: string | null): Promise<WorkView | {version: string; unchanged: true}> {
  return withUserScope(userId, async (tx) => {
    const versionOf = (row: {revision: string; role: string}) =>
      '"' + workspaceId + '/' + row.revision + '/' + row.role + '"';
    if (etag) {
      const version = versionOf(await readWorkspace(tx, userId, workspaceId, 'version'));
      if (etag === version) return { version, unchanged: true as const };
    }
    // Read current permissions, roster and data together, including after a stale ETag.
    const row = await readWorkspace(tx, userId, workspaceId, 'view');
    const { dataset, isExample, members, role } = row;
    const version = versionOf(row);
    // The legacy view echoes full decided completion reviews. Classification evidence is private.
    const reviews = ((dataset as { reviews?: { kind?: string }[] }).reviews ?? []).filter(
      (r) => r.kind !== 'classification',
    );
    const view = makeView({ ...dataset, reviews });
    if (role !== 'admin') {
      view.correctionData.persons = view.correctionData.persons.map(({aliases: _aliases, ...person}) => person);
    }
    const classifications = classificationReviews(dataset);
    const visibleReviews = new Set([
      ...classifications.map(r => r.id),
      ...((view.reviews ?? []) as {id:string}[]).map(r => r.id),
    ]);
    return {
      ...view,
      connectedPersonIds: [...new Set(members.map(m => connectedPersonId((dataset as {persons?: Record<string, unknown>[]}).persons ?? [], m.id)))],
      // Only a member with a connected work account may answer the review box (design 8).
      viewerConnected: members.some(m => m.id === userId),
      classificationReviews: [...classifications, ...missingWorkReviews(dataset, view)],
      worklogReviewIds: worklogReviewIds(dataset, visibleReviews),
      // Confident consolidation changes a member can see and undo (D14).
      autoActions: autoActionItems(dataset),
      // Hidden material only an admin can show again (D04).
      hiddenSources: role === 'admin' ? hiddenSources(dataset) : [],
      isExample,
      role,
      correctionReady: true,
      version,
    };
  });
}

// Only a member who connected a work account may answer the review box (design 8).
async function requireConnected(tx: UserScopedTx, userId: string, workspaceId: string) {
  const [row] = await tx.execute<{ connected: boolean; member: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM public.ax_manager_connected_members(${workspaceId}::uuid) c
        WHERE c.user_id = ${userId}::uuid) AS connected,
      EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ${workspaceId}::uuid
        AND m.user_id = ${userId}::uuid AND m.role IN ('admin', 'member')) AS member`);
  // A non-member keeps the generic not-found answer from workspaceData.
  if (row?.member && !row.connected)
    throw Object.assign(new Error('업무 계정을 연결한 팀원만 검토에 답할 수 있습니다.'), { status: 403 });
}

export function correctWork(userId: string, workspaceId: string, input: unknown) {
  return withUserScope(userId, async (tx) => {
    const request = input as { entity?: unknown; op?: unknown } | null;
    const isReview = request?.entity === 'review' || request?.entity === 'auto-action' ||
      (request?.entity === 'task' && request.op === 'assign-missing');
    if (isReview) await requireConnected(tx, userId, workspaceId);
    const { dataset, role } = await workspaceData(tx, userId, workspaceId, true);
    const now = new Date().toISOString();
    const answer = input as { entity?:string; op?:string; id?:string; version?:number; fields?: Record<string,unknown> } | null;
    if (answer?.entity==='review' && answer.op==='decide' && typeof answer.id==='string' && answer.id.startsWith('missing-work:')) {
      const row=missingWorkReviews(dataset).find(r=>r.id===answer.id);
      if (!row || row.version!==answer.version) throw Object.assign(new Error('이미 변경된 태스크입니다.'),{status:409});
      const fields=answer.fields;
      let next: object;
      if(fields?.decision==='예정 확인' && row.canConfirmPlan){
        const d=structuredClone(dataset) as {tasks:Record<string,unknown>[];history:Record<string,unknown>[]};
        const task=d.tasks.find(t=>t.task_id===row.subjectId)!;
        const before={...task};
        Object.assign(task,{empty_work_ack:'planned',empty_work_ack_at:now,version:row.version+1});
        d.history.push({change_id:randomUUID(),entity_type:'tasks',entity_id:row.subjectId,before,after:{...task},actor_id:userId,applied_at:now,result:'applied',reason:'착수 전 예정 업무 확인'});
        next=d;
      } else if(fields?.decision==='작업 기록'){
        next=correct(dataset,{entity:'worklog',op:'create',version:0,fields:{task_id:row.subjectId,title:fields.title,
          ...(fields.performed_at ? {performed_at:fields.performed_at} : {}), ...(fields.owner ? {owner:fields.owner} : {}), ...('owners' in fields ? {owners:fields.owners} : {})}},userId,randomUUID(),now,true).dataset;
      } else throw Object.assign(new Error('검토 응답을 확인하세요.'),{status:400});
      await tx.execute(sql`UPDATE ax_manager_workspaces SET dataset=${JSON.stringify(next)}::jsonb,updated_at=clock_timestamp() WHERE workspace_id=${workspaceId}`);
      return {ok:true,id:row.id,version:row.version+1};
    }
    const update =
      releaseHidden(dataset, input, userId, now, role) ??
      undoAutoAction(dataset, input, userId, now) ??
      resolveClassification(dataset, input, userId, now, role) ??
      correct(dataset, input, userId, randomUUID(), now, false, role, isReview);
    const projectStateChange = answer?.entity === 'project' && answer.op === 'update' && answer.fields?.state !== undefined;
    if (!projectStateChange) fillPlansFromWork(update.dataset, now);
    await tx.execute(sql`UPDATE ax_manager_workspaces SET dataset = ${JSON.stringify(update.dataset)}::jsonb,
      updated_at = now() WHERE workspace_id = ${workspaceId}::uuid`);
    return update.result;
  });
}
