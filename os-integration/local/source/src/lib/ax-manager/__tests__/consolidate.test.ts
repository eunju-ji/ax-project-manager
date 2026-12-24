import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '../autoJudgment';

const model = vi.hoisted(() => vi.fn());
vi.mock('../autoJudgmentModel', async (original) => ({
  ...(await original<typeof import('../autoJudgmentModel')>()),
  requestModel: model,
}));
const { consolidationReview } = await import('../autoJudgment');
const { closeCandidates, consolidate, consolidationInput, roundProjects, stalePlans } =
  await import('../consolidate');

const now = '2026-12-09T00:00:00.000Z';
const daysAgo = (n: number) => new Date(Date.parse(now) - n * 86400000).toISOString();
const base = (): Snapshot =>
  ({
    projects: [
      {
        project_id: 'A',
        name: '관리장',
        aliases: ['AX 관리장'],
        state: 'active',
        lifecycle: 'ongoing',
      },
      { project_id: 'B', name: '연말 리뷰', aliases: [], state: 'active', lifecycle: 'oneoff' },
    ],
    tasks: [
      {
        task_id: 't1',
        project_id: 'A',
        title: '연말 리뷰 자료',
        summary: '자료',
        status: 'in_progress',
      },
      {
        task_id: 't2',
        project_id: 'A',
        title: '연말 리뷰 발표',
        summary: '발표',
        status: 'in_progress',
      },
      {
        task_id: 't3',
        project_id: 'B',
        title: '리뷰 정리',
        summary: '정리',
        status: 'in_progress',
      },
    ],
    persons: [],
    worklogs: [
      {
        worklog_id: 'w1',
        task_id: 't1',
        project_id: 'A',
        title: '초안 작성',
        text: '수집 원문 본문',
        performed_at: daysAgo(1),
      },
    ],
    sources: [],
    sourceEvents: [],
    runs: [],
    reviews: [],
    links: [],
    history: [],
    suppressions: [],
  }) as unknown as Snapshot;
const action = (over: object) => ({ ids: ['t2'], confidence: 0.85, reason: '같은 결과', ...over });
const openQuestions = (data: Snapshot, kind: string) =>
  data.reviews.filter((r) => r.status === 'open' && r.question_kind === kind);

// A function returned from beforeEach is a teardown hook; keep the body a statement.
beforeEach(() => {
  model.mockReset();
});

describe('consolidation input', () => {
  it('carries stored summaries and other project names only', () => {
    const input = consolidationInput(base(), ['A']) as {
      projects: { id: string; tasks: { id: string }[]; work: unknown[] }[];
      otherProjects: { id: string; name: string }[];
    };
    expect(input.projects[0].tasks.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(input.projects[0].work).toHaveLength(1);
    expect(input.otherProjects).toEqual([{ id: 'B', name: '연말 리뷰', aliases: [], kind: 'core', goal: undefined }]);
    expect(JSON.stringify(input)).not.toContain('수집 원문 본문');
  });
});

describe('consolidate', () => {
  it('auto-applies confident merge', async () => {
    model.mockResolvedValue({ actions: [action({ type: 'merge_tasks', into: 't1' })] });
    const out = await consolidate(base(), ['A'], now, false);
    expect(model).toHaveBeenCalledWith('consolidate', expect.any(Object), expect.any(Object));
    expect(out.tasks.find((t) => t.task_id === 't2')?.merged_into).toBe('t1');
    expect(out.reviews).toHaveLength(0);
  });

  it('low confidence becomes question', async () => {
    model.mockResolvedValue({
      actions: [action({ type: 'merge_tasks', into: 't1', confidence: 0.6 })],
    });
    const out = await consolidate(base(), ['A'], now, false);
    expect(out.tasks.find((t) => t.task_id === 't2')?.merged_into).toBeUndefined();
    const [q] = openQuestions(out, 'attribution');
    expect(q).toMatchObject({ kind: 'classification', team_safe: true, subject_id: 't2' });
    expect(q.proposed_action).toMatchObject({ type: 'merge_tasks', ids: ['t2'], into: 't1' });
    expect((q.choices as string[]).length).toBeGreaterThanOrEqual(2);
  });

  it('close_project always asks', async () => {
    model.mockResolvedValue({
      actions: [action({ type: 'close_project', ids: ['B'], confidence: 0.99 })],
    });
    const out = await consolidate(base(), ['B'], now, false);
    expect(out.projects.find((p) => p.project_id === 'B')?.state).toBe('closing');
    expect(openQuestions(out, 'close-project')).toHaveLength(1);
  });

  it('a closing proposal leaves a state a person set', async () => {
    model.mockResolvedValue({
      actions: [action({ type: 'close_project', ids: ['B'], confidence: 0.99 })],
    });
    const human = base();
    human.history.push({
      entity_type: 'projects',
      entity_id: 'B',
      actor_id: 'person-1',
      before: { state: 'closing' },
      after: { state: 'active' },
    });
    const out = await consolidate(human, ['B'], now, false);
    expect(out.projects.find((p) => p.project_id === 'B')?.state).toBe('active');
    expect(openQuestions(out, 'close-project')).toHaveLength(1);
  });

  it('does not auto-apply a proposal a person already answered', async () => {
    model.mockResolvedValue({
      actions: [action({ type: 'merge_tasks', into: 't1', confidence: 0.6 })],
    });
    const asked = await consolidate(base(), ['A'], now, false);
    const [q] = openQuestions(asked, 'attribution');
    q.status = 'decided';
    q.decision = '별도 업무';
    model.mockResolvedValue({
      actions: [action({ type: 'merge_tasks', into: 't1', confidence: 0.95 })],
    });
    const out = await consolidate(asked, ['A'], now, false);
    expect(out.tasks.find((t) => t.task_id === 't2')?.merged_into).toBeUndefined();
    // Still open: a confident repeat does not override the pending question either.
    q.status = 'open';
    const pending = await consolidate(asked, ['A'], now, false);
    expect(pending.tasks.find((t) => t.task_id === 't2')?.merged_into).toBeUndefined();
  });

  it('attaches the linked evidence of the involved tasks to a question', async () => {
    const data = base();
    data.sources.push(
      {
        source_key: 'drive:1',
        kind: 'document',
        service: 'drive',
        uri: 'u1',
        created_at: daysAgo(3),
      },
      {
        source_key: 'github:pr:2',
        kind: 'pr',
        service: 'github',
        uri: 'u2',
        created_at: daysAgo(1),
      },
    );
    data.links.push(
      {
        link_id: 'l1',
        target_type: 'task',
        target_id: 't2',
        evidence_key: 'drive:1',
        status: 'confirmed',
      },
      {
        link_id: 'l2',
        target_type: 'worklog',
        target_id: 'w1',
        evidence_key: 'github:pr:2',
        status: 'confirmed',
      },
      {
        link_id: 'l3',
        target_type: 'task',
        target_id: 't3',
        evidence_key: 'other',
        status: 'confirmed',
      },
    );
    model.mockResolvedValue({
      actions: [action({ type: 'merge_tasks', into: 't1', confidence: 0.6 })],
    });
    const [q] = openQuestions(await consolidate(data, ['A'], now, false), 'attribution');
    expect(q.basis_links).toEqual(['github:pr:2', 'drive:1']);
    expect(q.evidence).toEqual([
      { source_key: 'github:pr:2', kind: 'pr', service: 'github', uri: 'u2', date: daysAgo(1) },
      { source_key: 'drive:1', kind: 'document', service: 'drive', uri: 'u1', date: daysAgo(3) },
    ]);
    expect(consolidationReview(q)).toBe(true);
  });

  it('ignores actions naming unknown or out-of-scope ids', async () => {
    model.mockResolvedValue({
      actions: [
        action({ type: 'merge_tasks', ids: ['zz'], into: 't1' }),
        action({ type: 'move_task', ids: ['t1'], into: 'nowhere' }),
        action({ type: 'rename_task', ids: ['t3'], title: '다른 프로젝트', summary: 's' }),
      ],
    });
    const out = await consolidate(base(), ['A'], now, false);
    expect(out).toEqual(base());
  });

  it('applies confident move and rename', async () => {
    model.mockResolvedValue({
      actions: [
        action({ type: 'move_task', ids: ['t2'], into: 'B' }),
        action({
          type: 'rename_task',
          ids: ['t1'],
          title: '연말 리뷰 준비',
          summary: '자료와 발표',
        }),
      ],
    });
    const out = await consolidate(base(), ['A'], now, false);
    expect(out.tasks.find((t) => t.task_id === 't2')?.project_id).toBe('B');
    expect(out.tasks.find((t) => t.task_id === 't1')).toMatchObject({ title: '연말 리뷰 준비' });
  });

  it('still runs the code-only steps when the model is unavailable', async () => {
    model.mockRejectedValue(Object.assign(new Error('offline'), { status: 503 }));
    const data = base();
    data.tasks.push({
      task_id: 'p1',
      project_id: 'A',
      title: '예정',
      status: 'planned',
      assigned_at: daysAgo(8),
    });
    const out = await consolidate(data, ['A'], now, true);
    expect(openQuestions(out, 'progress')).toHaveLength(1);
    expect(out.runs.at(-1)).toMatchObject({ trigger: 'consolidate', consolidation: 'unavailable' });
  });
});

describe('stale plans', () => {
  const planned = (assigned: string, extra: object = {}) => {
    const data = base();
    data.tasks.push({
      task_id: 'p1',
      project_id: 'A',
      title: '예정 업무',
      status: 'planned',
      assigned_at: assigned,
      ...extra,
    });
    return data;
  };

  it('staleness waits for backfill', () => {
    expect(stalePlans(planned(daysAgo(30)), now, false).reviews).toHaveLength(0);
  });

  it('stale plan after 7 days', () => {
    const out = stalePlans(planned(daysAgo(8)), now, true);
    const questions = openQuestions(out, 'progress');
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({
      subject_type: 'task',
      subject_id: 'p1',
      choices: ['진행 중', '취소', '계속 예정'],
    });
    expect(openQuestions(stalePlans(out, now, true), 'progress')).toHaveLength(1);
    expect(stalePlans(planned(daysAgo(6)), now, true).reviews).toHaveLength(0);
  });

  it('a progress question carries the assignment evidence', () => {
    const data = planned(daysAgo(8), { assignment_proof: 'drive:plan' });
    data.sources.push({ source_key: 'drive:plan', kind: 'document', service: 'drive', uri: 'u' });
    const [q] = openQuestions(stalePlans(data, now, true), 'progress');
    expect(q.basis_links).toEqual(['drive:plan']);
    expect(q.evidence).toMatchObject([{ source_key: 'drive:plan', service: 'drive', uri: 'u' }]);
  });

  it('uses the confirmed plan date first', () => {
    const out = stalePlans(planned(daysAgo(30), { plan_confirmed_at: daysAgo(2) }), now, true);
    expect(out.reviews).toHaveLength(0);
  });

  it('answered by evidence', () => {
    const asked = stalePlans(planned(daysAgo(8)), now, true);
    asked.tasks.find((t) => t.task_id === 'p1')!.status = 'in_progress';
    const out = stalePlans(asked, now, true);
    expect(openQuestions(out, 'progress')).toHaveLength(0);
    expect(out.reviews[0]).toMatchObject({ status: 'resolved', decision: '근거 확인' });
  });
});

describe('close candidates', () => {
  it('oneoff idle 14 days becomes closing', () => {
    const data = base();
    data.worklogs.push({
      worklog_id: 'w2',
      task_id: 't3',
      project_id: 'B',
      title: '정리',
      performed_at: daysAgo(15),
    });
    const out = closeCandidates(data, now);
    expect(out.projects.find((p) => p.project_id === 'B')?.state).toBe('closing');
    expect(out.projects.find((p) => p.project_id === 'A')?.state).toBe('active');
    expect(openQuestions(out, 'close-project')).toMatchObject([{ subject_id: 'B' }]);
    data.links.push({
      link_id: 'l',
      target_type: 'task',
      target_id: 't3',
      evidence_key: 'k',
      status: 'confirmed',
    });
    expect(openQuestions(closeCandidates(data, now), 'close-project')[0].basis_links).toEqual([
      'k',
    ]);
    expect(openQuestions(closeCandidates(out, now), 'close-project')).toHaveLength(1);
  });

  it('takes the last work day only from dated worklogs that are not hidden', () => {
    const data = base();
    data.worklogs.push(
      { worklog_id: 'w2', task_id: 't3', project_id: 'B', title: '정리', performed_at: daysAgo(15) },
      // An undated record and a hidden worklog are not recent work.
      {
        worklog_id: 'w3',
        task_id: 't3',
        project_id: 'B',
        title: '날짜 모름',
        performed_at: daysAgo(1),
        performed_at_precision: 'unknown',
      },
      { worklog_id: 'w4', task_id: 't3', project_id: 'B', title: '숨김', performed_at: daysAgo(2) },
    );
    data.suppressions.push({
      suppression_id: 's',
      target_type: 'worklog',
      target_id: 'w4',
      hidden: true,
      released_at: null,
    });
    const out = closeCandidates(data, now);
    expect(out.projects.find((p) => p.project_id === 'B')?.state).toBe('closing');
    // Shown again, the hidden worklog is recent work and the project stays active.
    data.suppressions[0].released_at = now;
    expect(closeCandidates(data, now).projects.find((p) => p.project_id === 'B')?.state).toBe(
      'active',
    );
  });

  it('oneoff with all live tasks completed becomes closing', () => {
    const data = base();
    data.worklogs.push({
      worklog_id: 'w2',
      task_id: 't3',
      project_id: 'B',
      title: '정리',
      performed_at: daysAgo(2),
    });
    expect(closeCandidates(data, now).projects[1].state).toBe('active');
    data.tasks[2].status = 'completed';
    data.tasks.push({ task_id: 't4', project_id: 'B', title: '취소됨', status: 'cancelled' });
    expect(closeCandidates(data, now).projects[1].state).toBe('closing');
  });
});

describe('round scope', () => {
  it('collects projects changed by this round only', () => {
    const data = base();
    data.runs.push(
      { run_id: 'old', trigger: 'team_auto', collected_at: daysAgo(3) },
      { run_id: 'new', trigger: 'team_auto', collected_at: daysAgo(0) },
    );
    data.history.push(
      { entity_type: 'tasks', entity_id: 't3', run_id: 'old' },
      { entity_type: 'tasks', entity_id: 't1', run_id: 'new' },
      { entity_type: 'projects', entity_id: 'A', run_id: 'new' },
    );
    expect(roundProjects(data, daysAgo(1))).toEqual(['A']);
    data.worklogs.push({ worklog_id: 'recent', task_id: 't3' });
    data.history.push({ entity_type: 'worklogs', entity_id: 'recent', run_id: 'new' });
    expect(roundProjects(data, daysAgo(1))).toEqual(['A', 'B']);
    expect(roundProjects(data, null)).toEqual([]);
  });

  it('leaves an empty or unchanged dataset untouched', async () => {
    const empty = {} as Snapshot;
    expect(await consolidate(empty, [], now, true)).toBe(empty);
    model.mockResolvedValue({ actions: [] });
    const data = base();
    expect(await consolidate(data, ['A'], now, true)).toBe(data);
  });
});

describe('large project consolidation', () => {
  function large() {
    const data = base();
    data.tasks = Array.from({ length: 620 }, (_, i) => ({
      task_id: 't' + i, project_id: 'A', title: '항목' + i, status: 'in_progress',
    }));
    data.tasks[619].title = '온도계 검수 초안';
    data.tasks[410].title = '온도계 검수';
    data.worklogs.push({ worklog_id: 'active', task_id: 't619' });
    data.history.push({ entity_type: 'worklogs', entity_id: 'active' });
    return data;
  }

  it('includes changed work and a relevant peer, rotates even on empty responses', async () => {
    let data = large();
    const seen = new Set<string>();
    model.mockResolvedValue({ actions: [] });
    for (let i = 0; i < 31; i++) {
      data = await consolidate(data, ['A'], now, false);
      const project = model.mock.lastCall![1].projects[0];
      const ids: string[] = project.tasks.map((t: { id: string }) => t.id);
      expect(ids).toHaveLength(60);
      expect(ids).toContain('t619');
      expect(ids).toContain('t410');
      for (const id of ids) seen.add(id);
    }
    expect(seen.size).toBe(620);
    expect(model).toHaveBeenCalledTimes(31);
  });

  it('only asks about visible, confident groups and caps pending questions', async () => {
    model.mockResolvedValue({ actions: [
      action({ type: 'merge_tasks', ids: ['t619'], into: 't401' }),
      action({ type: 'merge_tasks', ids: ['t401'], into: 't619' }),
      action({ type: 'merge_projects', ids: ['A'], into: 'B' }),
      action({ type: 'merge_tasks', ids: ['t2'], into: 't1', confidence: 0.6 }),
      ...[3, 5, 7, 9].map((i) => action({ type: 'merge_tasks', ids: ['t'+i], into: 't'+(i+1) })),
    ] });
    const data = large();
    const out = await consolidate(data, ['A'], now, false);
    expect(out.tasks).toEqual(data.tasks);
    expect(out.projects).toEqual(data.projects);
    expect(out.reviews.map((r) => r.subject_id)).toEqual(['t3', 't5', 't7']);
    expect((await consolidate(out, ['A'], now, false)).reviews).toEqual(out.reviews);
  });

  it('rejects both directions of a project merge with a large project seen only by name', async () => {
    const data = large();
    data.tasks.push({ task_id: 'small', project_id: 'B', status: 'in_progress' });
    for (const [from, into] of [['A', 'B'], ['B', 'A']]) {
      model.mockResolvedValue({ actions: [action({ type: 'merge_projects', ids: [from], into })] });
      expect(await consolidate(data, ['B'], now, false)).toEqual(data);
    }
  });

  it('asks instead of merging a human-edited task, even on a confident merge', async () => {
    const data = base();
    data.history.push({ entity_type: 'tasks', entity_id: 't1', actor_id: 'person',
      before: { title: '자료' }, after: { title: '연말 리뷰 자료' } });
    model.mockResolvedValue({ actions: [action({ type: 'merge_tasks', ids: ['t1'], into: 't2' })] });
    const out = await consolidate(data, ['A'], now, false);
    expect(out.tasks).toEqual(data.tasks);
    expect(out.worklogs).toEqual(data.worklogs);
    expect(out.autoActions ?? []).toHaveLength(0);
    expect(openQuestions(out, 'attribution')).toMatchObject([
      { subject_id: 't1', proposed_action: { type: 'merge_tasks', ids: ['t1'], into: 't2' } },
    ]);
    // Asked once: the next round keeps the same question.
    expect(openQuestions(await consolidate(out, ['A'], now, false), 'attribution')).toHaveLength(1);
  });
});
