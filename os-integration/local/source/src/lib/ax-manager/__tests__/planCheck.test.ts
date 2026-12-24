// 계획 확인(plan-check)과 대기(waiting): project-timeline-and-review.md §3, §4 인수 사례 1~6.
// Synthetic ledgers and fixed dates only.
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '../autoJudgment';

const model = vi.hoisted(() => vi.fn());
const judge = vi.hoisted(() => vi.fn());
vi.mock('../autoJudgmentModel', async (original) => ({
  ...(await original<typeof import('../autoJudgmentModel')>()),
  requestModel: model,
  requestJudgment: judge,
}));
const { judgeTeam } = await import('../autoJudgment');
const { classificationReviews, resolveClassification } = await import('../autoJudgmentReview');
const { closeCandidates, consolidate, planChecks, stalePlans } = await import('../consolidate');
const { nativeTabs, projectSheet } = await import('../autoSheetProjection');
const { planTab, rowKey } = await import('../autoSheet');
const { HQ_PLAN_STOP_DENIED } = await import('../judgmentOutcome');
const { makeView } = require('../upstream/server/core/view.cjs');
const { correct } = require('../upstream/server/core/correction.cjs');
const screen = require('../../../../public/ax-manager/model.js');

type Row = Record<string, unknown>;
type Data = Record<string, Row[]>;
const kst = (day: string, time = '12:00') => new Date(day + 'T' + time + ':00+09:00').toISOString();
const DEC1 = kst('2026-12-01');

function ledger(): Data {
  return {
    projects: [
      { project_id: 'P-plan', name: '광고 리포트 자동화', kind: 'core', lifecycle: 'oneoff', state: 'active', version: 1 },
      { project_id: 'P-work', name: '검색 실험', kind: 'core', lifecycle: 'oneoff', state: 'active', version: 1 },
    ],
    tasks: [
      {
        task_id: 'T-plan', project_id: 'P-plan', title: '리포트 항목 정의', status: 'planned', version: 1,
        planned_reason: '회의에서 자동화를 해 보기로 정함', planned_reason_at: '2026-12-01',
        // Judgment and collection times never move the count.
        planned_judged_at: kst('2026-12-14'), created_at: kst('2026-12-14'),
      },
      { task_id: 'T-work', project_id: 'P-work', title: '평가표', status: 'in_progress', version: 1 },
    ],
    worklogs: [
      { worklog_id: 'W-work', task_id: 'T-work', project_id: 'P-work', title: '평가', performed_at: '2026-12-10', performed_at_precision: 'date', version: 1 },
    ],
    persons: [], sources: [], sourceEvents: [], links: [], reviews: [], runs: [], history: [], suppressions: [],
  };
}
const snap = (d: Data) => d as unknown as Snapshot;
const data = (s: Snapshot | object) => s as unknown as Data;
const open = (d: Data, kind: string, subject?: string) =>
  d.reviews.filter((r) => r.status === 'open' && r.question_kind === kind && (!subject || r.subject_id === subject));
const check = (d: Data, day: string, time?: string) => data(planChecks(snap(d), kst(day, time), true));
const project = (d: Data, id = 'P-plan') => d.projects.find((p) => p.project_id === id)!;
function answer(d: Data, choice: string, role = 'member', id?: string, version = 1, now = kst('2026-12-16')) {
  const review = id ?? String(open(d, 'plan-check')[0].review_id);
  const result = resolveClassification(d, { entity: 'review', id: review, version, choice }, 'user-a', now, role);
  if (!result) throw Error('not routed');
  return data(result.dataset);
}
const roundTrip = (d: Data) => JSON.parse(JSON.stringify(d)) as Data;
const viewOf = (d: Data, asOf = '2026-12-16') => makeView({ ...d, demoAsOf: asOf });
const sheetRow = (d: Data, id: string, asOf = '2026-12-16') => {
  const head = nativeTabs['프로젝트 현황'] as readonly string[];
  const row = projectSheet({ ...d, demoAsOf: asOf })['프로젝트 현황'].find((r) => r.key === id)!;
  return Object.fromEntries(head.map((h, i) => [h, row.cells[i]]));
};

beforeEach(() => {
  model.mockReset();
  judge.mockReset();
});

describe('사례 1: 12/1 2건·12/5 1건, 기준일 12/10 미완료', () => {
  const task = (status: string, completedAt?: string) => ({
    id: 't', status, completedAt, planSource: 'activity',
    subtasks: [
      { id: 'a', performedAt: '2026-12-01', performedAtPrecision: 'date' },
      { id: 'b', performedAt: '2026-12-01', performedAtPrecision: 'date' },
      { id: 'c', performedAt: '2026-12-05', performedAtPrecision: 'date' },
    ],
  });
  it('one bar and two dots (12/1 holds 2), no record on 12/6~10, no longer bar once completed', () => {
    const bar = screen.taskBar(task('in_progress'), '', '2026-12-10');
    expect(bar).toMatchObject({ start: '2026-12-01', end: '2026-12-10', open: true });
    expect(bar.days).toEqual(['2026-12-01', '2026-12-05']);
    expect(task('in_progress').subtasks.filter((s) => s.performedAt === '2026-12-01')).toHaveLength(2);
    const done = screen.taskBar(task('completed', '2026-12-05'), '', '2026-12-10');
    expect(done).toMatchObject({ end: '2026-12-05', open: false });
  });
});

describe('사례 2: 12/1 회의에서 1/10 시작 결정, 12/20 미착수', () => {
  it('shows the plan basis only: no work day, no plan check, no closing question', () => {
    const d = ledger();
    Object.assign(d.tasks[0], { start_date: '2027-01-10', assigned_at: '2026-12-01' });
    const now = kst('2026-12-20');
    const out = data(planChecks(stalePlans(closeCandidates(snap(d), now), now, true), now, true));
    expect(open(out, 'plan-check')).toHaveLength(0);
    expect(open(out, 'progress')).toHaveLength(0);
    expect(open(out, 'close-project')).toHaveLength(0);
    const t = viewOf(out, '2026-12-20').projects.find((p: Row) => p.id === 'P-plan').tasks[0];
    expect(t).toMatchObject({ plannedReason: '회의에서 자동화를 해 보기로 정함', subtasks: [] });
    expect(screen.workSpan(t, '').days).toEqual([]);
    expect(screen.taskBar(t, '', '2026-12-20')).toBeNull();
  });

  it('waits for a future start in the seven-day progress question too', () => {
    const d = ledger();
    d.projects[0].lifecycle = 'ongoing';
    Object.assign(d.tasks[0], { assigned_at: '2026-11-01', start_date: '2026-12-20' });
    expect(open(data(stalePlans(snap(d), kst('2026-12-20'), true)), 'progress')).toHaveLength(0);
    expect(open(data(stalePlans(snap(d), kst('2026-12-21'), true)), 'progress')).toHaveLength(1);
    // A start filled from actual work is not a planned start.
    Object.assign(d.tasks[0], { start_date: '2026-12-30', plan_basis: '실제 작업일', auto_plan: { start_date: '2026-12-30' } });
    expect(open(data(stalePlans(snap(d), kst('2026-12-21'), true)), 'progress')).toHaveLength(1);
  });
});

describe('사례 3: 12/1 계획 확인 이후 시작일·수행 없음', () => {
  it('asks nothing on exactly day 14 (12/15) and one plan check from day 15 (12/16)', () => {
    expect(open(check(ledger(), '2026-12-15', '23:59'), 'plan-check')).toHaveLength(0);
    const asked = check(ledger(), '2026-12-16', '00:01');
    expect(open(asked, 'plan-check')).toMatchObject([
      { subject_type: 'project', subject_id: 'P-plan', choices: ['계속 예정', '진행 중', '진행 안 함'], plan_basis_day: '2026-12-01' },
    ]);
    // Korean calendar days: 2026-12-15 15:30 UTC is already 12/16 in Seoul.
    expect(open(data(planChecks(snap(ledger()), '2026-12-15T15:30:00.000Z', true)), 'plan-check')).toHaveLength(1);
    expect(open(data(planChecks(snap(ledger()), '2026-12-15T14:30:00.000Z', true)), 'plan-check')).toHaveLength(0);
  });

  it('the next round has one plan check, no closing question and no task progress question', async () => {
    const d = ledger();
    d.tasks[0].assigned_at = '2026-12-01';
    model.mockResolvedValue({ actions: [] });
    const first = data(await consolidate(snap(d), ['P-plan'], kst('2026-12-16'), true));
    expect(open(first, 'plan-check')).toHaveLength(1);
    expect(open(first, 'close-project')).toHaveLength(0);
    expect(open(first, 'progress')).toHaveLength(0);
    expect(project(first).state).toBe('active');
    // The same round again adds nothing.
    const again = data(await consolidate(snap(first), ['P-plan'], kst('2026-12-16', '13:00'), true));
    expect(again.reviews).toHaveLength(first.reviews.length);
    // Before the first backfill finishes nothing is asked.
    expect(open(data(await consolidate(snap(d), ['P-plan'], kst('2026-12-16'), false)), 'plan-check')).toHaveLength(0);
  });

  it('needs a known basis: no planned date, assignment or confirmation means no question', () => {
    const d = ledger();
    delete d.tasks[0].planned_reason_at;
    expect(open(check(d, '2027-02-01'), 'plan-check')).toHaveLength(0);
  });

  it('counts an undated work record as work and asks nothing', () => {
    const d = ledger();
    d.worklogs.push({ worklog_id: 'W-undated', task_id: 'T-plan', title: '날짜 모름', performed_at_precision: 'unknown' });
    expect(open(check(d, '2026-12-20'), 'plan-check')).toHaveLength(0);
  });
});

describe('사례 4: 같은 계획에 세 답을 각각 적용', () => {
  const asked = () => check(ledger(), '2026-12-16');

  it('계속 예정 restarts the fourteen days from the answer day', () => {
    const out = answer(asked(), '계속 예정');
    expect(project(out)).toMatchObject({ state: 'active', plan_checked_at: kst('2026-12-16') });
    expect(open(out, 'plan-check')).toHaveLength(0);
    expect(open(check(out, '2026-12-30'), 'plan-check')).toHaveLength(0);
    expect(open(check(out, '2026-12-31'), 'plan-check')).toHaveLength(1);
    // A planned start after the answer is waited for before asking again.
    out.tasks[0].start_date = '2027-01-20';
    expect(open(check(out, '2027-01-20'), 'plan-check')).toHaveLength(0);
    expect(open(check(out, '2027-01-21'), 'plan-check')).toHaveLength(1);
  });

  it('진행 중 records a person confirmation only: no worklog or work day, asked again after 14 days', () => {
    const before = asked();
    const out = answer(before, '진행 중');
    expect(out.worklogs).toEqual(before.worklogs);
    expect(project(out)).toMatchObject({ state: 'active', progress_confirmed_at: kst('2026-12-16') });
    expect(out.tasks[0].status).toBe('planned');
    const t = viewOf(roundTrip(out)).projects.find((p: Row) => p.id === 'P-plan').tasks[0];
    expect(t.subtasks).toEqual([]);
    expect(screen.workSpan(t, '').days).toEqual([]);
    expect(open(check(out, '2026-12-30'), 'plan-check')).toHaveLength(0);
    expect(open(check(out, '2026-12-31'), 'plan-check')).toHaveLength(1);
  });

  it('진행 안 함 moves the project to 대기: no completion, tasks untouched, listed last, screen and sheet agree', () => {
    const before = asked();
    const out = roundTrip(answer(before, '진행 안 함'));
    expect(project(out)).toMatchObject({ state: 'waiting', waiting_at: kst('2026-12-16'), waiting_reason: '진행 안 함' });
    expect(out.tasks.map((t) => t.status)).toEqual(before.tasks.map((t) => t.status));
    expect(out.tasks[0]).toMatchObject({ planned_reason: '회의에서 자동화를 해 보기로 정함', planned_reason_at: '2026-12-01' });
    expect(out.history.some((h) => h.entity_id === 'P-plan' && h.reason === '검토 답변: 진행 안 함')).toBe(true);
    const view = viewOf(out);
    const split = screen.splitClosed(view.projects);
    expect(split.open.map((p: Row) => p.id)).toEqual(['P-work']);
    expect(split.closed).toEqual([]);
    expect(split.waiting.map((p: Row) => p.id)).toEqual(['P-plan']);
    expect(screen.waitingReason(split.waiting[0])).toBe('진행 안 함(12/16 답변)');
    const row = sheetRow(out, 'P-plan');
    expect(row).toMatchObject({ 상태: '대기', 사유: '진행 안 함(2026-12-16 답변)', '완료 / 전체': '' });
    expect(sheetRow(out, 'P-work')).toMatchObject({ 상태: '진행 중', 사유: '', '완료 / 전체': '0 / 1' });
    // A waiting project is never asked again and not a closing candidate.
    const later = data(closeCandidates(snap(check(out, '2027-03-01')), kst('2027-03-01')));
    expect(open(later, 'plan-check')).toHaveLength(0);
    expect(open(later, 'close-project', 'P-plan')).toHaveLength(0);
    expect(project(later).state).toBe('waiting');
  });

  it('keeps a waiting project out of every weekly group and completion count, completed tasks included', () => {
    const d = ledger();
    Object.assign(d.projects[0], { state: 'waiting', waiting_at: kst('2026-12-10'), waiting_reason: '직접 변경' });
    Object.assign(d.tasks[0], { status: 'completed', completed_at: '2026-12-15' });
    const view = viewOf(d);
    const report = screen.weeklyReport(view, '2026-12-16');
    const ids = [report.lastWeek.completed, report.lastWeek.progressed, report.thisWeek.completed,
      report.thisWeek.continuing, report.thisWeek.starting, report.stalled].flat().map((r: Row) => r.projectId);
    expect(ids).not.toContain('P-plan');
    const weekly = projectSheet({ ...d, demoAsOf: '2026-12-16' })['주간 보고'];
    expect(weekly.some((r) => r.cells.includes('광고 리포트 자동화'))).toBe(false);
    expect(sheetRow(d, 'P-plan')).toMatchObject({ 상태: '대기', 사유: '대기로 변경(2026-12-10)', '완료 / 전체': '' });
  });
});

describe('사례 5: 열린 계획 확인 뒤 작업 근거 유입 / 같은 회차 재시도', () => {
  it('settles the open question once dated work arrives; list, count and sheet agree', () => {
    const asked = check(ledger(), '2026-12-16');
    expect(classificationReviews(asked)).toHaveLength(1);
    asked.worklogs.push({ worklog_id: 'W-new', task_id: 'T-plan', title: '항목 초안', performed_at: '2026-12-17', performed_at_precision: 'date' });
    const out = check(asked, '2026-12-17');
    expect(open(out, 'plan-check')).toHaveLength(0);
    expect(out.reviews).toHaveLength(1);
    expect(out.reviews[0]).toMatchObject({ status: 'resolved', decision: '근거 확인' });
    expect(classificationReviews(out)).toHaveLength(0);
    const sheet = projectSheet({ ...out, demoAsOf: '2026-12-17' })['확인·정정'];
    const status = nativeTabs['확인·정정'].indexOf('처리 상태');
    expect(sheet.map((r) => r.cells[status])).toEqual(['처리 완료']);
  });

  it('does not grow on a retry and lets only the first of two answers through', () => {
    const asked = check(ledger(), '2026-12-16');
    expect(check(asked, '2026-12-16').reviews).toEqual(asked.reviews);
    const id = String(asked.reviews[0].review_id);
    const first = answer(asked, '계속 예정', 'member', id, 1);
    expect(() => answer(first, '진행 안 함', 'member', id, 1)).toThrow(expect.objectContaining({ status: 409 }));
    expect(project(first).state).toBe('active');
    // A newer plan date settles a question that is no longer due.
    const renewed = check(ledger(), '2026-12-16');
    renewed.tasks[0].plan_confirmed_at = kst('2026-12-16');
    expect(check(renewed, '2026-12-17').reviews[0]).toMatchObject({ status: 'resolved' });
  });

  async function judged(d: Data, date: string, work: boolean) {
    const text = '광고 리포트 자동화 항목 초안을 작성했다. 리포트 자동화는 2027-01-10에 시작하기로 했다.';
    judge.mockResolvedValue({
      tasks: [{
        projectId: 'P-plan', proofs: [{ ref: 0, quote: '항목 초안을 작성했다' }], confidence: 0.95,
        title: '리포트 항목 정의', summary: '리포트 항목', category: '기획·설계',
        plan: { start: '2027-01-10', proof: { ref: 0, quote: '2027-01-10에 시작하기로 했다' }, basis: '다시 논의함' },
        work: work ? [{ title: '항목 초안 작성', summary: '초안', proof: { ref: 0, quote: '항목 초안을 작성했다' } }] : [],
      }],
      ignored: [],
    });
    return data(await judgeTeam(d, [{
      key: 'drive:ad-' + date, revision: '1', title: '광고 회의록', text, url: 'https://drive.google.com/open?id=ad',
      date: date + 'T01:00:00Z', service: 'Google Drive', actor: '민수',
    }]));
  }
  const waiting = () => {
    const d = ledger();
    Object.assign(d.projects[0], { state: 'waiting', waiting_at: kst('2026-12-16'), waiting_reason: '진행 안 함' });
    d.history.push({ entity_type: 'projects', entity_id: 'P-plan', actor_id: 'user-a', before: { state: 'active' }, after: { state: 'waiting' }, result: 'applied' });
    return d;
  };

  it('a waiting project stays waiting on plan evidence or older work and resumes on later dated work', async () => {
    const planOnly = await judged(waiting(), '2026-12-18', false);
    // The plan was taken (linked), yet the project stays waiting.
    expect(planOnly.autoEvidence).toMatchObject([{ outcome: 'linked' }]);
    expect(planOnly.tasks.find((t) => t.task_id === 'T-plan')).toMatchObject({ start_date: '2027-01-10' });
    expect(project(planOnly).state).toBe('waiting');
    const older = await judged(waiting(), '2026-12-15', true);
    expect(older.worklogs.some((w) => w.task_id === 'T-plan' && w.performed_at === '2026-12-15')).toBe(true);
    expect(project(older).state).toBe('waiting');
    const resumed = await judged(waiting(), '2026-12-18', true);
    expect(project(resumed)).toMatchObject({ state: 'active' });
    expect(resumed.history.some((h) => h.entity_id === 'P-plan' && h.reason === '새 작업으로 다시 진행')).toBe(true);
  });
});

describe('검토 반영: 다시 묻기·남은 진행 확인·회차 끝 재개', () => {
  it('asks again under the same basis day once the work that settled it is hidden', () => {
    const asked = check(ledger(), '2026-12-16');
    asked.worklogs.push({ worklog_id: 'W-new', task_id: 'T-plan', title: '초안', performed_at: '2026-12-17', performed_at_precision: 'date' });
    const settled = check(asked, '2026-12-17');
    expect(open(settled, 'plan-check')).toHaveLength(0);
    settled.suppressions.push({ suppression_id: 'S', target_type: 'worklog', target_id: 'W-new', hidden: true, released_at: null });
    const again = check(settled, '2026-12-18');
    expect(open(again, 'plan-check')).toHaveLength(1);
    expect(again.reviews).toHaveLength(2);
    expect(check(again, '2026-12-18').reviews).toEqual(again.reviews);
  });

  it('settles a seven-day progress question left open on a plan with no work or a waiting project', () => {
    const d = ledger();
    d.tasks[0].assigned_at = '2026-12-01';
    d.reviews.push({ review_id: 'RV-old', kind: 'classification', question_kind: 'progress', subject_type: 'task', subject_id: 'T-plan', status: 'open', team_safe: true, version: 1 });
    const out = data(stalePlans(snap(d), kst('2026-12-16'), true));
    expect(out.reviews[0]).toMatchObject({ status: 'resolved', decision: '근거 확인' });
  });

  it('brings a waiting project back at the round end when a person recorded later work', () => {
    const d = ledger();
    Object.assign(d.projects[0], { state: 'waiting', waiting_at: kst('2026-12-16') });
    d.worklogs.push({ worklog_id: 'W-hand', task_id: 'T-plan', title: '직접 기록', performed_at: '2026-12-16', performed_at_precision: 'date' });
    expect(project(check(d, '2026-12-20')).state).toBe('waiting');
    d.worklogs.push({ worklog_id: 'W-hand-2', task_id: 'T-plan', title: '직접 기록', performed_at: '2026-12-19', performed_at_precision: 'date' });
    expect(project(check(d, '2026-12-20')).state).toBe('active');
    expect(project(data(planChecks(snap(d), kst('2026-12-20'), false))).state).toBe('active');
  });
});

describe('사례 6: 기존 종료·실제 작업 후 무활동·상시·수동 정정 프로젝트', () => {
  it('leaves a closed project and an ongoing project alone', () => {
    const d = ledger();
    d.projects[0].state = 'closed';
    expect(open(check(d, '2027-01-31'), 'plan-check')).toHaveLength(0);
    expect(project(check(d, '2027-01-31')).state).toBe('closed');
    const ongoing = ledger();
    ongoing.projects[0].lifecycle = 'ongoing';
    expect(open(check(ongoing, '2027-01-31'), 'plan-check')).toHaveLength(0);
  });

  it('keeps the closing check of a one-off project with real work, and never asks it a plan check', () => {
    const d = ledger();
    const now = kst('2026-12-26');
    const out = data(planChecks(closeCandidates(snap(d), now), now, true));
    expect(project(out, 'P-work').state).toBe('closing');
    expect(open(out, 'close-project', 'P-work')).toHaveLength(1);
    expect(open(out, 'plan-check', 'P-work')).toHaveLength(0);
  });

  it('skips a state a person decided, but not a project an admin merely created', () => {
    const decided = ledger();
    decided.history.push({ entity_type: 'projects', entity_id: 'P-plan', actor_id: 'user-a', before: { state: 'closing' }, after: { state: 'active' }, result: 'applied' });
    expect(open(check(decided, '2026-12-20'), 'plan-check')).toHaveLength(0);
    const created = ledger();
    created.history.push({ entity_type: 'projects', entity_id: 'P-plan', actor_id: 'admin-1', before: null, after: { state: 'active' }, reason: 'human project create', result: 'applied' });
    expect(open(check(created, '2026-12-20'), 'plan-check')).toHaveLength(1);
  });

  it('asks a 본부 프로젝트 too; only an admin may answer 진행 안 함', () => {
    const d = ledger();
    d.projects[0].kind = 'hq';
    const asked = check(d, '2026-12-16');
    expect(classificationReviews(asked)[0]).toMatchObject({ questionKind: 'plan-check', adminOnlyChoices: ['진행 안 함'] });
    expect(() => answer(asked, '진행 안 함', 'member')).toThrow(
      expect.objectContaining({ status: 403, message: HQ_PLAN_STOP_DENIED }),
    );
    expect(project(answer(asked, '계속 예정', 'member')).state).toBe('active');
    expect(project(answer(asked, '진행 안 함', 'admin')).state).toBe('waiting');
    // A core project's 진행 안 함 is any connected member's answer.
    expect(classificationReviews(check(ledger(), '2026-12-16'))[0]).not.toHaveProperty('adminOnlyChoices');
  });

  const change = (d: Data, state: string, role = 'admin', version = 1) =>
    correct(d, { entity: 'project', op: 'update', id: 'P-plan', version, fields: { state } }, 'admin-1', 'c-' + state, kst('2026-12-17'), false, role).dataset as Data;

  it('an admin sets 대기 by hand and brings it back with 다시 진행; the open plan check is settled', () => {
    const asked = check(ledger(), '2026-12-16');
    expect(() => change(asked, 'waiting', 'member')).toThrow(/admin_required/);
    const waiting = change(asked, 'waiting');
    expect(project(waiting)).toMatchObject({ state: 'waiting', waiting_at: kst('2026-12-17'), waiting_reason: '직접 변경', version: 2 });
    expect(asked.reviews[0].status).toBe('open');
    expect(waiting.reviews[0]).toMatchObject({ status: 'decided', decision: '진행 안 함' });
    expect(viewOf(waiting).projects.find((p: Row) => p.id === 'P-plan')).toMatchObject({ state: 'waiting', waitingReason: '직접 변경' });
    expect(() => change(waiting, 'waiting', 'admin', 2)).toThrow(/invalid_transition/);
    const back = change(waiting, 'active', 'admin', 2);
    expect(project(back)).toMatchObject({ state: 'active', resumed_at: kst('2026-12-17') });
    const closed = change(ledger(), 'closed');
    expect(() => change(closed, 'waiting', 'admin', 2)).toThrow(/invalid_transition/);
    // The OS correction still refuses states it never offered.
    expect(() => change(ledger(), 'paused')).toThrow(/invalid_enum/);
  });

  it('never asks the seven-day progress question for a waiting project', () => {
    const d = ledger();
    Object.assign(d.projects[0], { lifecycle: 'ongoing', state: 'waiting', waiting_at: kst('2026-12-10') });
    d.tasks[0].assigned_at = '2026-11-01';
    expect(open(data(stalePlans(snap(d), kst('2026-12-20'), true)), 'progress')).toHaveLength(0);
  });
});

describe('시트: 예전 프로젝트 현황 탭에 상태·사유 열 추가', () => {
  const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('base64url');
  const literal = (v: unknown) =>
    v === '' || v === null ? undefined : typeof v === 'number' ? { numberValue: v } : { stringValue: String(v) };
  it('appends the two columns after the used ones and keeps the rows published before', () => {
    const tab = '프로젝트 현황';
    const headers = nativeTabs[tab] as readonly string[];
    const old = headers.slice(0, 10);
    const wanted = projectSheet({ ...ledger(), demoAsOf: '2026-12-16' })[tab];
    const marker = '_AX_MANAGER_SYNC_V1';
    const cell = (v: unknown) => (literal(v) ? { userEnteredValue: literal(v) } : {});
    // Rows published by the 10-column version: cells and a baseline keyed by column place.
    const published = wanted.map((w) => [
      ...w.cells.slice(0, 10).map(cell),
      {
        userEnteredValue: {
          stringValue: JSON.stringify({
            key: rowKey(tab, w.key),
            cells: Object.fromEntries(
              w.cells.slice(0, 10).flatMap((v, j) => (v === null ? [] : [[String(j), hash(literal(v) ?? null)]])),
            ),
          }),
        },
      },
    ]);
    const sheet = {
      properties: { sheetId: 0, title: tab, gridProperties: { rowCount: 30, columnCount: 11 } },
      data: [{ rowData: [{ values: [] }, { values: [] }, { values: [...old, marker].map((h) => ({ userEnteredValue: { stringValue: h } })) },
        ...published.map((values) => ({ values }))] }],
    };
    const conflicts: string[] = [];
    const requests = planTab(tab, sheet, wanted, conflicts) as Row[];
    expect(conflicts).toEqual([]);
    expect(requests[0]).toEqual({ appendDimension: { sheetId: 0, dimension: 'COLUMNS', length: 2 } });
    const headerCells = requests.filter((r) => (r.updateCells as Row | undefined)?.start && ((r.updateCells as { start: Row }).start.rowIndex === 2));
    expect(headerCells.map((r) => (r.updateCells as { start: Row; rows: { values: { userEnteredValue: Row }[] }[] }))
      .map((u) => [u.start.columnIndex, u.rows[0].values[0].userEnteredValue.stringValue])).toEqual([[11, '상태'], [12, '사유']]);
    // Existing rows only gain the new cells; no published cell is rewritten.
    const written = requests.flatMap((r) => {
      const u = r.updateCells as { start: { rowIndex: number; columnIndex: number } } | undefined;
      return u && u.start.rowIndex > 2 ? [u.start.columnIndex] : [];
    });
    expect(written.every((c) => c >= 10)).toBe(true);
    expect(written).toContain(11);
  });
});
