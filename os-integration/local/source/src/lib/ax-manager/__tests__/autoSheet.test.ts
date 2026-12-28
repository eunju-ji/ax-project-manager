import { sheetId } from '../sheetLocation';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockGoogle, str, type Cell } from './mockSheetService';
import { publishTeamSheet } from '../autoSheet';
import { projectSheet, tabNames } from '../autoSheetProjection';

function dataset() {
  return {
    demoAsOf: '2026-12-02',
    runs: [{ run_id: 'run', state: 'complete' }],
    projects: [{ project_id: 'P1', name: 'AX 포털', owner_id: 'me' }],
    persons: [{ person_id: 'me', display_name: '담당자' }],
    tasks: [
      {
        task_id: 'T1',
        project_id: 'P1',
        title: '=1+1',
        stage: '기획',
        status: 'in_progress',
        assignee_id: 'me',
        start_date: '2026-12-01',
        due_date: '2026-12-08',
        version: 2,
      },
    ],
    worklogs: [
      {
        worklog_id: 'W1',
        task_id: 'T1',
        run_id: 'run',
        title: '설계 검토',
        performer_id: 'me',
        performed_at: '2026-12-02',
        performed_at_precision: 'date',
      },
    ],
    sources: [
      {
        source_key: 'gmail:abc',
        kind: 'message',
        title: 'PRIVATE SUBJECT',
        service: 'gmail',
        uri: 'https://mail.google.com/mail/u/0/#all/id',
        availability: 'available',
      },
    ],
    links: [
      {
        link_id: 'L1',
        target_type: 'task',
        target_id: 'T1',
        evidence_type: 'source',
        evidence_key: 'gmail:abc',
        status: 'confirmed',
      },
    ],
    sourceEvents: [],
    reviews: [
      {
        review_id: 'R1',
        subject_type: 'task',
        subject_id: 'T1',
        kind: 'completion',
        status: 'open',
        proposal: '완료를 확인해 주세요.',
      },
    ],
    history: [
      {
        change_id: 'H1',
        entity_type: 'tasks',
        entity_id: 'T1',
        before: null,
        after: { title: '=1+1', project_id: 'P1', private_body: 'DO NOT WRITE' },
        actor_id: 'system',
        reason: '자동 판별',
      },
    ],
  };
}
afterEach(() => vi.unstubAllGlobals());
describe('native team sheet publisher', () => {
  it('rolls people up to tasks and projects but limits weekly names to actual work', () => {
    const data = dataset();
    data.persons.push({ person_id: 'other', display_name: '합성 나' });
    data.worklogs[0].performer_id = 'other';
    const sheet = projectSheet(data);
    expect(sheet['프로젝트 현황'][0].cells[2]).toBe('담당자, 합성 나');
    expect(sheet['태스크'][0].cells[2]).toBe('담당자, 합성 나');
    expect(sheet['작업 기록'][0].cells[1]).toBe('합성 나');
    expect(sheet['이번 주·다음 주'][0].cells[3]).toBe('합성 나');
    data.worklogs[0].performer_id = 'unknown';
    data.tasks[0].status = 'planned';
    const unassigned = projectSheet(data);
    expect(unassigned['작업 기록'][0].cells[1]).toBe('');
    expect(unassigned['태스크'][0].cells[6]).toBe('예정');
  });
  it('publishes safe unresolved classifications and the weekly plan even before a worklog exists', () => {
    const initial = dataset();
    const data = {
      ...initial,
      worklogs: [],
      tasks: initial.tasks.map((t) => ({ ...t, weekly_summary: '검토 회의 준비' })),
      reviews: [
        {
          review_id: 'R2',
          kind: 'classification',
          team_safe: true,
          subject_type: 'team',
          proposed_title: '도입 상담',
          proposed_project: '도입안',
          status: 'open',
          proposal: '어느 프로젝트에서 진행하는지 확인해 주세요.',
          version: 1,
        },
      ],
      autoProjectSignals: [{ key: 'private signal' }],
    };
    const projection = projectSheet(data);
    expect(projection['확인·정정'][0].cells.slice(0, 3)).toEqual([
      '도입안',
      '도입 상담',
      '어느 프로젝트에서 진행하는지 확인해 주세요.',
    ]);
    expect(projection['프로젝트 현황'][0].cells[5]).toBe('검토 회의 준비');
    expect(JSON.stringify(projection)).not.toContain('private signal');
    data.reviews[0].team_safe = false;
    expect(projectSheet(data)['확인·정정']).toHaveLength(0);
  });
  it('recovers the native ID after a user sorts only visible columns', async () => {
    const api = mockGoogle(),
      data = dataset();
    data.tasks.push({ ...data.tasks[0], task_id: 'T2', title: '두 번째' });
    await publishTeamSheet(data, 'access', sheetId);
    const rows = api.rows('태스크'),
      a = rows[3].values,
      b = rows[4].values;
    for (let col = 0; col < 14; col++) [a[col], b[col]] = [b[col], a[col]];
    data.tasks[0].title = '수정된 첫 업무';
    await publishTeamSheet(data, 'access', sheetId);
    expect(a[1].userEnteredValue?.stringValue).toBe('두 번째');
    expect(b[1].userEnteredValue?.stringValue).toBe('수정된 첫 업무');
    const count = api.post.mock.calls.length;
    await publishTeamSheet(data, 'access', sheetId);
    expect(api.post).toHaveBeenCalledTimes(count);
  });
  it('writes all seven native layouts with literal values and native dates, omitting private text; a retry is a no-op', async () => {
    const api = mockGoogle(),
      data = dataset();
    api.rows('태스크').push({ values: [str('팀원이 작성한 행')] });
    await publishTeamSheet(data, 'access', sheetId);
    for (const name of tabNames) expect(api.rows(name).length).toBeGreaterThan(3);
    const task = api.rows('태스크')[4].values;
    expect(task[1].userEnteredValue).toEqual({ stringValue: '=1+1' });
    expect(task[4].userEnteredValue?.numberValue).toBeGreaterThan(45000);
    expect(api.rows('태스크')[3].values[0]).toEqual(str('팀원이 작성한 행'));
    expect(api.rows('근거 목록')[3].values[4].userEnteredValue?.stringValue).toBe('Gmail');
    expect(JSON.stringify(api.post.mock.calls)).not.toMatch(
      /PRIVATE SUBJECT|DO NOT WRITE|formulaValue/,
    );
    await publishTeamSheet(data, 'access', sheetId);
    expect(api.post).toHaveBeenCalledTimes(1);
  });
  it('updates the same sorted row, preserves notes and custom columns, and reports edited cell conflicts', async () => {
    const api = mockGoogle(),
      data = dataset();
    await publishTeamSheet(data, 'access', sheetId);
    const rows = api.rows('태스크');
    rows.splice(3, 0, { values: [str('다른 행')] });
    const task = rows[4].values;
    task[1].note = '팀 메모';
    task[20] = str('별도 열');
    task[1].userEnteredFormat = { backgroundColor: { red: 1 } };
    data.tasks[0].title = '새 제목';
    await publishTeamSheet(data, 'access', sheetId);
    expect(task[1]).toMatchObject({
      note: '팀 메모',
      userEnteredValue: { stringValue: '새 제목' },
      userEnteredFormat: { backgroundColor: { red: 1 } },
    });
    expect(task[20]).toEqual(str('별도 열'));
    task[1] = str('시트에서 바뀐 제목');
    data.tasks[0].title = 'DB 제목';
    await expect(publishTeamSheet(data, 'access', sheetId)).rejects.toThrow('태스크 5행');
    expect(task[1]).toEqual(str('시트에서 바뀐 제목'));
  });
  it('clears only unchanged owned cells on deletion and preserves a review with a human request', async () => {
    const api = mockGoogle(),
      data = dataset();
    await publishTeamSheet(data, 'access', sheetId);
    api.rows('확인·정정')[3].values[6] = str('팀장 검토 요청');
    data.tasks = [];
    data.worklogs = [];
    data.reviews = [];
    await expect(publishTeamSheet(data, 'access', sheetId)).rejects.toThrow('확인·정정 4행');
    expect(api.rows('태스크')[3].values[1].userEnteredValue).toBeUndefined();
    expect(api.rows('확인·정정')[3].values[6]).toEqual(str('팀장 검토 요청'));
    expect(api.rows('확인·정정')[3].values[10].userEnteredValue?.stringValue).toBe('R1');
  });
  it('leaves an existing native weekly formula and its spill untouched', async () => {
    const api = mockGoogle(),
      data = dataset();
    const cell = {
      userEnteredValue: { formulaValue: "=FILTER('태스크'!A4:G,'태스크'!B4:B<>\u0022\u0022)" },
    };
    api.rows('이번 주·다음 주').push({ values: [cell] });
    await publishTeamSheet(data, 'access', sheetId);
    expect(api.rows('이번 주·다음 주')).toHaveLength(4);
    expect(api.rows('이번 주·다음 주')[3].values).toEqual([cell]);
    expect(api.rows('이번 주·다음 주')[2].values).toHaveLength(7);
  });
  it('reuses a previously imported native ID and leaves editable review inputs untouched', async () => {
    const api = mockGoogle(),
      data = dataset();
    const taskIndex = tabNames.indexOf('태스크');
    const digest = createHash('sha256')
      .update('google:' + sheetId + '/' + taskIndex + '/native-t')
      .digest('hex');
    data.tasks[0].task_id = 'T-import-' + digest;
    data.tasks[0].project_id = data.projects[0].project_id = 'P-import-proj';
    const existing: Cell[] = [];
    existing[11] = str('native-t');
    existing[12] = str('native-p');
    api.rows('태스크').push({ values: existing });
    const review: Cell[] = [];
    review[10] = str('R1');
    review[6] = str('직접 입력한 이유');
    api.rows('확인·정정').push({ values: review });
    data.reviews[0].subject_id = data.tasks[0].task_id;
    await publishTeamSheet(data, 'access', sheetId);
    expect(api.rows('태스크')).toHaveLength(4);
    expect(existing[11]).toEqual(str('native-t'));
    expect(api.rows('프로젝트 현황')[3].values[9].userEnteredValue?.stringValue).toBe('native-p');
    expect(review[6]).toEqual(str('직접 입력한 이유'));
    expect(review[11].userEnteredValue?.stringValue).toBe('native-t');
  });
  it('accepts legacy labels in place and rejects duplicate assignee columns before writing', async () => {
    const api = mockGoogle();
    api.rows('프로젝트 현황')[2].values[2] = str('책임자');
    api.rows('작업 기록')[2].values[1] = str('수행자');
    await publishTeamSheet(dataset(), 'access', sheetId);
    expect(api.rows('프로젝트 현황')[3].values[2].userEnteredValue?.stringValue).toBe('담당자');
    expect(api.rows('작업 기록')[3].values[1].userEnteredValue?.stringValue).toBe('담당자');
    const calls = api.post.mock.calls.length;
    api.rows('작업 기록')[2].values.push(str('담당자'));
    await expect(publishTeamSheet(dataset(), 'access', sheetId)).rejects.toThrow('열 제목');
    expect(api.post).toHaveBeenCalledTimes(calls);
  });
  it('rejects missing headers before making a write, and excludes unfinished runs', async () => {
    const api = mockGoogle(),
      data = dataset();
    api.rows('변경 이력')[2].values.pop();
    await expect(publishTeamSheet(data, 'access', sheetId)).rejects.toThrow('열 제목');
    expect(api.post).not.toHaveBeenCalled();
    data.runs[0].state = 'failed';
    expect(projectSheet(data)['작업 기록']).toEqual([]);
  });
});

// ADR 2026-12-14 §4: the sheet's weekly tab and the screen's 주간 보고 use the same rules.
describe('weekly tab matches the screen report', () => {
  const fixture = require('./fixtures/manager-weekly-sample.json');
  const model = require('../../../../public/ax-manager/model.js');
  const { makeView } = require('../upstream/server/core/view.cjs');
  const expected = {
    '지난주 완료': ['T-drive-13', 'T-search-index'],
    '지난주 진행': ['T-drive-2', 'T-mgr-weekly', 'T-search-eval'],
    '이번 주 계속': ['T-drive-2', 'T-drive-guide', 'T-mgr-weekly', 'T-search-eval'],
    '이번 주 시작': ['T-mgr-sheet', 'T-search-report'],
    멈춤: ['T-mgr-ai'],
  };
  it('produces the same task ids per group on the sample ledger', () => {
    const sheet: Record<string, string[]> = {};
    for (const row of projectSheet(fixture)['이번 주·다음 주']) {
      const [group, id] = JSON.parse(row.key) as [string, string];
      expect(row.cells[0]).toBe(group);
      (sheet[group] ??= []).push(id);
    }
    const view = makeView(fixture);
    const r = model.weeklyReport(view, view.demoAsOf);
    const ids = (rows: { taskId: string }[]) => rows.map((x) => x.taskId).sort();
    const screen = {
      '지난주 완료': ids(r.lastWeek.completed),
      '지난주 진행': ids(r.lastWeek.progressed),
      '이번 주 완료': ids(r.thisWeek.completed),
      '이번 주 계속': ids(r.thisWeek.continuing),
      '이번 주 시작': ids(r.thisWeek.starting),
      멈춤: ids(r.stalled),
    };
    expect(screen).toEqual({ ...expected, '이번 주 완료': [] });
    expect(Object.fromEntries(Object.entries(sheet).map(([k, v]) => [k, v.sort()]))).toEqual(expected);
  });
  it('완료 / 전체 counts only countable tasks', () => {
    const data = {
      ...fixture,
      tasks: [
        ...fixture.tasks,
        { task_id: 'X-cancel', project_id: 'P-drive', title: '취소된 일', status: 'cancelled', run_id: 'run-sample-1' },
        { task_id: 'X-ref', project_id: 'P-drive', title: '참고 행', status: 'in_progress', plan_source: 'reference', run_id: 'run-sample-1' },
        { task_id: 'X-merged', project_id: 'P-drive', title: '합쳐진 일', status: 'completed', merged_into: 'T-drive-2', run_id: 'run-sample-1' },
      ],
    };
    const row = projectSheet(data)['프로젝트 현황'].find((r) => r.key === 'P-drive')!;
    expect(row.cells[4]).toBe('1 / 3');
  });
});
