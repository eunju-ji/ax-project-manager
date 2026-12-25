'use strict';
// UI ported from AX Project Manager 6eba366; requests use the selected OS workspace.
const workspaceId = new URLSearchParams(location.search).get('workspaceId');
const workUrl = '/api/ax-manager/work?workspaceId=' + encodeURIComponent(workspaceId || '');
const AX_DATA = { projects: [], reviews: [], folders: {}, demoAsOf: '', demoNotice: '' };
const AX_ASSETS = {};
let exampleWorkspace = false;
let adminDetailFocus = '';
let pendingAdminRoute = null;
let adminRouteReady = false;

const icon = (name, size = 17) => {
  const paths = {
    deliverable:
      '<rect x="2" y="3" width="20" height="5" rx="1.5"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="m8 14 3 3 5-5"/>',
    people:
      '<circle cx="9" cy="7" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M18 21v-3a6 6 0 0 0-2-4.5"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/>',
    arrow: '<path d="M5 12h14m-7-7 7 7-7 7"/>',
    back: '<path d="M19 12H5m7 7-7-7 7-7"/>',
    flag: '<path d="M5 21V4c5-3 9 3 15 0v10c-6 3-10-3-15 0"/>',
    resume: '<path d="M4 10h9a6 6 0 0 1 0 12M9 5l-5 5 5 5" transform="translate(0 -2)"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
    layers: '<path d="m12 2 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 17l9 5 9-5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',
    chart: '<path d="M4 20V5M4 20h17M8 16l4-5 4 2 4-7"/>',
    external: '<path d="M13 5h6v6M19 5l-9 9M19 13v6H5V5h6"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    columns: '<path d="M3 4h8v16H3zM13 4h8v16h-8z"/>',
    sort: '<path d="m4 7 4-4 4 4M8 3v18M20 17l-4 4-4-4m0 4V3"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
    link: '<path d="M10 13a5 5 0 0 0 7 .3l2-2a5 5 0 0 0-7-7l-1.2 1.2M14 11a5 5 0 0 0-7-.3l-2 2a5 5 0 0 0 7 7l1.2-1.2"/>',
    expand: '<path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5"/>',
    folder:
      '<path d="M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2Z"/><path d="M2 10h20"/>',
    settings:
      '<circle cx="12" cy="12" r="3"/><path d="m12 2 2 3 4-1 1 4 3 2-2 4 1 4-4 1-2 3-3-2-4 1-1-4-3-2 2-4-1-4 4-1z"/>',
    dot: '<circle cx="12" cy="12" r="4"/>',
    filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
    pencil: '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M9 7l1-3h4l1 3M6 7l1 13h10l1-13"/>',
    move: '<path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4 4-4-4 4-4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
  };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.dot}</svg>`;
};
/// <reference path="icons.ts" />
let saveStatus = '';
let saving = false;
let sessionInfo = null;
let correctionData = { persons: [], tasks: [], worklogs: [], reviews: [] };
// The live UI groups by OS person ID; a profile name can change or be shared.
let rosterNames = new Map();
let connectedPersonIds = [];
// Closed projects leave the table, counts, progress and pickers (design 8); they are listed below.
// Their work up to the close stays in the history (weekly view, heatmap).
let closedProjects = [];
// Waiting projects (대기, answered 진행 안 함) are in no count, history or picker; listed last.
let waitingProjects = [];
const historyProjects = () => projects.concat(closedProjects.map(M.beforeClose));
const anyProject = () => projects.concat(closedProjects, waitingProjects);
let viewerConnected = true;
const ownerName = (id) =>
  rosterNames.get(id) ?? correctionData.persons.find((p) => p.id === id)?.name ?? id;
const unknownWorkerTag = '<small class="check-tag">작업자 미상</small>';
const displayedWorkers = log => {
  const actual = M.worklogOwners(log);
  return actual.length ? actual : (log.assignmentIds || []).filter(M.knownOwner);
};
const workerLabel = log => {
  const names = [...new Set(displayedWorkers(log).map(ownerName))];
  return names.length ? esc(names.join(', ')) : unknownWorkerTag;
};
const missingWorker = log => !displayedWorkers(log).length;
const teamOwners = () => (exampleWorkspace ? M.owners(projects) : connectedPersonIds);
const taskPeople = (task) => [...new Set([task.owner, ...(task.assignedPersonIds || []), ...task.subtasks.flatMap(M.worklogOwners)].filter(Boolean))];
const taskPeopleLabel = (task) => [...new Set(taskPeople(task).map(ownerName))].join(', ');
let correctionReady = false;
let correctionEditor = null;
const editable = () => correctionReady && ['member', 'admin'].includes(sessionInfo?.role);
const isAdmin = () => !exampleWorkspace && editable() && sessionInfo?.role === 'admin';
const shellOwnsNavigation = () => window.parent !== window && new URLSearchParams(location.search).has('ui');
function editButton(label, entity, op, id, project = '', task = '') {
  return editable()
    ? `<button class="edit-action${op === 'create' ? ' ghost-add manager-action action-ghost' : ''}" data-action="correction" data-entity="${entity}" data-op="${op}" data-id="${esc(id)}" data-project="${esc(project)}" data-task="${esc(task)}">${op === 'create' ? icon('plus', 14) : ''}${label}</button>`
    : '';
}
// Quiet icon button (worklog edit/move/delete, task delete): low contrast at rest.
function iconAction(name, label, entity, op, id, extra = '') {
  return editable()
    ? `<button type="button" class="quiet-icon" data-action="correction" data-entity="${entity}" data-op="${op}" data-id="${esc(id)}" ${extra} aria-label="${esc(label)}" title="${esc(label)}">${icon(name, 15)}</button>`
    : '';
}
// Worklog edit in place: 'edit' = title/date/작업자, 'move' = task, 'create' = new entry at the end.
function workerChoices(selected = []) {
  const people = correctionData.persons.filter(person => person.id !== 'unknown');
  return '<fieldset class="worklog-workers"><legend>작업자</legend>' + people.map(person =>
    `<label><input type="checkbox" name="owners" value="${esc(person.id)}" ${selected.includes(person.id) ? 'checked' : ''}><span>${esc(person.name)}</span></label>`
  ).join('') + '</fieldset>';
}
function worklogForm(e, t, s) {
  const field = (name, label, value = '', type = 'text', limit = 120) =>
    `<label><span>${label}</span><input name="${name}" type="${type}" maxlength="${limit}" value="${esc(value)}"></label>`;
  const stored = s && correctionData.worklogs.find(r => r.id === s.id);
  const selected = displayedWorkers(stored || s || {});
  const body =
    e.mode === 'move'
      ? `<label class="wide"><span>태스크</span><select name="task_id">${projects
          .flatMap((p) => p.tasks.map((x) => ({ id: x.id, name: p.name + ' / ' + cleanWbs(x.title) })))
          .map((o) => `<option value="${esc(o.id)}" ${o.id === t.id ? 'selected' : ''}>${esc(o.name)}</option>`)
          .join('')}</select></label>`
      : field('title', '제목', s?.title || '') +
        field('performed_at', '날짜', s ? M.day(s.performedAt || '') : M.day(AX_DATA.demoAsOf), 'date') +
        workerChoices(selected) +
        (s ? '' : `<input type="hidden" name="task_id" value="${esc(t.id)}">`);
  return `<form id="correction-form" class="inline-form" data-mode="${esc(e.mode || '')}">${body}<div class="inline-form-actions"><button type="button" class="inline-save manager-action action-primary" data-action="correction-save">저장</button><button type="button" class="inline-cancel manager-action action-ghost" data-action="correction-cancel">취소</button></div></form>`;
}
// New task (project list): the same compact inline form as a worklog; the rest is edited in
// the drawer afterwards.
function correctionForm() {
  const e = correctionEditor;
  if (!e || e.entity !== 'task' || e.op !== 'create') return '';
  const field = (name, label, type = 'text') =>
    `<label><span>${label}</span><input name="${name}" type="${type}" maxlength="120" value=""></label>`;
  return (
    '<form id="correction-form" class="inline-form task-create-form">' +
    field('title', '제목') +
    `<label><span>담당</span><select name="owner">${personOptions()}</select></label>` +
    `<label><span>단계</span><select name="stage"><option value="">–</option>${stages.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select></label>` +
    field('start_date', '계획 시작', 'date') +
    field('due_date', '계획 마감', 'date') +
    `<input type="hidden" name="project_id" value="${esc(e.project)}">` +
    '<div class="inline-form-actions"><button type="button" class="inline-save manager-action action-primary" data-action="correction-save">저장</button><button type="button" class="inline-cancel manager-action action-ghost" data-action="correction-cancel">취소</button></div></form>'
  );
}
// '저장됨' fades after a few seconds so it does not read as a state of the next edit (A21).
// Only the status text is cleared; a full render would reset focus and open inputs.
const SAVED = '저장됨';
let savedTimer = 0;
function flashSaved() {
  saveStatus = SAVED;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => {
    if (saveStatus !== SAVED) return;
    saveStatus = '';
    document.querySelectorAll('[role="status"]').forEach((el) => {
      if (el.textContent === SAVED) el.textContent = '';
    });
  }, 4000);
}
async function sendCorrection(entity, op, id, fields) {
  if (!editable() || saving) return;
  saving = true;
  saveStatus = '저장 중';
  const editorFocus = correctionEditor?.returnFocus;
  const projectStateChange = entity === 'project' && op === 'update' && Boolean(fields.state);
  const boardMove = entity === 'project' && op === 'update' && Boolean(fields.kind);
  if (boardMove) {
    moveMessage = '이동을 저장하는 중입니다.';
    render('.admin-status');
  }
  const table =
    entity === 'task'
      ? correctionData.tasks
      : entity === 'worklog'
        ? correctionData.worklogs
        : entity === 'project'
          ? anyProject()
          : entity === 'person'
            ? correctionData.persons
            : correctionData.reviews;
  try {
    const response = await fetch(workUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entity,
        op,
        id: op === 'create' ? undefined : id,
        version: op === 'create' ? 0 : table.find((r) => r.id === id)?.version,
        ...(entity === 'review'
          ? {
              task_version: localVersions.get(
                completionReviews().find((r) => r.id === id)?.taskId || '',
              ),
            }
          : {}),
        fields,
      }),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(
        error.error === 'merge_target_referenced'
          ? '합쳐진 태스크가 참조하고 있어 변경할 수 없습니다.'
          : error.error === 'admin_required'
            ? '관리자만 바꿀 수 있습니다.'
          : response.status === 409
            ? '다른 변경이 먼저 저장됐습니다. 새로고침 후 다시 시도하세요.'
            : '저장하지 못했습니다. 입력을 확인하세요.',
      );
    }
    await loadLocal();
    if (projectStateChange && !state.admin) {
      state.projectStatus = fields.state;
      state.closedOpen = fields.state === 'closed';
      state.waitingOpen = fields.state === 'waiting';
      if (fields.state === 'active') state.openProjects.add(id);
    }
    if (boardMove) {
      const project = anyProject().find(p => p.id === id);
      const destination = project && KINDS.find(([key]) => key === projectKind(project))[1];
      moveMessage = project && projectKind(project) === fields.kind ? `이동을 완료했습니다. ${project.name} · ${destination}` : '목록을 갱신했습니다.';
    }
    correctionEditor = null;
    flashSaved();
    if (entity === 'task' && op === 'remove') state.drawerTask = '';
  } catch (e) {
    saveStatus = e instanceof Error ? e.message : '저장 실패';
    if (boardMove) {
      moveNeedsRefresh = true;
      moveMessage = `${saveStatus} 최신 목록에서 이동 결과를 확인하세요.`;
    }
  } finally {
    saving = false;
    let focus = editorFocus;
    if (projectStateChange) focus = `[data-action="project-lifecycle"][data-id="${CSS.escape(id)}"]`;
    if (boardMove && state.admin) focus = moveNeedsRefresh ? '[data-action="admin-refresh"]' : moveFocus;
    else if (editorFocus && correctionEditor) focus = '.task-drawer #correction-form :is(input:not([type=hidden]),select)';
    render(focus, editorFocus ? `.task-drawer [data-id="${CSS.escape(id)}"][data-mode="edit"]` : '');
  }
}
// One date from the weekly report table. Only a changed value is sent; an empty input clears it.
async function saveReportDate(input) {
  const field = input.dataset.inline,
    id = input.dataset.task,
    value = input.value || null;
  if (input.value === input.defaultValue) return;
  if (field === 'completed_at' && !value) {
    input.value = input.defaultValue;
    return;
  }
  const row = input.closest('td, .date-range');
  const start = row?.querySelector('[data-inline="start_date"]')?.value,
    due = row?.querySelector('[data-inline="due_date"]')?.value;
  if (start && due && start > due) {
    saveStatus = '계획 시작일이 마감일보다 늦습니다.';
    input.value = input.defaultValue;
    render();
    return;
  }
  await sendCorrection('task', 'update', id, { [field]: value });
}
const localVersions = new Map();
const M = AXModel,
  projects = AX_DATA.projects;
const THEMES = [
  { id: 'linear-notion', name: '기록 중심 보기', hint: '프로젝트 · 태스크 · 작업 기록' },
  { id: 'layout-2', name: '현황 중심 보기', hint: '현황 · 이번 주 · 일정' },
];
const pinKey = 'ax-project-pins:' + workspaceId;
function readPins() {
  try {
    const v = JSON.parse(localStorage.getItem(pinKey) || '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}
function togglePin(id) {
  if (state.pins.has(id)) state.pins.delete(id);
  else state.pins.add(id);
  try {
    localStorage.setItem(pinKey, JSON.stringify([...state.pins]));
  } catch {}
}
const stages = ['리서치', '기획', '프로토타입', '개발·테스트', '출시·운영'];
function cleanWbs(label) {
  return label.replace(/^\d+(?:\.\d+)*[.)]?\s+/, '');
}
function stageStates(p) {
  return M.stageStates({ ...p, tasks: p.tasks.map(effectiveTask) }, AX_DATA.demoAsOf);
}
function nextTask(p) {
  return M.nextTask({ ...p, tasks: p.tasks.map(effectiveTask) });
}
function stageTag(stage) {
  return (
    '<span class="stage-chip" title="' +
    esc(stage) +
    '" aria-label="' +
    esc(stage) +
    '">' +
    esc(stage) +
    '</span>'
  );
}
function projectStatusNote(p, status) {
  const n = p.tasks.filter(t => M.taskState(effectiveTask(t), AX_DATA.demoAsOf) === status).length;
  return n ? `<small class="status-note ${status}">${status === 'late' ? '지연' : '확인 필요'} ${n}건</small>` : '';
}
function projectSignals(p) {
  return (
    '<span class="project-signals">' +
    stages
      .filter((stage) => p.tasks.some((t) => t.stage === stage))
      .map(stageTag)
      .join('') +
    '</span>'
  );
}
function stageChip(t, p) {
  return t.stage ? stageTag(t.stage) : '—';
}
function projectAvatars(p) {
  const names = [...new Set([p.owner, ...p.tasks.flatMap(taskPeople)].filter(Boolean))];
  return (
    '<span class="avatar-group" role="img" aria-label="' +
    esc(names.map(ownerName).join(', ')) +
    '">' +
    names.slice(0, 5).map(avatar).join('') +
    (names.length > 5 ? '<small>+' + (names.length - 5) + '</small>' : '') +
    '</span>'
  );
}
function pinButton(p) {
  return (
    '<button class="project-pin project-glyph" data-action="project-pin" data-id="' +
    esc(p.id) +
    '" aria-pressed="' +
    state.pins.has(p.id) +
    '" title="' +
    (state.pins.has(p.id) ? '고정됨' : '고정') +
    '" aria-label="' +
    esc(p.name) +
    ' 고정">' +
    icon('folder', 16) +
    '</button>'
  );
}
const state = {
  layoutOwner: '전체',
  historyOpen: false,
  scheduleOpen: false,
  summaryOpen: false,
  summaryStatus: 'all',
  projectStatus: 'all',
  pins: readPins(),
  theme: 'linear-notion',
  query: '',
  topic: '전체',
  owner: '전체',
  week: 0,
  summaryUnit: 'week',
  project: '',
  openProjects: new Set(),
  tab: 'topic',
  expanded: new Set(),
  drawerTask: '',
  themeOpen: false,
  weekOwner: '전체',
  timelineMonth: 0,
  reviews: false,
  reviewed: new Set(),
  reviewAnswers: new Map(),
  taskStates: new Map(),
  closedOpen: false,
  waitingOpen: false,
  admin: new URLSearchParams(location.search).get('view') === 'admin',
  modal: null,
};
// Project groups in screen order (view.projects[i].kind).
const KINDS = [
  ['hq', '본부 프로젝트'],
  ['core', '프로젝트'],
  ['ops', 'AX운영'],
];
const projectKind = (p) => (KINDS.some(([k]) => k === p.kind) ? p.kind : 'core');
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const externalUrl = (value) => {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
};
const asset = (k) => AX_ASSETS[k] || `assets/${k}.png`;
const thumb = (p) =>
  ({
    ax: 'architecture',
    media: 'report',
    dashboard: 'dashboard',
    interview: 'document',
    pipeline: 'pipeline',
    taskmail: 'timeline',
    customer: 'wireframe',
  })[p.id] || 'document';
const fileThumb = (f, p) =>
  /구조|아키텍처/.test(f.name)
    ? 'architecture'
    : /시안|화면/.test(f.name)
      ? 'dashboard'
      : /연결표|작업/.test(f.name)
        ? 'timeline'
        : thumb(p);
const avatar = (owner) => {
  const n = ownerName(owner);
  return `<span class="avatar avatar-${n === '김지현' ? 1 : n === '박성진' ? 2 : 3}" title="${esc(n)}" aria-hidden="true">${esc(n.slice(0, 1))}</span>`;
};
const date = (s) => (s ? M.day(s).slice(5).replace('-', '.') : '—');
const fullDate = (s) => (s ? M.day(s).replaceAll('-', '.') : '—');
const week = () => M.summaryRange(AX_DATA.demoAsOf, state.summaryUnit, state.week);
// Legacy data has no kind; operational data must explicitly be completion.
const completionReviews = () =>
  AX_DATA.reviews.filter(
    (r) =>
      (!r.kind || r.kind === 'completion') &&
      projects.some((p) => p.id === r.project && p.tasks.some((t) => t.id === r.taskId)),
  );
let workerReviews = [];
let assigneeReviews = [];
const reviewCount = (id) =>
  assigneeReviews.filter(r => !id || r.project.id === id).length +
  workerReviews.filter(r => !id || r.project.id === id).length +
  completionReviews().filter((r) => !state.reviewed.has(r.id) && (!id || r.project === id)).length +
  (AX_DATA.classificationReviews || []).filter(
    (r) => !id || r.projectName === projects.find((p) => p.id === id)?.name,
  ).length;
const count = (p) => p.tasks.reduce((n, t) => n + t.subtasks.length, 0);
const people = (p) => M.owners([p]);
const tag = (s, c = '') => `<span class="tag ${esc(c)}">${esc(s)}</span>`;
const empty = (s, body, mark = 'search') =>
  `<div class="empty">${icon(mark, 24)}<strong>${s}</strong><p>${body}</p></div>`;
function matchingProjects(source) {
  const query = state.query.trim().toLowerCase();
  return source.filter(p => {
    const tasks = ownerTasks(p.tasks, state.owner).filter(t => state.topic === '전체' || M.taskCategory(t) === state.topic);
    if (!tasks.length && (state.topic !== '전체' || (state.owner !== '전체' && p.owner !== state.owner))) return false;
    return !query || [p.name, p.desc, ...tasks.flatMap(t => [t.title, ...t.subtasks.map(s => s.title)])]
      .some(value => value?.toLowerCase().includes(query));
  });
}
function filtered() {
  return ['closed', 'waiting'].includes(state.projectStatus) ? [] : M.sortProjects(matchingProjects(projects));
}
function records() {
  return M.weekRecords(historyProjects(), week()).filter(
    (r) => state.weekOwner === '전체' || M.worklogOwners(r.subtask).includes(state.weekOwner),
  );
}
const statusOptions = [
  ['all', '전체'],
  ['active', '진행 중'],
  ['late', '지연'],
  ['needs_check', '확인 필요'],
  ['planned', '예정'],
  ['completed', '완료'],
];
function matchesStatus(t, value) {
  return value === 'all' || M.taskState(effectiveTask(t), AX_DATA.demoAsOf) === value;
}
function statusFilters(tasks, value, actionName) {
  return `<div class="status-filters" aria-label="기간 태스크 상태">${statusOptions.map(([key, label]) => `<button data-action="${actionName}" data-value="${key}" aria-pressed="${value === key}">${label} <span>${tasks.filter((t) => matchesStatus(t, key)).length}</span></button>`).join('')}</div>`;
}
// 계획 기간 = start/due only; 실제 기간 is a separate cell (ADR 2026-12-14 §2).
const dash = (d) => (d ? planDate(d) : '–');
function plannedLabel(task) {
  return task.startDate || task.dueDate ? `${dash(task.startDate)} ~ ${dash(task.dueDate)}` : '–';
}
function actualLabel(task) {
  const a = M.taskActual(effectiveTask(task));
  return M.periodText(a.actualStart, a.actualEnd) || '–';
}
function expectedLabel(task) {
  return dash(M.taskActual(effectiveTask(task)).expectedEnd);
}
// One date control for the weekly report and the task drawer: the value reads as plain text
// ("12/9", empty "–"); a transparent native date input over it edits in place.
function dateControl(field, taskId, value, label) {
  const v = M.day(value || '');
  if (!editable()) return `<span class="date-text">${esc(dash(v))}</span>`;
  return `<span class="date-ctl${v ? '' : ' is-empty'}"><span class="date-text" aria-hidden="true">${esc(dash(v))}</span>${icon('calendar', 12)}<input class="date-pick" type="date" data-inline="${field}" data-task="${esc(taskId)}" value="${esc(v)}" aria-label="${esc(label)}" title="${esc(label)}"></span>`;
}
function drawerDates(t) {
  const task = effectiveTask(t),
    done = task.status === 'completed',
    end = M.taskActual(task).expectedEnd,
    plan = `<span class="date-range">${dateControl('start_date', t.id, t.startDate, '계획 시작')}<span class="date-sep" aria-hidden="true">~</span>${dateControl('due_date', t.id, t.dueDate, '계획 마감')}</span>`,
    finish = done
      ? dateControl('completed_at', t.id, t.completedAt, '완료일')
      : dateControl('eta', t.id, end, '종료 예정');
  return [
    ['계획 기간', editable() ? plan : esc(plannedLabel(t))],
    ['실제 기간', esc(actualLabel(t))],
    [done ? '완료일' : '종료 예정', editable() ? finish : esc(done ? dash(M.day(t.completedAt || '')) : dash(end))],
  ];
}
// Drawer property shown as text; a transparent select over it changes it in place.
function selectControl(attrs, label, display, options, value) {
  if (!editable()) return display;
  return `<span class="field-ctl">${display}${icon('chevron', 12)}<select ${attrs} aria-label="${esc(label)}" title="${esc(label)}">${options
    .map(([v, name, disabled]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}${disabled ? ' disabled' : ''}>${esc(name)}</option>`)
    .join('')}</select></span>`;
}
// eta_basis is a source key from collection or '직접 입력' from a correction.
function etaBasisLabel(t, p) {
  if (!t.etaBasis) return '';
  const file = p.files.find((f) => f.id === t.etaBasis);
  return file ? file.name : /^[a-z_-]+:/i.test(t.etaBasis) ? '' : t.etaBasis;
}
function taskDetailOwners(task) {
  return [...new Set(taskPeople(task).filter(M.knownOwner).map(ownerName))];
}
function periodTasks() {
  const projects = historyProjects().map((project) => ({ ...project, tasks: project.tasks.map(effectiveTask) }));
  return M.periodTasks(projects, week(), state.weekOwner);
}
function summaryTasks(all) {
  const rows = state.summaryOpen ? all.filter((r) => matchesStatus(r.task, state.summaryStatus)) : [];
  const range = week();
  let previous = '';
  return `<section class="summary-tasks" aria-labelledby="summary-tasks-heading"><div class="section-top"><h2 id="summary-tasks-heading"><button data-action="summary-toggle" data-source="heading" aria-expanded="${state.summaryOpen}" aria-controls="summary-tasks-panel"><span class="expand-chevron" aria-hidden="true" style="transform:rotate(${state.summaryOpen ? 0 : -90}deg)">${icon('chevron', 12)}</span>태스크 상세</button></h2>${
    state.summaryOpen
      ? statusFilters(
          all.map((r) => r.task),
          state.summaryStatus,
          'summary-status',
        )
      : ''
  }</div><div id="summary-tasks-panel" ${state.summaryOpen ? '' : 'hidden'}><div class="summary-table-scroll" tabindex="0" role="region" aria-label="기간 태스크 상세"><table><thead><tr>${['프로젝트 › 태스크', '담당', '업무 유형', '상태', '계획 기간', '실제 기간', '종료 예정', '작업 내역'].map((label) => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${
    rows
      .map(({ project, task: t }) => {
        const periodLogs = M.weekWork(t, range).filter(log =>
          state.weekOwner === '전체' || M.worklogOwners(log).includes(state.weekOwner));
        const pendingWorkers = state.weekOwner === '전체' && periodLogs.some(missingWorker);
        const people = taskDetailOwners(t);
        const group =
          previous !== project.id
            ? `<tr class="summary-project"><th scope="rowgroup" colspan="8">${esc(project.name)}</th></tr>`
            : '';
        previous = project.id;
        return (
          group +
          `<tr class="summary-task-row" role="button" tabindex="0" data-action="summary-task" data-task="${esc(t.id)}" aria-haspopup="dialog" aria-label="${esc(t.title)} 열기"><td><span class="summary-task-name">${esc(cleanWbs(t.title))}</span><span class="row-open">열기</span></td><td>${esc(people.join(', ') || (pendingWorkers ? '' : '담당자 미정'))}${pendingWorkers ? ' ' + unknownWorkerTag : ''}</td><td>${esc(M.taskCategory(t))}</td><td>${planStatus(t, true)}</td><td>${esc(plannedLabel(t))}</td><td>${esc(actualLabel(t))}</td><td>${esc(expectedLabel(t))}</td><td>${periodLogs.length}</td></tr>`
        );
      })
      .join('') || '<tr><td colspan="8">태스크 없음</td></tr>'
  }</tbody></table></div></div></section>`;
}
function workActions() {
  return `<div class="header-right"><span class="demo-mark" role="status">${esc(saveStatus)}</span>${exampleWorkspace ? '<span class="demo-mark"><i></i>예시 데이터</span>' : ''}<button class="review-trigger ${reviewCount() ? 'needs-review' : ''}" data-action="reviews" aria-haspopup="dialog">${icon('bell', 17)} 검토 필요 <b>${reviewCount()}</b></button>${isAdmin() && !shellOwnsNavigation() ? `<button class="admin-trigger" data-action="admin">${icon('settings', 16)} 프로젝트 이동</button>` : ''}</div>`;
}

function summaryLabel(range) {
  return state.summaryUnit === 'day'
    ? fullDate(range.start)
    : state.summaryUnit === 'month'
      ? range.start.slice(0, 7).replace('-', '년 ') + '월'
      : weekLabel(range);
}
// Everything a person still has to confirm on one task. The same list drives the tags on the
// page and the 확인 필요 section of the task drawer. A question tag uses the same name as its
// card in the 검토함 (questionLabels).
function taskChecks(t) {
  if (!t) return [];
  const checks = [],
    add = (key, label, count = 0) => {
      if (!checks.some((c) => c.label === label)) checks.push({ key, label, count });
    };
  if (completionReviews().some((r) => r.taskId === t.id && !state.reviewed.has(r.id)))
    add('review', '완료 확인');
  for (const r of (AX_DATA.classificationReviews || []).filter(
    (r) => r.subjectType === 'task' && r.subjectId === t.id,
  ))
    add('review', r.missingWork ? '작업 내역 확인' : reviewCardName(r));
  // Schedule (plan, expected end, progress) is not a review item; dates are edited in the drawer.
  if (needsTaskAssignee(t)) add('owner', '담당자');
  const noDate = t.subtasks.filter((s) => s.performedAtPrecision === 'unknown' || !s.performedAt).length,
    noOwner = t.subtasks.filter(missingWorker).length;
  if (noDate) add('work', '작업 날짜', noDate);
  if (noOwner) add('work', '작업자', noOwner);
  return checks;
}
function checkTags(t) {
  const checks = taskChecks(t);
  return checks.length
    ? `<span class="check-tags">${checks.map((c) => `<span class="check-tag">${esc(c.label)}${c.count ? ' ' + c.count : ''}</span>`).join('')}</span>`
    : '';
}
function personOptions(selected = '') {
  return (
    '<option value="">선택</option>' +
    correctionData.persons
      .map((x) => `<option value="${esc(x.id)}" ${x.id === selected ? 'selected' : ''}>${esc(x.name)}</option>`)
      .join('')
  );
}
// Drawer section: each check with the control that resolves it, in place.
function drawerChecks(t, p) {
  const checks = taskChecks(t);
  if (!checks.length) return '';
  const control = (c) => {
    if (!editable()) return '';
    if (c.key === 'owner')
      return `<select class="report-input needs-none" data-inline-owner="1" data-task="${esc(t.id)}" aria-label="담당자">${personOptions()}</select>`;
    if (c.key === 'work') return '<a class="check-jump" href="#drawer-history">작업 내역에서 고치기</a>';
    return '';
  };
  const rows = checks.filter((c) => c.key !== 'review');
  return `<section class="drawer-checks" aria-label="확인 필요"><h3>확인 필요 <small>${checks.length}</small></h3>${rows.length ? `<ul>${rows.map((c) => `<li><span class="check-tag">${esc(c.label)}${c.count ? ' ' + c.count : ''}</span>${control(c)}</li>`).join('')}</ul>` : ''}${taskReviewForm(t, p)}</section>`;
}
function worklogChecks(s) {
  const noDate = s.performedAtPrecision === 'unknown' || !s.performedAt,
    noOwner = missingWorker(s);
  if (!noDate && !noOwner) return '';
  const date = `<span class="check-tag">작업 날짜</span>${editable() ? `<span class="date-ctl is-empty is-need"><span class="date-text" aria-hidden="true">선택</span>${icon('calendar', 12)}<input class="date-pick" type="date" data-inline-worklog="performed_at" data-worklog="${esc(s.id)}" aria-label="${esc(s.title)} 작업 날짜"></span>` : ''}`,
    owner = `<span class="check-tag">작업자</span>${editable() ? `<button type="button" data-action="correction" data-entity="worklog" data-op="update" data-id="${esc(s.id)}" data-mode="edit" aria-label="${esc(s.title)} 작업자 확인">작업자 확인</button>` : ''}`;
  return `<div class="entry-checks report-edit">${noDate ? date : ''}${noOwner ? owner : ''}</div>`;
}
function weekly() {
  const rows = records(),
    owners = ['전체', ...teamOwners()];
  const offsets = [...new Set([state.week, ...Array.from({ length: 26 }, (_, i) => -i)])].sort(
    (a, b) => b - a,
  );
  const tasks = periodTasks();
  const groups = new Map();
  for (const { project, task } of tasks) {
    if (!groups.has(project.id)) groups.set(project.id, { project, tasks: [] });
    groups.get(project.id).tasks.push(task);
  }
  const ownersByTask = new Map();
  const taskIdsByOwner = new Map();
  const unknownTasks = new Set();
  for (const { task, subtask } of rows) {
    const people = M.worklogOwners(subtask);
    if (missingWorker(subtask)) unknownTasks.add(task.id);
    if (!ownersByTask.has(task.id)) ownersByTask.set(task.id, new Set());
    for (const owner of displayedWorkers(subtask)) ownersByTask.get(task.id).add(ownerName(owner));
    for (const owner of people) {
      if (!taskIdsByOwner.has(owner)) taskIdsByOwner.set(owner, new Set());
      taskIdsByOwner.get(owner).add(task.id);
    }
  }
  const participants = [...taskIdsByOwner.keys()].sort((a, b) => ownerName(a).localeCompare(ownerName(b), 'ko'));
  const distribution = M.displayCategories.map((category, index) => ({
    category,
    index,
    count: tasks.filter(({ task }) => M.taskCategory(task) === category).length,
  }));
  return `<section class="weekly-section" aria-labelledby="weekly-heading"><div class="section-top weekly-header"><div class="weekly-heading-date"><h2 id="weekly-heading">${state.summaryUnit === 'day' ? '하루의 업무' : state.summaryUnit === 'month' ? '한 달의 업무' : '한 주의 업무'}</h2><div class="summary-unit-tabs" aria-label="요약 기간">${[
    ['day', '일간'],
    ['week', '주간'],
    ['month', '월간'],
  ]
    .map(
      ([unit, label]) =>
        `<button data-action="summary-unit" data-value="${unit}" aria-pressed="${state.summaryUnit === unit}">${label}</button>`,
    )
    .join(
      '',
    )}</div><div class="week-control"><button class="icon-button" data-action="week" data-step="-1" aria-label="이전 ${state.summaryUnit === 'day' ? '날' : state.summaryUnit === 'month' ? '월' : '주'}">${icon('back', 15)}</button><label class="week-select"><span class="sr-only">요약 기간 선택</span><select id="weekSelect">${offsets
    .map((offset) => {
      const w = M.summaryRange(AX_DATA.demoAsOf, state.summaryUnit, offset);
      return `<option value="${offset}" ${state.week === offset ? 'selected' : ''}>${summaryLabel(w)}</option>`;
    })
    .join(
      '',
    )}</select></label><button class="icon-button" data-action="week" data-step="1" aria-label="다음 ${state.summaryUnit === 'day' ? '날' : state.summaryUnit === 'month' ? '월' : '주'}" ${state.week === 0 ? 'disabled' : ''}>${icon('arrow', 15)}</button></div></div><div class="weekly-person-tabs" aria-label="주간 요약 담당자 선택">${owners.map((owner) => `<button data-action="week-person" data-value="${esc(owner)}" class="${state.weekOwner === owner ? 'active' : ''}" aria-pressed="${state.weekOwner === owner}">${esc(ownerName(owner))}</button>`).join('')}</div></div><div class="weekly-layout"><div class="week-summary"><span class="summary-caption">${icon('chart', 18)} ${state.weekOwner === '전체' ? '팀 전체' : esc(ownerName(state.weekOwner))} 업무 요약</span><div class="summary-number"><span class="summary-main-icon">${icon('layers', 25)}</span><strong>${tasks.length}</strong><span class="summary-unit">개의 태스크</span></div><div class="summary-meta"><span>${icon('folder', 18)}<b>${groups.size}</b>개 프로젝트</span><details class="weekly-participants"><summary>${icon('people', 18)}<b>${participants.length}</b>명 참여</summary><ul>${participants.map(owner => `<li>${esc(ownerName(owner))}</li>`).join('') || '<li>참여 기록 없음</li>'}</ul></details></div><button class="summary-task-count" data-action="summary-toggle" data-source="card" aria-expanded="${state.summaryOpen}" aria-controls="summary-tasks-panel">${icon('layers', 18)}<span>태스크 상세</span></button></div><div class="weekly-content"><div class="weekly-report" tabindex="0" role="region" aria-label="기간 태스크 목록">${[...groups.values()].map(({ project, tasks: projectTasks }) => `<article class="weekly-project-summary"><header><button data-action="reveal" data-id="${esc(project.id)}">${esc(project.name)}</button><span>${projectTasks.length}개 태스크</span></header><ul>${projectTasks.map(task => `<li><button data-action="record" data-id="${esc(project.id)}" data-task="${esc(task.id)}"><strong>${esc(cleanWbs(task.title))}</strong><span>${esc([...(ownersByTask.get(task.id) || taskPeople(task).filter(M.knownOwner).map(ownerName))].join(', '))}${unknownTasks.has(task.id) ? ' ' + unknownWorkerTag : ''}</span></button></li>`).join('')}</ul></article>`).join('') || '<p class="no-activity">기록된 태스크가 없습니다.</p>'}</div></div><aside class="weekly-visual"><div class="work-distribution"><h3>업무 유형별 태스크</h3><div class="distribution-bar" role="img" aria-label="${distribution.map((d) => `${esc(d.category)} ${d.count}개`).join(', ')}">${distribution
    .filter((d) => d.count)
    .map(
      (d) =>
        `<i class="category-${d.index}" style="width:${(d.count / Math.max(tasks.length, 1)) * 100}%" title="${esc(d.category)} ${d.count}개"></i>`,
    )
    .join('')}</div><div class="distribution-legend">${
    distribution
      .filter((d) => d.count)
      .map(
        (d) =>
          `<span><i class="record-dot category-${d.index}"></i>${esc(d.category)}<b>${d.count}</b></span>`,
      )
      .join('') || '<span>기록 없음</span>'
  }</div></div><div class="weekly-owner-table"><h3>참여자별 태스크</h3><table><thead><tr><th>참여자</th><th>태스크</th><th>확인 요청</th></tr></thead><tbody>${participants
    .map((owner) => {
      const assigned = taskIdsByOwner.get(owner);
      const review = completionReviews().filter(
        (record) => !state.reviewed.has(record.id) && assigned.has(record.taskId),
      ).length;
      return `<tr><th title="${esc(ownerName(owner))}">${esc(ownerName(owner))}</th><td>${assigned.size}개</td><td class="${review ? 'has-review' : ''}">${review}건</td></tr>`;
    })
    .join('')}${unknownTasks.size ? `<tr class="owner-unknown"><th><span class="check-tag">작업자 미상</span></th><td>${unknownTasks.size}개</td><td>—</td></tr>` : ''}</tbody></table></div></aside></div>${summaryTasks(tasks)}</section>`;
}
function projectToolbar(openCount, closedCount, waitingCount = 0) {
  const scopes = [['all', '전체', openCount + closedCount + waitingCount], ['active', '진행 중', openCount], ['closed', '종료', closedCount],
    ...(waitingCount || state.projectStatus === 'waiting' ? [['waiting', '대기', waitingCount]] : [])];
  const filters = scopes.map(([key, label, count]) =>
    `<button data-action="project-status" data-value="${key}" aria-pressed="${state.projectStatus === key}">${label} <span>${count}</span></button>`
  ).join('');
  return `<div class="project-toolbar"><div class="project-navigation"><h2>프로젝트 목록</h2><div class="status-filters" role="group" aria-label="프로젝트 상태">${filters}</div></div><div class="toolbar-filters"><label class="searchbox">${icon('search', 16)}<input id="homeSearch" aria-label="프로젝트·태스크 검색" placeholder="프로젝트·태스크 검색" value="${esc(state.query)}"><kbd>/</kbd></label><label class="select-filter"><span class="sr-only">담당자</span><select id="ownerFilter">${['전체', ...teamOwners()].map((x) => `<option ${state.owner === x ? 'selected' : ''} value="${esc(x)}">${x === '전체' ? '모든 담당자' : esc(ownerName(x))}</option>`).join('')}</select></label></div></div>`;
}
function linearList(list) {
  return timeline(list, false, true);
}
function activityPeople() {
  return `<div class="heading-people" aria-label="담당자 빠른 필터">${teamOwners()
    .map(
      (o) =>
        `<button data-action="owner" data-value="${esc(o)}" aria-pressed="${state.owner === o}">${avatar(o)}<span>${esc(ownerName(o))}</span></button>`,
    )
    .join('')}</div>`;
}
function effectiveTask(t) {
  const value = state.taskStates.get(t.id);
  return { ...t, status: value ? (value === '완료' ? 'completed' : 'in_progress') : t.status };
}
function dueLabel(t) {
  if (!M.day(t.dueDate || '')) return '';
  const urgency = M.deadline(effectiveTask(t), AX_DATA.demoAsOf);
  return `<span class="due-label ${urgency}">마감 ${Number(t.dueDate.slice(5, 7))}/${Number(t.dueDate.slice(8))}${urgency === 'late' ? ' · 지연' : urgency === 'needs_check' ? ' · 확인 필요' : ''}</span>`;
}
function progressCounts(value) {
  return ['완료 ' + value.done, '진행 ' + value.active, '예정 ' + value.planned];
}
function progressCaption(value) {
  return progressCounts(value).join(' · ');
}
// Three segments: done (dark), active (light), planned (empty track).
function progressMetric(value) {
  const share = (n) => (value.total ? (n / value.total) * 100 : 0);
  return '<span class="progress-metric" title="완료·진행·예정 태스크 수"><span class="progress-segments" aria-hidden="true">' +
    '<i class="seg-done" style="width:' + share(value.done) + '%"></i>' +
    '<i class="seg-active" style="width:' + share(value.active) + '%"></i>' +
    '<i class="seg-planned" style="width:' + share(value.planned) + '%"></i>' +
    '</span><small class="progress-detail">' + progressCounts(value).map(count => '<span class="metric-count">' + esc(count) + '</span>').join(' · ') + '</small></span>';
}
// Tasks left out of the progress count, e.g. " · 취소 2" (D11).
function excludedNote(p) {
  const c = M.excludedCounts({ ...p, tasks: p.tasks.map(effectiveTask) });
  return [['취소', c.cancelled], ['참고', c.reference]]
    .filter(([, n]) => n).map(([label, n]) => ' · ' + label + ' ' + n).join('');
}
function projectInfo(p) {
  const progress = M.executionProgress({ ...p, tasks: p.tasks.map(effectiveTask) }, AX_DATA.demoAsOf);
  return (
    '<span class="project-info"><strong>' +
    esc(p.name) +
    '</strong><span class="project-description">' +
    esc(p.desc) +
    '</span><span class="project-metadata">태스크 ' +
    progress.total +
    '개' + excludedNote(p) + ' · 작업 내역 ' +
    count(p) +
    '건</span>' +
    projectSignals(p) +
    progressMetric(progress) +
    '</span>'
  );
}
document.addEventListener('keydown', (event) => {
  const target = event.target;
  if (
    target.matches('[role="button"][data-action]') &&
    (event.key === 'Enter' || event.key === ' ')
  ) {
    event.preventDefault();
    action(target);
    return;
  }
  if (!target.matches('[data-action="heatmap-day"]')) return;
  const step = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key];
  if (step === undefined) return;
  event.preventDefault();
  const cells = Array.from(document.querySelectorAll('[data-action="heatmap-day"]'));
  const next = cells[Math.max(0, Math.min(cells.length - 1, cells.indexOf(target) + step))];
  target.tabIndex = -1;
  next.tabIndex = 0;
  next.focus();
});
function heatmap() {
  const today = M.day(AX_DATA.demoAsOf),
    start = M.weekRange(M.monthRange(today, -9).start, 0).start,
    weeks = Math.floor((Date.parse(today) - Date.parse(start)) / 604800000) + 1;
  const rows = M.weekRecords(historyProjects(), { start, end: today }).filter(
    (r) => state.owner === '전체' || M.worklogOwners(r.subtask).includes(state.owner),
  );
  const counts = new Map(),
    pairs = new Map();
  rows.forEach((r) => {
    const d = M.day(r.subtask.performedAt);
    counts.set(d, (counts.get(d) || 0) + 1);
    if (!pairs.has(d)) pairs.set(d, new Set());
    pairs.get(d).add(r.task.id);
  });
  return `<section class="activity-heatmap" aria-label="작업 내역 히트맵"><div class="section-top"><h2>작업 내역</h2><span class="section-note">최근 10개월 · ${state.owner === '전체' ? '팀 전체' : esc(ownerName(state.owner))}</span></div><div class="heatmap-scroll"><div class="heatmap-grid" style="grid-template-columns:24px repeat(${weeks},minmax(15px,1fr));min-width:${weeks * 20}px"><div class="heatmap-weekdays"><span></span>${['월', '화', '수', '목', '금', '토', '일'].map((d) => `<span>${d}</span>`).join('')}</div>${Array.from(
    { length: weeks },
    (_, w) => {
      const first = M.addDays(start, w * 7);
      return `<div class="heatmap-week"><span class="heatmap-month">${w === 0 || first.slice(5, 7) !== M.addDays(first, -7).slice(5, 7) ? Number(first.slice(5, 7)) + '월' : ''}</span>${Array.from(
        { length: 7 },
        (_, d) => {
          const at = M.addDays(first, d),
            n = pairs.get(at)?.size || 0,
            label =
              Number(at.slice(5, 7)) +
              '월 ' +
              Number(at.slice(8)) +
              '일 · 태스크 ' +
              n +
              '개 · 기록 ' +
              (counts.get(at) || 0) +
              '건';
          return at > today
            ? '<span class="heatmap-future"></span>'
            : `<button tabindex="${at === today ? 0 : -1}" class="heatmap-cell level-${n >= 5 ? 4 : n >= 3 ? 3 : n}" data-action="heatmap-day" data-value="${at}" title="${label}" aria-label="${label}"></button>`;
        },
      ).join('')}</div>`;
    },
  ).join(
    '',
  )}</div></div><div class="heatmap-legend">적음 ${['0', '1', '2', '3–4', '5+'].map((label, n) => `<span title="태스크 ${label}개"><i class="heatmap-cell level-${n}"></i></span>`).join('')} 많음</div></section>`;
}
function timeline(list, inside = false, unified = false) {
  return wbsTimeline(list);
}
function projectOpen(p) {
  return state.project === p.id || state.openProjects.has(p.id);
}
// Only dates a person or plan set (start/due) count as the plan, not activity.
function projectPlan(p) {
  const dates = ownerTasks(p.tasks, state.owner)
    .flatMap((t) => [M.day(t.startDate || ''), M.day(t.dueDate || '')])
    .filter(Boolean)
    .sort();
  return dates.length ? { start: dates[0], end: dates.at(-1) } : null;
}
function planSpan(range, month) {
  const off = (d) => (Date.parse(d) - Date.parse(month.start)) / 86400000;
  const left = (Math.max(0, off(range.start)) / month.days) * 100,
    right = (Math.min(month.days, off(range.end) + 1) / month.days) * 100;
  return right > left ? 'left:' + left + '%;width:' + (right - left) + '%' : '';
}
function plannedRange(p) {
  return M.plannedRange(p, AX_DATA.demoAsOf);
}
function wbsGrid(month) {
  return (
    '<div class="wbs-gridlines" aria-hidden="true">' +
    Array.from({ length: month.days }, (_, i) => {
      const d = new Date(M.addDays(month.start, i) + 'T00:00:00Z').getUTCDay();
      return (
        '<i class="' +
        (d === 0 || d === 6 ? 'weekend ' : '') +
        (d === 1 ? 'week-start' : '') +
        '"></i>'
      );
    }).join('') +
    '</div>'
  );
}
// A project's actual work span, narrowed to one person when the person filter is on.
function projectWork(p) {
  const who = state.owner === '전체' ? '' : state.owner;
  const days = ownerTasks(p.tasks, state.owner)
    .flatMap((t) => M.workSpan(t, who).days)
    .sort();
  return days.length ? { start: days[0], end: days.at(-1) } : null;
}
// A project row's one bar (기간): it runs to today while one of its tasks (the filtered
// person's) with dated work is open. A closed project never runs to today.
function projectBar(p) {
  const who = state.owner === '전체' ? '' : state.owner;
  return M.projectBar(ownerTasks(p.tasks, state.owner).map(effectiveTask), who, AX_DATA.demoAsOf, p.state === 'closed');
}
function barTitle(bar) {
  return '기간 ' + planDate(bar.start) + '–' + planDate(bar.end) + (bar.open && bar.last < bar.end ? ' · 마지막 작업 ' + planDate(bar.last) : '');
}
function periodCell(p) {
  const period = M.projectPeriod({ ...p, tasks: p.tasks.map(effectiveTask) }, AX_DATA.demoAsOf);
  const work = projectWork(p);
  if (work) period.label = M.periodText(work.start, work.end);
  if (period.label === '일정 미정') period.label = '–';
  return esc(period.label) + (period.activity ? '<small class="last-activity">' + esc(period.activity).replace(/(\d+일 전)$/, '<span class="activity-age">$1</span>') + '</small>' : '');
}
function wbsTimeline(list) {
  const month = M.monthRange(AX_DATA.demoAsOf, state.timelineMonth),
    index = (Date.parse(M.day(AX_DATA.demoAsOf)) - Date.parse(month.start)) / 86400000;
  const today =
    index >= 0 && index < month.days
      ? '<span class="today-line" style="left:' + ((index + 0.5) / month.days) * 100 + '%"></span>'
      : '';
  return (
    '<section class="timeline-section calendar-month unified-timeline" aria-label="프로젝트 타임라인"><div class="section-top unified-timeline-top"><span class="project-sort-note">최근 순</span>' +
    ganttLegend() +
    '<div class="wbs-controls"><button class="manager-action action-ghost" data-action="projects-all">' +
    (list.every(projectOpen) ? '<span class="fold-up">' + icon('chevron', 13) + '</span>모두 접기' : icon('chevron', 13) + '모두 펼치기') +
    '</button><div class="month-controls"><button class="icon-button manager-action action-ghost action-icon" data-action="timeline-month" data-step="-1" aria-label="이전 달">' +
    icon('back', 14) +
    '</button><span>' +
    month.label +
    '</span><button class="icon-button manager-action action-ghost action-icon" data-action="timeline-month" data-step="1" aria-label="다음 달">' +
    icon('arrow', 14) +
    '</button></div></div></div><div class="timeline-scroll"><div class="timeline-grid" style="--month-days:' +
    month.days +
    '"><div class="timeline-head"><div class="wbs-columns wbs-column-head"><span>이름</span><span>담당</span><span>기간</span><span>진척 / 상태</span></div><div class="month-axis">' +
    wbsGrid(month) +
    Array.from(
      { length: month.days },
      (_, i) => '<span style="left:' + ((i + 0.5) / month.days) * 100 + '%">' + (i + 1) + '</span>',
    ).join('') +
    (today
      ? '<b class="today-label" style="left:' + ((index + 0.5) / month.days) * 100 + '%">오늘</b>'
      : '') +
    '</div></div>' +
    list
      .map((p, i) => {
        const open = projectOpen(p),
          plan = projectPlan(p),
          range = projectBar(p),
          progress = M.executionProgress({ ...p, tasks: p.tasks.map(effectiveTask) }, AX_DATA.demoAsOf),
          barStyle = range ? ganttBarStyle(range, month) : '';
        return (
          '<div class="timeline-row wbs-project-row ' +
          (open ? 'is-open' : '') +
          '"><div role="group" class="project-toggle unified-toggle wbs-columns" data-action="project" data-id="' +
          p.id +
          '" aria-expanded="' +
          open +
          '" aria-controls="project-' +
          p.id +
          '"><span class="wbs-project-name"><span class="expand-chevron">›</span>' +
          pinButton(p) +
          '<span><span class="wbs-title-actions"><button type="button" class="wbs-title-toggle" data-action="project" data-id="' +
          esc(p.id) + '" aria-expanded="' + open + '" aria-controls="project-' + esc(p.id) +
          '"><strong title="' +
          esc(p.name) +
          '">' +
          esc(p.name) +
          '</strong></button>' +
          '</span>' +
          '<small>태스크 ' +
          M.progress({ ...p, tasks: p.tasks.map(effectiveTask) }, AX_DATA.demoAsOf).total +
          excludedNote(p) +
          ' · 기록 ' +
          count(p) +
          '</small>' +
          projectSignals(p) +
          '</span></span><span class="wbs-owner">' +
          projectAvatars(p) +
          '</span><span class="wbs-period">' +
          periodCell(p) +
          projectStatusNote(p, 'late') +
          '</span><span class="wbs-progress">' +
          progressMetric(progress) +
          projectStatusNote(p, 'needs_check') +
          projectReviewMarker(p.id) +
          '</span></div><div class="timeline-lane">' +
          wbsGrid(month) +
          today +
          (plan && planSpan(plan, month)
            ? '<span class="gantt-plan" style="' + planSpan(plan, month) + '" title="계획 ' + planDate(plan.start) + '–' + planDate(plan.end) + '"></span>'
            : '') +
          (barStyle
            ? '<button title="' +
              barTitle(range) +
              ' · ' +
              progressCaption(progress) +
              '" class="timeline-summary gantt-actual gantt-period bar-' +
              (i % 3) +
              '" data-open="' + range.open + '" data-action="project" data-id="' +
              p.id +
              '" aria-expanded="' +
              open +
              '" aria-label="' +
              esc(p.name) +
              ' ' +
              range.start +
              '부터 ' +
              range.end +
              '까지 · ' +
              progressCaption(progress) +
              '" style="' +
              barStyle +
              '"></button>'
            : plan && planSpan(plan, month)
              ? ''
              : '<span class="timeline-outside">이 달의 작업 없음</span>') +
          '</div></div>' +
          (open
            ? '<div class="wbs-expanded" id="project-' +
              p.id +
              '"><header class="wbs-overview"><p class="wbs-description">' +
              esc(p.desc) +
              '</p>' + projectLifecycleButton(p) + '</header>' +
              taskTimeline(p, month) +
              (correctionEditor?.entity === 'task' &&
              correctionEditor.op === 'create' &&
              correctionEditor.project === p.id
                ? correctionForm()
                : editButton('태스크 추가', 'task', 'create', '', p.id)) +
              projectDetail(p) +
              '</div>'
            : '')
        );
      })
      .join('') +
    '</div></div></section>'
  );
}
function ganttSources(p) {
  return (
    '<section class="project-detail gantt-resources" aria-label="' +
    esc(p.name) +
    ' 관련 자료"><div class="source-heading"><h3>관련 자료</h3>' +
    (p.files.length
      ? '<button data-action="project-files" data-id="' +
        p.id +
        '">자료 ' +
        p.files.length +
        '개 모두 보기 ' +
        icon('arrow', 14) +
        '</button>'
      : '<span>연결된 자료 없음</span>') +
    '</div><div class="source-scroll source-cards" role="region" tabindex="0" aria-label="관련 자료 목록">' +
    M.sortedSources(p.files)
      .slice(0, 6)
      .map(
        (f) =>
          '<button class="source-row" data-action="file" data-id="' +
          p.id +
          '" data-file="' +
          f.id +
          '" ' +
          '>' +
          icon('file', 18) +
          '<span class="source-info"><strong title="' +
          esc(f.name) +
          '">' +
          esc(f.name) +
          '</strong><small>' +
          esc(sourceLabel(f)) +
          ' · ' +
          date(f.createdAt) +
          '</small></span></button>',
      )
      .join('') +
    '</div>' +
    (reviewCount(p.id)
      ? '<button class="project-review-alert" data-action="reviews">' +
        icon('bell', 16) +
        ' 검토가 필요한 사항 ' +
        reviewCount(p.id) +
        '건 ' +
        icon('arrow', 14) +
        '</button>'
      : '') +
    '</section>'
  );
}
function taskSchedule(t) {
  return M.taskSchedule(t, AX_DATA.demoAsOf);
}
// Gantt (person view): one bar = 기간 (first dated worklog to today while open), faint outline = plan,
// dots = work days. With a person filter, only that person's tasks, days and span.
const taskAssignees = (t) => [...new Set([t.owner, ...(t.assignedPersonIds || [])].filter(Boolean))];
function ownerTasks(tasks, owner) {
  return owner === '전체'
    ? tasks
    : tasks.filter(
        (t) =>
          taskAssignees(t).includes(owner) || t.subtasks.some((s) => M.worklogOwners(s).includes(owner)),
      );
}
function ganttLegend() {
  return '<div class="gantt-legend" aria-label="범례"><span title="첫 작업일부터, 진행 중이면 오늘까지, 끝났으면 완료일이나 마지막 작업일까지"><i class="lg-period"></i>기간</span><span><i class="lg-completed"></i>완료</span><span><i class="lg-plan"></i>계획</span><span><i class="lg-day"></i>작업일</span></div>';
}
// Position of one bar (기간) in the month. A bar that reaches today stops at the today
// line, so completing a task today does not lengthen it; any other bar covers its last day.
function ganttBarStyle(bar, month) {
  const off = (d) => (Date.parse(d) - Date.parse(month.start)) / 86400000,
    tail = bar.end === M.day(AX_DATA.demoAsOf) ? 0.5 : 1,
    left = (Math.max(0, off(bar.start)) / month.days) * 100,
    right = (Math.min(month.days, off(bar.end) + tail) / month.days) * 100;
  return right > left ? 'left:' + left + '%;width:' + (right - left) + '%' : '';
}
function taskTimeline(p, month) {
  const owner = state.owner;
  const tasks = ownerTasks(
    p.tasks.filter(
      (t) =>
        state.topic === '전체' || M.taskCategory(t) === state.topic,
    ),
    owner,
  );
  const spans = new Map(tasks.map((t) => [t.id, M.workSpan(t, owner === '전체' ? '' : owner)]));
  const planned = tasks
    .filter((t) => !!t.wbsCode)
    .sort(
      (a, b) =>
        (a.wbsCode || '').localeCompare(b.wbsCode || '', undefined, { numeric: true }) ||
        a.id.localeCompare(b.id),
    );
  const activity = tasks
    .filter((t) => !t.wbsCode)
    .sort(
      (a, b) =>
        (spans.get(a.id).start || a.startDate || a.createdAt || '').localeCompare(
          spans.get(b.id).start || b.startDate || b.createdAt || '',
        ) || a.id.localeCompare(b.id),
    );
  const offset = (d) => (Date.parse(d) - Date.parse(month.start)) / 86400000,
    pct = (n) => (n / month.days) * 100,
    span = (start, end) => {
      const left = pct(Math.max(0, offset(start))),
        right = pct(Math.min(month.days, offset(end) + 1));
      return right > left ? `left:${left}%;width:${right - left}%` : '';
    };
  const index = offset(M.day(AX_DATA.demoAsOf));
  const todayLine =
    index >= 0 && index < month.days
      ? `<span class="today-line" style="left:${pct(index + 0.5)}%"></span>`
      : '';
  const rows = (items) =>
    items
      .map((t) => {
        const work = spans.get(t.id),
          open = linearTheme() ? state.drawerTask === t.id : state.expanded.has(t.id),
          status = M.taskState(effectiveTask(t), AX_DATA.demoAsOf),
          name = esc(cleanWbs(t.title)),
          controls = linearTheme() ? 'task-drawer' : 'task-' + esc(t.id);
        const planStart = M.day(t.startDate || t.dueDate || ''),
          planEnd = M.day(t.dueDate || t.startDate || '');
        const plan =
          planStart && planEnd >= planStart && span(planStart, planEnd)
            ? `<span class="gantt-plan" style="${span(planStart, planEnd)}" title="계획 ${planDate(planStart)}–${planDate(planEnd)}"></span>`
            : '';
        // One bar (기간): open runs from the first work day to today; completed ends on
        // its completion day, cancelled on its last work day.
        const finished = effectiveTask(t).status === 'completed',
          bar = M.taskBar(effectiveTask(t), owner === '전체' ? '' : owner, AX_DATA.demoAsOf),
          barStyle = bar ? ganttBarStyle(bar, month) : '',
          note = finished ? ' · 완료' : effectiveTask(t).status === 'cancelled' ? ' · 취소' : '';
        const actual = barStyle
          ? `<button class="timeline-bar task-gantt-bar gantt-actual gantt-period ${status}" data-open="${bar.open}" style="${barStyle}" data-action="task" data-task="${esc(t.id)}" aria-expanded="${open}" aria-controls="${controls}" title="${barTitle(bar)}${note}" aria-label="${name} 기간 ${esc(bar.start)}부터 ${esc(bar.end)}까지${note}"></button>`
          : '';
        const dots = work.days
          .filter((d) => d >= month.start && d <= month.end)
          .map((d) => {
            const n = t.subtasks.filter(
                (s) => M.day(s.performedAt) === d && (owner === '전체' || M.worklogOwners(s).includes(owner)),
              ).length,
              label = `${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일 · 작업 ${n}건`;
            return `<i class="task-work-tick gantt-day" style="left:${pct(offset(d) + 0.5)}%" role="img" title="${label}" aria-label="${label}"></i>`;
          })
          .join('');
        const assignees = taskAssignees(t);
        return `<div class="timeline-row task-gantt-row ${open ? 'is-expanded' : ''}" data-gantt-task="${esc(t.id)}"><button class="gantt-task-toggle wbs-columns" data-action="task" data-task="${esc(t.id)}" aria-expanded="${open}" aria-controls="${controls}"><span class="gantt-task-copy" style="--wbs-depth:1" title="${esc([t.title, t.description].filter(Boolean).join('\n'))}">${linearTheme() ? '' : '<span class="expand-chevron">›</span>'}<strong>${name}</strong>${checkTags(t)}</span><span class="wbs-owner">${avatar(assignees[0] || '미정')}<span>${esc([...new Set(assignees.map(ownerName))].join(', ') || '미정')}</span></span><span class="wbs-period">${esc(M.periodText(work.start, [work.end, effectiveTask(t).status === 'completed' && owner === '전체' ? M.day(effectiveTask(t).completedAt || '') : ''].sort().at(-1)) || '–')}</span><span>${planStatus(t, true)}<span class="row-open">열기</span></span></button><div class="timeline-lane">${wbsGrid(month)}${todayLine}${plan}${actual}${dots}</div></div>${open && !linearTheme() ? '<div class="gantt-task-details">' + taskDetails(t, p) + '</div>' : ''}`;
      })
      .join('');
  const ordered = [...planned, ...activity];
  return (
    stages
      .map((stage) => {
        const children = ordered.filter((t) => t.stage === stage);
        return children.length
          ? '<div class="timeline-row stage-group-row"><strong>' +
              esc(stage) +
              '</strong></div>' +
              rows(children)
          : '';
      })
      .join('') + rows(ordered.filter((t) => !t.stage))
  );
}
const planDate = (s) => (s ? Number(s.slice(5, 7)) + '/' + Number(s.slice(8, 10)) : '—');
function statusLegend() {
  return (
    '<span class="work-record-legend">● 작업한 날</span>' +
    Object.entries({
      completed: '완료',
      active: '진행 중',
      late: '지연',
      needs_check: '확인 필요',
      planned: '예정',
    })
      .map(([status, label]) => tag(label, 'plan-status ' + status))
      .join('')
  );
}
function planStatus(t, dot = false) {
  const status = M.taskState(effectiveTask(t), AX_DATA.demoAsOf),
    label = {
      completed: '완료',
      late: '지연',
      needs_check: '확인 필요',
      active: '진행 중',
      planned: '예정',
      cancelled: '취소',
    }[status];
  return dot
    ? '<span class="task-status plan-status ' +
        status +
        '">' +
        (status === 'completed' ? '' : '<i class="status-dot" aria-hidden="true"></i>') +
        label +
        '</span>'
    : tag(label, 'plan-status ' + status);
}
function taskItem(t, p) {
  const open = state.expanded.has(t.id);
  return `<article class="task-item ${open ? 'is-expanded' : ''}"><button class="task-toggle" data-action="task" data-task="${esc(t.id)}" aria-expanded="${open}" aria-controls="task-${esc(t.id)}"><span class="expand-chevron">›</span><span class="task-copy"><strong>${esc(t.title)} ${t.planSource === 'wbs' ? planStatus(t) : workStatus(t.id) + ' ' + dueLabel(t)} ${checkTags(t)}</strong><small>${t.planSource === 'wbs' ? esc(taskPeopleLabel(t) || '담당 미정') + ' · ' + planDate(t.startDate) + '~' + planDate(t.dueDate) : esc(t.summary)}</small></span><span class="task-output-count">${t.subtasks.length}건의 작업 내역</span><time>${date(t.createdAt)}</time></button>${open ? taskDetails(t, p) : ''}</article>`;
}
function taskDetails(t, p) {
  return `<div class="task-expanded" id="task-${esc(t.id)}">${taskReviewForm(t, p)}<p class="task-description">${esc(t.detail)}</p><div class="subtask-heading"><span>작업 내역</span><small>담당자 / 기록 시각 / 관련 자료</small></div><div class="subtask-list">${t.subtasks.map((s) => `<article class="subtask-row"><span class="subtask-branch">└</span><div><strong>${esc(s.title)}</strong><div class="subtask-execution-log"><span class="execution-log-label">작업 내역</span><time datetime="${esc(s.performedAt)}">${clockTime(s.performedAt)}</time><p>${esc(s.summary)}</p></div>${worklogReviewNote(t.id,s.id)}${artifactButton(p, t, s)}</div><span class="subtask-person">${s.owner ? avatar(s.owner) : ''}${workerLabel(s)}</span></article>`).join('')}</div><div class="task-decision"><span>${icon('info', 14)} 결정사항</span><p>${esc(t.decision)}</p></div></div>`;
}
function taskPanel(p) {
  const tasks = p.tasks.filter(
    (t) =>
      (state.topic === '전체' || M.taskCategory(t) === state.topic) &&
      (state.owner === '전체' ||
        t.owner === state.owner ||
        t.subtasks.some((s) => M.worklogOwners(s).includes(state.owner))),
  );
  if (p.tasks.some((t) => t.wbsCode)) {
    return `<section class="work-section"><div class="work-section-header"><h3>태스크 <span>${tasks.length}</span></h3></div><div class="work-body">${drawerTasks(
      { ...p, tasks },
    )
      .map((t) => taskItem(t, p))
      .join('')}</div></section>`;
  }
  return `<section class="work-section"><div class="work-section-header"><h3>태스크 <span>${tasks.length}</span></h3><div class="view-tabs" role="tablist" aria-label="작업 보기">${[
    ['topic', '주제별'],
    ['episode', '에피소드별'],
  ]
    .map(
      ([id, title]) =>
        `<button role="tab" aria-selected="${state.tab === id}" data-action="tab" data-value="${id}" class="${state.tab === id ? 'active' : ''}">${title}</button>`,
    )
    .join('')}</div></div><div class="work-body">${
    state.tab === 'topic'
      ? M.displayCategories
          .map((c) => {
            const ts = tasks.filter((t) => M.taskCategory(t) === c);
            return ts.length
              ? `<section class="task-group"><h4><i class="record-dot category-${M.displayCategories.indexOf(c)}"></i>${c}<span>${ts.length}</span></h4>${ts.map((t) => taskItem(t, p)).join('')}</section>`
              : '';
          })
          .join('')
      : executionEpisodes(p, tasks)
  }</div></section>`;
}
// AI chat sources (ADR 2026-12-14 §7) read as 'AI 대화', not as a document.
const sourceLabel = (f) => (f.kind === 'ai_chat' || f.source === 'AI' ? 'AI 대화' : f.source);
const sourceKind = (f) =>
  f.source === 'GitHub' ? '저장소' : f.kind === 'ai_chat' || f.source === 'AI' ? 'AI 대화' : '문서';
function sources(p) {
  const files = M.sortedSources(p.files),
    repos = p.files.filter((f) => sourceKind(f) === '저장소').length,
    chats = p.files.filter((f) => sourceKind(f) === 'AI 대화').length;
  return `<aside class="source-rail"><section class="sources"><div class="source-heading"><h3>관련 자료</h3><span>${p.files.length - repos - chats}개 문서${repos ? ` · ${repos}개 저장소` : ''}${chats ? ` · AI 대화 ${chats}개` : ''}</span></div><p class="source-caption">작업 내역의 관련 자료 포함 · 주제별 최신순</p><div class="source-scroll" data-project="${esc(p.id)}" tabindex="0" role="region" aria-label="관련 자료 목록">${M.categories
    .map((c) => {
      const fs = files.filter((f) => f.topic === c);
      return fs.length
        ? `<div class="source-group"><h4>${c}</h4>${fs.map((f) => `<button class="source-row" data-action="file" data-id="${esc(p.id)}" data-file="${esc(f.id)}" aria-label="${esc(f.name)} 미리보기"><span class="source-kind ${f.source === 'GitHub' ? 'repository' : ''}">${sourceKind(f)}</span><span class="source-info"><strong>${esc(f.name)}</strong><small>${esc(sourceLabel(f))} · ${f.subtaskId ? '작업 내역 자료' : '프로젝트 자료'} · ${date(f.createdAt)}</small></span>${icon('external', 16)}</button>`).join('')}</div>`
        : '';
    })
    .join(
      '',
    )}</div></section><section class="project-properties"><h3>프로젝트 속성</h3><dl><div><dt>참여자</dt><dd>${people(p).map(avatar).join('')}</dd></div><div><dt>최근 태스크</dt><dd>${fullDate(M.latestTask(p))}</dd></div><div><dt>작업 내역</dt><dd>${count(p)}건</dd></div></dl></section></aside>`;
}
function projectLifecycleButton(p) {
  if (!editable() || !isAdmin()) return '';
  const closed = p.state === 'closed' || p.state === 'waiting';
  const label = closed ? '다시 진행' : '종료하기';
  return `<button type="button" class="edit-action project-lifecycle manager-action action-primary" data-action="project-lifecycle" data-id="${esc(p.id)}" data-value="${closed ? 'active' : 'closed'}" title="${label}" aria-label="${esc(p.name)} ${label}" ${saving ? 'disabled' : ''}>${icon(closed ? 'resume' : 'flag', 15)}<span class="lifecycle-label">${label}</span></button>`;
}
// An admin sets an open project aside as 대기 from its detail page; '다시 진행' brings it back.
function projectWaitButton(p) {
  if (!editable() || !isAdmin() || ['closed', 'waiting'].includes(p.state)) return '';
  return `<button type="button" class="edit-action manager-action action-ghost" data-action="project-wait" data-id="${esc(p.id)}" aria-label="${esc(p.name)} 대기로 두기" ${saving ? 'disabled' : ''}>대기로 두기</button>`;
}
function waitProjectMessage(p) {
  return `'${p.name}' 프로젝트를 대기로 둘까요?\n\n진행 중 목록과 진척·완료 집계에서 빠지고 목록 맨 아래 '대기'로 옮겨집니다. 태스크와 계획 근거는 그대로 남고, 완료나 취소로 바뀌지 않습니다. '다시 진행'으로 되돌릴 수 있고, 대기로 둔 날 이후의 작업 내역이 생기면 자동으로 다시 진행됩니다.`;
}
function closeProjectMessage(p) {
  return `'${p.name}' 프로젝트를 종료할까요?\n\n진행 중 목록과 진척 집계에서 빠지고 '종료된 프로젝트'로 옮겨집니다. 태스크와 작업 내역은 그대로 남고, '다시 진행'으로 되돌릴 수 있습니다.`;
}
function projectDetail(p) {
  return ganttSources(p);
}
function projectArea() {
  const active = matchingProjects(projects);
  const closed = matchingProjects(closedProjects);
  const waiting = matchingProjects(waitingProjects);
  const list = ['closed', 'waiting'].includes(state.projectStatus) ? [] : M.sortProjects(active);
  const visibleClosed = ['all', 'closed'].includes(state.projectStatus) ? closed : [];
  const visibleWaiting = ['all', 'waiting'].includes(state.projectStatus) ? waiting : [];
  const view = linearList;
  return (
    projectToolbar(active.length, closed.length, waiting.length) +
    '<div id="project-results">' +
    KINDS.map(([kind, label]) => {
        const rows = list
          .filter((p) => projectKind(p) === kind)
          .sort((a, b) => Number(state.pins.has(b.id)) - Number(state.pins.has(a.id)));
        // An empty 본부 group is shown only to an admin, who can move projects into it.
        if (['closed', 'waiting'].includes(state.projectStatus) || (kind === 'hq' && !rows.length && !isAdmin())) return '';
        return (
          '<section class="project-kind" data-kind="' +
          kind +
          '"><h2>' +
          label +
          ' <span>' +
          rows.length +
          '</span></h2><div id="' +
          kind +
          '-projects">' +
          (rows.length
            ? view(rows)
            : kind === 'hq'
              ? '<p class="kind-empty">프로젝트 없음</p>'
              : '') +
          '</div></section>'
        );
      })
      .join('') +
    (list.length || visibleClosed.length || visibleWaiting.length ? '' : empty('검색 결과가 없습니다.', '검색어나 필터를 바꿔 보세요.')) +
    '</div>' +
    closedSection(visibleClosed) +
    waitingSection(visibleWaiting) +
    (newLayout() ? '' : heatmap())
  );
}
let draggedProject = '';
let moveMessage = '';
let moveNeedsRefresh = false;
let moveFocus = '';

function adminFileRow(p, file) {
  return `<button class="admin-file-row" data-action="file" data-id="${esc(p.id)}" data-file="${esc(file.id)}">${icon('file', 16)} ${esc(file.name)}</button>`;
}

function adminTaskButton(taskId, origin) {
  return `data-action="admin-task" data-task="${esc(taskId)}" data-origin="${esc(origin)}"`;
}
function adminLogRow({ task, log }) {
  const comparable = text => (text || '').trim().replace(/[.。]+$/, '').trimEnd();
  const summary = comparable(log.summary) && comparable(log.summary) !== comparable(log.title) ? log.summary : '';
  return `<li><button class="admin-log-row" ${adminTaskButton(task.id, 'log-' + log.id)}>
    <small><time>${esc(fullDate(log.performedAt))}</time> · ${esc(cleanWbs(task.title))}</small>
    <strong>${esc(log.title)}</strong>${summary ? `<span>${esc(summary)}</span>` : ''}</button></li>`;
}
function adminProjectDetail(p) {
  const tasks = drawerTasks(p);
  const logs = tasks.flatMap(task => task.subtasks.map(log => ({ task, log })))
    .sort((a, b) => (Date.parse(b.log.performedAt) || 0) - (Date.parse(a.log.performedAt) || 0));
  const purpose = [...new Set([p.goal, p.desc].map(value => value?.trim()).filter(value =>
    value && value !== p.name && !['설명 없음', '목표 미등록', '미정', '없음', '프로젝트 설명'].includes(value)))];
  const sections = new Map();
  for (const task of tasks) {
    const topic = M.taskCategory(task);
    if (!sections.has(topic)) sections.set(topic, []);
    sections.get(topic).push(task);
  }
  const kind = KINDS.find(([key]) => key === projectKind(p))?.[1];
  const projectState = { closed: '종료', closing: '종료 검토 중', active: '진행 중', paused: '보류', waiting: '대기' }[p.state];
  const files = M.sortedSources(p.files);
  return `<section class="admin-view admin-detail">
    <button class="admin-back" data-action="admin-board">${icon('back', 15)} 프로젝트 목록으로</button>
    <header class="admin-detail-intro"><h1 id="admin-heading" tabindex="-1">${esc(p.name)}</h1>
      ${purpose.map(line => `<p>${esc(line)}</p>`).join('')}
      ${p.outcome && !purpose.includes(p.outcome) ? `<p><strong>결과</strong> ${esc(p.outcome)}</p>` : ''}
      <div class="admin-status-actions"><dl>${[['담당', ownerName(p.owner) || '미정'], ['분류', kind], ['상태', projectState]].filter(([, value]) => value).map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>${projectWaitButton(p)}${projectLifecycleButton(p)}</div>
      <span role="status">${esc(saveStatus)}</span>
    </header><div class="admin-detail-columns">
    <section class="admin-detail-block"><h2>태스크 <small>${tasks.length}개</small></h2>
      ${[...sections].map(([topic, group]) => `${topic === p.name ? '' : `<h3>${esc(topic)}</h3>`}<ul>${group.map(task => `<li><button class="admin-scope-row" ${adminTaskButton(task.id, 'scope')}><strong>${esc(cleanWbs(task.title))}</strong>${planStatus(task)}</button></li>`).join('')}</ul>`).join('') || '<p>등록된 태스크가 없습니다.</p>'}
    </section>
    <section class="admin-detail-block admin-detail-logs"><h2>최근 작업 <small>${logs.length > 5 ? '최근 5건' : logs.length + '건'}</small></h2>
      <ul>${logs.slice(0, 5).map(adminLogRow).join('')}</ul>${logs.length ? '' : '<p>기록된 작업이 없습니다.</p>'}
    </section><section class="admin-detail-block admin-detail-files"><h2>관련 자료 <small>${files.length}개</small></h2>
      ${files.slice(0, 3).map(f => adminFileRow(p, f)).join('')}
      ${files.length > 3 ? `<button class="admin-back" data-action="project-files" data-id="${esc(p.id)}">자료 ${files.length}개 모두 보기 ${icon('arrow', 14)}</button>` : ''}
      ${files.length ? '' : '<p>연결된 자료가 없습니다.</p>'}
    </section></div></section>`;
}

function adminView() {
  const all = anyProject();
  const detail = all.find(p => location.hash === '#admin-project/' + encodeURIComponent(p.id));
  if (detail) return adminProjectDetail(detail);
  const laneIcons = { hq: 'layers', core: 'folder', ops: 'settings' };
  const columns = Object.fromEntries(KINDS.map(([kind, label]) => {
    const list = all.filter(p => projectKind(p) === kind);
    const cards = list.map(p => {
      const options = KINDS.filter(([key]) => key !== kind)
        .map(([key, name]) => `<option value="${key}">${name}</option>`).join('');
      return `<li class="admin-project" data-project="${esc(p.id)}" draggable="${!saving && !moveNeedsRefresh}">
        <button class="admin-project-title" data-action="admin-project" data-id="${esc(p.id)}">${esc(p.name)}</button><span class="admin-grip" aria-hidden="true"></span>
        <div class="admin-meta"><span>${icon('people', 14)}${esc(ownerName(p.owner) || '담당자 미정')}</span><span>${icon('file', 13)} 태스크 ${M.progress({ ...p, tasks: p.tasks.map(effectiveTask) }, AX_DATA.demoAsOf).total}${excludedNote(p)}</span>${p.state === 'closed' ? '<small>종료</small>' : p.state === 'waiting' ? '<small>대기</small>' : ''}</div>
        <select data-admin-move="${esc(p.id)}" aria-label="${esc(p.name)} 이동할 위치" ${saving || moveNeedsRefresh ? 'disabled' : ''}>
          <option value="">이동</option>${options}
        </select></li>`;
    }).join('');
    return [kind, `<section class="admin-group" data-kind="${kind}" aria-labelledby="admin-${kind}">
      <h2 id="admin-${kind}"><i>${icon(laneIcons[kind],17)}</i>${label} <span>${list.length}</span></h2>
      <ul>${cards}</ul>${cards ? '' : `<p class="admin-empty">${icon('move', 16)} 이곳에 프로젝트를 놓으세요</p>`}</section>`];
  }));
  return `<section class="admin-view"><header class="admin-heading"><div><h1 id="admin-heading" tabindex="-1">프로젝트 이동</h1>
    <p>카드를 끌거나 이동 메뉴에서 분류를 선택하세요.</p></div>${shellOwnsNavigation() ? '' : `<button class="admin-back manager-action action-ghost" data-action="admin-close">${icon('back', 14)} 업무로 돌아가기</button>`}</header>
    <div class="admin-board" aria-busy="${saving}">${columns.core}<div class="admin-destinations">${columns.hq}${columns.ops}</div></div>
    <div class="admin-status" role="status" tabindex="-1">${esc(moveMessage)}</div>
    ${hiddenSourcesSection()}
    ${moveNeedsRefresh ? '<button class="admin-back" data-action="admin-refresh">다시 불러오기</button>' : ''}</section>`;
}

// Material hidden by review answers. An admin can show it again (D04).
function hiddenSourcesSection() {
  const items = AX_DATA.hiddenSources || [];
  return `<section class="hidden-sources" aria-labelledby="hidden-sources-heading"><h2 id="hidden-sources-heading">숨긴 자료 <span>${items.length}</span></h2>${items.length
    ? '<ul>' + items.map((h) => `<li><strong>${esc(h.title)}</strong><small>${esc(h.answer)} · ${esc(M.day(h.decidedAt))} · 태스크 ${h.tasks}개 · 작업 내역 ${h.worklogs}건</small><button class="admin-back" data-action="hidden-release" data-id="${esc(h.id)}" ${saving ? 'disabled' : ''}>다시 보이기</button></li>`).join('') + '</ul>'
    : '<p>숨긴 자료가 없습니다.</p>'}</section>`;
}
function releaseMessage(h) {
  return `'${h.title}' 자료를 다시 보이게 할까요?

숨긴 태스크 ${h.tasks}개와 작업 내역 ${h.worklogs}건이 다시 보이고, 이 자료에서 새로 수집한 내용도 다시 반영합니다. 이미 제외된 예전 자료는 자동으로 되살아나지 않고, 바뀐 자료부터 다시 판별합니다.`;
}
// Sends an undo (release or auto-action undo) and reloads. Errors stay on screen.
async function sendUndo(body, done) {
  saving = true;
  saveStatus = '저장 중';
  render();
  try {
    const res = await fetch(workUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const error = (await res.json().catch(() => ({}))).error || '';
      throw new Error(/[가-힣]/.test(error) ? error : '되돌리지 못했습니다. 다시 시도하세요.');
    }
    await loadLocal();
    saveStatus = done;
  } catch (e) {
    saveStatus = e instanceof Error ? e.message : '되돌리지 못했습니다.';
    if (state.admin) moveMessage = saveStatus;
  } finally {
    saving = false;
    render();
  }
}
async function moveProject(id, kind) {
  if (!state.admin || !isAdmin() || saving || moveNeedsRefresh) return;
  const project = anyProject().find(p => p.id === id);
  if (!project || projectKind(project) === kind || !KINDS.some(([key]) => key === kind)) return;
  moveFocus = `[data-admin-move="${CSS.escape(id)}"]`;
  await sendCorrection('project', 'update', id, { kind });
}

async function refreshAdminBoard() {
  saving = true;
  moveMessage = '최신 목록을 불러오는 중입니다.';
  render('.admin-status');
  try {
    await loadLocal();
    moveNeedsRefresh = false;
    moveMessage = '최신 목록을 불러왔습니다.';
  } catch {
    moveMessage = '목록을 불러오지 못했습니다. 다시 시도하세요.';
  } finally {
    saving = false;
    render(moveNeedsRefresh ? '[data-action="admin-refresh"]' : moveFocus);
  }
}

function clearDrag() {
  draggedProject = '';
  document.querySelector('.admin-group.is-target')?.classList.remove('is-target');
}

function bindAdminDrag() {
  document.addEventListener('dragstart', event => {
    const card = event.target.closest('.admin-project[draggable="true"]');
    if (!card || event.target.closest('select') || !isAdmin()) return;
    draggedProject = card.dataset.project;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', draggedProject);
  });
  document.addEventListener('dragover', event => {
    if (!draggedProject) return;
    const column = event.target.closest('.admin-group');
    const previous = document.querySelector('.admin-group.is-target');
    if (previous !== column) previous?.classList.remove('is-target');
    if (!column || column.contains(document.querySelector(`[data-project="${CSS.escape(draggedProject)}"].admin-project`))) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    column.classList.add('is-target');
  });
  document.addEventListener('drop', event => {
    const column = event.target.closest('.admin-group');
    if (!draggedProject || !column) return;
    event.preventDefault();
    const id = draggedProject;
    clearDrag();
    void moveProject(id, column.dataset.kind);
  });
  document.addEventListener('dragend', clearDrag);
}
function closedSection(list) {
  if (!list.length) return '';
  const rows = state.closedOpen
    ? '<ul class="closed-projects-list" id="closed-projects">' +
      list
        .map((p) => {
          const s = M.closedSummary(p, AX_DATA.demoAsOf);
          return '<li><div class="closed-project-info"><strong>' + esc(p.name) + '</strong>' +
            (s.period ? '<span class="closed-period">' + esc(s.period) + '</span>' : '') +
            (s.outcome ? '<p>' + esc(s.outcome) + '</p>' : '') +
            (s.deliverables.length
              ? '<span class="closed-links">' +
                s.deliverables
                  .map((f) => externalUrl(f.url)
                    ? '<a href="' + esc(externalUrl(f.url)) + '" target="_blank" rel="noopener noreferrer">' + esc(f.name || '산출물') + '</a>'
                    : '')
                  .join('') +
                '</span>'
              : '') +
            '</div>' + projectLifecycleButton(p) + '</li>';
        })
        .join('') +
      '</ul>'
    : '';
  return '<section class="closed-projects"><h2><button data-action="closed-projects" aria-expanded="' + state.closedOpen +
    '" aria-controls="closed-projects"><span aria-hidden="true">' + (state.closedOpen ? '⌄' : '›') +
    '</span> 종료된 프로젝트 ' + list.length + '</button></h2>' + rows + '</section>';
}
// The last group of the list: plans answered 진행 안 함 (or set aside by an admin).
function waitingSection(list) {
  if (!list.length) return '';
  const rows = state.waitingOpen
    ? '<ul class="closed-projects-list waiting-projects-list" id="waiting-projects">' +
      list
        .map((p) => '<li data-project="' + esc(p.id) + '"><div class="closed-project-info"><strong>' + esc(p.name) + '</strong>' +
          '<span class="closed-period">' + esc(M.waitingReason(p)) + '</span>' +
          '<p>계획 근거와 결정 이력은 남아 있습니다. 대기로 둔 날 이후 작업 내역이 생기면 다시 진행됩니다.</p>' +
          '</div>' + projectLifecycleButton(p) + '</li>')
        .join('') +
      '</ul>'
    : '';
  return '<section class="closed-projects waiting-projects"><h2><button data-action="waiting-projects" aria-expanded="' + state.waitingOpen +
    '" aria-controls="waiting-projects"><span aria-hidden="true">' + (state.waitingOpen ? '⌄' : '›') +
    '</span> 대기 ' + list.length + '</button></h2>' + rows + '</section>';
}
function newLayout() {
  return state.theme === 'layout-2';
}
function layoutPeople() {
  return (
    '<div class="weekly-person-tabs layout-people" aria-label="담당자">' +
    ['전체', ...teamOwners()]
      .map(
        (o) =>
          '<button data-action="layout-owner" data-value="' +
          esc(o) +
          '" aria-pressed="' +
          (state.layoutOwner === o) +
          '">' +
          esc(ownerName(o)) +
          '</button>',
      )
      .join('') +
    '</div>'
  );
}
function layoutIssue(p) {
  return ['late', 'needs_check']
    .map((status) => {
      const n = p.tasks.filter(
        (t) => M.taskState(effectiveTask(t), AX_DATA.demoAsOf) === status,
      ).length;
      return n
        ? tag((status === 'late' ? '지연 ' : '확인 필요 ') + n, 'plan-status ' + status)
        : '';
    })
    .join('');
}
function resourceDate() {
  return M.day(AX_DATA.demoAsOf);
}
function resourceData() {
  return M.resourcePeople(
    projects.map((p) => ({ ...p, tasks: p.tasks.map(effectiveTask) })),
    resourceDate(),
  );
}
function layoutProjects(rail = false) {
  const list = M.sortProjects(projects.filter((p) => projectKind(p) !== 'ops')).sort(
    (a, b) =>
      Number(state.pins.has(b.id)) - Number(state.pins.has(a.id)) ||
      M.kindRank(projectKind(a)) - M.kindRank(projectKind(b)),
  );
  const people = resourceData();
  return (
    '<section class="' +
    (rail ? 'status-rail' : 'status-dashboard') +
    '"><h2>' +
    (rail ? '프로젝트 현황' : '프로젝트 현황판') +
    '</h2><div class="status-cards">' +
    list
      .map((p) => {
        const next = nextTask(p),
          progress = M.executionProgress({ ...p, tasks: p.tasks.map(effectiveTask) }, AX_DATA.demoAsOf);
        return (
          '<article class="status-card"><div role="button" tabindex="0" data-action="layout-project" data-id="' +
          esc(p.id) +
          '" aria-controls="project-' +
          esc(p.id) +
          '" aria-expanded="' +
          ((state.scheduleOpen || state.theme === 'layout-2') && projectOpen(p)) +
          '"><header>' +
          (!rail ? pinButton(p) : '') +
          '<strong>' +
          esc(p.name) +
          '</strong></header>' +
          progressMetric(progress) +
          '<div class="stage-flow">' +
          (rail
            ? stages
                .filter((s) => p.tasks.some((t) => t.stage === s))
                .map(stageTag)
                .join('')
            : stageStates(p)
                .map(
                  (s) =>
                    '<span class="stage-chip" data-status="' +
                    s.status +
                    '">' +
                    esc(s.stage) +
                    '</span>',
                )
                .join('')) +
          '</div><div class="layout-issues">' +
          layoutIssue(p) +
          '</div>' +
          (!rail
            ? '<dl><div><dt>다음</dt><dd>' +
              esc(
                next
                  ? next.title +
                      ' · ' +
                      (next.dueDate
                        ? '마감 ' + planDate(next.dueDate)
                        : next.startDate
                          ? '시작 ' + planDate(next.startDate)
                          : '종료일 미정')
                  : '—',
              ) +
              '</dd></div><div><dt>참여</dt><dd class="project-participants">' +
              (people
                .filter((r) => r.allocation.some((x) => x.project.id === p.id && x.percent > 0))
                .map((r) => {
                  const x = r.allocation.find((x) => x.project.id === p.id);
                  return (
                    '<span class="layout-person" title="작업 내역 기준 · 최근 14일">' +
                    avatar(r.owner) +
                    ' ' +
                    esc(ownerName(r.owner)) +
                    ' ' +
                    x.percent +
                    '%</span>'
                  );
                })
                .join('') || '—') +
              '</dd></div></dl>'
            : '') +
          '</div></article>'
        );
      })
      .join('') +
    '</div></section>'
  );
}
function todoRows(rows) {
  return rows
    .map(
      ({ project: p, task: t }) =>
        '<tr role="button" tabindex="0" data-action="summary-task" data-task="' +
        esc(t.id) +
        '" aria-haspopup="dialog"><td>' +
        esc(t.title) +
        '</td><td>' +
        esc(p.name) +
        '</td><td class="layout-person">' +
        esc(taskPeopleLabel(t) || '미정') +
        '</td><td>' +
        (t.dueDate ? planDate(t.dueDate) : '종료일 미정') +
        ' ' +
        (['late', 'needs_check'].includes(M.taskState(t, AX_DATA.demoAsOf)) ? planStatus(t) : '') +
        '</td></tr>',
    )
    .join('');
}
function layoutTodo() {
  const data = projects.map((p) => ({ ...p, tasks: p.tasks.map(effectiveTask) })),
    groups = [
      {
        label: '이번 주',
        rows: M.weekTasks(data, M.weekRange(AX_DATA.demoAsOf, 0), AX_DATA.demoAsOf),
      },
      { label: '다음 주', rows: M.nextWeekTasks(data, AX_DATA.demoAsOf, true) },
    ],
    mine = (rows) =>
      rows.filter((r) => state.layoutOwner === '전체' || r.task.owner === state.layoutOwner);
  const headings =
    '<thead><tr>' +
    ['태스크', '프로젝트', '담당', '끝나는 날']
      .map((t) => '<th scope="col">' + t + '</th>')
      .join('') +
    '</tr></thead>';
  return (
    '<section class="layout-todo"><h2>주간 보고</h2>' +
    layoutPeople() +
    '<div class="summary-table-scroll" tabindex="0" role="region" aria-label="주간 보고"><table>' +
    headings +
    '<tbody>' +
    groups
      .map(
        (group) =>
          '<tr><th colspan="4" scope="rowgroup">' +
          group.label +
          '</th></tr>' +
          todoRows(mine(group.rows)),
      )
      .join('') +
    '</tbody></table></div>' +
    '</section>'
  );
}
function layoutFold(title, kind, open, body) {
  return (
    '<section class="layout-fold"><h2><button data-action="layout-' +
    kind +
    '" aria-expanded="' +
    open +
    '" aria-controls="layout-' +
    kind +
    '"><span aria-hidden="true">' +
    (open ? '⌄' : '›') +
    '</span> ' +
    title +
    '</button></h2><div id="layout-' +
    kind +
    '" ' +
    (open ? '' : 'hidden') +
    '>' +
    body +
    '</div></section>'
  );
}
function layoutHome() {
  const history = layoutFold('지난 기록', 'history', state.historyOpen, state.historyOpen ? weekly() + heatmap() : ''),
    schedule = projectArea();
  return (
    layoutProjects() +
    layoutTodo() +
    '<section id="layout-schedule"><h2>일정</h2>' +
    schedule +
    '</section>' +
    history
  );
}
function themePicker() {
  const mini = (id) => `<span class="theme-mini mini-${id}"><i></i><b></b><b></b><b></b></span>`;
  return `<div class="theme-picker-anchor">${state.themeOpen ? `<div class="theme-menu" role="dialog" aria-modal="true" aria-label="UI 테마 선택"><header><strong>화면 테마</strong><small>업무에 맞는 화면으로 살펴보세요</small></header>${THEMES.map((t) => `<button class="theme-choice ${t.id === state.theme ? 'selected' : ''}" data-action="theme" data-value="${esc(t.id)}">${mini(t.id)}<span><strong>${t.name}</strong><small>${t.hint}</small></span>${t.id === state.theme ? icon('check', 15) : ''}</button>`).join('')}</div>` : ''}<button class="theme-launcher" data-action="themes" aria-expanded="${state.themeOpen}">${mini(state.theme)}<span><strong>${THEMES.find((t) => t.id === state.theme).name}</strong><small>화면 테마</small></span>${icon('chevron', 14)}</button></div>`;
}
function reviewTaskContext(task) {
  if (!task) return '';
  const latest = task.subtasks?.slice().sort((a,b) => String(b.performedAt || '').localeCompare(String(a.performedAt || ''))).find(w => w.title);
  const summary = task.description || task.summary;
  if ((!summary || summary === task.title) && !latest) return '';
  return '<dl class="review-context">' +
    (summary && summary !== task.title ? '<dt>업무 내용</dt><dd>' + esc(summary) + '</dd>' : '') +
    (latest ? '<dt>최근 작업</dt><dd>' + esc(latest.title) + '</dd>' : '') + '</dl>';
}
// A missing worklog is reviewed on its parent task. Label the decision the user makes.
function reviewScope(r) {
  if (r.missingWork) return 'work';
  if (r.taskId || r.subjectType === 'task') return 'task';
  return r.subjectType === 'project' ? 'project' : 'unassigned';
}
const reviewLabels = { work: '작업 내역 확인', task: '태스크 확인', project: '프로젝트 확인', unassigned: '소속 미정' };
function reviewBadge(scope, count) {
  return `<span class="review-scope scope-${scope}">${reviewLabels[scope]}${count ? ' ' + count : ''}</span>`;
}
function reviewHeading(scope, type, project, title) {
  const prefix = type + ': ';
  const subject = title?.startsWith(prefix) ? title.slice(prefix.length).trim() || title : title;
  return `<div class="review-heading"><span class="review-scope scope-${scope}">${esc(type)}</span>${project ? '<small>' + esc(project) + '</small>' : ''}</div><h3>${esc(subject)}</h3>`;
}
function reviewDetails(r, context = '') {
  const content = (r.proposal ? '<p class="review-reason">' + esc(r.proposal) + '</p>' : '') + context + reviewEvidence(r);
  return content ? '<details class="review-details"><summary>상세 및 근거</summary>' + content + '</details>' : '';
}
function classificationForm(r) {
  const task = r.subjectType === 'task' ? projects.flatMap(p => p.tasks).find(t => t.id === r.subjectId) : null;
  if (r.missingWork) return `<article class="review-record">${reviewHeading('work', reviewLabels.work, r.projectName, r.title)}${editable() ? `<form class="classification-form" data-review="${esc(r.id)}">
    <label>실제로 한 일<input name="title" maxlength="120" placeholder="수행한 작업 한 줄"></label>
    <details><summary>작업일·작업자 추가 (선택)</summary><label>작업일<input name="performed_at" type="date"></label>
    ${workerChoices()}</details>
    <button value="작업 기록">작업 기록 저장</button>${r.canConfirmPlan ? '<button class="review-secondary" value="예정 확인">예정된 업무로 확인</button>' : ''}
    <span role="status"></span></form>` : ''}${reviewDetails({ ...r, proposal: r.proposal || (r.canConfirmPlan ? '연결된 작업 내역이 없습니다. 실제로 진행한 일이 있나요?' : '완료로 표시된 태스크에 작업 내역이 없습니다. 어떤 작업을 마쳤나요?') }, reviewTaskContext(task))}</article>`;
  if (r.questionKind && r.choices?.length) return choiceQuestion(r, task);
  return `<article class="review-record">${reviewHeading(reviewScope(r), reviewCardName(r), r.projectName, r.title)}${
    editable()
      ? `<form class="classification-form" data-review="${esc(r.id)}">${freeTextFields(r)}<span role="status"></span></form>`
      : ''
  }${reviewDetails(r, task ? '<p>연결 후보 · ' + esc(task.title) + '</p>' + reviewTaskContext(task) : '')}</article>`;
}
function reviewTaskOptions(selected = '') {
  return projects
    .flatMap((p) => p.tasks.map((t) => ({ id: t.id, name: p.name + ' / ' + t.title })))
    .map((t) => `<option value="${esc(t.id)}" ${selected === t.id ? 'selected' : ''}>${esc(t.name)}</option>`)
    .join('');
}
// The free-text path: link to a task, register a new task, or exclude.
function freeTextFields(r) {
  return `
      <label>기존 업무 <select name="task"><option value="">태스크 선택</option>${reviewTaskOptions(r.subjectType === 'task' ? r.subjectId : '')}</select></label>
      <button name="decision" value="연결">업무에 연결</button>
      <details><summary>새 태스크로 등록</summary><div class="new-task-fields">
      <label>프로젝트 이름 <input name="project" value="${esc(r.projectName || '')}" maxlength="120"></label>
      <label>새 태스크 이름 <input name="title" value="${esc(r.title)}" maxlength="120"></label>
      <button name="decision" value="생성">태스크 등록</button></div></details>
      <button name="decision" value="제외">관리장에서 제외</button>`;
}
function reviewEvidence(r) {
  const rows = (r.evidence || []).filter((e) => e?.title || e?.url).slice(0, 3);
  return rows.length
    ? '<ul class="review-evidence" aria-label="근거">' +
        rows
          .map((e) => {
            const url = externalUrl(e.url || ''),
              title = esc(e.title || '근거 자료');
            return '<li>' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + title + '</a>' : '<span>' + title + '</span>') + '</li>';
          })
          .join('') +
        '</ul>'
    : '';
}
const questionLabels = {
  progress: '진행 확인',
  'source-owner': '작성자 확인',
  attribution: '업무 연결 확인',
  'new-project': '새 프로젝트 확인',
  completion: '완료 확인',
  'close-project': '프로젝트 종료 확인',
  'plan-check': '계획 확인',
};
// The name a question card shows in the 검토함; the task tag uses the same name (A11).
function reviewCardName(r) {
  if (!(r.questionKind && r.choices?.length)) return '업무 연결 확인';
  return questionLabels[r.questionKind] || reviewLabels[reviewScope(r)];
}
// A review has a home project when it is about a task or project, or names an existing project.
function reviewHome(r) {
  return (
    (['task', 'project'].includes(r.subjectType) && !!r.subjectId) ||
    (!!r.projectName && anyProject().some((p) => p.name === r.projectName))
  );
}
// Which target a choice needs before it can be sent ('' when the choice is enough).
// A consolidation proposal applies its own change, so it never asks for a target.
function choiceTarget(r, choice) {
  if (r.hasProposal) return '';
  if (['다른 프로젝트', '기존 프로젝트의 태스크'].includes(choice)) return 'project';
  if (choice === '별도 업무' && !reviewHome(r)) return 'project';
  if (choice === '기존 업무에 연결' && r.subjectType !== 'task') return 'task';
  return '';
}
function openChoicePicker(form, choice, target) {
  const picker = form.querySelector('.choice-picker');
  form.dataset.pending = choice;
  form.dataset.forceTarget = target;
  form.querySelector('.other-answer').hidden = true;
  picker.hidden = false;
  picker.querySelector('.pick-project').hidden = target !== 'project';
  picker.querySelector('.pick-task').hidden = target !== 'task';
  picker.querySelector(target === 'project' ? '[name="project_id"]' : '[name="task_id"]').focus();
  form.querySelector('[role="status"]').textContent =
    target === 'project' ? '프로젝트를 선택하세요.' : '연결할 태스크를 선택하세요.';
}
// A 본부 프로젝트 plan is set aside (진행 안 함) by an admin only; others see why the button is off.
const HQ_PLAN_STOP_HINT = '본부 프로젝트를 진행 안 함(대기)으로 바꾸는 것은 관리자만 할 수 있습니다.';
// The extra button that opens the free-text path (link to a task, register one, or exclude).
const OTHER_ANSWER = '다른 태스크에 연결…';
// Without a work account the answers are off; say why and offer the way to connect (A13).
const connectHint = () =>
  '<p class="review-hint review-connect">업무 계정을 연결하면 답할 수 있습니다. <button type="button" class="review-secondary" data-action="connect-account">업무 계정 연결하기</button></p>';
function choiceQuestion(r, task) {
  const off = viewerConnected ? '' : ' disabled';
  const locked = (c) => (r.adminOnlyChoices || []).includes(c) && sessionInfo?.role !== 'admin';
  // A plan check and a project close are answered by their own choices only; the free-text path
  // links a source to a task, which neither question is about.
  const choices = ['plan-check', 'close-project'].includes(r.questionKind) ? r.choices : [...r.choices, OTHER_ANSWER];
  return `<article class="review-record">${reviewHeading(reviewScope(r), reviewCardName(r), r.projectName, r.title)}${
    editable()
      ? `<form class="classification-form question-form" data-review="${esc(r.id)}"><div class="review-choices">${choices
          .map((c) => `<button name="choice" value="${esc(c)}" class="${c === OTHER_ANSWER ? 'review-secondary' : ''}"${locked(c) ? ' disabled title="' + esc(HQ_PLAN_STOP_HINT) + '"' : off}>${esc(c)}</button>`)
          .join('')}</div>${viewerConnected ? '' : connectHint()}${choices.some(locked) ? '<p class="review-hint">' + esc(HQ_PLAN_STOP_HINT) + '</p>' : ''}
      <div class="choice-picker" hidden><label class="pick-project">프로젝트 <select name="project_id"><option value="">프로젝트 선택</option>${projects
        .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
        .join('')}</select></label><label class="pick-task" hidden>태스크 <select name="task_id"><option value="">태스크 선택</option>${reviewTaskOptions()}</select></label><button name="choice-confirm" value="보내기">선택해서 보내기</button></div>
      <div class="other-answer" hidden>${freeTextFields(r)}</div>
      ${impactNote(r)}<span role="status"></span></form>`
      : ''
  }${reviewDetails(r, reviewTaskContext(task))}</article>`;
}
function needsTaskAssignee(task) {
  return !['completed', 'cancelled'].includes(effectiveTask(task).status) &&
    !taskAssignees(task).some(M.knownOwner);
}
function assigneeReview({ project, task }) {
  const control = editable() && viewerConnected
    ? `<label>담당자 <select class="report-input" aria-label="담당자" data-assign-missing="1" data-task="${esc(task.id)}">${personOptions()}</select></label>`
    : editable() ? connectHint() : '';
  return `<article class="review-record" data-assignee-review="${esc(task.id)}">${reviewHeading('task', '담당자 확인 필요', project.name, task.title)}${control}</article>`;
}
function workerReview({ project, task, log }) {
  return `<article class="review-record" data-worker-review="${esc(log.id)}">${reviewHeading('work', '작업자 확인 필요', project.name, log.title)}${editable() && viewerConnected
    ? `<form class="worker-review-form" data-log="${esc(log.id)}">${workerChoices()}<button>작업자 저장</button><span role="status"></span></form>`
    : editable() ? connectHint() : ''}${reviewDetails({}, '<p>태스크 · ' + esc(task.title) + '</p>')}</article>`;
}
// What a hiding answer would hide, before it is chosen (D04, D05). The server sends the
// source-owner choices in a fixed order: actual work, plan document, not this team's work.
function impactNote(r) {
  const i = r.impact;
  if (!i) return '';
  const [, plan = '', notTeam = ''] = r.choices || [];
  return '<p class="review-impact">' +
    esc(`'${notTeam}': 태스크 ${i.notTeam.tasks}개·작업 내역 ${i.notTeam.worklogs}건을 숨깁니다.`) + '<br>' +
    esc(`'${plan}': 작업 내역 ${i.planOnly.worklogs}건을 숨기고, 이 자료에서는 작업 내역을 더 만들지 않습니다.`) +
    ' 숨긴 자료는 관리자가 다시 보이게 할 수 있습니다.</p>';
}
// Confident consolidation changes applied without a question (D14). Moves and renames can be undone.
function autoActionsSection() {
  const items = AX_DATA.autoActions || [];
  if (!items.length) return '';
  const canUndo = editable() && viewerConnected;
  return '<section class="auto-actions" aria-label="자동 처리됨"><h3>자동 처리됨 <span>' + items.length + '</span></h3>' +
    items.map((a) => `<article class="review-record auto-action">${reviewHeading('task', '자동 처리됨', '', a.title)}<p class="review-reason">${esc(a.reason)}</p><small>${esc(M.day(a.appliedAt))} · AI 정리</small>${a.undoable
      ? (canUndo ? `<div><button data-action="auto-undo" data-id="${esc(a.id)}">되돌리기</button></div>` : '')
      : '<small class="review-hint">합치기는 되돌릴 수 없습니다. 필요하면 태스크 상세에서 직접 고치세요.</small>'}</article>`).join('') +
    '</section>';
}
function reviewDrawer() {
  return state.reviews
    ? `<div class="overlay-backdrop" data-action="close"></div><aside class="review-drawer" role="dialog" aria-modal="true" aria-label="검토함"><header><div><h2>검토 필요 <span>${reviewCount()}</span></h2></div><button class="icon-button" data-action="close" aria-label="검토함 닫기">${icon('x', 18)}</button></header><div class="drawer-scroll">${
        assigneeReviews.map(assigneeReview).join('') +
        workerReviews.map(workerReview).join('') +
        (AX_DATA.classificationReviews || []).map(classificationForm).join('') +
          completionReviews()
            .map(
              (r) =>
                `<article class="review-record">${reviewHeading('task', questionLabels.completion, projects.find(p => p.id === r.project)?.name, r.title)}${state.reviewed.has(r.id) ? tag('처리됨') + editButton('다시 답하기', 'review', 'reopen', r.id) : ''}<div>${editable() && !state.reviewed.has(r.id) ? `<button data-action="review-answer" data-id="${esc(r.id)}" data-value="완료">완료</button><button data-action="review-answer" data-id="${esc(r.id)}" data-value="진행 중">진행 중</button>` : ''}<button data-action="review-task" data-id="${esc(r.id)}">태스크 보기 ${icon('arrow', 13)}</button></div>${reviewDetails({ proposal: r.desc }, reviewTaskContext(projects.find(p => p.id === r.project)?.tasks.find(t => t.id === r.taskId)) + (r.source ? '<small>판단 근거 · ' + esc(r.source) + '</small>' : ''))}</article>`,
            )
            .join('') || empty('모두 확인했습니다.', '현재 남아 있는 확인 요청이 없습니다.', 'check')
      }${autoActionsSection()}</div><footer><span class="review-save" role="status">${esc(saveStatus)}</span><button data-action="reset-reviews">목록 새로 불러오기</button></footer></aside>`
    : '';
}
function folderBrowser(f) {
  const linked = [
    ...new Map(
      projects
        .flatMap((p) =>
          p.files
            .filter((file) => (f.folderId ? file.folderId === f.folderId : file === f))
            .map((file) => ({ p, file })),
        )
        .map((entry) => [entry.file.id, entry]),
    ).values(),
  ];
  const entries = (
    (f.folderId && AX_DATA.folders?.[f.folderId]) ||
    linked.map(({ file }) => ({
      id: file.id,
      name: file.name,
      url: file.url,
      kind: '',
      linked: true,
    }))
  )
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.id.localeCompare(b.id));
  return `<div class="folder-browser"><nav class="folder-breadcrumb" aria-label="자료 폴더 경로">${(f.folderPath || []).map((part) => `<span>${esc(part)}</span>`).join('<span aria-hidden="true"> / </span>')}</nav><p>이 폴더의 파일 ${entries.length}개 · 연결된 자료 ${entries.filter((e) => e.linked).length}개</p><ul class="folder-files" aria-label="같은 폴더의 자료">${entries
    .map((file) => {
      const target = linked.find((e) => e.file.id === file.id),
        current = file.id === f.id,
        content = `${icon('file', 16)}<span>${esc(file.name)}</span>${current ? '<small>현재 자료</small>' : ''}${file.linked ? '<small>연결됨</small>' : ''}`;
      return `<li class="${file.linked ? 'linked' : 'unlinked'}">${externalUrl(file.url) ? `<a href="${esc(externalUrl(file.url))}" target="_blank" rel="noopener noreferrer"${current ? ' aria-current="true"' : ''}>${content}</a>` : target ? `<button data-action="folder-file" data-id="${esc(target.p.id)}" data-file="${esc(file.id)}" ${current ? 'aria-current="true"' : ''} >${content}</button>` : externalUrl(file.url) ? `<a href="${esc(externalUrl(file.url))}" target="_blank" rel="noopener noreferrer">${content}</a>` : `<span class="folder-unavailable">${content}</span>`}</li>`;
    })
    .join('')}</ul></div>`;
}
function modal() {
  if (!state.modal) return '';
  if (!state.modal.file && !state.modal.task && !state.modal.subtask) {
    const p = anyProject().find((p) => p.id === state.modal.project);
    return (
      '<div class="modal-wrap"><div class="overlay-backdrop" data-action="close"></div><section class="file-dialog" role="dialog" aria-modal="true" aria-label="프로젝트 자료 모두 보기"><header><strong>' +
      esc(p.name) +
      ' · 자료 ' +
      p.files.length +
      '개</strong><button class="icon-button" data-action="close" aria-label="미리보기 닫기">' +
      icon('x', 18) +
      '</button></header>' +
      (state.admin ? `<div class="settings-body admin-detail-block">${M.sortedSources(p.files).map(f => adminFileRow(p, f)).join('')}</div>` : sources(p)) +
      '</section></div>'
    );
  }
  const m = state.modal,
    p = anyProject().find((p) => p.id === m.project);
  const f = p.files.find((f) => f.id === m.file),
    t = p.tasks.find((t) => t.id === m.task),
    s = t?.subtasks.find((s) => s.id === m.subtask);
  const title = f?.name || s?.artifact || t?.title || p.name;
  if (f && (f.previewable === false || ['commit', 'pull_request', 'issue', 'ai_chat'].includes(f.kind || '') || !(f.folderId || f.folderPath?.length || f.folderUrl))) {
      const linked = p.tasks.filter(task => task.id === f.taskId || f.linkedTaskIds?.includes(task.id) || task.subtasks.some(work => work.sourceId === f.id));
      const original = f.previewable === false ? '' : externalUrl(f.url);
      const demoId = original && demoByPull.get(original.toLowerCase());
      const player = demoId ? `<h3>시연 영상</h3><video controls preload="metadata" style="width:100%;max-height:55vh" aria-label="시연 영상" src="/api/ax-manager/demos?id=${encodeURIComponent(demoId)}"></video>` : '';
      const notes = [...new Set(linked.flatMap(task => task.subtasks.filter(work => work.sourceId === f.id).map(work => work.summary)).filter(Boolean))];
      return `<div class="modal-wrap"><div class="overlay-backdrop" data-action="close"></div><section class="file-dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header><strong>${esc(title)}</strong><button class="icon-button" data-action="close" aria-label="닫기">${icon('x', 18)}</button></header><div class="settings-body">${player}<h3>업무 근거</h3>${[...new Set([f.summary, ...notes].filter(Boolean))].map(note => `<p>${esc(note)}</p>`).join('') || '<p>저장된 자료 요약이 없습니다.</p>'}<h3>연결된 업무</h3><p>${esc(p.name)}</p>${linked.map(task => `<p><strong>${esc(task.title)}</strong>${task.summary ? `<br>${esc(task.summary)}` : ''}</p>`).join('')}</div><footer>${original ? `<a class="primary" href="${esc(original)}" target="_blank" rel="noopener noreferrer">원본 열기 ${icon('arrow', 13)}</a>` : '<small>열 수 있는 원본 링크가 없습니다.</small>'}</footer></section></div>`;
    }
  return `<div class="modal-wrap"><div class="overlay-backdrop" data-action="close"></div><section class="file-dialog" role="dialog" aria-modal="true" aria-label="${esc(title)} 미리보기"><header><div><strong>${esc(title)}</strong><small>${s ? `${workerLabel(s)} · ${fullDate(s.performedAt)}` : f ? `${esc(f.source)} · ${esc(f.topic)}` : esc(p.name)}</small></div><button class="icon-button" data-action="close" aria-label="미리보기 닫기">${icon('x', 18)}</button></header>${f && (f.folderId || f.folderPath?.length) ? folderBrowser(f) : f?.url ? '' : `<img src="${asset(f ? fileThumb(f, p) : thumb(p))}" alt="${esc(title)} 관련 예시 이미지">`}<footer><p>${esc(s?.summary || f?.summary || t?.summary)}</p>${f && (externalUrl(f.folderUrl) || externalUrl(f.url)) ? `<a class="primary" href="${esc(externalUrl(f.folderUrl) || externalUrl(f.url))}" target="_blank" rel="noopener noreferrer">Google Drive에서 폴더 열기 ${icon('arrow', 13)}</a>` : '<small>관련 내용을 보여 주는 예시 이미지입니다. 원본 서비스는 연결되지 않았습니다.</small>'}</footer></section></div>`;
}
function clockTime(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return '시각 미상';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}
function weekLabel(range) {
  const [y, m, d] = range.start.split('-').map(Number);
  return `${y}년 ${m}월 ${d}일 – ${Number(range.end.slice(5, 7)) !== m ? `${Number(range.end.slice(5, 7))}월 ` : ''}${Number(range.end.slice(8))}일`;
}
function taskReviews(taskId) {
  return [
    ...completionReviews().filter(r => r.taskId === taskId && !state.reviewed.has(r.id)),
    ...(AX_DATA.classificationReviews || []).filter(r => r.subjectType === 'task' && r.subjectId === taskId),
  ];
}
function taskReviewMarker(id) {
  const counts = new Map();
  for (const r of taskReviews(id)) {
    const scope = reviewScope(r);
    counts.set(scope, (counts.get(scope) || 0) + 1);
  }
  return [...counts].map(([scope, n]) => reviewBadge(scope, n)).join(' ');

}
function projectReviewMarker(id) {
  const count = (AX_DATA.classificationReviews || []).filter(r => r.subjectType === 'project' && r.subjectId === id).length;
  return count ? reviewBadge('project', count) : '';
}
function worklogReviewNote(taskId, worklogId) {
  const ids = AX_DATA.worklogReviewIds?.[worklogId];
  if (!ids?.length) return '';
  const reviews = taskReviews(taskId).filter(r => ids.includes(r.id));
  return reviews.length ? `<details class="worklog-review-note"><summary>태스크 검토에 쓰인 작업 내역</summary>${reviews.map(r => '<p>' + esc(r.proposal || r.desc || r.title) + '</p>').join('')}</details>` : '';
}
function artifactButton(p, t, s) {
  if (!s.sourceId) return '';
  return `<button class="artifact-link" data-action="file" data-id="${esc(p.id)}" data-file="${esc(s.sourceId)}">${icon('file', 14)}${esc(s.artifact)}${icon('external', 13)}</button>`;
}
function executionEpisodes(p, tasks) {
  const entries = tasks
    .flatMap((task) => task.subtasks.map((subtask) => ({ task, subtask })))
    .filter((r) => state.owner === '전체' || M.worklogOwners(r.subtask).includes(state.owner))
    .sort((a, b) => Date.parse(b.subtask.performedAt) - Date.parse(a.subtask.performedAt));
  const dates = [...new Set(entries.map((r) => M.day(r.subtask.performedAt)))];
  return `<div class="execution-episodes"><p class="episode-description">태스크별 작업 내역을 최신순으로 모았습니다.</p>${
    dates
      .map(
        (day) =>
          `<section class="execution-day"><h4>${day ? fullDate(day) : '실행 시각 미상'}</h4>${entries
            .filter((r) => M.day(r.subtask.performedAt) === day)
            .map(
              ({ task, subtask: s }) =>
                `<article class="execution-entry"><div class="execution-time"><time datetime="${esc(s.performedAt)}">${!s.performedAt ? '시각 미상' : clockTime(s.performedAt).split(' ').at(-1) || ''}</time><span>${workerLabel(s)}</span></div><div class="execution-body"><span class="execution-parent">${esc(task.title)} · ${esc(task.id)}</span><h4>${esc(s.title)}</h4><p>${esc(s.summary)}</p>${worklogReviewNote(task.id,s.id)}${artifactButton(p, task, s)}<button class="execution-task-link" data-action="episode-task" data-task="${esc(task.id)}">태스크에서 보기 ${icon('arrow', 13)}</button></div></article>`,
            )
            .join('')}</section>`,
      )
      .join('') || empty('해당하는 작업 내역이 없습니다.', '선택한 담당자의 기록을 확인해 보세요.')
  }</div>`;
}
function workStatus(taskId) {
  const value = state.taskStates.get(taskId);
  return value
    ? `<span class="task-status ${value === '완료' ? 'status-complete' : 'status-ongoing'}">${esc(value)}</span>`
    : '';
}
function taskReviewForm(t, p) {
  const related = (AX_DATA.classificationReviews || []).filter(r => r.subjectType === 'task' && r.subjectId === t.id);
  const reviews = completionReviews().filter((r) => r.taskId === t.id);
  return related.map(classificationForm).join('') + (reviews.length
    ? `<section class="task-review-form" aria-label="태스크 완료 확인">${reviews
        .map((r) => {
          const answer = state.reviewAnswers.get(r.id);
          return `<div class="review-record" data-review-id="${esc(r.id)}">${reviewHeading('task', questionLabels.completion, p.name, r.title)}<div class="review-answer-buttons"><button data-action="review-answer" data-id="${esc(r.id)}" data-value="완료" aria-pressed="${answer === '완료'}">완료</button><button data-action="review-answer" data-id="${esc(r.id)}" data-value="진행 중" aria-pressed="${answer === '진행 중'}">진행 중</button></div>${answer ? `<p class="review-result" role="status">${answer === '완료' ? '완료한 태스크로 표시했습니다.' : '진행 중인 태스크로 표시했습니다.'} 답변을 바꾸려면 다시 선택하세요.</p>` : ''}${reviewDetails({ proposal: r.desc }, r.source ? '<small>판단 근거 · ' + esc(r.source) + '</small>' : '')}</div>`;
        })
        .join('')}</section>`
    : '');
}
function openTaskReview(id) {
  const r = completionReviews().find((r) => r.id === id);
  if (!r) return;
  reveal(r.project, r.taskId);
  const panel = document.querySelector(`[data-review-id="${id}"]`);
  panel?.scrollIntoView({ block: 'center', behavior: 'instant' });
  panel?.querySelector('button')?.focus();
}
function answerReview(id, value) {
  const r = completionReviews().find((r) => r.id === id);
  if (!r || !['완료', '진행 중'].includes(value)) return;
  void saveLocalReview(id, value);
}
function linearTheme() {
  return true;
}
function drawerTasks(p) {
  return [
    ...p.tasks
      .filter((t) => !!t.wbsCode)
      .sort(
        (a, b) =>
          (a.wbsCode || '').localeCompare(b.wbsCode || '', undefined, { numeric: true }) ||
          a.id.localeCompare(b.id),
      ),
    ...p.tasks
      .filter((t) => !t.wbsCode)
      .sort(
        (a, b) =>
          (taskSchedule(a)?.start || a.createdAt || '').localeCompare(
            taskSchedule(b)?.start || b.createdAt || '',
          ) || a.id.localeCompare(b.id),
      ),
  ];
}
function drawerTime(value) {
  return value && !/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
    ? clockTime(value).split(' ').at(-1)
    : '';
}
function drawerTitle(t) {
  const title = cleanWbs(t.title);
  return editable()
    ? `<h2 id="task-drawer-title" tabindex="-1"><textarea class="title-input" rows="1" maxlength="120" data-inline-text="title" data-task="${esc(t.id)}" aria-label="태스크 이름" spellcheck="false">${esc(title)}</textarea></h2>`
    : `<h2 id="task-drawer-title" tabindex="-1">${esc(title)}</h2>`;
}
// Task properties: every value a person writes is edited in place (Notion/Linear property rows).
function drawerProperties(t, p) {
  const property = (label, value, cls = '') => `<div${cls ? ` class="${cls}"` : ''}><dt>${label}</dt><dd>${value}</dd></div>`,
    task = effectiveTask(t),
    done = task.status === 'completed',
    owners = taskDetailOwners(t),
    ownerText = `<span class="field-text${owners.length ? '' : ' is-empty'}">${esc(owners.join(', ') || (editable() ? '–' : '작성자 확인 필요'))}</span>`,
    output = [...new Set([t.summary, t.detail].map((v) => v?.replace(/^산출물:\s*/, '').trim()).filter(Boolean))].join('\n');
  const status = selectControl(
      `data-inline-status="1" data-task="${esc(t.id)}"`,
      '상태',
      planStatus(t),
      [
        ['진행 중', '진행 중'],
        ['완료', '완료'],
      ],
      done ? '완료' : '진행 중',
    ),
    stage = selectControl(
      `data-inline-field="stage" data-task="${esc(t.id)}"`,
      '단계',
      `<span class="field-text${t.stage ? '' : ' is-empty'}">${esc(t.stage || '–')}</span>`,
      [['', '–'], ...stages.map((s) => [s, s])],
      t.stage || '',
    ),
    category = selectControl(
      `data-inline-field="category" data-task="${esc(t.id)}"`,
      '업무 유형',
      `<span class="field-text${M.taskCategory(t) === '미분류' ? ' is-empty' : ''}">${esc(M.taskCategory(t))}</span>`,
      [...(M.taskCategory(t) === '미분류' ? [['', '미분류', true]] : []), ...M.categories.map(c => [c, c])],
      M.taskCategory(t) === '미분류' ? '' : M.taskCategory(t),
    ),
    owner = selectControl(
      `data-inline-field="owner" data-task="${esc(t.id)}"`,
      '담당',
      ownerText,
      [['', '–'], ...correctionData.persons.map((x) => [x.id, x.name])],
      correctionData.tasks.find((r) => r.id === t.id)?.owner || t.owner || '',
    ),
    description = editable()
      ? `<textarea class="text-input" rows="1" maxlength="200" data-inline-text="description" data-task="${esc(t.id)}" aria-label="설명" placeholder="–">${esc(t.description || '')}</textarea>`
      : esc(t.description || '');
  return `<dl class="task-properties${editable() ? ' is-editable' : ''}">${property('상태', status)}${editable() ? property('단계', stage) : ''}${property('업무 유형', editable() ? category : esc(M.taskCategory(t)))}${t.wbsCode ? property('WBS 번호', esc(t.wbsCode)) : ''}${t.wbsGroups?.length ? property('계획 문서 묶음', esc(t.wbsGroups.map(cleanWbs).join(' / '))) : ''}${property('담당', owner)}${drawerDates(t).map(([label, value]) => property(label, value)).join('')}${etaBasisLabel(t, p) && !done ? property('종료 예정일 근거', esc(etaBasisLabel(t, p))) : ''}${t.completionBasis ? property('완료 근거', esc(t.completionBasis)) : ''}${editable() || t.description ? property('설명', description) : ''}${property('산출물', esc(output || '등록된 산출물이 없습니다.'))}</dl>`;
}
function drawerEntry(p, t, s) {
  const e = correctionEditor,
    editing = e?.entity === 'worklog' && e.op === 'update' && e.id === s.id;
  const tools = editable()
    ? `<span class="entry-tools">${iconAction('pencil', '작업 수정', 'worklog', 'update', s.id, `data-project="${esc(p.id)}" data-task="${esc(t.id)}" data-mode="edit"`)}${iconAction('move', '다른 태스크로 옮기기', 'worklog', 'update', s.id, `data-project="${esc(p.id)}" data-task="${esc(t.id)}" data-mode="move"`)}${iconAction('trash', '작업 삭제', 'worklog', 'remove', s.id)}</span>`
    : '';
  return `<article class="drawer-entry${editing ? ' is-editing' : ''}"><div class="drawer-entry-meta"><time datetime="${esc(s.performedAt)}">${drawerTime(s.performedAt) || '시각 미상'}</time><span>${s.owner ? avatar(s.owner) : ''} ${workerLabel(s)}</span>${editing ? '' : tools}</div>${
    editing
      ? worklogForm(e, t, s)
      : `<strong>${esc(s.title)}</strong><p>${esc(s.summary)}</p>${worklogChecks(s)}`
  }${worklogReviewNote(t.id, s.id)}${artifactButton(p, t, s)}</article>`;
}
function drawerPlanEvidence(p, t) {
  const effective = effectiveTask(t);
  const displayed = M.taskState(effective, AX_DATA.demoAsOf);
  if (!t.plannedReason && effective.status !== 'planned' && displayed !== 'planned' && !(displayed === 'needs_check' && !t.subtasks.length)) return '';
  const fallback = effective.status === 'in_progress' && displayed === 'planned'
    ? '착수를 확인할 작업 기록이 없어 예정으로 표시합니다.'
    : '예정 판정 사유가 기록되지 않았습니다.';
  const references = new Set(t.planReferenceIds || []);
  const sources = p.files.filter(f => references.has(f.id));
  const sourceLabel = f => f.url
    ? `<a href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">${esc(f.name)}</a>`
    : esc(f.name);
  const basis = sources.find(f => f.id === t.plannedReasonSourceId);
  const others = sources.filter(f => f !== basis);
  return `<article class="drawer-entry drawer-plan-evidence"><div class="drawer-entry-meta"><strong>예정</strong>${t.planEvidenceDateKind === 'judgment' ? '<span>판별일</span>' : t.planEvidenceDateKind === 'decision' ? '<span>계획 결정일</span>' : ''}${drawerTime(t.planEvidenceAt) ? '<time>' + drawerTime(t.planEvidenceAt) + '</time>' : ''}</div><p>${esc(t.plannedReason || fallback)}</p>${basis ? '<p>근거 자료 · ' + sourceLabel(basis) + '</p>' : ''}${others.length ? '<h5>연결된 참고 자료</h5><ul>' + others.map(f => '<li>' + sourceLabel(f) + '</li>').join('') + '</ul>' : ''}</article>`;
}
function drawerTimeline(p, t) {
  const entries = t.subtasks;
  const rows = entries.map(s => ({ at: s.performedAt, html: drawerEntry(p, t, s) }));
  const plan = drawerPlanEvidence(p, t);
  if (plan) rows.push({ at: t.planEvidenceAt, html: plan });
  const days = new Map();
  const instant = at => {
    const value = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at) ? at + 'T00:00:00+09:00' : at);
    return Number.isFinite(value) ? value : -Infinity;
  };
  rows.sort((a, b) => instant(b.at) - instant(a.at));
  for (const row of rows) {
    const day = M.day(row.at);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(row.html);
  }
  return days;
}
function taskDrawer() {
  if (!state.drawerTask) return '';
  const p = anyProject().find((p) => p.tasks.some((t) => t.id === state.drawerTask));
  const t = p?.tasks.find((t) => t.id === state.drawerTask);
  if (!p || !t) return '';
  const entries = t.subtasks;
  const days = drawerTimeline(p, t);
  const files = [...new Set([...entries.map((s) => s.sourceId), ...(t.planReferenceIds || [])].filter(Boolean))]
    .map((id) => p.files.find((f) => f.id === id))
    .filter((f) => Boolean(f));
  const adding = correctionEditor?.entity === 'worklog' && correctionEditor.op === 'create';
  return `<div class="task-drawer-backdrop" data-action="drawer-close"></div><section class="task-drawer" id="task-drawer" data-task="${esc(t.id)}" role="dialog" aria-modal="false" aria-labelledby="task-drawer-title"><header><div class="task-drawer-toolbar"><small>${[p.name, t.stage].filter(Boolean).map(esc).join(' / ')}</small>${editable() ? `<span class="drawer-save" role="status">${esc(saveStatus)}</span>` : ''}${iconAction('trash', '태스크 삭제', 'task', 'remove', t.id)}<button class="icon-button" data-action="drawer-close" aria-label="태스크 닫기">${icon('x', 18)}</button></div>${drawerTitle(t)}${!editable() && t.description ? `<p class="task-description">${esc(t.description)}</p>` : ''}</header><div class="task-drawer-body">${drawerChecks(t, p)}${drawerProperties(t, p)}${taskChecks(t).length ? '' : taskReviewForm(t, p)}<section class="drawer-history" id="drawer-history"><h3>작업 내역 <small>실제 작업 ${entries.length}건</small></h3>${
    [...days]
      .map(
        ([day, items]) =>
          `<section class="drawer-day"><h4>${day ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short' }).format(new Date(day + 'T00:00:00+09:00')) : '날짜 미상'}</h4>${items.join('')}</section>`,
      )
      .join('') || (editable() ? '' : '<p class="drawer-empty">아직 작업 내역이 없습니다.</p>')
  }${adding ? `<div class="drawer-entry is-editing is-new">${worklogForm(correctionEditor, t, null)}</div>` : editButton('작업 추가', 'worklog', 'create', '', p.id, t.id)}</section><section class="drawer-files"><h3>관련 자료 <small>${files.length}개</small></h3>${files.map((f) => `<button class="artifact-link" data-action="file" data-id="${esc(p.id)}" data-file="${esc(f.id)}" >${icon('file', 16)}${esc(f.name)}${icon('external', 13)}</button>`).join('') || '<p class="drawer-empty">연결된 자료가 없습니다.</p>'}</section></div></section>`;
}
let adminTaskReturn = '';
let drawerReturnTask = '';
let drawerReturnSummary = false;
let drawerClosing = false;
function closeTaskDrawer() {
  if (drawerClosing) return;
  const finish = () => {
    drawerClosing = false;
    state.drawerTask = '';
    correctionEditor = null;
    render();
    if (state.admin && adminTaskReturn) {
      document.querySelector(adminTaskReturn)?.focus();
      adminTaskReturn = '';
      return;
    }
    document
      .querySelector(
        `${drawerReturnSummary ? '.summary-task-row' : '.gantt-task-toggle'}[data-task="${CSS.escape(drawerReturnTask)}"]`,
      )
      ?.focus();
  };
  const drawer = document.querySelector('.task-drawer');
  if (drawer && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    drawerClosing = true;
    drawer
      .animate([{ transform: 'translateX(0)' }, { transform: 'translateX(100%)' }], {
        duration: 180,
        easing: 'ease-in',
        fill: 'forwards',
      })
      .finished.then(finish, finish);
  } else finish();
}
let returnFocus = null;
function render(focusKey = '', fallbackFocus = '') {
  const oldDrawer = document.querySelector('.task-drawer');
  const drawerTop = oldDrawer?.querySelector('.task-drawer-body')?.scrollTop ?? 0;
  const oldSources = document.querySelector('.source-scroll'),
    oldSourceProject = oldSources?.dataset.project,
    oldSourceTop = oldSources?.scrollTop ?? 0;
  const input = document.activeElement,
    position = input?.id === 'homeSearch' ? input.selectionStart : null;
  document.body.dataset.theme = 'linear';
  document.body.dataset.layout = state.theme;
  document.body.dataset.palette = state.theme !== 'linear' ? 'notion' : '';
  document.getElementById('app').innerHTML =
    state.admin && isAdmin() ? `<main id="main">${adminView()}</main>${taskDrawer()}${modal()}` :
    (window.parent === window ? '<nav class="standalone-home"><a href="/ax-manager">← AX팀 프로젝트 관리장</a></nav>' : '') +
    `<main id="main"><div class="page-heading"><div><div class="eyebrow">AX팀 업무 기록</div><h1>${state.theme === 'layout-2' ? '프로젝트 현황' : '팀의 일, 한눈에.'}</h1>${newLayout() ? '' : '<p>누가 어떤 일을 했는지, 프로젝트에서 작업 내역까지.</p>'}</div><div class="heading-right">${workActions()}${activityPeople()}<span class="page-date">${icon('calendar', 14)} ${fullDate(AX_DATA.demoAsOf)} 기준</span></div></div>${newLayout() ? layoutHome() : weekly() + '<section class="projects-section">' + projectArea() + '</section>'}<footer class="page-footer"><span>AX 프로젝트 관리장</span><small>${esc(AX_DATA.demoNotice)}</small></footer></main>` +
    themePicker() +
    reviewDrawer() +
    taskDrawer() +
    modal();
  document.querySelector('.folder-files [aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  const sameDrawer = oldDrawer && oldDrawer.dataset.task === state.drawerTask;
  if (sameDrawer) {
    const body = document.querySelector('.task-drawer-body');
    if (body) body.scrollTop = drawerTop;
  }
  const newSources = document.querySelector('.source-scroll');
  if (newSources && newSources.dataset.project === oldSourceProject)
    newSources.scrollTop = oldSourceTop;
  const overlay = Boolean(state.reviews || state.modal);
  document.querySelector('.task-drawer')?.toggleAttribute('inert', Boolean(state.modal));
  const focusBlocked = overlay || state.themeOpen;
  document.querySelector('.skip-link')?.toggleAttribute('inert', focusBlocked);
  document.querySelector('.global-header')?.toggleAttribute('inert', focusBlocked);
  document.querySelector('main')?.toggleAttribute('inert', focusBlocked);
  document.querySelector('.theme-launcher')?.toggleAttribute('inert', state.themeOpen);
  document.querySelector('.theme-picker-anchor')?.toggleAttribute('inert', overlay);
  document.body.classList.toggle('overlay-open', overlay);
  if (focusKey === 'homeSearch') {
    const e = document.getElementById('homeSearch');
    e.focus();
    if (position !== null) e.setSelectionRange(position, position);
  } else if (focusKey) {
    const target = document.querySelector(focusKey) ||
      (sameDrawer && fallbackFocus && (document.querySelector(fallbackFocus) || document.getElementById('task-drawer-title'))) ||
      (state.admin && document.querySelector('#admin-heading'));
    target?.focus?.({ preventScroll: Boolean(sameDrawer && target.closest('.task-drawer')) });
  } else if (input?.dataset?.adminMove) {
    document.querySelector(`[data-admin-move="${CSS.escape(input.dataset.adminMove)}"]`)?.focus();
  }
}
function reveal(id, task) {
  state.projectStatus = 'all';
  if (closedProjects.some((p) => p.id === id)) state.closedOpen = true;
  if (waitingProjects.some((p) => p.id === id)) state.waitingOpen = true;
  state.project = id;
  state.tab = 'topic';
  state.reviews = false;
  state.modal = null;
  state.topic = '전체';
  state.owner = '전체';
  state.query = '';
  if (task) {
    if (linearTheme()) {
      drawerReturnTask = task;
      state.drawerTask = task;
    } else state.expanded.add(task);
  }
  history.pushState(null, '', `#project/${id}`);
  render(state.drawerTask ? '#task-drawer-title' : '');
  document.getElementById(`project-${id}`)?.scrollIntoView({ block: 'start', behavior: 'instant' });
}
function close() {
  if (state.drawerTask && !state.modal && !state.reviews) {
    closeTaskDrawer();
    return;
  }
  state.modal = null;
  state.reviews = false;
  state.themeOpen = false;
  render();
  if (returnFocus) {
    const selector =
      returnFocus.tagName +
      Array.from(returnFocus.classList)
        .map((c) => `.${CSS.escape(c)}`)
        .join('') +
      Object.entries(returnFocus.dataset)
        .map(([key, value]) => `[data-${key}="${CSS.escape(value)}"]`)
        .join('');
    document.querySelector(selector)?.focus();
  }
}
function action(el) {
  const a = el.dataset.action,
    id = el.dataset.id || '',
    v = el.dataset.value || '';
  if (a === 'settings') {
    parent.postMessage({ type: 'ax-manager:accounts' }, location.origin);
    return;
  }
  if (a === 'connect-account') {
    // Leave the review drawer before the shell switches to the account screen (A13).
    parent.postMessage({ type: 'ax-manager:accounts' }, location.origin);
    // close() also returns focus to the control that opened the drawer.
    close();
    return;
  }
  if (a === 'layout-owner') {
    state.layoutOwner = el.dataset.value || '전체';
    render('[data-action="layout-owner"][data-value="' + state.layoutOwner + '"]');
    return;
  }
  if (a === 'project-wait') {
    const p = anyProject().find(project => project.id === id);
    if (editable() && isAdmin() && !saving && p && !['closed', 'waiting'].includes(p.state) && window.confirm(waitProjectMessage(p)))
      void sendCorrection('project', 'update', id, { state: 'waiting' });
    return;
  }
  if (a === 'waiting-projects') {
    state.waitingOpen = !state.waitingOpen;
    render('[data-action="waiting-projects"]');
    return;
  }
  if (a === 'project-lifecycle') {
    const p = anyProject().find(project => project.id === id);
    if (editable() && isAdmin() && !saving && p && v === (['closed', 'waiting'].includes(p.state) ? 'active' : 'closed') &&
        (v !== 'closed' || window.confirm(closeProjectMessage(p))))
      void sendCorrection('project', 'update', id, { state: v });
    return;
  }
  if (a === 'closed-projects') {
    state.closedOpen = !state.closedOpen;
    render('[data-action="closed-projects"]');
    return;
  }
  if (a === 'layout-history' || a === 'layout-schedule') {
    if (a === 'layout-history') state.historyOpen = !state.historyOpen;
    else state.scheduleOpen = !state.scheduleOpen;
    render('[data-action="' + a + '"]');
    return;
  }
  if (a === 'layout-project') {
    state.scheduleOpen = true;
    state.project = id;
    state.openProjects.add(id);
    state.query = '';
    state.owner = '전체';
    state.projectStatus = 'all';
    render();
    const target = document.querySelector('#layout-schedule .unified-toggle[data-id="' + id + '"]');
    target?.scrollIntoView({ block: 'center' });
    target?.querySelector('.wbs-title-toggle')?.focus({ preventScroll: true });
    return;
  }
  if (a === 'task' || a === 'summary-task' || a === 'drawer-step') correctionEditor = null;
  if (a === 'home') {
    state.projectStatus = 'all';
    state.project = '';
    state.topic = '전체';
    state.owner = '전체';
    state.query = '';
    state.modal = null;
    state.reviews = false;
    history.pushState(null, '', '#home');
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }
  if ((a === 'admin-project' || a === 'admin-board') && state.admin && isAdmin() && !saving) {
    const projectId = a === 'admin-project' ? id : '';
    if (projectId && !anyProject().some(p => p.id === projectId)) return;
    if (shellOwnsNavigation()) {
      parent.postMessage({ type: 'ax-manager:admin-project', projectId }, location.origin);
    } else if (projectId) {
      history.pushState({ adminProject: id }, '', '#admin-project/' + encodeURIComponent(id));
      renderAdminRoute(id);
    } else if (history.state?.adminProject) {
      history.back();
    } else {
      history.replaceState(null, '', location.pathname + location.search);
      renderAdminRoute('');
    }
    return;
  }
  if (a === 'admin' || a === 'admin-close') {
    if (saving || (a === 'admin' && !isAdmin())) return;
    if (window.parent !== window) {
      parent.postMessage({ type: a === 'admin' ? 'ax-manager:admin' : 'ax-manager:work' }, location.origin);
      return;
    }
    state.admin = a === 'admin';
    const url = new URL(location.href);
    if (state.admin) url.searchParams.set('view', 'admin');
    else url.searchParams.delete('view');
    history.replaceState(null, '', url);
    if (!moveNeedsRefresh) moveMessage = '';
    state.drawerTask = '';
    correctionEditor = null;
    render(state.admin ? '#admin-heading' : '[data-action="admin"]');
    window.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }
  if (a === 'hidden-release') {
    const item = (AX_DATA.hiddenSources || []).find((h) => h.id === id);
    if (isAdmin() && !saving && item && window.confirm(releaseMessage(item)))
      void sendUndo({ entity: 'hidden', op: 'release', id, version: item.version }, '숨긴 자료를 다시 보이게 했습니다.');
    return;
  }
  if (a === 'auto-undo') {
    const item = (AX_DATA.autoActions || []).find((x) => x.id === id);
    if (editable() && viewerConnected && !saving && item?.undoable &&
        window.confirm(`'${item.title}'을 되돌릴까요?

자동 처리 전 상태로 돌아가고, 같은 제안은 다시 적용하지 않습니다.`))
      void sendUndo({ entity: 'auto-action', op: 'undo', id }, '자동 처리를 되돌렸습니다.');
    return;
  }
  if (a === 'admin-refresh' && isAdmin() && state.admin && !saving) {
    void refreshAdminBoard();
    return;
  }
  if (a === 'project-pin') {
    togglePin(id);
    render();
    return;
  }
  if (a === 'correction-cancel') {
    const focus = correctionEditor?.returnFocus;
    correctionEditor = null;
    render(focus);
    return;
  }
  if (a === 'correction-save') {
    const form = document.querySelector('#correction-form');
    if (!form || !correctionEditor) return;
    const fields = {};
    if (form.querySelector('.worklog-workers')) {
      const checked = new FormData(form).getAll('owners');
      const original = [...form.querySelectorAll('[name="owners"]')].filter(input => input.defaultChecked).map(input => input.value);
      if (correctionEditor.op === 'create' || checked.length !== original.length || checked.some(id => !original.includes(id))) {
        const row = correctionData.worklogs.find(log => log.id === correctionEditor.id);
        const prior = displayedWorkers(row || {});
        fields.owners = [...new Set([...prior.filter(id => checked.includes(id)), ...checked])];
      }
      if (correctionEditor.op === 'create' && !checked.length) {
        form.querySelector('[name="owners"]')?.focus();
        return;
      }
    }
    for (const input of Array.from(form.querySelectorAll('input,select'))) {
      if (input.name === 'owners') continue;
      if (
        correctionEditor.entity === 'worklog' &&
        correctionEditor.op === 'update' &&
        input instanceof HTMLInputElement &&
        input.name === 'performed_at' &&
        input.value === input.defaultValue
      )
        continue;
      if (input.name === 'title' && !input.value.trim()) {
        input.focus();
        return;
      }
      if (input.name === 'owner' && !input.value) {
        if (correctionEditor.op === 'create') {
          input.focus();
          return;
        }
        continue;
      }
      fields[input.name] = input.value || null;
    }
    const e = correctionEditor;
    void sendCorrection(e.entity, e.op, e.id, fields);
    return;
  }
  if (a === 'correction') {
    if (!editable()) return;
    const entity = el.dataset.entity,
      op = el.dataset.op,
      id = el.dataset.id;
    if (op === 'remove') {
      if (window.confirm(entity === 'task' ? '이 태스크를 삭제할까요?' : entity === 'worklog' ? '이 작업 내역을 삭제할까요?' : '삭제하시겠습니까?'))
        void sendCorrection(entity, op, id, {});
      return;
    }
    if (op === 'reopen') {
      void sendCorrection(entity, op, id, {});
      return;
    }
    const drawerAction = el.closest('.task-drawer') && entity === 'worklog' && op === 'update';
    correctionEditor = {
      returnFocus: drawerAction ? `.task-drawer [data-action="correction"][data-id="${CSS.escape(id)}"][aria-label="${CSS.escape(el.getAttribute('aria-label') || '')}"]` : '',
      entity,
      op,
      id,
      project: el.dataset.project || '',
      task: el.dataset.task || '',
      mode: el.dataset.mode || '',
    };
    if (entity === 'task' && op === 'create') state.drawerTask = '';
    render((drawerAction ? '.task-drawer ' : '') + '#correction-form :is(input:not([type=hidden]),select)');
    return;
  }
  if (a === 'summary-toggle') {
    state.summaryOpen = !state.summaryOpen;
    render('[data-action="summary-toggle"][data-source="' + (el.dataset.source || 'card') + '"]');
    return;
  }
  if (a === 'projects-all') {
    const list = filtered(),
      close = list.every(projectOpen);
    state.project = '';
    state.openProjects.clear();
    if (!close) list.forEach((p) => state.openProjects.add(p.id));
    render();
    return;
  }
  if (a === 'project-files') {
    state.modal = { project: id };
    if (state.admin) returnFocus = el;
    render(state.admin ? '.file-dialog .icon-button' : '');
    return;
  }
  if (a === 'project') {
    if (state.openProjects.has(id)) {
      state.openProjects.delete(id);
      state.project = '';
    } else state.project = state.project === id ? '' : id;
    state.tab = 'topic';
    history.pushState(null, '', state.project ? `#project/${id}` : '#home');
    render(`.wbs-title-toggle[data-id="${id}"]`);
    return;
  }
  if (a === 'record' || a === 'reveal') {
    reveal(id, el.dataset.task);
    return;
  }
  if (a === 'drawer-close') {
    closeTaskDrawer();
    return;
  }
  if (a === 'drawer-step') {
    const p = anyProject().find((p) => p.tasks.some((t) => t.id === state.drawerTask));
    if (p) {
      const tasks = drawerTasks(p),
        index = tasks.findIndex((t) => t.id === state.drawerTask);
      state.drawerTask = tasks[index + Number(el.dataset.step)]?.id || state.drawerTask;
      render('#task-drawer-title');
    }
    return;
  }
  if (a === 'admin-task') {
    adminTaskReturn = `[data-action="admin-task"][data-task="${CSS.escape(el.dataset.task)}"][data-origin="${CSS.escape(el.dataset.origin)}"]`;
    state.drawerTask = el.dataset.task;
    render('#task-drawer-title');
    return;
  }
  if (a === 'summary-task') {
    drawerReturnSummary = true;
    drawerReturnTask = el.dataset.task;
    state.drawerTask = el.dataset.task;
    render('#task-drawer-title');
    return;
  }
  if (a === 'summary-status' || a === 'project-status') {
    if (a === 'summary-status') {
      state.summaryStatus = v;
    } else {
      state.projectStatus = v;
      if (v === 'closed') state.closedOpen = true;
      if (v === 'waiting') state.waitingOpen = true;
    }
    render('[data-action="' + a + '"][data-value="' + v + '"]');
    return;
  }
  if (a === 'task') {
    drawerReturnSummary = false;
    const t = el.dataset.task;
    if (linearTheme()) {
      drawerReturnTask = t;
      state.drawerTask = t;
      render('#task-drawer-title');
      return;
    }
    state.expanded.has(t) ? state.expanded.delete(t) : state.expanded.add(t);
    render(`[data-action="task"][data-task="${t}"]`);
    return;
  }
  if (a === 'summary-unit') {
    state.summaryUnit = v;
    state.week = 0;
    render(`[data-action="summary-unit"][data-value="${v}"]`);
    return;
  }
  if (a === 'heatmap-day') {
    state.summaryUnit = 'day';
    state.week = Math.round((Date.parse(v) - Date.parse(M.day(AX_DATA.demoAsOf))) / 86400000);
    state.weekOwner = state.owner;
    render('#weekSelect');
    document.querySelector('.weekly-section')?.scrollIntoView({ block: 'start' });
    return;
  }
  if (a === 'week-person') {
    state.weekOwner = v;
    render(`[data-action="week-person"][data-value="${v}"]`);
    return;
  }
  if (a === 'episode-task') {
    state.tab = 'topic';
    if (linearTheme()) {
      drawerReturnTask = el.dataset.task;
      state.drawerTask = el.dataset.task;
      render('#task-drawer-title');
      return;
    }
    state.expanded.add(el.dataset.task);
    render(`[data-action="task"][data-task="${el.dataset.task}"]`);
    return;
  }
  if (a === 'timeline-month') {
    state.timelineMonth += Number(el.dataset.step);
    render(`[data-action="timeline-month"][data-step="${el.dataset.step}"]`);
    return;
  }
  if (a === 'review-task') {
    openTaskReview(id);
    return;
  }
  if (a === 'review-answer') {
    answerReview(id, v);
    return;
  }
  if (a === 'topic') state.topic = v;
  if (a === 'owner') state.owner = state.owner === v ? '전체' : v;
  if (a === 'week') state.week = Math.min(0, state.week + Number(el.dataset.step));
  if (a === 'tab') state.tab = v;
  if (a === 'themes') {
    returnFocus = el;
    state.themeOpen = true;
    render('.theme-menu .theme-choice');
    return;
  }
  if (a === 'theme') {
    state.theme = v === 'layout-2' ? v : 'linear-notion';
    state.week = newLayout() ? -1 : 0;
    state.themeOpen = false;
    try {
      localStorage.setItem('ax-manager-view', v);
    } catch {}
  }
  if (a === 'reviews') {
    returnFocus = el;
    state.reviews = true;
    state.themeOpen = false;
    render('.review-drawer .icon-button');
    return;
  }
  if (a === 'reset-reviews') {
    // Re-rendering mid-send would detach the form that shows the answer's result.
    if (saving) return;
    void loadLocal()
      .then(() => {
        saveStatus = '최신 검토 목록을 불러왔습니다';
        render();
      })
      .catch(() => {
        saveStatus = '검토 목록을 불러오지 못했습니다. 목록 새로 불러오기를 다시 누르세요';
        render();
      });
    return;
  }
  if (a === 'folder-file') {
    const file = anyProject().find((p) => p.id === id)?.files.find((f) => f.id === el.dataset.file);
    if (!file) return;
    state.modal = { project: id, file: file.id };
    render(
      `[data-action="folder-file"][data-id="${CSS.escape(id)}"][data-file="${CSS.escape(file.id)}"]`,
    );
    return;
  }
  if (a === 'file' || a === 'artifact') {
    if (!(state.admin && state.modal)) returnFocus = el;
    state.modal = {
      project: id,
      file: el.dataset.file,
      task: el.dataset.task,
      subtask: el.dataset.subtask,
    };
    render('.file-dialog .icon-button');
    return;
  }
  if (a === 'close') {
    close();
    return;
  }
  if (a === 'clear') {
    state.query = '';
    state.topic = '전체';
    state.owner = '전체';
  }
  render(
    a === 'themes' || a === 'theme'
      ? '.theme-launcher'
      : ['topic', 'owner', 'clear', 'home'].includes(a || '')
        ? `[data-action="${a}"]${el.dataset.value ? `[data-value="${v}"]` : ''}`
        : a === 'week'
          ? `[data-action="week"][data-step="${el.dataset.step}"]`
          : a === 'tab'
            ? `[data-action="tab"][data-value="${v}"]`
            : a === 'sources'
              ? `[data-action="sources"][data-id="${id}"]`
              : '',
  );
}
// The date input is transparent over its text; a click or Enter/Space opens the calendar.
function openPicker(input) {
  try {
    input.showPicker();
  } catch {
    input.focus();
  }
}
// Title and description save on blur (change); Enter in the title saves, Escape restores.
function saveInlineText(e) {
  const field = e.dataset.inlineText,
    value = e.value.trim();
  if (value === e.defaultValue.trim()) return;
  if (field === 'title' && !value) {
    e.value = e.defaultValue;
    return;
  }
  void sendCorrection('task', 'update', e.dataset.task, { [field]: value || null });
}
function saveStatusField(e) {
  const fields =
    e.value === '완료'
      ? { status: '완료', completed_at: M.day(AX_DATA.demoAsOf) }
      : { status: '진행 중' };
  void sendCorrection('task', 'update', e.dataset.task, fields);
}
function renderAdminRoute(projectId) {
  const previous = adminDetailFocus;
  adminDetailFocus = projectId;
  state.project = projectId;
  state.projectStatus = 'all';
  state.owner = '전체';
  state.topic = '전체';
  state.tab = 'topic';
  state.modal = null;
  state.reviews = false;
  state.themeOpen = false;
  state.drawerTask = '';
  correctionEditor = null;
  returnFocus = null;
  adminTaskReturn = '';
  const focus = previous && !projectId
    ? `[data-action="admin-project"][data-id="${CSS.escape(previous)}"]`
    : '#admin-heading';
  render(adminRouteReady ? focus : '');
  if (projectId) window.scrollTo(0, 0);
}
function applyShellAdminRoute(projectId) {
  if (!state.admin || !isAdmin()) return;
  const validId = anyProject().some(p => p.id === projectId) ? projectId : '';
  const hash = validId ? '#admin-project/' + encodeURIComponent(validId) : '';
  if (location.hash === hash && adminDetailFocus === validId) return;
  history.replaceState(null, '', location.pathname + location.search + hash);
  renderAdminRoute(validId);
}
window.addEventListener('message', event => {
  if (!shellOwnsNavigation() || event.source !== parent || event.origin !== location.origin ||
      event.data?.type !== 'ax-manager:admin-route' || typeof event.data.projectId !== 'string') return;
  if (adminRouteReady) applyShellAdminRoute(event.data.projectId);
  else pendingAdminRoute = event.data.projectId;
});
function init() {
  bindAdminDrag();
  try {
    const t = localStorage.getItem('ax-manager-view');
    state.theme = t === 'layout-2' ? t : 'linear-notion';
    state.week = newLayout() ? -1 : 0;
    if (t && t !== state.theme) localStorage.setItem('ax-manager-view', state.theme);
  } catch {}
  const fromHash = () => {
    if (state.admin && isAdmin()) {
      const detail = anyProject().find(p => '#admin-project/' + encodeURIComponent(p.id) === location.hash);
      renderAdminRoute(detail?.id || '');
      return;
    }
    state.project = projects.some((p) => `#project/${esc(p.id)}` === location.hash)
      ? location.hash.split('/')[1]
      : '';
    render();
  };
  fromHash();
  adminRouteReady = true;
  if (pendingAdminRoute !== null) {
    applyShellAdminRoute(pendingAdminRoute);
    pendingAdminRoute = null;
  }
  window.addEventListener('popstate', fromHash);
  document.addEventListener('pointerdown', () =>
    document.body.removeAttribute('data-keyboard-navigation'),
  );
  document.addEventListener('focusin', (event) => {
    if (
      state.drawerTask &&
      !state.modal &&
      !state.reviews &&
      !event.target.closest('.task-drawer')
    ) {
      document.getElementById('task-drawer-title')?.focus();
    }
  });
  document.addEventListener('click', (event) => {
    const target = event.target;
    // Editing a date in the weekly report must not open the task drawer of its row.
    if (target.closest('.date-range, .date-ctl, .field-ctl, .report-edit :is(input,select), .admin-view input, .admin-view select')) {
      if (target.matches('.date-pick')) openPicker(target);
      return;
    }
    const button = target.closest('[data-action]');
    if (
      state.drawerTask &&
      !state.modal &&
      !target.closest('.task-drawer') &&
      button?.dataset.action !== 'task'
    ) {
      closeTaskDrawer();
      return;
    }
    if (button) {
      action(button);
      return;
    }
    if (state.themeOpen && !target.closest('.theme-picker-anchor')) {
      close();
    }
  });
  document.addEventListener('input', (event) => {
    const e = event.target;
    if (e.id === 'homeSearch') {
      state.query = e.value;
      render('homeSearch');
    }
  });
  document.addEventListener('change', (event) => {
    const e = event.target;
    if (e.dataset?.inlineWorklog && e.dataset.worklog) {
      if (e.value)
        void sendCorrection('worklog', 'update', e.dataset.worklog, { [e.dataset.inlineWorklog]: e.value });
      return;
    }
    if (e.dataset?.inlineText && e.dataset.task) {
      saveInlineText(e);
      return;
    }
    if (e.dataset?.inlineStatus && e.dataset.task) {
      saveStatusField(e);
      return;
    }
    if (e.dataset?.inlineField && e.dataset.task) {
      const field = e.dataset.inlineField;
      if ((field === 'owner' || field === 'category') && !e.value) return;
      void sendCorrection('task', 'update', e.dataset.task, { [field]: e.value || null });
      return;
    }
    if (e.dataset?.assignMissing && e.dataset.task) {
      if (viewerConnected && e.value) void sendCorrection('task', 'assign-missing', e.dataset.task, { owner: e.value });
      return;
    }
    if (e.dataset?.inlineOwner && e.dataset.task) {
      if (e.value) void sendCorrection('task', 'update', e.dataset.task, { owner: e.value });
      return;
    }
    if (e.dataset?.adminMove) {
      void moveProject(e.dataset.adminMove, e.value);
      return;
    }
    if (e.dataset?.inline && e.dataset.task) {
      void saveReportDate(e);
      return;
    }
    if (e.id === 'weekSelect') {
      state.week = Math.min(0, Number(e.value));
      render('#weekSelect');
      return;
    }
    if (e.id === 'ownerFilter') {
      state.owner = e.value;
      render('#ownerFilter');
    }
  });
  document.addEventListener('keydown', (event) => {
    const target = event.target;
    if (event.key === 'Tab' || event.key === '/')
      document.body.toggleAttribute('data-keyboard-navigation', true);
    if (target.dataset?.inlineText) {
      if (event.key === 'Escape') {
        event.preventDefault();
        target.value = target.defaultValue;
        target.blur();
        return;
      }
      if (event.key === 'Enter' && (target.dataset.inlineText === 'title' || !event.shiftKey)) {
        event.preventDefault();
        target.blur();
        return;
      }
    }
    if (target.matches?.('.date-pick') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      openPicker(target);
      return;
    }
    if (event.key === 'Escape' && target.closest?.('#correction-form')) {
      const focus = correctionEditor?.returnFocus;
      correctionEditor = null;
      render(focus);
      return;
    }
    if (event.key === 'Escape') {
      close();
      return;
    }
    if (
      event.key === '/' &&
      !state.themeOpen &&
      !state.reviews &&
      !state.modal &&
      !state.drawerTask &&
      !['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
    ) {
      event.preventDefault();
      document.getElementById('homeSearch')?.focus();
    }
    if (
      event.key === 'Tab' &&
      (state.modal || state.reviews || state.themeOpen || state.drawerTask)
    ) {
      const dialog = document.querySelector(
          state.modal ? '.file-dialog' : state.drawerTask ? '.task-drawer' : '[aria-modal="true"]',
        ),
        els = Array.from(
          dialog?.querySelectorAll('button:not([disabled]),a[href],input:not([type=hidden]),select,textarea,[tabindex="0"]') ||
            [],
        ),
        first = els[0],
        last = els.at(-1);
      if (
        event.shiftKey &&
        (document.activeElement === first || !els.includes(document.activeElement))
      ) {
        event.preventDefault();
        last?.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !els.includes(document.activeElement))
      ) {
        event.preventDefault();
        first?.focus();
      }
    }
    if (['ArrowLeft', 'ArrowRight'].includes(event.key) && target.matches('[role="tab"]')) {
      event.preventDefault();
      state.tab = state.tab === 'topic' ? 'episode' : 'topic';
      render(`[role="tab"][data-value="${state.tab}"]`);
    }
  });
}
let viewRevision = '';
let demoByPull = new Map();
let lastDemoCheck = 0;
async function refreshDemos() {
  if (Date.now() - lastDemoCheck < 30000) return false;
  lastDemoCheck = Date.now();
  try {
    const res = await fetch('/api/ax-manager/demos', {cache:'no-store'});
    if (!res.ok) return false;
    const rows = await res.json();
    const next = new Map(rows.map(row => [row.pr_url.toLowerCase(),row.id]));
    const changed = next.size !== demoByPull.size || [...next].some(([url,id]) => id !== demoByPull.get(url));
    demoByPull = next;
    return changed;
  } catch { return false; }
}
async function loadLocal(background = false) {
  const response = await fetch(workUrl, {
    cache: 'no-store',
    headers: background && viewRevision ? { 'If-None-Match': viewRevision } : {},
  });
  if (response.status === 304) return refreshDemos();
  if (background && [401, 403, 404].includes(response.status)) {
    window.location.reload();
    return false;
  }
  if (!response.ok) throw new Error('워크스페이스의 프로젝트를 불러오지 못했습니다.');
  const data = await response.json();
  if (
    background &&
    (saving ||
      draggedProject ||
      correctionEditor ||
      document.activeElement?.matches('input, textarea, select') ||
      document.activeElement?.closest('.classification-form, .worker-review-form') ||
      document.querySelector('.worker-review-form input:checked'))
  )
    return false;
  viewRevision = response.headers.get('etag') || '';
  void refreshDemos().then(changed => { if (changed && !background && !saving && !correctionEditor && !document.querySelector('video')) render(); });
  sessionInfo = { role: data.role, local: true };
  exampleWorkspace = data.isExample === true;
  connectedPersonIds = data.connectedPersonIds || [];
  viewerConnected = data.viewerConnected !== false;
  localVersions.clear();
  rosterNames = new Map(data.correctionData.persons.map((p) => [p.id, p.name]));
  const personKey = row => row.ownerId ?? (exampleWorkspace ? row.owner : '') ?? '';
  for (const project of data.projects) {
    project.owner = personKey(project);
    for (const task of project.tasks) {
      task.owner = personKey(task);
      for (const log of task.subtasks) log.owner = personKey(log);
    }
  }
  for (const filter of ['owner', 'weekOwner', 'layoutOwner'])
    if (!rosterNames.has(state[filter])) state[filter] = '전체';
  const split = M.splitClosed(data.projects);
  projects.splice(0, projects.length, ...split.open);
  closedProjects = split.closed;
  waitingProjects = split.waiting;
  AX_DATA.reviews = data.reviews;
  AX_DATA.classificationReviews = data.classificationReviews || [];
  AX_DATA.worklogReviewIds = data.worklogReviewIds || {};
  AX_DATA.autoActions = data.autoActions || [];
  AX_DATA.hiddenSources = data.hiddenSources || [];
  correctionReady = data.correctionReady === true;
  correctionData = data.correctionData || { persons: [], tasks: [], worklogs: [], reviews: [] };
  const ledgerLogIds = new Set(correctionData.worklogs.map(log => log.id));
  workerReviews = historyProjects().flatMap(project => project.tasks.flatMap(task =>
    task.subtasks.filter(log => missingWorker(log) && ledgerLogIds.delete(log.id))
      .map(log => ({ project, task, log }))));
  AX_DATA.folders = data.folders || {};
  if (data.demoAsOf) AX_DATA.demoAsOf = data.demoAsOf;
  if (data.demoNotice) AX_DATA.demoNotice = data.demoNotice;
  state.reviewed.clear();
  state.reviewAnswers.clear();
  state.taskStates.clear();
  for (const task of data.taskStates) {
    localVersions.set(task.id, task.version);
    if (task.status === 'completed') state.taskStates.set(task.id, '완료');
  }
  const ledgerTaskIds = new Set(correctionData.tasks.map(task => task.id));
  assigneeReviews = projects.flatMap(project => project.tasks
    .filter(task => needsTaskAssignee(task) && ledgerTaskIds.delete(task.id))
    .map(task => ({ project, task })));
  for (const r of data.decisions) {
    state.reviewed.add(r.review_id);
    state.reviewAnswers.set(r.review_id, r.decision);
  }
  return true;
}
// A choice button sends at once unless it needs a destination; OTHER_ANSWER opens the free-text path.
async function answerChoice(form, review, button) {
  const message = form.querySelector('[role="status"]'),
    picker = form.querySelector('.choice-picker'),
    other = form.querySelector('.other-answer');
  let choice = button.value;
  if (button.name === 'choice') {
    form.dataset.pending = '';
    form.dataset.forceTarget = '';
    if (choice === OTHER_ANSWER) {
      picker.hidden = true;
      other.hidden = false;
      message.textContent = '';
      other.querySelector('select, input')?.focus();
      return;
    }
    const target = choiceTarget(review, choice);
    if (target) {
      openChoicePicker(form, choice, target);
      return;
    }
  } else choice = form.dataset.pending || '';
  if (!choice) return;
  const body = { entity: 'review', id: review.id, version: review.version, choice };
  const target =
    button.name === 'choice-confirm'
      ? form.dataset.forceTarget || choiceTarget(review, choice)
      : choiceTarget(review, choice);
  if (target) {
    const name = target === 'project' ? 'project_id' : 'task_id',
      value = form.elements[name].value;
    if (!value) {
      message.textContent = target === 'project' ? '프로젝트를 선택하세요.' : '연결할 태스크를 선택하세요.';
      return;
    }
    body[name] = value;
  }
  const missing = await sendReviewAnswer(body, message, form);
  // The server still needs a destination project: ask for it instead of leaving the user stuck.
  if (missing && !body.project_id && !review.hasProposal) openChoicePicker(form, choice, 'project');
}
const ANSWER_SAVED = '답변을 저장했습니다.';
const ANSWER_CONFLICT = '다른 팀원이 먼저 답했습니다. 최신 내용으로 다시 불러왔습니다.';
const RELOAD_AGAIN = ' 목록을 다시 불러오지 못했습니다. 목록 새로 불러오기를 누르세요.';
// The answer is already decided on the server; a failed reload must not read as a failed answer.
async function reloadWith(done, conflict) {
  try {
    await loadLocal();
    saveStatus = done;
  } catch {
    saveStatus = (conflict ? '다른 팀원이 먼저 답했습니다.' : '답변을 저장했습니다.') + RELOAD_AGAIN;
  }
  render();
}
// While an answer is on its way, its buttons stay locked so a second click cannot send it twice (A08).
function lockAnswerForm(form, message, locked) {
  form.setAttribute('aria-busy', String(locked));
  for (const button of form.querySelectorAll('button')) {
    if (locked) {
      button.dataset.wasDisabled = button.disabled ? '1' : '';
      button.disabled = true;
    } else if ('wasDisabled' in button.dataset) {
      button.disabled = button.dataset.wasDisabled === '1';
      delete button.dataset.wasDisabled;
    }
  }
  if (locked) {
    message.textContent = '보내는 중';
    saveStatus = '';
  }
}
// A conflict reloads the latest view with one message on every answer path (A10).
const reloadAfterConflict = () => reloadWith(ANSWER_CONFLICT, true);
// Returns true when the server asked for a destination project (400).
async function sendReviewAnswer(body, message, form) {
  saving = true;
  lockAnswerForm(form, message, true);
  try {
    const res = await fetch(workUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 409) {
      await reloadAfterConflict();
      return;
    }
    if (!res.ok) {
      const error = (await res.json().catch(() => ({}))).error;
      if (res.status === 400 && /프로젝트를 선택/.test(error || '')) {
        lockAnswerForm(form, message, false);
        message.textContent = '';
        return true;
      }
      throw new Error(
        res.status === 403
          ? /[가-힣]/.test(error || '') ? error : '업무 계정을 연결한 팀원만 답할 수 있습니다.'
          : res.status === 400 && /[가-힣]/.test(error || '')
            ? error
            : '답변을 저장하지 못했습니다.',
      );
    }
    await reloadWith(ANSWER_SAVED, false);
  } catch (error) {
    lockAnswerForm(form, message, false);
    message.textContent = error.message;
  } finally {
    saving = false;
  }
}
function saveLocalReview(id, decision) {
  if (editable()) return sendCorrection('review', 'decide', id, { decision });
}
async function start() {
  const root = document.getElementById('app');
  try {
    await loadLocal();
    init();
    async function refresh() {
      try {
        if (!document.hidden && !saving && !correctionEditor && (await loadLocal(true))) render();
      } catch {
        // Keep the last confirmed view during a temporary network failure.
      } finally {
        window.setTimeout(refresh, 15000);
      }
    }
    window.setTimeout(refresh, 15000);
  } catch {
    root.replaceChildren();
    const error = document.createElement('p');
    error.textContent = '워크스페이스의 프로젝트를 불러오지 못했습니다.';
    const retry = document.createElement('button');
    retry.textContent = '다시 시도';
    retry.onclick = start;
    root.append(error, retry);
  } finally {
    root.removeAttribute('aria-busy');
  }
}
void start();
document.addEventListener('submit', async (event) => {
  if (event.target.matches('.worker-review-form')) {
    event.preventDefault();
    if (!editable() || !viewerConnected || saving) return;
    const form = event.target;
    const owners = new FormData(form).getAll('owners');
    if (!owners.length) {
      form.querySelector('[role="status"]').textContent = '작업자를 선택하세요.';
      return;
    }
    await sendCorrection('worklog', 'update', form.dataset.log, { owners });
    return;
  }
  if (event.target.matches('.classification-form')) {
    event.preventDefault();
    if (!editable() || saving) return;
    const form = event.target;
    const review = AX_DATA.classificationReviews.find((r) => r.id === form.dataset.review);
    if (['choice', 'choice-confirm'].includes(event.submitter?.name)) {
      await answerChoice(form, review, event.submitter);
      return;
    }
    const fields = { decision: event.submitter?.value };
    const message = form.querySelector('[role="status"]');
    if (fields.decision === '연결') {
      fields.task_id = form.elements.task.value;
      if (!fields.task_id) {
        message.textContent = '연결할 태스크를 선택하세요.';
        return;
      }
    } else if (fields.decision === '생성') {
      const name = form.elements.project.value.trim();
      fields.title = form.elements.title.value.trim();
      if (!name || !fields.title) {
        message.textContent = '프로젝트와 태스크 이름을 입력하세요.';
        return;
      }
      const project = projects.find((p) => p.name === name);
      if (project) fields.project_id = project.id;
      else fields.project_name = name;
    } else if (review.missingWork && fields.decision === '작업 기록') {
      for (const name of ['title','performed_at']) fields[name]=form.elements[name].value.trim();
      fields.owners = new FormData(form).getAll('owners');
      if (!fields.title) { message.textContent='실제로 한 일을 입력하세요.'; return; }
    } else if (fields.decision !== '제외' && !(review.missingWork && fields.decision==='예정 확인')) return;
    saving = true;
    lockAnswerForm(form, message, true);
    try {
      const res = await fetch(workUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entity: 'review',
          op: 'decide',
          id: review.id,
          version: review.version,
          fields,
        }),
      });
      if (res.status === 409) {
        await reloadAfterConflict();
        return;
      }
      if (!res.ok)
        throw new Error(
          res.status === 403
            ? '업무 계정을 연결한 팀원만 답할 수 있습니다.'
            : '답변을 저장하지 못했습니다.',
        );
      await reloadWith(ANSWER_SAVED, false);
    } catch (error) {
      lockAnswerForm(form, message, false);
      message.textContent = error.message;
    } finally {
      saving = false;
    }
    return;
  }
  if (event.target.id === 'correction-form') {
    event.preventDefault();
    document.querySelector('[data-action="correction-save"]')?.click();
  }
});
