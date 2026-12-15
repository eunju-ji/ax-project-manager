import { describe, expect, it } from 'vitest';

const { correct } = require('../upstream/server/core/correction.cjs');
const { makeView } = require('../upstream/server/core/view.cjs');

const now = '2026-12-15T00:00:00Z';
const base = () => ({
  runs: [{ run_id: 'r1', state: 'complete' }],
  persons: [
    { person_id: 'person-os-u1', display_name: 'Haneul Kim' },
    { person_id: 'p-kim', display_name: '김하늘', aliases: ['하늘'], run_id: 'r1' },
    { person_id: 'p-park', display_name: '박도윤', version: 2, run_id: 'r1' },
  ],
  workspacePersons: [{ user_id: 'u1', person_id: 'person-os-u1' }],
  projects: [{ project_id: 'P-a', name: '검색', kind: 'core', state: 'active', run_id: 'r1' }],
  tasks: [
    { task_id: 'T-1', project_id: 'P-a', title: '평가', assignee_id: 'p-kim', status: 'in_progress', run_id: 'r1' },
    { task_id: 'T-2', project_id: 'P-a', title: '정리', assignee_id: 'p-park', assigned_person_ids: ['p-park', 'p-kim', 'person-os-u1'], status: 'in_progress', run_id: 'r1' },
  ],
  worklogs: [
    { worklog_id: 'W-1', task_id: 'T-1', project_id: 'P-a', title: '작업', performer_id: 'p-kim', performed_at: '2026-12-10', run_id: 'r1' },
    { worklog_id: 'W-2', task_id: 'T-2', project_id: 'P-a', title: '작업', performer_id: 'p-park', performed_at: '2026-12-11', run_id: 'r1' },
  ],
  links: [],
  reviews: [],
  sources: [],
  sourceEvents: [],
  history: [] as Record<string, unknown>[],
});
const run = (data: object, input: object, role = 'admin') => correct(data, input, 'u-admin', 'c1', now, false, role);
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { code: string }).code + '/' + (e as { status: number }).status;
  }
  return 'ok';
};
type D = Omit<ReturnType<typeof base>, 'persons'> & { persons: Record<string, unknown>[] };
const person = (d: D, id: string) => d.persons.find((p) => p.person_id === id)!;

describe('person correction (admin)', () => {
  it('merges tasks, assignments, worklogs and names into the target', () => {
    const { dataset, result } = run(base(), { entity: 'person', op: 'merge', id: 'p-kim', version: 1, fields: { into: 'p-park' } });
    const d = dataset as D;
    expect(result).toMatchObject({ ok: true, id: 'p-kim', into: 'p-park' });
    expect(person(d, 'p-kim').merged_into).toBe('p-park');
    expect(person(d, 'p-park').aliases).toEqual(['김하늘', '하늘']);
    expect(person(d, 'p-park').version).toBe(3);
    expect(d.tasks.find((t) => t.task_id === 'T-1')!.assignee_id).toBe('p-park');
    expect(d.tasks.find((t) => t.task_id === 'T-2')!.assigned_person_ids).toEqual(['p-park', 'person-os-u1']);
    expect(d.worklogs.every((w) => w.performer_id === 'p-park')).toBe(true);
    const h = d.history;
    expect(h.length).toBeGreaterThan(0);
    expect(h.every((e) => e.actor_id === 'u-admin' && e.reason === 'human person merge')).toBe(true);
    expect(h.filter((e) => e.entity_type === 'persons').map((e) => e.entity_id).sort()).toEqual(['p-kim', 'p-park']);
    const view = makeView(d).correctionData.persons;
    expect(view.map((p: { id: string }) => p.id)).toEqual(['person-os-u1', 'p-park']);
    expect(view[1]).toMatchObject({ name: '박도윤', aliases: ['김하늘', '하늘'], version: 3, connected: false, tasks: 2, worklogs: 2 });
    expect(view[0]).toMatchObject({ connected: true, tasks: 1, worklogs: 0 });
  });

  it('keeps the connected person when it is merged into an unconnected one', () => {
    const { dataset, result } = run(base(), { entity: 'person', op: 'merge', id: 'person-os-u1', version: 1, fields: { into: 'p-kim' } });
    const d = dataset as D;
    expect(result).toMatchObject({ ok: true, id: 'p-kim', into: 'person-os-u1' });
    expect(person(d, 'p-kim').merged_into).toBe('person-os-u1');
    expect(person(d, 'person-os-u1').merged_into).toBeUndefined();
    expect(person(d, 'person-os-u1').aliases).toEqual(['김하늘', '하늘']);
    expect(d.tasks.find((t) => t.task_id === 'T-1')!.assignee_id).toBe('person-os-u1');
    expect(d.tasks.find((t) => t.task_id === 'T-2')!.assigned_person_ids).toEqual(['p-park', 'person-os-u1']);
    expect(d.workspacePersons).toEqual([{ user_id: 'u1', person_id: 'person-os-u1' }]);
  });

  it('moves workspacePersons when two connected records are merged', () => {
    const data = base();
    data.persons.push({ person_id: 'person-os-u2', display_name: 'Kim' });
    data.workspacePersons.push({ user_id: 'u2', person_id: 'person-os-u2' });
    const { dataset } = run(data, { entity: 'person', op: 'merge', id: 'person-os-u2', version: 1, fields: { into: 'person-os-u1' } });
    expect((dataset as D).workspacePersons.map((m) => m.person_id)).toEqual(['person-os-u1', 'person-os-u1']);
  });

  it('follows the merge chain of the target', () => {
    const first = run(base(), { entity: 'person', op: 'merge', id: 'p-park', version: 2, fields: { into: 'p-kim' } }).dataset;
    const { result } = run(first, { entity: 'person', op: 'merge', id: 'person-os-u1', version: 1, fields: { into: 'p-park' } });
    // p-park → p-kim, and the connected person survives.
    expect(result).toMatchObject({ id: 'p-kim', into: 'person-os-u1' });
  });

  it('rejects members, self, missing and already merged records', () => {
    expect(code(() => run(base(), { entity: 'person', op: 'merge', id: 'p-kim', version: 1, fields: { into: 'p-park' } }, 'member'))).toBe('admin_required/403');
    expect(code(() => run(base(), { entity: 'person', op: 'update', id: 'p-kim', version: 1, fields: { name: 'x' } }, 'member'))).toBe('admin_required/403');
    expect(code(() => run(base(), { entity: 'person', op: 'merge', id: 'p-kim', version: 1, fields: { into: 'p-kim' } }))).toBe('merge_into_self/400');
    expect(code(() => run(base(), { entity: 'person', op: 'merge', id: 'p-kim', version: 1, fields: { into: 'p-none' } }))).toBe('merge_target_missing/404');
    expect(code(() => run(base(), { entity: 'person', op: 'merge', id: 'p-none', version: 1, fields: { into: 'p-kim' } }))).toBe('not_found/404');
    const merged = run(base(), { entity: 'person', op: 'merge', id: 'p-kim', version: 1, fields: { into: 'p-park' } }).dataset;
    expect(code(() => run(merged, { entity: 'person', op: 'merge', id: 'p-kim', version: 2, fields: { into: 'p-park' } }))).toBe('person_merged/409');
    // A target merged into the source resolves to the source itself.
    expect(code(() => run(merged, { entity: 'person', op: 'merge', id: 'p-park', version: 3, fields: { into: 'p-kim' } }))).toBe('merge_into_self/400');
    expect(code(() => run(base(), { entity: 'person', op: 'merge', id: 'p-park', version: 1, fields: { into: 'p-kim' } }))).toBe('version_conflict/409');
    expect(code(() => run(base(), { entity: 'person', op: 'merge', id: 'p-kim', version: 1, fields: { into: 'p-park', name: 'x' } }))).toBe('invalid_field/400');
    expect(code(() => run(base(), { entity: 'person', op: 'create', version: 0, fields: { name: 'x' } }))).toBe('invalid_operation/400');
  });

  it('renames a person and keeps the old name as an alias', () => {
    const { dataset, result } = run(base(), { entity: 'person', op: 'update', id: 'p-kim', version: 1, fields: { name: ' 김하늘B ' } });
    const p = person(dataset as D, 'p-kim');
    expect(result).toEqual({ ok: true, id: 'p-kim', version: 2 });
    expect(p.display_name).toBe('김하늘B');
    expect(p.aliases).toEqual(['하늘', '김하늘']);
    const h = (dataset as D).history.at(-1)!;
    expect(h).toMatchObject({ entity_type: 'persons', entity_id: 'p-kim', actor_id: 'u-admin', reason: 'human person update' });
    expect(code(() => run(base(), { entity: 'person', op: 'update', id: 'p-kim', version: 1, fields: { name: ' ' } }))).toBe('length_limit/400');
    expect(code(() => run(base(), { entity: 'person', op: 'update', id: 'person-os-u1', version: 1, fields: { name: 'x' } }))).toBe('person_connected/409');
  });
});
