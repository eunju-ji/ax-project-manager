const test = require('node:test');
const assert = require('node:assert/strict');
const { correct } = require('../local/source/src/lib/ax-manager/upstream/server/core/correction.cjs');
const { makeView } = require('../local/source/src/lib/ax-manager/upstream/server/core/view.cjs');

const date = '2026-12-23T02:00:00Z';
function fixture() {
  return {
    projects: [{ project_id: 'P', name: '합성 프로젝트', kind: 'core', state: 'closing' }],
    reviews: [
      { review_id: 'R1', subject_type: 'project', subject_id: 'P', question_kind: 'close-project', status: 'open' },
      { review_id: 'R2', subject_type: 'project', subject_id: 'P', question_kind: 'project', status: 'open' },
    ],
    tasks: [], worklogs: [], persons: [], runs: [], history: [], links: [], sources: [], sourceEvents: [],
  };
}
const transition = (data, state, version, role = 'admin') =>
  correct(data, { entity: 'project', op: 'update', id: 'P', version, fields: { state } },
    'person-test', 'change-' + version, date, false, role).dataset;

test('manual completion survives reload and settles only pending closure questions, and can be reopened', () => {
  const closed = transition(fixture(), 'closed', 1);
  const persisted = JSON.parse(JSON.stringify(closed));
  const view = makeView(persisted);
  assert.equal(view.projects[0].state, 'closed');
  assert.equal(persisted.projects[0].closed_at, date);
  assert.deepEqual(view.decisions.map(r => [r.review_id, r.answer, r.version]), [['R1', '완료', 2]]);
  assert.equal(persisted.reviews[1].status, 'open');
  assert.deepEqual(persisted.history.map(h => [h.entity_type, h.actor_id]), [['reviews', 'person-test'], ['projects', 'person-test']]);
  const reopened = transition(persisted, 'active', 2);
  assert.equal(makeView(JSON.parse(JSON.stringify(reopened))).projects[0].state, 'active');
  assert.equal(reopened.projects[0].reopened_at, date);
});

test('project state changes enforce role, expected version and transition', () => {
  assert.throws(() => transition(fixture(), 'closed', 1, 'member'), /admin_required/);
  assert.throws(() => transition(fixture(), 'paused', 1), /invalid_enum/);
  const closed = transition(fixture(), 'closed', 1);
  assert.throws(() => transition(closed, 'active', 1), /version_conflict/);
  assert.throws(() => transition(closed, 'closed', 2), /invalid_transition/);
});

test('local preview removes the saved closure question across reload and reopening', () => {
  const { sampleView } = require('../../scripts/manager-preview.cjs');
  const data = fixture();
  data.previewReviews = { classificationReviews: [
    { id: 'R1', questionKind: 'close-project' }, { id: 'R2', questionKind: 'project' },
  ] };
  const ids = snapshot => sampleView(JSON.parse(JSON.stringify(snapshot)), true)
    .classificationReviews.map(r => r.id);
  assert.deepEqual(ids(data), ['R1', 'R2']);
  const closed = transition(data, 'closed', 1);
  assert.deepEqual(ids(closed), ['R2']);
  assert.deepEqual(ids(transition(closed, 'active', 2)), ['R2']);
});
