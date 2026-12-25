import { afterEach, describe, expect, it, vi } from 'vitest';
import { sheetId } from '../sheetLocation';
import { createHash } from 'node:crypto';
import { publishTeamSheet, rowKey } from '../autoSheet';
import { nativeTabs, projectSheet, tabNames } from '../autoSheetProjection';
import { mockGoogle, str } from './mockSheetService';

const task = (id: string, fields: Record<string, unknown>) => ({
  task_id: id,
  project_id: 'P1',
  title: id + ' 결과',
  stage: '기획',
  assignee_id: 'me',
  version: 1,
  ...fields,
});
function ledger() {
  return {
    demoAsOf: '2026-12-16',
    runs: [{ run_id: 'run', state: 'complete' }],
    projects: [{ project_id: 'P1', name: 'AX 포털', owner_id: 'me' }],
    persons: [{ person_id: 'me', display_name: '담당자' }],
    tasks: [
      task('late', { status: 'in_progress', due_date: '2026-12-10' }),
      task('check', { status: 'planned', start_date: '2026-12-01', due_date: '2026-12-10' }),
      task('planned', { status: 'planned', due_date: '2026-12-30' }),
      task('active', { status: 'completion_proposed', due_date: '2026-12-30' }),
      task('done', { status: 'completed', completed_at: '2026-12-15' }),
    ],
    worklogs: ['late', 'active', 'done'].map((t) => ({
      worklog_id: 'W-' + t,
      task_id: t,
      run_id: 'run',
      title: '작업',
      performer_id: 'me',
      performed_at: '2026-12-09',
      performed_at_precision: 'date',
    })),
    sources: [],
    links: [],
    sourceEvents: [],
    reviews: [
      {
        review_id: 'R-resolved',
        subject_type: 'task',
        subject_id: 'planned',
        kind: 'completion',
        status: 'resolved',
        decision: '근거 확인',
      },
      {
        review_id: 'R-open',
        subject_type: 'task',
        subject_id: 'active',
        kind: 'completion',
        status: 'open',
      },
    ],
    history: [
      ['H1', 'human correction update', 'me'],
      ['H2', 'human classification decision', 'me'],
      ['H3', 'human task removal', 'me'],
      ['H4', '검토 답변: 취소', 'me'],
      ['H5', 'AX 팀 업무 자동 판별', 'system'],
      ['H6', 'human review correction', 'me'],
      ['H7', 'human correction create', 'me'],
      ['H8', 'human review answer', 'me'],
    ].map(([change_id, reason, actor_id]) => ({
      change_id,
      entity_type: 'tasks',
      entity_id: 'late',
      before: { title: 'late 결과', project_id: 'P1' },
      after: { title: 'late 결과', project_id: 'P1', stage: '설계' },
      actor_id,
      reason,
      applied_at: '2026-12-15T15:30:00.000Z',
    })),
  };
}
const column = (tab: keyof typeof nativeTabs, name: string) =>
  (nativeTabs[tab] as readonly string[]).indexOf(name);

afterEach(() => vi.unstubAllGlobals());

describe('sheet values use the screen wording (D07, D08, D10, D15)', () => {
  it('writes the task state the screen shows', () => {
    const rows = projectSheet(ledger())['태스크'];
    const state = Object.fromEntries(
      rows.map((r) => [r.key, r.cells[column('태스크', '상태')]]),
    );
    expect(state).toEqual({
      late: '지연',
      check: '확인 필요',
      planned: '예정',
      active: '진행 중',
      done: '완료',
    });
  });

  it('names the weekly tab 주간 보고, the description column 설명 and stalled rows 확인 필요', () => {
    expect(tabNames).toContain('주간 보고');
    expect(tabNames).not.toContain('이번 주·다음 주');
    expect(nativeTabs['태스크']).toContain('설명');
    expect(nativeTabs['태스크']).not.toContain('완료 기준');
    const weekly = projectSheet(ledger())['주간 보고'];
    const periods = new Set(weekly.map((r) => r.cells[0]));
    expect(periods.has('멈춤')).toBe(false);
    expect(weekly.find((r) => r.cells[2] === 'check 결과')?.cells[0]).toBe('확인 필요');
  });

  it('counts a resolved question as handled', () => {
    const rows = projectSheet(ledger())['확인·정정'];
    const status = Object.fromEntries(
      rows.map((r) => [r.key, r.cells[column('확인·정정', '처리 상태')]]),
    );
    expect(status).toEqual({ 'R-resolved': '처리 완료', 'R-open': '요청' });
    expect(rows.find((r) => r.key === 'R-open')?.cells[column('확인·정정', '현재 값')]).toBe(
      '진행 중',
    );
  });

  it('writes history reasons in Korean and the time in KST minutes', () => {
    const rows = projectSheet(ledger())['변경 이력'];
    const reason = Object.fromEntries(
      rows.map((r) => [r.key, r.cells[column('변경 이력', '사유')]]),
    );
    expect(reason).toEqual({
      H1: '사람이 수정함',
      H2: '사람이 분류함',
      H3: '사람이 삭제함',
      H4: '검토 답변: 취소',
      H5: 'AX 팀 업무 자동 판별',
      H6: '검토 답변',
      H7: '사람이 추가함',
      H8: '검토 답변',
    });
    expect(rows[0].cells[column('변경 이력', '반영 일시')]).toBe('2026-12-16 00:30');
  });

  it('translates review status changes in the history', () => {
    const data = ledger();
    data.history = [
      {
        change_id: 'H-review',
        entity_type: 'reviews',
        entity_id: 'R-open',
        before: { status: 'open' },
        after: { status: 'decided', decision: '완료' },
        actor_id: 'me',
        reason: 'human correction decide',
        applied_at: '2026-12-15T01:00:00Z',
      } as unknown as (typeof data.history)[number],
    ];
    const [row] = projectSheet(data)['변경 이력'];
    const cell = (name: string) => row.cells[column('변경 이력', name)];
    expect(String(cell('이전 값')).split(/\n/)[0]).toBe('요청');
    expect(cell('새 값')).toBe('처리 완료\n완료');
    expect(cell('사유')).toBe('검토 답변');
  });
});

describe('an existing workbook with the old tab and column names (D15)', () => {
  function legacyWorkbook() {
    const api = mockGoogle();
    const weekly = api.sheet('주간 보고');
    (weekly.properties as { title: string }).title = '이번 주·다음 주';
    weekly.data[0].rowData[0] = { values: [str('이번 주·다음 주')] };
    const header = api.rows('태스크')[2].values;
    header[column('태스크', '설명')] = str('완료 기준');
    return api;
  }

  it('renames the tab and the column in the same batch and keeps publishing', async () => {
    const api = legacyWorkbook();
    await publishTeamSheet(ledger(), 'access', sheetId);
    const [requests] = api.post.mock.calls[0];
    expect(requests).toContainEqual({
      updateSheetProperties: {
        properties: { sheetId: tabNames.indexOf('주간 보고'), title: '주간 보고' },
        fields: 'title',
      },
    });
    expect(api.sheet('주간 보고').properties.title).toBe('주간 보고');
    expect(api.rows('태스크')[2].values[column('태스크', '설명')]).toMatchObject(str('설명'));
    expect(api.rows('주간 보고').length).toBeGreaterThan(3);
    // Ranges were requested by the titles that existed at the time.
    const gets = api.fetchMock.mock.calls
      .map(([url]) => new URL(url as string))
      .filter((u) => u.searchParams.has('ranges'));
    expect(gets[0].searchParams.getAll('ranges')).toContain("'이번 주·다음 주'");
    await publishTeamSheet(ledger(), 'access', sheetId);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('keeps the row identity of weekly rows published under the old tab name', () => {
    const legacy = createHash('sha256')
      .update(JSON.stringify(['이번 주·다음 주', 'row']))
      .digest('base64url');
    expect(rowKey('주간 보고', 'row')).toBe(legacy);
    expect(rowKey('태스크', 'row')).toBe(
      createHash('sha256').update(JSON.stringify(['태스크', 'row'])).digest('base64url'),
    );
  });
});
