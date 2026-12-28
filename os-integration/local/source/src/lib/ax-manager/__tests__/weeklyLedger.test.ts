import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../manualLedger';
import { mergeTasks } from '../projectOps';

const day = '2026-12-09T02:00:00Z';
const ledger = (): Snapshot =>
  ({
    projects: [
      {
        project_id: 'mig',
        name: '공유 드라이브 이관',
        kind: 'ops',
        locations: ['drive:shared-1/folder-mig'],
      },
      { project_id: 'lab', name: '사내 문서 검색 실험', kind: 'core', locations: [] },
    ],
    tasks: [
      {
        task_id: 'T-mig-13',
        project_id: 'mig',
        title: '1·3팀 공유 드라이브 이관 완료',
        status: 'in_progress',
        due_date: '2026-12-04',
      },
      { task_id: 'T-mig-2', project_id: 'mig', title: '2팀 공유 드라이브 이관 완료', status: 'completed' },
    ],
    persons: [],
    worklogs: [],
    sources: [],
    sourceEvents: [],
    runs: [],
    reviews: [],
    links: [],
    history: [],
    suppressions: [],
  }) as unknown as Snapshot;

describe('merge', () => {
  it('moves work and evidence to the surviving task and starts it', () => {
    const data = ledger();
    data.tasks.push({
      task_id: 'T-plan',
      project_id: 'mig',
      title: '이관 계획',
      status: 'planned',
      start_date: '2026-11-24',
    });
    data.tasks[0].status = 'planned';
    data.worklogs.push({ worklog_id: 'W-1', task_id: 'T-plan', performed_at: '2026-11-25' });
    data.links.push(
      { link_id: 'L-1', target_type: 'task', target_id: 'T-plan', evidence_key: 'drive:a' },
      { link_id: 'L-2', target_type: 'task', target_id: 'T-plan', evidence_key: 'drive:b' },
      { link_id: 'L-3', target_type: 'task', target_id: 'T-mig-13', evidence_key: 'drive:b' },
    );
    const out = mergeTasks(data, ['T-plan'], 'T-mig-13', 'person-1', day);
    expect(out.worklogs[0].task_id).toBe('T-mig-13');
    expect(out.links.find((l) => l.link_id === 'L-1')!.target_id).toBe('T-mig-13');
    expect(out.links.find((l) => l.link_id === 'L-2')!.target_id).toBe('T-plan');
    const target = out.tasks.find((t) => t.task_id === 'T-mig-13')!;
    expect(target).toMatchObject({ status: 'in_progress', start_date: '2026-11-24' });
    expect(out.tasks.find((t) => t.task_id === 'T-plan')!.merged_into).toBe('T-mig-13');
  });
});
