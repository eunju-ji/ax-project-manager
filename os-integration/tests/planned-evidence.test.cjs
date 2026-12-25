const test = require('node:test');
const assert = require('node:assert/strict');
const { makeView } = require('../local/source/src/lib/ax-manager/upstream/server/core/view.cjs');

function fixture() {
  const sources = [
    ['drive:brief', 'file', 'available', '합성 계획서'],
    ['drive:other', 'file', 'available', '다른 태스크의 자료'],
    ['chat:msg', 'message', 'available', '비공개 메시지'],
    ['ai:thread', 'ai_chat', 'available', '비공개 대화'],
    ['drive:revoked', 'file', 'removed', '철회된 자료'],
    ['gmail-att:test', 'file', 'available', '메일 첨부'],
    ['drive:pending', 'file', 'available', '확정 전 자료'],
  ].map(([source_key, kind, availability, title]) => ({ source_key, kind, availability, title }));
  const tasks = ['t','other'].map(task_id => ({ task_id, project_id: 'p', title: task_id, status: 'planned', plan_source: 'activity' }));
  const links = sources.map(s => ({ link_id: s.source_key, target_type: 'task', target_id: s.source_key === 'drive:other' ? 'other' : 't',
    evidence_type: 'source', evidence_key: s.source_key, role: '참고', status: s.source_key === 'drive:pending' ? 'proposed' : 'confirmed' }));
  return { projects: [{project_id:'p',name:'합성 프로젝트'}], tasks, sources, links, runs:[], persons:[], reviews:[], worklogs:[], sourceEvents:[], history:[] };
}
const projectTask = raw => makeView(raw).projects[0].tasks.find(t => t.id === 't');

test('예정 사유와 확인된 태스크 참고 자료를 구분한다', () => {
  const raw = fixture();
  const t = projectTask(raw);
  assert.deepEqual(t.planReferenceIds, ['drive:brief']);
  assert.equal(t.plannedReason, undefined);
  assert.equal(t.plannedReasonSourceId, undefined);
  assert.deepEqual(t.subtasks, []);
  assert.equal(t.workDays, 0);
  Object.assign(raw.tasks[0], { eta: '2026-12-31' });
  assert.equal(projectTask(raw).planEvidenceAt, undefined);
  Object.assign(raw.tasks[0], { auto_plan_date: '2026-12-21', plan_confirmed_at: '2026-12-22T15:00:00Z' });
  assert.equal(projectTask(raw).planEvidenceAt, '2026-12-22T15:00:00Z');
  raw.tasks[0].planned_reason = '계획 문서 확인';
  assert.equal(projectTask(raw).planEvidenceAt, raw.tasks[0].plan_confirmed_at);
  delete raw.tasks[0].plan_confirmed_at;
  Object.assign(raw.tasks[0], { planned_reason: '계획서 3쪽에 1월 검증이 지정됐습니다.', planned_reason_source_key: 'drive:brief' });
  raw.tasks[0].planned_reason_at = '2026-11-26';
  const evidence = projectTask(raw);
  assert.equal(evidence.planEvidenceAt, '2026-11-26');
  assert.equal(evidence.plannedReason, raw.tasks[0].planned_reason);
  assert.equal(evidence.plannedReasonSourceId, 'drive:brief');
  for (const [kind, service] of [['sheet', 'sheets'], ['document', 'drive']]) {
    Object.assign(raw.sources[0], { kind, service });
    assert.equal(projectTask(raw).plannedReasonSourceId, 'drive:brief');
  }
  for (const key of ['drive:other', 'chat:msg', 'ai:thread', 'drive:revoked', 'gmail-att:test', 'drive:pending']) {
    raw.tasks[0].planned_reason_source_key = key;
    assert.equal(projectTask(raw).plannedReason, undefined, key);
    assert.equal(projectTask(raw).planEvidenceAt, undefined, key);
  }
});

test('이전 상태 변경 판별일은 실제 적용 이력에서 복원한다', () => {
  const raw = fixture();
  const task = raw.tasks[0];
  Object.assign(task, { planned_reason: '주간 계획 확인', auto_plan_date: '2026-12-21' });
  assert.equal(projectTask(raw).planEvidenceAt, undefined);
  const change = { entity_type: 'tasks', entity_id: 't', result: 'applied',
    before: { status: 'in_progress' }, after: { status: 'planned' }, applied_at: '2026-11-26T15:01:00Z' };
  raw.history = [change, { ...change, before: { status: 'planned' }, applied_at: '2026-12-20T00:00:00Z' }];
  assert.equal(projectTask(raw).planEvidenceDateKind, 'judgment');
  assert.equal(projectTask(raw).planEvidenceAt, change.applied_at);
  task.planned_reason_at = '2026-11-26';
  assert.equal(projectTask(raw).planEvidenceDateKind, 'decision');
  task.planned_reason_source_key = 'drive:revoked';
  assert.equal(projectTask(raw).planEvidenceAt, undefined);
});

test('이전 필드별 근거는 같은 태스크의 확인된 자료와 정확히 일치해야 한다', () => {
  for (const [key, field, value] of [['plan_ref', 'wbs_code', 'WBS-2'], ['assignment_proof', 'assigned_at', '2026-12-01'], ['eta_basis', 'eta', '2026-12-20']]) {
    const raw = fixture();
    Object.assign(raw.tasks[0], { [key]: 'drive:brief', [field]: value });
    assert.equal(projectTask(raw).plannedReasonSourceId, 'drive:brief');
    assert.ok(projectTask(raw).plannedReason.includes(value));
    raw.tasks[0][key] = 'drive:other';
    assert.equal(projectTask(raw).plannedReason, undefined);
  }
});

test('이전 검토의 명시적인 예정 응답은 작업으로 집계하지 않는다', () => {
  const raw = fixture();
  raw.tasks[0].empty_work_ack = 'planned';
  assert.match(projectTask(raw).plannedReason, /착수 전 예정 업무/);
  assert.deepEqual(projectTask(raw).subtasks, []);
  const recordedAt = '2026-12-22T15:20:00Z';
  const confirmation = { entity_type: 'tasks', entity_id: 't', result: 'applied', reason: '착수 전 예정 업무 확인',
    after: { empty_work_ack: 'planned' }, applied_at: recordedAt };
  raw.history = [{ ...confirmation, entity_id: 'other' }, { ...confirmation, result: 'rejected' },
    { ...confirmation, entity_id: 'other', reason: '검토 답변: 계획일 뿐', after: { status: 'planned' } }];
  assert.equal(projectTask(raw).planEvidenceAt, undefined);
  raw.history.push(confirmation);
  assert.equal(projectTask(raw).planEvidenceAt, recordedAt);
  raw.tasks[0].empty_work_ack_at = '2026-12-23T15:01:00Z';
  raw.history = [];
  const stored = projectTask(raw);
  assert.equal(stored.planEvidenceAt, raw.tasks[0].empty_work_ack_at);
  assert.equal(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(stored.planEvidenceAt)), '2026-12-24');
});

test('예정 근거와 실제 작업을 서랍에서 구분한다', async () => {
  const { chromium } = require("../../scripts/ontology-require.cjs").ontologyRequire("@playwright/test");
  const { createPreview } = require('../../scripts/manager-preview.cjs');
  const server = createPreview('local');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.waitForSelector('.unified-toggle');
    const rendered = await page.evaluate(() => {
      const file = { id: 'f', name: '합성 실행 계획서', url: 'https://docs.google.com/document/d/sample' };
      const p = { files: [file] };
      const t = { id: 'synthetic-plan', status: 'planned', subtasks: [], planReferenceIds: ['f'] };
      const raw = drawerPlanEvidence(p, t);
      const basis = drawerPlanEvidence(p, { ...t, plannedReason: '3쪽에 계정 검증 일정이 있습니다.', plannedReasonSourceId: 'f', subtasks: [{ id: 'log' }] });
      const legacy = drawerPlanEvidence(p, { ...t, status: 'in_progress' });
      const completed = drawerPlanEvidence(p, { ...t, status: 'completed', plannedReason: '과거 예정 근거' });
      const emptyCompleted = drawerPlanEvidence(p, { ...t, status: 'completed' });
      const log = performedAt => ({ id: performedAt, performedAt, title: '실제 기록', summary: '' });
      const mixed = drawerTimeline(p, { ...t, planEvidenceAt: '2026-12-22T15:15:00Z',
        subtasks: [log('2026-12-23T01:00:00+09:00'), log('2026-12-21')] });
      return { raw, basis, legacy, completed, emptyCompleted, dates: [...mixed.keys()], sameDay: mixed.values().next().value,
        unknown: [...drawerTimeline(p, t).keys()] };
    });
    assert.equal(rendered.emptyCompleted, '');
    assert.match(rendered.completed, /과거 예정 근거/);
    assert.deepEqual(rendered.dates, ['2026-12-23', '2026-12-21']);
    assert.deepEqual(rendered.unknown, ['']);
    assert.match(rendered.sameDay[0], /실제 기록/);
    assert.match(rendered.sameDay[1], /drawer-entry drawer-plan-evidence/);
    assert.doesNotMatch(rendered.sameDay[1], /entry-tools|avatar|<h4>/);
    assert.match(rendered.raw, /예정 판정 사유가 기록되지 않았습니다/);
    assert.match(rendered.raw, /연결된 참고 자료/);
    assert.match(rendered.basis, /3쪽에 계정 검증 일정/);
    assert.match(rendered.basis, /근거 자료 · <a href="https:\/\/docs.google.com/);
    assert.match(rendered.legacy, /착수를 확인할 작업 기록이 없어/);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('로컬 원장 옵션은 현재 서랍의 확정 근거 링크 하나만 허용한다', async () => {
  const { chromium } = require("../../scripts/ontology-require.cjs").ontologyRequire("@playwright/test");
  const { linkGuard } = require('../../scripts/preview-shell.cjs');
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const href = 'https://drive.google.com/file/d/sample/view';
    for (const [open, taskId, availability, url, expected] of [
      [true, 't', 'available', href, true],
      [false, 't', 'available', href, false],
      [true, 'other', 'available', href, false],
      [true, 't', 'removed', href, false],
      [true, 't', 'available', 'https://example.org/test', false],
      [true, 't', 'available', 'https://github.com/team/repo/issues/1', true],
    ]) {
      const page = await browser.newPage();
      await page.setContent('<section id="task-drawer" data-task="' + taskId + '"><div class="drawer-plan-evidence"><a id="basis">근거</a><a id="different">참고</a></div></section><a id="outside">기타</a>');
      await page.evaluate(({ url, availability }) => {
        window.AX_DATA = { projects: [{ tasks: [{ id: 't', plannedReasonSourceId: 'f', planReferenceIds: ['f'] }], files: [{ id: 'f', availability, url }] }] };
        for (const a of document.links) a.href = url;
        document.querySelector('#basis').href = url;
        document.querySelector('#outside').href = url;
        document.querySelector('#different').href = 'https://docs.google.com/document/d/other';
      }, { url, availability });
      await page.addScriptTag({ content: linkGuard(open) });
      assert.equal(await page.locator('#basis').getAttribute('href'), expected ? url : null);
      if (expected) assert.equal(await page.locator('#basis').getAttribute('rel'), 'noopener noreferrer');
      assert.equal(await page.locator('#outside').getAttribute('href'), null);
      assert.equal(await page.locator('#different').getAttribute('href'), null);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
