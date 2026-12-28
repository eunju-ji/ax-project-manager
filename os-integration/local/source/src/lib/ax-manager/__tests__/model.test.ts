import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/withUserScope', () => ({ withUserScope: vi.fn() }));
import { missingWorkReviews } from '../work';
import { classificationReviews } from '../autoJudgmentReview';

const model = require('../../../../public/ax-manager/model.js');
const { adapt } = require('../upstream/src/adapter.js');

const asOf = '2026-12-09';
const work = (day: string) => ({
  id: 'w-' + day,
  performedAt: day + 'T02:00:00Z',
  performedAtPrecision: 'datetime',
});
const task = (fields: Record<string, unknown>) => ({
  id: 't',
  title: '태스크',
  planSource: 'activity',
  subtasks: [],
  ...fields,
});

describe('taskState (design 8)', () => {
  it('planned not active: a passed start date without work stays planned', () => {
    expect(
      model.taskState(
        task({ status: 'planned', startDate: '2026-12-01', assignedAt: '2026-12-07' }),
        asOf,
      ),
    ).toBe('planned');
    // A legacy open task whose start passed but has no work is no longer counted as active.
    expect(model.taskState(task({ status: 'in_progress', startDate: '2026-12-01' }), asOf)).toBe(
      'planned',
    );
  });

  it('needs_check after 7 days from assignment or the last plan confirmation', () => {
    expect(model.taskState(task({ status: 'planned', assignedAt: '2026-12-01' }), asOf)).toBe(
      'needs_check',
    );
    expect(model.taskState(task({ status: 'planned', assignedAt: '2026-12-02' }), asOf)).toBe(
      'planned',
    );
    expect(
      model.taskState(
        task({
          status: 'planned',
          assignedAt: '2026-11-01',
          planConfirmedAt: '2026-12-05T01:00:00Z',
        }),
        asOf,
      ),
    ).toBe('planned');
  });

  it('a planned task whose start date is still ahead stays planned, however old the plan is', () => {
    expect(
      model.taskState(
        task({ status: 'planned', assignedAt: '2026-11-01', startDate: '2027-01-10' }),
        asOf,
      ),
    ).toBe('planned');
    // Like the server progress question, the start day itself still waits; the day after, the 7-day rule applies.
    expect(
      model.taskState(
        task({ status: 'planned', assignedAt: '2026-11-01', startDate: asOf }),
        asOf,
      ),
    ).toBe('planned');
    expect(
      model.taskState(
        task({ status: 'planned', assignedAt: '2026-11-01', startDate: '2026-12-08' }),
        asOf,
      ),
    ).toBe('needs_check');
  });

  it("a waiting project's planned task is not flagged for checking, even past its due date", () => {
    expect(
      model.taskState(
        task({ status: 'planned', assignedAt: '2026-11-01', dueDate: '2026-12-01', projectWaiting: true }),
        asOf,
      ),
    ).toBe('planned');
  });

  it('work makes a task active, and late once its due date passed', () => {
    expect(model.taskState(task({ status: 'in_progress', subtasks: [work('2026-12-08')] }), asOf)).toBe(
      'active',
    );
    expect(
      model.taskState(
        task({ status: 'in_progress', dueDate: '2026-12-01', subtasks: [work('2026-11-30')] }),
        asOf,
      ),
    ).toBe('late');
    // A person answered "진행 중" to the progress question: active without a worklog.
    expect(model.taskState(task({ status: 'in_progress', assignedAt: '2026-11-01' }), asOf)).toBe(
      'active',
    );
  });

  it('completed and cancelled keep their own state', () => {
    expect(model.taskState(task({ status: 'completed' }), asOf)).toBe('completed');
    expect(model.taskState(task({ status: 'cancelled' }), asOf)).toBe('cancelled');
  });
});

describe('progress counts', () => {
  const project = {
    id: 'p',
    tasks: [
      task({ id: 'a', status: 'completed', subtasks: [work('2026-12-01')] }),
      task({ id: 'b', status: 'in_progress', subtasks: [work('2026-12-03'), work('2026-12-06')] }),
      task({ id: 'c', status: 'planned', assignedAt: '2026-12-07' }),
      task({ id: 'd', status: 'planned', assignedAt: '2026-11-20' }),
      task({ id: 'e', status: 'cancelled' }),
    ],
  };
  it('counts done, active and planned tasks; needs_check is planned and also counted on its own', () => {
    expect(model.progress(project, asOf)).toMatchObject({
      done: 1,
      active: 1,
      planned: 2,
      needsCheck: 1,
      total: 4,
      percent: 25,
    });
  });
  it('activity range from work dates', () => {
    expect(model.progress(project, asOf)).toMatchObject({
      firstActivity: '2026-12-01',
      lastActivity: '2026-12-06',
    });
  });
  it('executionProgress keeps its compatible percent fields', () => {
    expect(model.executionProgress(project, asOf)).toMatchObject({ active: 1, done: 1, total: 4 });
  });
});

describe('projectPeriod', () => {
  it('shows the work range and the last activity when there is no due date', () => {
    const p = { tasks: [task({ status: 'in_progress', subtasks: [work('2026-12-01'), work('2026-12-06')] })] };
    expect(model.projectPeriod(p, asOf)).toMatchObject({
      label: '12/1–12/6',
      activity: '마지막 활동 3일 전',
    });
  });
  it('shows "M/D 배정 · 마감 없음" when only an assignment exists', () => {
    const p = { tasks: [task({ status: 'planned', assignedAt: '2026-12-07' })] };
    expect(model.projectPeriod(p, asOf)).toEqual({ label: '12/7 배정 · 마감 없음', activity: '' });
  });
  it('keeps the planned range when a due date exists', () => {
    const p = {
      tasks: [
        task({ status: 'in_progress', startDate: '2026-12-02', dueDate: '2026-12-20', subtasks: [work('2026-12-09')] }),
      ],
    };
    expect(model.projectPeriod(p, asOf)).toEqual({ label: '12/2–12/20', activity: '마지막 활동 오늘' });
  });
  it('shows an open plan as "M/D–진행 중" with one separator', () => {
    const p = {
      tasks: [
        task({ status: 'in_progress', startDate: '2026-12-02', dueDate: '2026-12-05', subtasks: [work('2026-12-03')] }),
        task({ status: 'in_progress', startDate: '2026-12-04', subtasks: [work('2026-12-09')] }),
      ],
    };
    expect(model.projectPeriod(p, asOf).label).toBe('12/2–진행 중');
  });
  it('periodText writes ranges with "–" only', () => {
    expect(model.periodText('2026-12-08', '2026-12-14')).toBe('12/8–12/14');
    expect(model.periodText('', '2026-12-16')).toBe('–12/16');
    expect(model.periodText('2026-12-08', '')).toBe('12/8');
  });
});

const ledger = () => ({
  runs: [{ run_id: 'r', state: 'complete' }],
  persons: [],
  sources: [
    ...['a', 'b', 'c', 'd'].map((k, i) => ({
      source_key: 'drive:' + k,
      kind: 'file',
      title: '결과 ' + k,
      uri: 'https://docs.google.com/document/d/' + k,
      created_at: '2026-12-0' + (i + 1),
      run_id: 'r',
    })),
  ],
  sourceEvents: [],
  links: ['a', 'b', 'c', 'd'].map((k) => ({
    link_id: 'l-' + k,
    status: 'confirmed',
    evidence_type: 'source',
    evidence_key: 'drive:' + k,
    target_type: 'task',
    target_id: 'done',
    role: k === 'd' ? '산출물' : '참고',
    run_id: 'r',
  })),
  worklogs: [
    {
      worklog_id: 'w1',
      task_id: 'done',
      title: '정리',
      summary: '정리',
      performed_at: '2026-11-20',
      performed_at_precision: 'date',
      run_id: 'r',
    },
  ],
  projects: [
    { project_id: 'open', name: '진행 프로젝트', lifecycle: 'ongoing', state: 'active', reopened_at: '2026-12-08T00:00:00Z', run_id: 'r' },
    {
      project_id: 'closed',
      name: '끝난 행사',
      lifecycle: 'oneoff',
      state: 'closed',
      closed_at: '2026-12-01T00:00:00Z',
      outcome: '행사를 마쳤습니다.',
      run_id: 'r',
    },
    { project_id: 'merged', name: '합쳐진 프로젝트', merged_into: 'open', run_id: 'r' },
  ],
  tasks: [
    { task_id: 'plan', project_id: 'open', title: '예정 업무', status: 'in_progress', empty_work_ack: 'planned', assigned_at: '2026-12-07', run_id: 'r' },
    { task_id: 'gone', project_id: 'open', title: '취소 업무', status: 'cancelled', run_id: 'r' },
    { task_id: 'done', project_id: 'closed', title: '행사 준비', status: 'completed', run_id: 'r' },
  ],
  reviews: [],
});

describe('adapter (v6 fields)', () => {
  const view = adapt(ledger());
  it('cancelled hidden and merged projects excluded', () => {
    expect(view.projects.map((p: { id: string }) => p.id).sort()).toEqual(['closed', 'open']);
    const open = view.projects.find((p: { id: string }) => p.id === 'open');
    expect(open.tasks.map((t: { id: string }) => t.id)).toEqual(['plan']);
  });
  it('reads a legacy empty_work_ack plan as planned and passes the assignment date', () => {
    const t = view.projects.find((p: { id: string }) => p.id === 'open').tasks[0];
    expect(t).toMatchObject({ status: 'planned', assignedAt: '2026-12-07' });
    expect(model.taskState(t, asOf)).toBe('planned');
  });
  it('passes the project lifecycle and state', () => {
    const open = view.projects.find((p: { id: string }) => p.id === 'open');
    expect(open).toMatchObject({ lifecycle: 'ongoing', state: 'active', reopenedAt: '2026-12-08T00:00:00Z' });
  });
  it('closed project grouped with period, outcome and up to 3 deliverable links', () => {
    const { open, closed } = model.splitClosed(view.projects);
    expect(open.map((p: { id: string }) => p.id)).toEqual(['open']);
    expect(closed.map((p: { id: string }) => p.id)).toEqual(['closed']);
    const summary = model.closedSummary(closed[0], asOf);
    expect(summary.outcome).toBe('행사를 마쳤습니다.');
    expect(summary.period).toBe('11/20–12/1');
    expect(summary.deliverables).toHaveLength(3);
    // The deliverable role comes first.
    expect(summary.deliverables[0]).toEqual({ name: '결과 d', url: 'https://docs.google.com/document/d/d' });
  });
});

describe('missingWorkReviews', () => {
  it('does not ask about v6 tasks; the progress question replaces it', () => {
    const { makeView } = require('../upstream/server/core/view.cjs');
    const data = {
      ...ledger(),
      tasks: [
        { task_id: 'v6', project_id: 'open', title: '배정된 일', status: 'planned', assigned_at: '2026-12-01', run_id: 'r' },
        { task_id: 'legacy', project_id: 'open', title: '옛 일', status: 'in_progress', run_id: 'r' },
        // Answered 진행 중 on its progress question (D01): not asked again for missing work.
        { task_id: 'confirmed', project_id: 'open', title: '진행 확인한 일', status: 'in_progress', plan_confirmed_at: '2026-12-08T00:00:00Z', run_id: 'r' },
      ],
      worklogs: [],
      links: [],
      suppressions: [],
      history: [],
    };
    const ids = missingWorkReviews(data, makeView(data)).map((r) => r.subjectId);
    expect(ids).toEqual(['legacy']);
  });
});

describe('closed project history', () => {
  it('beforeClose keeps work up to the close day only', () => {
    const p = {
      closedAt: '2026-12-08T03:00:00Z',
      tasks: [task({ subtasks: [work('2026-12-07'), work('2026-12-08'), work('2026-12-09')] })],
    };
    expect(model.beforeClose(p).tasks[0].subtasks.map((s: { id: string }) => s.id)).toEqual([
      'w-2026-12-07',
      'w-2026-12-08',
    ]);
  });
});

describe('classificationReviews hasProposal', () => {
  it('flags a consolidation proposal without exposing it', () => {
    const base = {
      kind: 'classification',
      team_safe: true,
      status: 'open',
      proposed_title: '합치기 제안',
      proposal: '두 태스크가 같습니다.',
      question_kind: 'attribution',
    };
    const rows = classificationReviews({
      reviews: [
        { ...base, review_id: 'a', proposed_action: { type: 'merge_tasks', from: 'x', into: 'y' } },
        { ...base, review_id: 'b' },
      ],
      tasks: [],
      projects: [],
      sources: [],
    });
    expect(rows.map((r) => r.hasProposal)).toEqual([true, false]);
    expect(JSON.stringify(rows)).not.toContain('merge_tasks');
  });
});

// ADR 2026-12-14 §2–4. The fixture is the preview's synthetic ledger (scripts/fixtures).
describe('weekly report on the synthetic ledger', () => {
  const { makeView } = require('../upstream/server/core/view.cjs');
  const { correct } = require('../upstream/server/core/correction.cjs');
  const fixture = require('./fixtures/manager-weekly-sample.json');
  const view = makeView(fixture);
  const tasks = new Map<string, Record<string, unknown>>(
    view.projects.flatMap((p: { tasks: { id: string }[] }) => p.tasks.map((t) => [t.id, t])),
  );
  const ids = (rows: { taskId: string }[]) => rows.map((r) => r.taskId).sort();
  const report = model.weeklyReport(view, '2026-12-14');

  it('groups by KST Mon–Sun weeks exactly as the design table', () => {
    expect(report.lastWeek.range).toEqual({ start: '2026-12-07', end: '2026-12-13' });
    expect(report.thisWeek.range).toEqual({ start: '2026-12-14', end: '2026-12-20' });
    expect(ids(report.lastWeek.completed)).toEqual(['T-drive-13', 'T-search-index']);
    expect(ids(report.lastWeek.progressed)).toEqual(['T-drive-2', 'T-mgr-weekly', 'T-search-eval']);
    expect(ids(report.thisWeek.continuing)).toEqual([
      'T-drive-2',
      'T-drive-guide',
      'T-mgr-weekly',
      'T-search-eval',
    ]);
    expect(ids(report.thisWeek.starting)).toEqual(['T-mgr-sheet', 'T-search-report']);
    expect(ids(report.stalled)).toEqual(['T-mgr-ai']);
  });
  it('a completed row shows its completion day instead of an expected end', () => {
    const done = report.lastWeek.completed.find((r: { taskId: string }) => r.taskId === 'T-drive-13');
    expect(done.completedOn).toBe('2026-12-11');
    const open = report.thisWeek.continuing.find((r: { taskId: string }) => r.taskId === 'T-drive-2');
    expect(open.completedOn).toBe('');
    const text = model.weeklyReportText(report);
    expect(text).toMatch(/완료 12\/11/);
  });
  it('fills an empty plan of a completed task from its work days and completion day', () => {
    const { fillPlansFromWork } = require('../upstream/server/core/correction.cjs');
    const data = {
      tasks: [
        { task_id: 'a', status: 'completed', completed_at: '2026-12-11T05:00:00Z', version: 1 },
        { task_id: 'b', status: 'completed', completed_at: '2026-12-11', start_date: '2026-12-01', due_date: '2026-12-05', version: 1 },
        { task_id: 'c', status: 'in_progress', version: 1 },
      ],
      worklogs: [
        { task_id: 'a', performed_at: '2026-12-08T01:00:00Z' },
        { task_id: 'a', performed_at: '2026-12-10T01:00:00Z' },
        { task_id: 'c', performed_at: '2026-12-10T01:00:00Z' },
      ],
      history: [] as Record<string, unknown>[],
    };
    fillPlansFromWork(data, '2026-12-15T00:00:00Z');
    expect(data.tasks[0]).toMatchObject({ start_date: '2026-12-08', due_date: '2026-12-11', plan_basis: '실제 작업일', version: 1 });
    expect(data.tasks[1]).toMatchObject({ start_date: '2026-12-01', due_date: '2026-12-05', version: 1 });
    // An open task gets only its plan start from the first work day.
    expect(data.tasks[2]).toMatchObject({ start_date: '2026-12-10' });
    expect(data.tasks[2]).not.toHaveProperty('due_date');
    expect(data.history).toHaveLength(2);
    expect(data.history[0]).toMatchObject({ actor_id: 'system' });
  });
  it('moves an auto-filled plan start back when earlier work arrives, but not a planned one', () => {
    const { fillPlansFromWork } = require('../upstream/server/core/correction.cjs');
    const data = {
      tasks: [
        { task_id: 'a', status: 'in_progress', version: 1 },
        { task_id: 'b', status: 'in_progress', start_date: '2026-12-09', version: 1 },
      ],
      worklogs: [
        { task_id: 'a', performed_at: '2026-12-09T01:00:00Z' },
        { task_id: 'b', performed_at: '2026-12-09T01:00:00Z' },
      ],
      history: [] as Record<string, unknown>[],
    };
    fillPlansFromWork(data, '2026-12-15T00:00:00Z');
    expect(data.tasks[0].start_date).toBe('2026-12-09');
    data.worklogs.push({ task_id: 'a', performed_at: '2026-12-04T01:00:00Z' }, { task_id: 'b', performed_at: '2026-12-04T01:00:00Z' });
    fillPlansFromWork(data, '2026-12-15T01:00:00Z');
    expect(data.tasks[0].start_date).toBe('2026-12-04');
    // A plan written in the source stays.
    expect(data.tasks[1].start_date).toBe('2026-12-09');
  });
  it('reopening a task removes the plan end that only its completion filled', () => {
    const t = fixture.tasks.find((x: { task_id: string }) => x.task_id === 'T-mgr-ai');
    const base = { ...fixture, tasks: fixture.tasks.map((x: { task_id: string }) => (x.task_id === 'T-mgr-ai' ? { ...x, due_date: null } : x)) };
    const done = correct(base, { entity: 'task', op: 'update', id: 'T-mgr-ai', version: t.version || 1, fields: { status: '완료', completed_at: '2026-12-14' } }, 'p-kim', 'c-1', '2026-12-14T09:00:00Z');
    const row = (d: { tasks: { task_id: string }[] }) => d.tasks.find((x) => x.task_id === 'T-mgr-ai') as Record<string, unknown>;
    expect(row(done.dataset).due_date).toBe('2026-12-14');
    const open = correct(done.dataset, { entity: 'task', op: 'update', id: 'T-mgr-ai', version: done.result.version, fields: { status: '진행 중' } }, 'p-kim', 'c-2', '2026-12-14T09:05:00Z');
    expect(row(open.dataset).due_date).toBeNull();
  });
  it('a person can change the work category', () => {
    const t = fixture.tasks.find((x: { task_id: string }) => x.task_id === 'T-mgr-ai');
    const out = correct(fixture, { entity: 'task', op: 'update', id: 'T-mgr-ai', version: t.version || 1, fields: { category: '검증' } }, 'p-kim', 'c-1', '2026-12-14T09:00:00Z');
    expect(out.dataset.tasks.find((x: { task_id: string }) => x.task_id === 'T-mgr-ai').category).toBe('검증');
    expect(() => correct(fixture, { entity: 'task', op: 'update', id: 'T-mgr-ai', version: t.version || 1, fields: { category: '기타' } }, 'p-kim', 'c-1', '2026-12-14T09:00:00Z')).toThrow('invalid_enum');
  });
  it('never refills a plan date a person set or cleared', () => {
    const { fillPlansFromWork } = require('../upstream/server/core/correction.cjs');
    const data = {
      tasks: [{ task_id: 'a', status: 'in_progress', start_date: null, version: 2 }],
      worklogs: [{ task_id: 'a', performed_at: '2026-12-08T01:00:00Z' }],
      history: [
        { entity_type: 'tasks', entity_id: 'a', actor_id: 'p-kim', before: { start_date: '2026-12-08' }, after: { start_date: null } },
      ],
    };
    fillPlansFromWork(data, '2026-12-15T00:00:00Z');
    expect(data.tasks[0].start_date).toBeNull();
  });
  it('a person marking a task done gets its plan filled in the same correction', () => {
    const t = fixture.tasks.find((x: { task_id: string }) => x.task_id === 'T-drive-2');
    const out = correct(
      { ...fixture, tasks: fixture.tasks.map((x: { task_id: string }) => (x.task_id === 'T-drive-2' ? { ...x, start_date: null, due_date: null } : x)) },
      { entity: 'task', op: 'update', id: 'T-drive-2', version: t.version || 1, fields: { status: '완료', completed_at: '2026-12-14' } },
      'p-kim',
      'c-1',
      '2026-12-14T09:00:00Z',
    );
    const row = out.dataset.tasks.find((x: { task_id: string }) => x.task_id === 'T-drive-2');
    expect(row.start_date).toBeTruthy();
    expect(row.due_date).toBe('2026-12-14');
    expect(out.result.version).toBe(row.version);
  });
  it('a past week is reported as of that week end', () => {
    const past = model.weeklyReport(view, model.weekRange('2026-12-14', -1).end);
    expect(ids(past.lastWeek.completed)).toEqual([]);
    expect(ids(past.lastWeek.progressed)).toEqual(['T-drive-13', 'T-mgr-ai', 'T-search-index']);
    // A plan start inside 12/7–12/13 with no earlier work reads as a start that week.
    expect(ids(past.thisWeek.starting)).toEqual([
      'T-drive-2',
      'T-drive-guide',
      'T-mgr-sheet',
      'T-mgr-weekly',
      'T-search-eval',
    ]);
    expect(ids(past.thisWeek.continuing)).toEqual(['T-mgr-ai']);
    // Completed within the reported week so far.
    expect(ids(past.thisWeek.completed)).toEqual(['T-drive-13', 'T-search-index']);
    expect(ids(report.thisWeek.completed)).toEqual([]);
  });
  it('expected end: completed_at, then eta, then due_date, else none', () => {
    expect(tasks.get('T-drive-13')).toMatchObject({ expectedEnd: '2026-12-11' });
    expect(tasks.get('T-drive-2')).toMatchObject({
      dueDate: '2026-12-18',
      eta: '2026-12-22',
      etaBasis: '2팀 일정 변경 요청 메일',
      expectedEnd: '2026-12-22',
    });
    expect(tasks.get('T-search-eval')).toMatchObject({ expectedEnd: '2026-12-17' });
    expect(tasks.get('T-search-eval')).not.toHaveProperty('effortPlan');
    expect(tasks.get('T-mgr-sheet')).toMatchObject({ expectedEnd: null });
    const row = (fields: Record<string, unknown>) =>
      adapt({
        runs: [{ run_id: 'r', state: 'complete' }],
        projects: [{ project_id: 'p', name: 'p', run_id: 'r' }],
        tasks: [{ task_id: 't', project_id: 'p', title: 't', status: 'in_progress', run_id: 'r', ...fields }],
      }).projects[0].tasks[0].expectedEnd;
    expect(row({ completed_at: '2026-12-01', eta: '2026-12-05', due_date: '2026-12-03' })).toBe('2026-12-01');
    expect(row({ eta: '2026-12-05', due_date: '2026-12-03' })).toBe('2026-12-05');
    expect(row({ due_date: '2026-12-03' })).toBe('2026-12-03');
  });
  it('work days count distinct (performer, KST day) pairs', () => {
    // 6 worklogs: 이서준 twice on 12/3, 이서준 and 김하늘 on 12/8.
    expect(tasks.get('T-search-index')).toMatchObject({ workDays: 5 });
    expect((tasks.get('T-search-index')!.subtasks as unknown[]).length).toBe(6);
    // 2026-12-13T23:30Z is 12/14 in KST.
    expect(tasks.get('T-mgr-weekly')).toMatchObject({ workDays: 5, actualEnd: '2026-12-14' });
  });
  it('keeps the plan period apart from the actual period', () => {
    expect(tasks.get('T-drive-13')).toMatchObject({
      startDate: '2026-12-01',
      dueDate: '2026-12-11',
      actualStart: '2026-12-02',
      actualEnd: '2026-12-11',
    });
    expect(tasks.get('T-mgr-weekly')).toMatchObject({
      startDate: '2026-12-07',
      dueDate: '2026-12-16',
      actualStart: '2026-12-08',
    });
    expect(tasks.get('T-search-report')).toMatchObject({ actualStart: null, actualEnd: null });
    const row = report.lastWeek.completed.find((r: { taskId: string }) => r.taskId === 'T-drive-13');
    expect(row).toMatchObject({ planStart: '2026-12-01', planEnd: '2026-12-11', actualStart: '2026-12-02' });
  });
  it('rows carry that week’s worklog titles (3 + remaining count)', () => {
    const row = report.lastWeek.progressed.find((r: { taskId: string }) => r.taskId === 'T-mgr-weekly');
    expect(row.worklogs).toEqual(['주간 보고 규칙 정리', '주간 보고 집계 구현', '주간 보고 테스트 작성']);
    expect(row.moreWorklogs).toBe(1);
    const text = model.weeklyReportText(report, (id: string) =>
      fixture.persons.find((p: { person_id: string }) => p.person_id === id)?.display_name ?? id,
    );
    expect(text).toContain('- 2팀 이관 완료 (박도윤, 김하늘) · 12/9–12/11 · 종료 예정 12/22');
    expect(text).toContain('- 2팀 이관 완료 (박도윤) · 12/9–12/14 · 종료 예정 12/22');
    expect(text).not.toContain('투입');
    expect(text).toContain('- 시트 주간 탭 정리 (이서준) · 작업 없음 · 종료 예정 미정');
    expect(text).toContain('    · 외 1건');
  });
  it('a last-week row stops its actual period at that week end', () => {
    const row = report.lastWeek.progressed.find((r: { taskId: string }) => r.taskId === 'T-search-eval');
    // Work on 12/10, 12/11 and 12/14: the last-week row ends on 12/11, this week's on 12/14.
    expect(row).toMatchObject({ actualStart: '2026-12-10', actualEnd: '2026-12-11' });
    const now = report.thisWeek.continuing.find((r: { taskId: string }) => r.taskId === 'T-search-eval');
    expect(now).toMatchObject({ actualEnd: '2026-12-14' });
  });
  it('schedule is not a review item: rows carry open but no plan/expected needs', () => {
    const all = [
      ...report.lastWeek.completed, ...report.lastWeek.progressed, ...report.thisWeek.completed,
      ...report.thisWeek.continuing, ...report.thisWeek.starting, ...report.stalled,
    ];
    const by = (id: string) => all.find((r: { taskId: string }) => r.taskId === id);
    expect(by('T-mgr-sheet')).toMatchObject({ open: true });
    expect(by('T-drive-13')).toMatchObject({ open: false });
    for (const r of all) expect(r).not.toHaveProperty('needs');
  });
  it("gantt work span: all work, or one person's days only", () => {
    const t = {
      subtasks: [
        { performedAt: '2026-12-08T01:00:00Z', ownerId: 'p-a' },
        { performedAt: '2026-12-10T01:00:00Z', ownerId: 'p-b' },
        { performedAt: '2026-12-10T05:00:00Z', ownerId: 'p-a' },
        { performedAt: '2026-12-12T01:00:00Z', ownerId: 'p-b' },
        { performedAt: '', performedAtPrecision: 'unknown', ownerId: 'p-a' },
      ],
    };
    expect(model.workSpan(t)).toEqual({ start: '2026-12-08', end: '2026-12-12', days: ['2026-12-08', '2026-12-10', '2026-12-12'] });
    expect(model.workSpan(t, 'p-a')).toEqual({ start: '2026-12-08', end: '2026-12-10', days: ['2026-12-08', '2026-12-10'] });
    expect(model.workSpan(t, 'p-c')).toEqual({ start: '', end: '', days: [] });
  });
  it('project groups order 본부 프로젝트, 프로젝트, AX운영', () => {
    expect(['ops', '', 'hq', 'core'].sort((a, b) => model.kindRank(a) - model.kindRank(b))).toEqual(['hq', '', 'core', 'ops']);
  });
  it('a person can correct eta within range and effort is no longer accepted', () => {
    const base = {
      ...fixture,
      tasks: fixture.tasks.map((t: Record<string, unknown>) => ({ ...t })),
    };
    const apply = (fields: Record<string, unknown>) =>
      correct(base, { entity: 'task', op: 'update', id: 'T-search-eval', version: 1, fields }, 'p-kim', 'c1', '2026-12-14T00:00:00Z');
    const next = apply({ eta: '2026-12-21' }).dataset;
    expect(next.tasks.find((t: { task_id: string }) => t.task_id === 'T-search-eval')).toMatchObject({
      eta: '2026-12-21',
      eta_basis: '직접 입력',
    });
    expect(() => apply({ eta: '2026-13-01' })).toThrow('invalid_date');
    expect(() => apply({ effort_plan: 4 })).toThrow('invalid_field');
    expect(apply({ eta: null }).result.ok).toBe(true);
    expect(apply({ start_date: '2026-12-11' }).result.ok).toBe(true);
    expect(() => apply({ start_date: '2026-12-20' })).toThrow('invalid_range');
  });
});

describe('progress denominator (D11)', () => {
  it('counts only tasks in the progress and reports cancelled and reference tasks apart', () => {
    const project = {
      tasks: [
        task({ id: 'a', status: 'completed' }),
        task({ id: 'b', status: 'in_progress', subtasks: [work('2026-12-08')] }),
        task({ id: 'c', status: 'cancelled' }),
        task({ id: 'd', status: 'cancelled' }),
        task({ id: 'e', status: 'in_progress', merged_into: 'a' }),
        task({ id: 'f', status: 'in_progress', planSource: 'reference' }),
      ],
    };
    expect(model.progress(project, asOf).total).toBe(2);
    expect(model.excludedCounts(project)).toEqual({ cancelled: 2, reference: 1 });
  });
});

// One timeline bar (기간) per task and project: project-timeline-and-review.md §2, §4 사례 1·2.
describe('gantt bar (기간)', () => {
  const at = (d: string, id: string) => ({ ...work(d), id });
  const worked = () =>
    task({
      status: 'in_progress',
      subtasks: [at('2026-12-01', 'a'), at('2026-12-01', 'b'), at('2026-12-05', 'c')],
    });
  it('runs one bar from the first work day to today while open, with work-day dots only', () => {
    const bar = model.taskBar(worked(), '', '2026-12-10');
    expect(bar).toMatchObject({ start: '2026-12-01', end: '2026-12-10', open: true, last: '2026-12-05' });
    // Dots are the dated work days only; 12/6~12/10 make no record.
    expect(bar.days).toEqual(['2026-12-01', '2026-12-05']);
    expect(model.workSpan(worked(), '').days).toEqual(['2026-12-01', '2026-12-05']);
  });
  it('does not run further once completed or cancelled', () => {
    const done = { ...worked(), status: 'completed', completedAt: '2026-12-10T03:00:00Z' };
    expect(model.taskBar(done, '', '2026-12-20')).toMatchObject({ end: '2026-12-10', open: false });
    const doneEarly = { ...worked(), status: 'completed', completedAt: '2026-12-05' };
    expect(model.taskBar(doneEarly, '', '2026-12-20')).toMatchObject({ end: '2026-12-05' });
    const cancelled = { ...worked(), status: 'cancelled' };
    expect(model.taskBar(cancelled, '', '2026-12-20')).toMatchObject({ end: '2026-12-05', open: false });
    // A closed project stops its open tasks too.
    expect(model.projectBar([worked()], '', '2026-12-20', true)).toMatchObject({ end: '2026-12-05', open: false });
  });
  it('draws no bar from plan evidence, a status change or an undated record', () => {
    const planned = task({
      status: 'planned',
      startDate: '2027-01-10',
      planEvidenceAt: '2026-12-01T01:00:00Z',
      planConfirmedAt: '2026-12-01T01:00:00Z',
      assignedAt: '2026-12-01',
      subtasks: [{ id: 'u', performedAt: '2026-12-03T00:00:00Z', performedAtPrecision: 'unknown' }],
    });
    expect(model.taskBar(planned, '', '2026-12-20')).toBeNull();
    expect(model.workSpan(planned, '').days).toEqual([]);
    expect(model.projectBar([planned], '', '2026-12-20')).toBeNull();
    // Someone marked it in progress without work: still no bar and no work day.
    expect(model.taskBar({ ...planned, status: 'in_progress' }, '', '2026-12-20')).toBeNull();
  });
  it('narrows the project bar to the filtered person', () => {
    const mine = { ...work('2026-12-03'), id: 'm', owners: ['나'] };
    const theirs = { ...work('2026-12-01'), id: 'o', owners: ['너'] };
    const t = task({ status: 'in_progress', subtasks: [mine, theirs] });
    expect(model.projectBar([t], '나', '2026-12-10')).toMatchObject({ start: '2026-12-03', end: '2026-12-10' });
    expect(model.projectBar([t], '', '2026-12-10')).toMatchObject({ start: '2026-12-01', end: '2026-12-10' });
  });
});

describe('plan dates from work ignore hidden worklogs', () => {
  it('does not fill a plan start from a worklog a review answer hid, and clears one it filled', () => {
    const { fillPlansFromWork } = require('../upstream/server/core/correction.cjs');
    const data = {
      tasks: [
        { task_id: 'a', status: 'in_progress', version: 1 },
        { task_id: 'b', status: 'in_progress', start_date: '2026-12-01', plan_basis: '실제 작업일', auto_plan: { start_date: '2026-12-01' }, version: 1 },
      ],
      worklogs: [
        { worklog_id: 'h1', task_id: 'a', performed_at: '2026-12-01T01:00:00Z' },
        { worklog_id: 'v1', task_id: 'a', performed_at: '2026-12-04T01:00:00Z' },
        { worklog_id: 'h2', task_id: 'b', performed_at: '2026-12-01T01:00:00Z' },
      ],
      suppressions: [
        { target_type: 'worklog', target_id: 'h1', hidden: true, released_at: null },
        { target_type: 'worklog', target_id: 'h2', hidden: true, released_at: null },
      ],
      history: [] as Record<string, unknown>[],
    };
    fillPlansFromWork(data, '2026-12-15T00:00:00Z');
    expect(data.tasks[0]).toMatchObject({ start_date: '2026-12-04' });
    expect(data.tasks[1].start_date).toBeNull();
    // Shown again: the hidden day counts as work again.
    data.suppressions[0].released_at = '2026-12-16T00:00:00Z' as unknown as null;
    fillPlansFromWork(data, '2026-12-16T00:00:00Z');
    expect(data.tasks[0]).toMatchObject({ start_date: '2026-12-01' });
  });
  it('keeps a plan start a person set even when its work is hidden', () => {
    const { fillPlansFromWork } = require('../upstream/server/core/correction.cjs');
    const data = {
      tasks: [{ task_id: 'a', status: 'in_progress', start_date: '2026-12-01', version: 1 }],
      worklogs: [{ worklog_id: 'h', task_id: 'a', performed_at: '2026-12-01T01:00:00Z' }],
      suppressions: [{ target_type: 'worklog', target_id: 'h', hidden: true, released_at: null }],
      history: [] as Record<string, unknown>[],
    };
    fillPlansFromWork(data, '2026-12-15T00:00:00Z');
    expect(data.tasks[0].start_date).toBe('2026-12-01');
    expect(data.history).toHaveLength(0);
  });
});
