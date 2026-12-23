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
