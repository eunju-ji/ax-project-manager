import { describe, expect, it, vi } from 'vitest';
import { parseGoogleRows } from '../googleTaskRows';
import { sheetId, sheetUrl } from '../sheetLocation';

vi.mock('@/lib/db/withUserScope', () => ({ withUserScope: vi.fn() }));
vi.mock('../work', () => ({ workspaceData: vi.fn() }));
import { mergeTeamWork, type ImportedTask } from '../importWork';

const actor = { id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', name: '팀원 A' };
const now = '2026-11-30T09:00:00Z';
const empty = () => ({
  projects: [],
  persons: [],
  tasks: [],
  worklogs: [],
  runs: [],
  sources: [],
  links: [],
  sourceEvents: [],
  reviews: [],
  history: [],
});
const headers = [
  '프로젝트',
  '할 일',
  '담당자',
  '단계',
  '시작일',
  '마감일',
  '상태',
  '완료 기준',
  '최근 작업일',
  '완료일',
  '완료 근거',
  '태스크 ID',
];
const google: ImportedTask = {
  provider: 'google',
  sourceId: sheetId + '/1/task-1',
  title: '작업 기획',
  projectName: '공통 프로젝트',
  assignee: 'mail@example.org',
  assigneeIsActor: true,
  url: sheetUrl + '/edit#gid=1',
};
const github: ImportedTask = {
  ...google,
  provider: 'github',
  sourceId: 'issue-node-1',
  assignee: 'octocat',
  url: 'https://github.com/example/work/issues/1',
};

describe('AX team import', () => {
  it('requires the Google task identity and evidence link to refer to the designated workbook', () => {
    for (const row of [
      { ...google, sourceId: 'other/1/task-1' },
      { ...google, url: 'https://docs.google.com/spreadsheets/d/other/edit#gid=1' },
    ])
      expect(() => mergeTeamWork(empty(), [row], actor, now)).toThrow('관리장');
  });
  it('links two providers and the same person without exchanging credentials or mixing source types', () => {
    const { data, added } = mergeTeamWork(empty(), [google, github], actor, now);
    expect(added).toBe(2);
    expect(data.projects).toHaveLength(1);
    expect(data.tasks[0].assignee_id).toBe(data.tasks[1].assignee_id);
    expect(data.persons).toEqual([
      { person_id: 'person-os-' + actor.id, display_name: actor.name },
    ]);
    const { makeView } = require('../upstream/server/core/view.cjs');
    const view = makeView(data);
    expect(view.projects[0].tasks).toHaveLength(2);
    expect(view.projects[0].files.map((f: { source: string }) => f.source).sort()).toEqual([
      'GitHub',
      'Google Drive',
    ]);
    expect(data.history.every((change) => change.actor_id === actor.id)).toBe(true);
  });
  it('keeps unverified assignees unassigned, including namesakes of the connected reader', () => {
    const tasks = [google, github].map((t) => ({
      ...t,
      assigneeIsActor: false,
      assignee: actor.name,
    }));
    const { data } = mergeTeamWork(empty(), tasks, actor, now);
    expect(data.tasks.map((task) => task.assignee_id)).toEqual(['unknown', 'unknown']);
    expect(data.persons).toEqual([]);
  });

  it('fills an original unassigned import only when its actual assignee shares it later', () => {
    const first = mergeTeamWork(empty(), [{ ...github, assigneeIsActor: false }], actor, now);
    const owner = { id: 'second', name: '담당 팀원' };
    const next = mergeTeamWork(first.data, [github], owner, now);
    expect(next).toMatchObject({
      added: 0,
      enriched: true,
      data: {
        tasks: [{ assignee_id: 'person-os-second', version: 2 }],
        persons: [{ person_id: 'person-os-second', display_name: owner.name }],
      },
    });
    expect(mergeTeamWork(next.data, [github], owner, now).enriched).toBe(false);
    first.data.history.push({
      entity_type: 'tasks',
      entity_id: first.data.tasks[0].task_id,
      result: 'applied',
      after: { assignee_id: 'unknown' },
      actor_id: actor.id,
    });
    expect(mergeTeamWork(first.data, [github], owner, now).enriched).toBe(false);
  });
  it('preserves human edits and deletions across users and provider retries', () => {
    const { data } = mergeTeamWork(empty(), [google, github], actor, now);
    data.tasks[0].title = '사람이 수정함';
    data.tasks.splice(1, 1);
    const next = mergeTeamWork(data, [google, github], { id: 'user-b', name: '팀원 B' }, now);
    expect(next.added).toBe(0);
    expect(next.skipped).toBe(2);
    expect(next.data.tasks).toHaveLength(1);
    expect(next.data.tasks[0].title).toBe('사람이 수정함');
  });
  it('never selects missing/duplicate task ids, and detects changed content before sharing', () => {
    const first = [
      'P',
      '공유할 행',
      'Mail@Example.Org',
      '기획',
      45958,
      '2026. 12. 01',
      '진행 중',
      '기준',
      '',
      '',
      '',
      'T-1',
    ];
    const row = (id: string) => ['P', '다른 행', '', '', '', '', '', '', '', '', '', id];
    const result = parseGoogleRows(
      [headers, first, row(''), row('T-2'), row('T-2'), []],
      45,
      'mail@example.org',
    );
    expect(result.omitted).toBe(3);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].task).toMatchObject({
      assigneeIsActor: true,
      projectName: 'P',
      dueDate: '2026-12-01',
    });
    const changed = [...first];
    changed[1] = '변경된 행';
    expect(parseGoogleRows([headers, changed], 45, 'mail@example.org').items[0].selection).not.toBe(
      result.items[0].selection,
    );
    expect(() => parseGoogleRows([headers.slice(0, 8)], 45, 'mail@example.org')).toThrow('열 제목');
  });
});
