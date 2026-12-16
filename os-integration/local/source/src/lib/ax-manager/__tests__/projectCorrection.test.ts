import { describe, expect, it } from 'vitest';
import { guarded, type Row, type Snapshot } from '../autoJudgment';

const { correct } = require('../upstream/server/core/correction.cjs');
const { makeView } = require('../upstream/server/core/view.cjs');

const now = '2026-12-14T00:00:00Z';
const base = () => ({
  runs: [{ run_id: 'r1', state: 'complete' }],
  persons: [{ person_id: 'p-kim', display_name: '김' }],
  projects: [
    { project_id: 'P-a', name: '검색 실험', kind: 'core', purpose: '검색', aliases: ['search'], state: 'active', run_id: 'r1' },
    { project_id: 'P-b', name: '드라이브 이관', kind: 'ops', purpose: '', state: 'active', version: 3, run_id: 'r1' },
  ],
  tasks: [
    { task_id: 'T-1', project_id: 'P-a', title: '평가', assignee_id: 'p-kim', status: 'in_progress', run_id: 'r1' },
    { task_id: 'T-2', project_id: 'P-b', title: '이관', assignee_id: 'p-kim', status: 'in_progress', run_id: 'r1' },
  ],
  worklogs: [{ worklog_id: 'W-1', task_id: 'T-1', project_id: 'P-a', title: '작업', performer_id: 'p-kim', performed_at: '2026-12-10', run_id: 'r1' }],
  links: [{ link_id: 'L-1', target_type: 'project', target_id: 'P-a', evidence_key: 'k', status: 'confirmed', run_id: 'r1' }],
  reviews: [{ review_id: 'R-1', subject_type: 'project', subject_id: 'P-a', status: 'open', kind: 'new-project', run_id: 'r1' }],
  sources: [],
  sourceEvents: [],
  history: [] as Record<string, unknown>[],
});
const run = (data: object, input: object, role = 'admin', id = 'c1') =>
  correct(data, input, 'p-kim', id, now, false, role);
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { code: string; status: number }).code + '/' + (e as { status: number }).status;
  }
  return 'ok';
};

describe('project correction (admin)', () => {
  it('creates an hq project with defaults and a human history entry', () => {
    const { dataset, result } = run(base(), { entity: 'project', op: 'create', version: 0, fields: { name: ' 본부 과제 ', kind: 'hq', goal: '목표' } }, 'admin', 'P-new');
    expect(result).toEqual({ ok: true, id: 'P-new', version: 1 });
    const row = dataset.projects.find((p: Row) => p.project_id === 'P-new');
    expect(row).toMatchObject({ name: '본부 과제', kind: 'hq', purpose: '목표', state: 'active', lifecycle: 'oneoff', version: 1, created_by: 'p-kim' });
    expect(dataset.history.at(-1)).toMatchObject({ entity_type: 'projects', entity_id: 'P-new', actor_id: 'p-kim', before: null });
    // Automatic judgment must not overwrite what the admin set.
    expect(guarded(dataset as Snapshot, row, 'projects', 'kind')).toBe(true);
    expect(guarded(dataset as Snapshot, row, 'projects', 'name')).toBe(true);
    const ops = run(base(), { entity: 'project', op: 'create', version: 0, fields: { name: '운영', kind: 'ops' } }, 'admin', 'P-ops');
    expect(ops.dataset.projects.at(-1)).toMatchObject({ lifecycle: 'ongoing', purpose: '' });
  });

  it('the view shows kind, version, goal and aliases', () => {
    const view = makeView(run(base(), { entity: 'project', op: 'create', version: 0, fields: { name: '본부', kind: 'hq' } }, 'admin', 'P-hq').dataset);
    expect(view.projects.find((p: Row) => p.id === 'P-hq')).toMatchObject({ kind: 'hq', version: 1, goal: '', aliases: [] });
    expect(view.projects.find((p: Row) => p.id === 'P-a')).toMatchObject({ kind: 'core', version: 1, goal: '검색', aliases: ['search'] });
  });

  it('rename keeps the old name as an alias without duplicates', () => {
    let data: ReturnType<typeof base> = run(base(), { entity: 'project', op: 'update', id: 'P-a', version: 1, fields: { name: '문서 검색', kind: 'hq', goal: '새 목표' } }).dataset;
    let p = data.projects.find((r) => r.project_id === 'P-a')!;
    expect(p).toMatchObject({ name: '문서 검색', kind: 'hq', purpose: '새 목표', version: 2, aliases: ['search', '검색 실험'] });
    expect(guarded(data as unknown as Snapshot, p, 'projects', 'kind')).toBe(true);
    // Renaming back to an alias removes it from the aliases; a case-only change adds nothing.
    data = run(data, { entity: 'project', op: 'update', id: 'P-a', version: 2, fields: { name: 'SEARCH' } }).dataset;
    p = data.projects.find((r) => r.project_id === 'P-a')!;
    expect(p).toMatchObject({ name: 'SEARCH', aliases: ['검색 실험', '문서 검색'], version: 3 });
    data = run(data, { entity: 'project', op: 'update', id: 'P-a', version: 3, fields: { name: 'search' } }).dataset;
    expect(data.projects.find((r) => r.project_id === 'P-a')!.aliases).toEqual(['검색 실험', '문서 검색']);
  });

  it('merge moves tasks, worklogs, links and reviews and keeps names as aliases', () => {
    const { dataset, result } = run(base(), { entity: 'project', op: 'merge', id: 'P-a', version: 1, fields: { into: 'P-b' } });
    expect(result).toMatchObject({ ok: true, id: 'P-a', version: 2, into: 'P-b' });
    expect(dataset.tasks.map((t: Row) => t.project_id)).toEqual(['P-b', 'P-b']);
    expect(dataset.worklogs[0].project_id).toBe('P-b');
    expect(dataset.links[0].target_id).toBe('P-b');
    expect(dataset.reviews[0].subject_id).toBe('P-b');
    expect(dataset.projects.find((p: Row) => p.project_id === 'P-b')).toMatchObject({ aliases: ['검색 실험', 'search'], version: 4 });
    expect(dataset.projects.find((p: Row) => p.project_id === 'P-a').merged_into).toBe('P-b');
    expect(dataset.history.every((h: Row) => h.actor_id === 'p-kim')).toBe(true);
    // Merged projects are not shown and cannot be targets or edited again.
    expect(makeView(dataset).projects.map((p: Row) => p.id)).toEqual(['P-b']);
    expect(code(() => run(dataset, { entity: 'project', op: 'merge', id: 'P-a', version: 2, fields: { into: 'P-b' } }))).toBe('project_merged/409');
    expect(code(() => run(dataset, { entity: 'task', op: 'update', id: 'T-1', version: 2, fields: { project_id: 'P-a' } }))).toBe('project_missing/404');
  });

  it('merge follows merged_into to the survivor and rejects self, missing or already merged', () => {
    const data = base();
    data.projects.push({ project_id: 'P-c', name: '옛 이름', kind: 'core', purpose: '', state: 'active', merged_into: 'P-b', run_id: 'r1' } as never);
    expect(run(data, { entity: 'project', op: 'merge', id: 'P-a', version: 1, fields: { into: 'P-c' } }).result.into).toBe('P-b');
    expect(code(() => run(data, { entity: 'project', op: 'merge', id: 'P-a', version: 1, fields: { into: 'P-a' } }))).toBe('merge_into_self/400');
    expect(code(() => run(data, { entity: 'project', op: 'merge', id: 'P-b', version: 3, fields: { into: 'P-c' } }))).toBe('merge_into_self/400');
    expect(code(() => run(data, { entity: 'project', op: 'merge', id: 'P-a', version: 1, fields: { into: 'P-x' } }))).toBe('merge_target_missing/404');
    expect(code(() => run(data, { entity: 'project', op: 'merge', id: 'P-c', version: 1, fields: { into: 'P-a' } }))).toBe('project_merged/409');
    expect(code(() => run(data, { entity: 'project', op: 'merge', id: 'P-a', version: 1, fields: {} }))).toBe('required_field/400');
  });

  it('validates kind, name and goal', () => {
    const create = (fields: object) => () => run(base(), { entity: 'project', op: 'create', version: 0, fields });
    expect(code(create({ name: 'x', kind: 'team' }))).toBe('invalid_enum/400');
    expect(code(create({ name: 'x' }))).toBe('required_field/400');
    expect(code(create({ name: '  ', kind: 'core' }))).toBe('length_limit/400');
    expect(code(create({ name: 'x'.repeat(81), kind: 'core' }))).toBe('length_limit/400');
    expect(code(create({ name: 'x', kind: 'core', goal: 'g'.repeat(201) }))).toBe('length_limit/400');
    expect(code(create({ name: '드라이브 이관', kind: 'core' }))).toBe('duplicate_name/409');
    expect(code(create({ name: 'x', kind: 'core', owner: 'p-kim' }))).toBe('invalid_field/400');
    expect(code(() => run(base(), { entity: 'project', op: 'update', id: 'P-a', version: 1, fields: { name: '드라이브 이관' } }))).toBe('duplicate_name/409');
    expect(code(() => run(base(), { entity: 'project', op: 'remove', id: 'P-a', version: 1, fields: {} }))).toBe('invalid_operation/400');
  });

  it('requires an admin', () => {
    const input = { entity: 'project', op: 'create', version: 0, fields: { name: 'x', kind: 'core' } };
    expect(code(() => run(base(), input, 'member'))).toBe('admin_required/403');
    expect(code(() => correct(base(), input, 'p-kim', 'c1', now))).toBe('admin_required/403');
  });

  it('checks the version like tasks', () => {
    expect(code(() => run(base(), { entity: 'project', op: 'update', id: 'P-b', version: 1, fields: { goal: 'x' } }))).toBe('version_conflict/409');
    expect(code(() => run(base(), { entity: 'project', op: 'create', version: 1, fields: { name: 'x', kind: 'core' } }))).toBe('version_conflict/409');
    expect(code(() => run(base(), { entity: 'project', op: 'update', id: 'P-z', version: 1, fields: { goal: 'x' } }))).toBe('not_found/404');
    expect(run(base(), { entity: 'project', op: 'update', id: 'P-b', version: 3, fields: { goal: 'x' } }).result.version).toBe(4);
  });
});
