/** Native workbook schema. Null in a projected row means a column belongs to the team. */
export const nativeTabs = {
  '프로젝트 현황': [
    '프로젝트',
    '구분',
    '책임자',
    '현재 단계',
    '완료 / 전체',
    '이번 주 변화',
    '다음 할 일',
    '지원·결정 필요',
    '프로젝트 폴더',
    '프로젝트 ID',
    // Added after the first workbooks; the publisher appends these columns to an older tab.
    '상태',
    '사유',
  ],
  '주간 보고': ['기간', '프로젝트', '할 일', '담당자', '시작일', '마감일', '업무 상태'],
  태스크: [
    '프로젝트',
    '할 일',
    '담당자',
    '단계',
    '시작일',
    '마감일',
    '상태',
    '설명',
    '최근 작업일',
    '완료일',
    '완료 근거',
    '태스크 ID',
    '프로젝트 ID',
    '버전',
  ],
  '작업 기록': [
    '작업일',
    '수행자',
    '프로젝트',
    '연결 태스크',
    '한 일',
    '공유 가능 근거',
    '작업 ID',
    '태스크 ID',
  ],
  '확인·정정': [
    '프로젝트',
    '대상 태스크',
    '확인할 내용',
    '현재 값',
    '요청 종류',
    '제안 값',
    '사유·지원 요청',
    '요청자',
    '처리 상태',
    '처리 결과',
    '요청 ID',
    '대상 ID',
    '대상 버전',
  ],
  '근거 목록': [
    '프로젝트',
    '관련 태스크',
    '작업 기록',
    '유형',
    '자료명',
    '발생일',
    '원본 링크',
    '근거 ID',
    '대상 ID',
  ],
  '변경 이력': [
    '반영 일시',
    '프로젝트',
    '대상',
    '항목',
    '이전 값',
    '새 값',
    '변경 주체',
    '사유',
    '변경 ID',
    '요청 ID',
  ],
} as const;
export type Tab = keyof typeof nativeTabs;
export const tabNames = Object.keys(nativeTabs) as Tab[];
/** Earlier titles of a tab or column. The publisher renames them in the team workbook. */
export const legacyTabTitles: Partial<Record<Tab, string[]>> = { '주간 보고': ['이번 주·다음 주'] };
export const legacyHeaders: Partial<Record<Tab, Record<string, string[]>>> = {
  태스크: { 설명: ['완료 기준'] },
};
/** Columns added to a tab later. An older workbook without them gets them appended. */
export const addedHeaders: Partial<Record<Tab, string[]>> = { '프로젝트 현황': ['상태', '사유'] };
type Value = string | number | null;
export type OutputRow = { key: string; cells: Value[] };
type Raw = Record<string, unknown>;
type Log = { assignmentNames?: string[]; id: string; owner: string; owners?: string[]; title: string; performedAt: string; sourceId?: string };
type Task = {
  assignedPersonIds?: string[];
  id: string;
  title: string;
  owner: string;
  stage: string;
  startDate?: string;
  dueDate?: string;
  status: string;
  completedAt?: string;
  completionBasis?: string;
  weeklySummary?: string;
  detail: string;
  description?: string;
  subtasks: Log[];
};
type Project = {
  id: string;
  name: string;
  kind: string;
  owner: string;
  state?: string;
  closedAt?: string;
  outcome?: string;
  waitingAt?: string;
  waitingReason?: string;
  tasks: Task[];
  files: {
    id: string;
    name: string;
    source: string;
    url?: string;
    availability: string;
    createdAt?: string;
  }[];
};
type Pair = { project: Project; task: Task };
type ReportRow = { projectId: string; taskId: string };
type WeeklyReport = {
  lastWeek: { completed: ReportRow[]; progressed: ReportRow[] };
  thisWeek: { completed: ReportRow[]; continuing: ReportRow[]; starting: ReportRow[] };
  stalled: ReportRow[];
};
const { makeView } = require('./upstream/server/core/view.cjs') as {
  makeView(d: object): {
    projects: Project[];
    demoAsOf: string;
    correctionData: { tasks: { id: string; version: number }[] };
    reviews: { id: string; title: string; desc: string; taskId: string }[];
  };
};
const model = require('../../../public/ax-manager/model.js') as {
  day(v?: string): string;
  weekRange(asOf: string): { start: string; end: string };
  weeklyReport(view: { projects: Project[] }, asOf: string): WeeklyReport;
  progress(project: Project, asOf: string): { done: number; total: number };
  taskState(task: Task, asOf: string): string;
  nextTask(project: Project): Task | undefined;
  stageStates(project: Project, asOf: string): { stage: string; status: string }[];
  weekRecords(
    projects: Project[],
    range: { start: string; end: string },
  ): { subtask: Log; task: Task }[];
  waitingReason(project: Project, format?: (day: string) => string): string;
};
const { kstMinute } = require('./kstTime.cjs') as { kstMinute(v?: string): string };
const label = (v: unknown) => (typeof v === 'string' ? v : '');
const records = (v: unknown): Raw[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Raw =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {};
// Task state as the screen shows it (model.js taskState).
const screenStates: Record<string, string> = {
  completed: '완료',
  active: '진행 중',
  late: '지연',
  needs_check: '확인 필요',
  planned: '예정',
  cancelled: '취소',
};
// Project state as the screen names it (판별-규칙 7절).
const projectStates: Record<string, string> = {
  active: '진행 중',
  closing: '종료 검토 중',
  paused: '보류',
  closed: '종료',
  waiting: '대기',
};
const projectReason = (p: Project) =>
  p.state === 'waiting'
    ? model.waitingReason(p, (d) => d)
    : p.state === 'closed'
      ? ['종료' + (model.day(p.closedAt) ? '(' + model.day(p.closedAt) + ')' : ''), p.outcome].filter(Boolean).join(' · ')
      : '';
const taskStateLabel = (t: Task, asOf: string) =>
  screenStates[model.taskState(t, asOf)] ?? '진행 중';
// A stored status in the change history has no date to judge lateness against.
const storedState = (v: unknown) =>
  v === 'completed' ? '완료' : v === 'cancelled' ? '취소' : v === 'planned' ? '예정' : '진행 중';
const handled = (status: unknown) => status === 'decided' || status === 'resolved';
const reviewState = (v: unknown) => (v === 'open' ? '요청' : handled(v) ? '처리 완료' : label(v));
// reviewAnswer.ts and upstream correction.cjs record English reasons; the sheet shows Korean.
const reasonLabels: Record<string, string> = {
  'human classification decision': '사람이 분류함',
  'human review answer': '검토 답변',
  'human review correction': '검토 답변',
  'human correction decide': '검토 답변',
  'human correction reopen': '검토 다시 열기',
  'human correction create': '사람이 추가함',
  'human correction update': '사람이 수정함',
  'human correction remove': '사람이 삭제함',
  'human correction merge': '사람이 합침',
  'human task removal': '사람이 삭제함',
  'human person merge': '사람 합치기',
  'human project merge': '프로젝트 합치기',
};
const reasonLabel = (reason: unknown, actor: unknown) => {
  const text = label(reason);
  if (reasonLabels[text]) return reasonLabels[text];
  if (!text || /[가-힣]/.test(text)) return text;
  return actor === 'system' ? '자동 처리' : '사람이 수정함';
};
const appliedAt = (v: unknown) => kstMinute(label(v)) || label(v);
const dateCell = (v?: string): number | string => {
  const day = model.day(v);
  return day ? Date.parse(day + 'T00:00:00Z') / 86400000 + 25569 : '';
};
const historyFields: Record<string, string> = {
  name: '프로젝트',
  title: '제목',
  status: '상태',
  stage: '단계',
  start_date: '시작일',
  due_date: '마감일',
  completed_at: '완료일',
  performed_at: '작업일',
  decision: '처리 결과',
  description: '설명',
  project_id: '프로젝트',
  task_id: '연결 태스크',
  assignee_id: '담당자',
  performer_id: '수행자',
  performer_ids: '공동 수행자',
  weekly_summary: '이번 주 변화',
  summary: '요약',
  completion_basis: '완료 근거',
  eta: '종료 예정',
  state: '프로젝트 상태',
  plan_checked_at: '계획 확인',
  progress_confirmed_at: '진행 확인',
};
export function projectSheet(dataset: object) {
  const raw = dataset as Raw;
  for (const field of [
    'projects',
    'tasks',
    'persons',
    'worklogs',
    'sources',
    'sourceEvents',
    'reviews',
    'runs',
    'links',
    'history',
  ]) {
    if (!Array.isArray(raw[field])) throw new Error('팀 데이터의 필수 목록이 누락되었습니다.');
  }
  const view = makeView(dataset);
  const out = Object.fromEntries(tabNames.map((tab) => [tab, []])) as unknown as Record<
    Tab,
    OutputRow[]
  >;
  const add = (tab: Tab, key: string, ...cells: Value[]) => {
    out[tab].push({ key, cells });
  };
  const completedRuns = new Set(
    records(raw.runs)
      .filter((r) => r.state === 'complete')
      .map((r) => r.run_id),
  );
  const visible = (row: Raw) =>
    [row.run_id, row.created_run_id].every((id) => !id || completedRuns.has(id));
  const versions = new Map(view.correctionData.tasks.map((t) => [t.id, t.version]));
  const persons = new Map(
    records(raw.persons)
      .filter(visible)
      .map((p) => [p.person_id, label(p.display_name)]),
  );
  for (const p of records(raw.workspacePersons))
    if (persons.has(p.person_id)) persons.set(p.user_id, persons.get(p.person_id)!);
  const tasks = new Map<string, Pair>();
  const taskOwners = (t: Task) => [...new Set([t.owner, ...(t.assignedPersonIds ?? []).map(id => persons.get(id)), ...t.subtasks.flatMap(log => log.owners ?? [log.owner])].filter(Boolean))].join(', ');
  const logs = new Map<string, { project: Project; task: Task; log: Log }>();
  const projects = new Map(view.projects.map((p) => [p.id, p]));
  const week = model.weekRange(view.demoAsOf);
  const report = model.weeklyReport(view, view.demoAsOf);
  const pair = (r: ReportRow): Pair => {
    const project = view.projects.find((p) => p.id === r.projectId)!;
    return { project, task: project.tasks.find((t) => t.id === r.taskId)! };
  };
  const thisWeek = [...report.thisWeek.continuing, ...report.thisWeek.starting].map(pair);
  for (const p of view.projects) {
    const stages = model
      .stageStates(p, view.demoAsOf)
      .filter((s) => s.status === '진행')
      .map((s) => s.stage);
    const deltas = model
      .weekRecords([p], week)
      .map((r) => r.task.weeklySummary || r.subtask.title)
      .filter(Boolean);
    for (const { project, task } of thisWeek)
      if (project.id === p.id && task.weeklySummary) deltas.push(task.weeklySummary);
    const next = model.nextTask(p);
    const ratio = model.progress(p, view.demoAsOf);
    add(
      '프로젝트 현황',
      p.id,
      p.name,
      p.kind === 'hq' ? '본부 프로젝트' : p.kind === 'ops' ? 'AX운영' : '프로젝트',
      p.owner,
      stages.join(', '),
      // A waiting project is out of every completion count.
      p.state === 'waiting' ? '' : ratio.done + ' / ' + ratio.total,
      [...new Set(deltas)].join('\n'),
      [next?.title, next?.weeklySummary].filter(Boolean).join('\n'),
      null,
      null,
      p.id,
      projectStates[p.state ?? 'active'] ?? '진행 중',
      projectReason(p),
    );
    for (const t of p.tasks) {
      tasks.set(t.id, { project: p, task: t });
      const dates = t.subtasks
        .map((l) => model.day(l.performedAt))
        .filter(Boolean)
        .sort();
      add(
        '태스크',
        t.id,
        p.name,
        t.title,
        taskOwners(t),
        t.stage || '',
        dateCell(t.startDate),
        dateCell(t.dueDate),
        taskStateLabel(t, view.demoAsOf),
        t.detail || t.description || '',
        dateCell(dates.at(-1)),
        dateCell(t.completedAt),
        label(t.completionBasis),
        t.id,
        p.id,
        versions.get(t.id) || 1,
      );
      for (const l of t.subtasks) {
        logs.set(l.id, { project: p, task: t, log: l });
        const file = p.files.find(
          (f) => f.id === l.sourceId && f.availability === 'available' && f.name,
        );
        const workers = (l.owners ?? [l.owner]).filter(Boolean);
        add(
          '작업 기록',
          l.id,
          dateCell(l.performedAt),
          [...new Set(workers.length ? workers : l.assignmentNames)].join(', '),
          p.name,
          t.title,
          l.title,
          file?.name || '',
          l.id,
          t.id,
        );
      }
    }
  }
  const periods: [string, Pair[]][] = [
    ['지난주 완료', report.lastWeek.completed.map(pair)],
    ['지난주 진행', report.lastWeek.progressed.map(pair)],
    ['이번 주 완료', report.thisWeek.completed.map(pair)],
    ['이번 주 계속', report.thisWeek.continuing.map(pair)],
    ['이번 주 시작', report.thisWeek.starting.map(pair)],
    // Not current and no work in 14 days: the screen calls this 확인 필요.
    ['확인 필요', report.stalled.map(pair)],
  ];
  for (const [period, items] of periods)
    for (const { project: p, task: t } of items) {
      add(
        '주간 보고',
        JSON.stringify([period, t.id]),
        period,
        p.name,
        t.title,
        taskOwners(t),
        dateCell(t.startDate),
        dateCell(t.dueDate),
        taskStateLabel(t, view.demoAsOf),
      );
    }
  const events = new Map(
    records(raw.sourceEvents)
      .filter(visible)
      .map((e) => [e.event_key, e.source_key]),
  );
  const messageSources = new Map(
    records(raw.sources)
      .filter((s) => visible(s) && s.kind === 'message' && s.availability === 'available')
      .map((s) => [s.source_key, s]),
  );
  const evidenceKeys = new Set<string>();
  for (const link of records(raw.links).filter(visible)) {
    if (link.status !== 'confirmed') continue;
    const target = label(link.target_id);
    const log = link.target_type === 'worklog' ? logs.get(target) : undefined;
    const pair = log || (link.target_type === 'task' ? tasks.get(target) : undefined);
    const source =
      link.evidence_type === 'event'
        ? events.get(link.evidence_key)
        : link.evidence_type === 'source'
          ? link.evidence_key
          : undefined;
    let file = pair?.project.files.find(
      (f) => f.id === source && f.availability === 'available' && f.name,
    );
    const message = messageSources.get(source);
    if (!file && message && typeof source === 'string') {
      // Authenticated email and chat links remain permission-checked at the provider.
      // Their workbook captions never include message text, sender, or the stored subject.
      const service = /^gmail:/i.test(source)
        ? 'Gmail'
        : /^chat:/i.test(source)
          ? 'Google Chat'
          : '';
      let url = '';
      try {
        const u = new URL(label(message.uri));
        if (
          u.protocol === 'https:' &&
          !u.username &&
          !u.password &&
          ((service === 'Gmail' && u.hostname === 'mail.google.com') ||
            (service === 'Google Chat' && u.hostname === 'chat.google.com'))
        )
          url = u.href;
      } catch {
        /* A source can lack an original-service URL. */
      }
      if (service)
        file = {
          id: source,
          name: service,
          source: service,
          availability: 'available',
          url,
          createdAt: label(message.created_at),
        };
    }
    if (!pair || !file) continue;
    const key = JSON.stringify([file.id, target]);
    if (evidenceKeys.has(key)) continue;
    evidenceKeys.add(key);
    add(
      '근거 목록',
      key,
      pair.project.name,
      pair.task.title,
      log?.log.title || '',
      file.source,
      file.name,
      dateCell(file.createdAt),
      file.url || '',
      file.id,
      target,
    );
  }
  for (const r of records(raw.reviews).filter(visible)) {
    const pair = tasks.get(label(r.subject_id));
    const id = label(r.review_id);
    if (
      r.kind === 'classification' &&
      r.team_safe === true &&
      label(r.proposal) &&
      ['task', 'project', 'team'].includes(label(r.subject_type))
    ) {
      const project =
        r.subject_type === 'project' ? projects.get(label(r.subject_id)) : pair?.project;
      add(
        '확인·정정',
        id,
        project?.name || label(r.proposed_project),
        pair?.task.title || label(r.proposed_title),
        label(r.proposal),
        '',
        null,
        null,
        null,
        null,
        handled(r.status) ? '처리 완료' : '요청',
        label(r.decision),
        id,
        label(r.subject_id),
        pair ? versions.get(pair.task.id) || 1 : typeof r.version === 'number' ? r.version : 1,
      );
      continue;
    }
    if (!pair || r.kind !== 'completion' || r.subject_type !== 'task') continue;
    add(
      '확인·정정',
      id,
      pair.project.name,
      pair.task.title,
      label(r.proposal) || '완료 여부 확인',
      taskStateLabel(pair.task, view.demoAsOf),
      null,
      null,
      null,
      null,
      handled(r.status) ? '처리 완료' : '요청',
      label(r.decision),
      id,
      pair.task.id,
      versions.get(pair.task.id) || 1,
    );
  }
  const history = records(raw.history).filter(visible);
  // Deleting a task also deletes its live worklogs. Retain the project association for their audit rows.
  const historicalProjects = new Map<string, string>();
  const historicalTasks = new Map<string, string>();
  for (const change of history) {
    const row = { ...obj(change.before), ...obj(change.after) };
    if (change.entity_type === 'tasks' && row.project_id)
      historicalProjects.set(label(change.entity_id), label(row.project_id));
    if (change.entity_type === 'worklogs' && row.task_id)
      historicalTasks.set(label(change.entity_id), label(row.task_id));
    if (change.entity_type === 'reviews' && row.subject_id)
      historicalTasks.set(label(change.entity_id), label(row.subject_id));
  }
  for (const change of history) {
    const before = obj(change.before),
      after = obj(change.after),
      row = change.after ? after : before;
    const id = label(change.entity_id),
      kind = label(change.entity_type);
    if (!['tasks', 'worklogs', 'reviews', 'projects'].includes(kind)) continue;
    const review =
      kind === 'reviews'
        ? records(raw.reviews).find((r) => r.review_id === id && visible(r))
        : undefined;
    const taskId =
      kind === 'tasks'
        ? id
        : label(row.task_id || row.subject_id || review?.subject_id || historicalTasks.get(id));
    const pair = logs.get(kind === 'worklogs' ? id : '') || tasks.get(taskId);
    const classification =
      review?.kind === 'classification' && review.team_safe === true ? review : undefined;
    if (review?.kind === 'classification' && !classification) continue;
    const project =
      projects.get(kind === 'projects' ? id : label(row.project_id)) ||
      pair?.project ||
      projects.get(label(classification?.subject_id)) ||
      tasks.get(label(classification?.resolved_task_id))?.project ||
      projects.get(historicalProjects.get(taskId) || '');
    if (!project && !classification) continue;
    const projectName = project?.name || label(classification?.proposed_project);
    const fields = Object.keys(historyFields).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    const humanValue = (field: string, value: unknown) => {
      if (value == null) return '';
      if (field === 'status' && kind === 'tasks') return storedState(value);
      if (field === 'status' && kind === 'reviews') return reviewState(value);
      if (field === 'state' && kind === 'projects') return projectStates[label(value)] ?? label(value);
      if (field === 'plan_checked_at' || field === 'progress_confirmed_at') return appliedAt(value);
      if (['assignee_id', 'performer_id'].includes(field)) return persons.get(value) || '';
      if (field === 'performer_ids' && Array.isArray(value)) return value.map(id => persons.get(id)).filter(Boolean).join(', ');
      if (field === 'project_id') return projects.get(label(value))?.name || '';
      if (field === 'task_id') return tasks.get(label(value))?.task.title || '';
      return label(value);
    };
    const diff = (entry: Raw) => fields.map((f) => humanValue(f, entry[f])).join('\n');
    const cid = label(change.change_id);
    add(
      '변경 이력',
      cid,
      appliedAt(change.applied_at),
      projectName,
      label(row.title) || pair?.task.title || label(classification?.proposed_title) || projectName,
      fields.map((f) => historyFields[f]).join('\n') || '변경',
      diff(before),
      diff(after),
      persons.get(change.actor_id) || (change.actor_id === 'system' ? '시스템' : '팀원'),
      reasonLabel(change.reason, change.actor_id),
      cid,
      kind === 'reviews' ? id : label(change.review_id),
    );
  }
  return out;
}
