const test = require('node:test');
const assert = require('node:assert/strict');
const { correct } = require('../local/source/src/lib/ax-manager/upstream/server/core/correction.cjs');
const { makeView } = require('../local/source/src/lib/ax-manager/upstream/server/core/view.cjs');

function fixture() {
  return {
    persons: [{person_id: 'a', display_name: '합성 가'}, {person_id: 'b', display_name: '합성 나'}],
    projects: [{project_id: 'p', name: '합성 프로젝트'}],
    tasks: [{task_id: 't', project_id: 'p', title: '합성 태스크'}],
    worklogs: [{worklog_id: 'l', task_id: 't', run_id: 'r', title: '합성 작업', performed_at: '2026-12-01', performer_id: 'b'}],
    sources: [], runs: [{run_id:'r', state:'complete'}], links: [], sourceEvents: [], reviews: [], history: []
  };
}
const update = (dataset, version, fields) => correct(dataset,
  {entity:'worklog', op:'update', id:'l', version, fields}, 'member-a', 'edit-' + version, '2026-12-03').dataset;
test('an owner correction preserves an unclassified task', () => {
  const edited = correct(fixture(), {entity:'task', op:'update', id:'t', version:1, fields:{owner:'a'}},
    'member-a', 'owner-change', '2026-12-03').dataset;
  assert.equal(edited.tasks[0].category, undefined);
});
test('legacy worklog and a saved joint worklog reopen with stable person IDs', () => {
  const raw = fixture();
  assert.deepEqual(makeView(raw).correctionData.worklogs[0].owners, ['b']);
  const edited = update(raw, 1, {owners: ['b', 'a', 'b']});
  assert.equal(edited.worklogs.length, 1);
  const view = makeView(edited);
  assert.deepEqual(view.correctionData.worklogs[0].owners, ['b', 'a']);
  assert.deepEqual(view.correctionData.persons.map(p => p.worklogs), [1, 1]);
  assert.deepEqual(view.projects[0].tasks[0].subtasks[0].owners, ['합성 나', '합성 가']);
  assert.equal(edited.worklogs[0].performer_id, 'b');
  assert.deepEqual(update(edited, 2, {owner:'a'}).worklogs[0].performer_ids, ['a']);
  assert.equal(update(edited, 2, {owners:[]}).worklogs[0].performer_id, 'unknown');
});
test('worker-only correction preserves a distinct summary when the editor submits the existing title', () => {
  const raw = fixture();
  raw.worklogs[0].summary = '서로 다른 합성 요약';
  const saved = update(raw, 1, {title:raw.worklogs[0].title, owners:['a', 'b']});
  assert.equal(saved.worklogs[0].summary, raw.worklogs[0].summary);
  assert.equal(update(saved, 2, {title:'새 제목'}).worklogs[0].summary, '새 제목');
});
test('joint worklog updates reject stale versions, mixed contracts and invalid roster IDs', () => {
  const raw = fixture();
  const changed = update(raw, 1, {owners:['a', 'b']});
  for (const [version, fields, code] of [
    [1, {owners:['a']}, 'version_conflict'],
    [2, {owners:['a'], owner:'b'}, 'invalid_value'],
    [2, {owners:['absent']}, 'owner_missing']
  ]) assert.throws(() => update(changed, version, fields), error => error.code === code);
  assert.deepEqual(changed.worklogs[0].performer_ids, ['a', 'b']);
});

test('each unassigned worklog remains empty even on a task assigned to multiple people', () => {
  const raw = fixture();
  Object.assign(raw.tasks[0], {assignee_id:'a', assigned_person_ids:['a','b'], explicit_assignee_ids:['a','b']});
  raw.worklogs[0].performer_id = 'unknown';
  const view = makeView(raw);
  const task = view.projects[0].tasks[0];
  const log = task.subtasks[0];
  assert.equal(log.ownerBasis, undefined);
  assert.equal(log.assignmentNames, undefined);
  assert.deepEqual(log.ownerIds, []);
  assert.equal(task.workDays, 1);
  assert.equal(view.correctionData.worklogs[0].assignmentIds, undefined);
  assert.deepEqual(view.correctionData.persons.map(p => p.worklogs), [0,0]);
  assert.deepEqual(raw.worklogs[0].performer_id, 'unknown');
  assert.equal(raw.worklogs[0].performer_ids, undefined);
  for (const owners of [[], ['b']]) {
    const edited = makeView(update(raw, 1, {owners})).projects[0].tasks[0].subtasks[0];
    assert.equal(edited.ownerBasis, undefined);
    assert.deepEqual(edited.ownerIds, owners);
  }
  raw.worklogs.push({...raw.worklogs[0], worklog_id:'second'});
  raw.worklogs.push({...raw.worklogs[0], worklog_id:'third', performer_ids:[]},
    {...raw.worklogs[0], worklog_id:'fourth', performer_id:'b'});
  const logs = makeView(raw).correctionData.worklogs;
  assert.deepEqual(logs.map(log => log.assignmentIds), [undefined, undefined, undefined, undefined]);
  assert.deepEqual(logs.map(log => log.owners), [[], [], [], ['b']]);
});
test('legacy task assignees exclude author-only credits and respect an explicit empty assignment', () => {
  const raw = fixture();
  raw.worklogs[0].performer_id = 'unknown';
  Object.assign(raw.tasks[0], {assignee_id:'a', assigned_person_ids:['a','b'], auto_assignee_credit:{role:'author'}});
  const ids = () => makeView(raw).projects[0].tasks[0].explicitAssigneeIds;
  assert.deepEqual(ids(), ['b']);
  raw.tasks[0].auto_assignee_credit.role = 'assignee';
  raw.tasks[0].auto_creator_ids = ['a'];
  assert.deepEqual(ids(), ['a','b']);
  delete raw.tasks[0].auto_assignee_credit;
  assert.deepEqual(ids(), ['b']);
  delete raw.tasks[0].auto_creator_ids;
  assert.deepEqual(ids(), ['a','b']);
  raw.tasks[0].explicit_assignee_ids = [];
  assert.deepEqual(ids(), []);
});

test('manual reassignment removes assignment-only people but retains only worklog performers in the rollup', () => {
  const raw = fixture();
  raw.persons.push({person_id:'c', display_name:'합성 다'});
  Object.assign(raw.tasks[0], {assignee_id:'a', explicit_assignee_ids:['a','b'], assigned_person_ids:['a','b'], auto_creator_ids:['a']});
  const saved = correct(raw, {entity:'task', op:'update', id:'t', version:1, fields:{owner:'c'}},
    'member-a', 'edit-task', '2026-12-03').dataset;
  assert.deepEqual(saved.tasks[0].explicit_assignee_ids, ['c']);
  assert.deepEqual(saved.tasks[0].assigned_person_ids, ['c']);
  assert.deepEqual(makeView(saved).projects[0].tasks[0].assignedPersonIds, ['c','b']);
  assert.deepEqual(makeView(saved).projects[0].tasks[0].subtasks[0].ownerIds, ['b']);
});

test('manual task and project selections stay separate from upward-only rollups', () => {
  const raw = fixture();
  raw.persons.push({person_id:'c',display_name:'합성 다'});
  const submit = (data, entity, op, id, version, fields) => correct(data,
    {entity,op,id,version,fields}, 'member-a', 'new', '2026-12-03', false, 'admin').dataset;
  const project = submit(raw, 'project','update','p',1,{owners:['c','a','c']});
  const updated = submit(project,'task','update','t',1,{owners:['a','a']});
  const view = makeView(updated);
  assert.deepEqual(view.projects[0].explicitOwnerIds, ['c','a']);
  assert.deepEqual(view.projects[0].ownerIds, ['c','a','b']);
  assert.deepEqual(view.projects[0].tasks[0].assignedPersonIds, ['a','b']);
  assert.deepEqual(view.correctionData.tasks[0].owners, ['a']);
  assert.deepEqual(view.correctionData.worklogs[0].owners, ['b']);
  assert.deepEqual(view.correctionData.persons.map(p=>p.tasks), [1,1,0]);
  const cleared = submit(updated,'task','update','t',2,{owners:[]});
  assert.deepEqual(makeView(cleared).projects[0].tasks[0].assignedPersonIds, ['b']);
  const created = submit(cleared,'task','create',undefined,0,{project_id:'p',title:'새 태스크',owners:['b','a','b']});
  assert.deepEqual(created.tasks.at(-1).explicit_assignee_ids, ['b','a']);
  assert.equal(created.tasks.at(-1).assignee_id, 'b');
  for (const fields of [{owner:'a',owners:[]},{owners:['missing']},{owners:[1]}])
    assert.throws(()=>submit(updated,'task','update','t',2,fields));
});
