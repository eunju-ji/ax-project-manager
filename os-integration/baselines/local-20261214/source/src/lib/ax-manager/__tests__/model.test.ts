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
  it('shows "M/D 배정~미정" when only an assignment exists', () => {
    const p = { tasks: [task({ status: 'planned', assignedAt: '2026-12-07' })] };
    expect(model.projectPeriod(p, asOf)).toEqual({ label: '12/7 배정~미정', activity: '' });
  });
  it('keeps the planned range when a due date exists', () => {
    const p = {
      tasks: [
        task({ status: 'in_progress', startDate: '2026-12-02', dueDate: '2026-12-20', subtasks: [work('2026-12-09')] }),
      ],
    };
    expect(model.projectPeriod(p, asOf)).toEqual({ label: '12/2–12/20', activity: '마지막 활동 오늘' });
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
