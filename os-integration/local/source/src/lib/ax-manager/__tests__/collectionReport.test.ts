import { expect, it } from 'vitest';
import { collectionReport } from '../collectionReport';

it('counts each receipt once and resolves confirmed worklogs back to existing tasks', () => {
  const cases = [
    { key: 'drive:a', sourceKey: 'a', deferred: false },
    { key: 'gmail:b', sourceKey: 'b', deferred: true },
    { key: 'chat:c', deferred: true },
    { key: 'gmail:d', deferred: false },
    { key: 'github:e', sourceKey: 'missing', deferred: false },
  ];
  const rows = collectionReport({
    autoEvidence: cases,
    projects: [{ project_id: 'p', name: '팀 프로젝트' }],
    tasks: [{ task_id: 't', project_id: 'p', title: '업무' }],
    worklogs: [{ worklog_id: 'w', task_id: 't' }],
    sources: [{ source_key: 'b', kind: 'mail', title: 'private subject' }],
    links: [
      { evidence_key: 'a', target_id: 'w', target_type: 'worklog', status: 'confirmed' },
      { evidence_key: 'a', target_id: 't', target_type: 'task', status: 'confirmed' },
      { evidence_key: 'b', target_id: 't', target_type: 'task', status: 'confirmed' },
    ],
    history: [
      {
        entity_type: 'tasks',
        actor_id: 'system',
        before: null,
        entity_id: 't',
        basis: ['drive:a'],
      },
    ],
    reviews: [{ kind: 'classification', team_safe: true, status: 'open', basis_links: ['chat:c'] }],
  });
  expect(rows.slice(0, 8).map((row) => row[2])).toEqual([5, 1, 1, 1, 1, 0, 1, 1]);
  expect(rows.filter((r) => r[4] === '업무').map((r) => r[1])).toEqual([
    '태스크 생성 근거',
    '태스크 연결',
  ]);
  expect(rows.some((r) => r[1] === '판단 보류' && r[5] === '확인·정정 요청 있음')).toBe(true);
  expect(JSON.stringify(rows)).not.toMatch(/private subject|gmail:b|chat:c/);
});

it('can reconcile the first N receipts independently of later additions', () => {
  const data = {
    autoEvidence: [
      { key: 'chat:a', deferred: true },
      { key: 'chat:b', deferred: false },
    ],
  };
  expect(
    collectionReport(data, 1)
      .slice(0, 7)
      .map((r) => r[2]),
  ).toEqual([1, 0, 0, 1, 0, 0, 0]);
  expect(collectionReport(data)[0][2]).toBe(2);
});

it('reads v6 receipt outcomes: only a pending question counts as a hold', () => {
  const data = {
    autoEvidence: [
      { key: 'chat:a', outcome: 'question' as const, reviewId: 'RV-1' },
      { key: 'chat:b', outcome: 'ignored' as const, reason: 'notice' },
    ],
  };
  const counts = collectionReport(data)
    .slice(1, 7)
    .map((r) => [r[1], r[2]]);
  expect(counts).toContainEqual(['판단 보류', 1]);
  expect(counts).toContainEqual(['AI가 제외', 1]);
});

it('counts a resolved question as handled, tells people from AI exclusions and writes KST times', () => {
  const rows = collectionReport({
    autoEvidence: [
      { key: 'chat:ai-out', outcome: 'ignored' as const },
      { key: 'chat:person-out', outcome: 'ignored' as const },
      { key: 'ai:codex:s1:2026-12-20', outcome: 'question' as const },
      { key: 'drive:resolved', outcome: 'question' as const },
    ],
    reviews: [
      { kind: 'classification', team_safe: true, status: 'decided', basis_links: ['chat:person-out'] },
      { kind: 'classification', team_safe: true, status: 'resolved', basis_links: ['drive:resolved'], proposal: '닫힌 질문' },
      { kind: 'classification', team_safe: true, status: 'open', basis_links: ['ai:codex:s1:2026-12-20'], proposal: '열린 질문' },
    ],
    lastCollectionAudit: {
      checkedAt: '2026-12-23T15:30:00.000Z',
      capturedAt: '2026-12-23T15:00:00.000Z',
      inspected: 0,
      sameRevision: 0,
      differentRevision: 0,
      absent: 0,
      outsideSnapshot: 0,
      gaps: [],
    },
  });
  const count = (name: string) => rows.find((r) => r[0] === '집계' && r[1] === name)?.[2];
  expect(count('AI가 제외')).toBe(1);
  expect(count('사람이 제외')).toBe(1);
  expect(rows.find((r) => r[1] === '확인·정정에 열린 자료')?.[2]).toBe(1);
  expect(rows.filter((r) => r[1] === '열린 확인 요청').map((r) => r[5])).toEqual(['열린 질문']);
  expect(rows.find((r) => r[1] === '대조 시각')?.[5]).toBe('2026-12-24 00:30');
  expect(rows.find((r) => r[1] === '원본 조회 시각')?.[5]).toBe('2026-12-24 00:00');
  expect(rows.some((r) => String(r[0]).startsWith('AI 대화 · '))).toBe(true);
  expect(JSON.stringify(rows)).not.toMatch(/모델이|업무 자료 ·/);
});
