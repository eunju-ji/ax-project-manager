// Opt-in smoke test. Only fabricated work records are submitted to the signed-in Codex CLI.
import assert from 'node:assert/strict';
import { judgeTeam } from '../src/lib/ax-manager/autoJudgment';
import { projectSheet } from '../src/lib/ax-manager/autoSheetProjection';
import type { Evidence } from '../src/lib/ax-manager/autoSources';

async function main() {
  process.env.AX_MANAGER_AI_PROVIDER = 'codex';
  const input = {
    projects: [{ project_id: 'demo-search', name: '달빛 검색', kind: 'core' }],
    tasks: [
      {
        task_id: 'demo-filter',
        project_id: 'demo-search',
        title: '검색 필터 검증',
        status: 'in_progress',
        version: 1,
      },
    ],
    persons: [],
    workspacePersons: [],
    sources: [],
    sourceEvents: [],
    links: [],
    worklogs: [],
    reviews: [],
    runs: [],
    history: [],
    suppressions: [],
  };
  const common = { revision: '1', date: '2026-12-03T01:00:00Z', actor: '예시 담당자' };
  const evidence: Evidence[] = [
    {
      ...common,
      key: 'drive:synthetic-filter',
      service: 'Google Drive',
      url: 'https://drive.google.com/open?id=synthetic',
      title: '달빛 검색 · 검색 필터 검증 회의록',
      text: '달빛 검색의 검색 필터 검증 태스크 회의록. 오늘 필터 점검표 초안을 만들었다. 2026-12-08까지 결과 비교표를 작성하기로 했다.',
    },
    {
      ...common,
      key: 'github:synthetic-filter',
      service: 'GitHub',
      url: 'https://github.com/example/project/issues/1',
      title: '달빛 검색 · 검색 필터 검증 결과',
      text: '달빛 검색의 검색 필터 검증 태스크에서 오늘 날짜 필터의 빈 결과 재현을 확인했다. 회의에서 정한 결과 비교표에 이 사례를 추가한다.',
    },
  ];
  const judged = await judgeTeam(input, evidence, {
    name: 'AX팀',
    description: '합성 데이터 검증',
  });
  const workbook = projectSheet(judged);
  assert.equal(workbook['프로젝트 현황'].length, 1);
  assert.equal(workbook['태스크'].length, 1);
  assert.ok(workbook['작업 기록'].length > 0, 'Expected a work log for the existing task');
  assert.ok(workbook['근거 목록'].length >= 2, 'Expected both sources to be linked');
  console.log(
    'Codex verified: two synthetic sources, one existing project and task, ' +
      workbook['작업 기록'].length +
      ' work logs, seven sheet tabs.',
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
