export function collectionStatus(outcome?: string | null) {
  if (outcome === '자동 수집 중지' || outcome === '사용자 요청으로 중지') return outcome;
  if (outcome && /다시 연결|계정 인증.*HTTP (401|403)/.test(outcome)) return '계정 다시 연결 필요';
  if (outcome === '조회 완료') return '업데이트 완료';
  if (!outcome || /대기|재시도|재확인 예정|실패/.test(outcome)) return '자동 업데이트 대기';
  return '업데이트 중';
}
