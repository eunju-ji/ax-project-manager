import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../manualLedger';
import { mergeProjects, mergeTasks, moveTask, renameTask, setProjectState } from '../projectOps';

const now = '2026-12-09T00:00:00Z';
const base = (): Snapshot =>
  ({
    projects: [
      { project_id: 'A', name: '옛 이름', aliases: ['별칭'], state: 'active', lifecycle: 'oneoff' },
      { project_id: 'B', name: '새 이름', aliases: [], state: 'active', lifecycle: 'oneoff' },
    ],
    tasks: [
      { task_id: 't1', project_id: 'A', title: '하나', summary: 's' },
      { task_id: 't2', project_id: 'A', title: '둘' },
    ],
    persons: [],
    worklogs: [],
    sources: [],
    sourceEvents: [],
    runs: [],
    reviews: [{ review_id: 'r1', subject_type: 'project', subject_id: 'A' }],
    links: [{ link_id: 'l1', target_type: 'project', target_id: 'A' }],
    history: [],
    suppressions: [],
    autoProjectSignals: [{ name: '옛 이름', type: 'goal', key: 'k', revision: '1' }],
  }) as unknown as Snapshot;

describe('project ops', () => {
  it('mergeProjects moves children and records alias', () => {
    const input = base();
    const out = mergeProjects(input, 'A', 'B', 'person-1', now);
    expect(input.tasks[0].project_id).toBe('A');
    expect(out.tasks.map((t) => t.project_id)).toEqual(['B', 'B']);
    expect(out.tasks.map((t) => t.task_id)).toEqual(['t1', 't2']);
    expect(out.links[0].target_id).toBe('B');
    expect(out.reviews[0].subject_id).toBe('B');
    expect(out.autoProjectSignals![0].name).toBe('새 이름');
    expect(out.projects[0].merged_into).toBe('B');
    expect(out.projects[1].aliases).toEqual(['옛 이름', '별칭']);
    expect(out.history.every((h) => h.actor_id === 'person-1')).toBe(true);
    expect(out.history.length).toBeGreaterThan(4);
  });

  it('preserves manual people across merges without turning authors or logs into assignments', () => {
    const input = base();
    Object.assign(input.tasks[0], { assignee_id: 'a', explicit_assignee_ids: ['a', 'b'] });
    Object.assign(input.tasks[1], { assignee_id: 'c', explicit_assignee_ids: ['c', 'b'] });
    input.tasks.push({ task_id: 't3', project_id: 'A', assignee_id: 'writer',
      auto_assignee_credit: { role: 'author' }, assigned_person_ids: ['writer', 'd'] });
    input.worklogs.push({ worklog_id: 'w', task_id: 't2', performer_id: 'e' });
    const out = mergeTasks(input, ['t2', 't3'], 't1', 'human', now);
    expect(out.tasks[0]).toMatchObject({ assignee_id: 'a', explicit_assignee_ids: ['a', 'b', 'c', 'd'],
      assigned_person_ids: ['a', 'b', 'c', 'd'] });
    expect(out.worklogs[0]).toMatchObject({ task_id: 't1', performer_id: 'e' });
    Object.assign(input.projects[0], { owner_ids: ['a', 'b'] });
    input.projects[1].owner_id = 'b';
    expect(mergeProjects(input, 'A', 'B', 'human', now).projects[1])
      .toMatchObject({ owner_id: 'b', owner_ids: ['b', 'a'] });
  });

  it('human-decided field is not overwritten', () => {
    const human = renameTask(base(), 't1', '사람 제목', '요약', 'person-1', now);
    expect(human.tasks[0].title).toBe('사람 제목');
    const auto = renameTask(human, 't1', '자동 제목', '자동 요약', 'system', now);
    expect(auto.tasks[0]).toMatchObject({ title: '사람 제목', summary: '요약' });
    const moved = moveTask(human, 't1', 'B', 'person-1', now);
    expect(moveTask(moved, 't1', 'A', 'system', now).tasks[0].project_id).toBe('B');
    expect(moveTask(moved, 't1', 'A', 'person-2', now).tasks[0].project_id).toBe('A');
    const merged = mergeTasks(base(), ['t2'], 't1', 'person-1', now);
    expect(merged.tasks[1].merged_into).toBe('t1');
  });

  it('mergeProjects rejects cycles and resolves merged targets', () => {
    const ab = mergeProjects(base(), 'A', 'B', 'person-1', now);
    expect(mergeProjects(ab, 'B', 'A', 'person-1', now)).toEqual(ab);
    const withC = structuredClone(ab);
    withC.projects.push({ project_id: 'C', name: '셋째', aliases: [], state: 'active' });
    const cIntoA = mergeProjects(withC, 'C', 'A', 'person-1', now);
    expect(cIntoA.projects[2].merged_into).toBe('B');
  });

  it('closing records closed_at and reopening is marked', () => {
    const closed = setProjectState(base(), 'A', 'closed', 'person-1', now, '완료');
    expect(closed.projects[0]).toMatchObject({ state: 'closed', closed_at: now, outcome: '완료' });
    const back = setProjectState(closed, 'A', 'active', 'person-1', '2026-12-10', undefined);
    expect(back.projects[0]).toMatchObject({ state: 'active', reopened_at: '2026-12-10' });
  });
});
