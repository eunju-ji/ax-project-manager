// AX팀 신설 및 구성원의 입사 월. 연결한 서비스 계정과 무관하게 OS 사용자 기준이다.
export function historyStart(email: string | null) {
  return email?.trim().toLowerCase() === 'ejji@artience.com'
    ? '2026-09-30T15:00:00.000Z'
    : '2026-02-28T15:00:00.000Z';
}
