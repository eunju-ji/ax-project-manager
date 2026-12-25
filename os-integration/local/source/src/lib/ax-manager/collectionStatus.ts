// Sync job outcomes are stored as `[code] detail` in ax_manager_sync_jobs.outcome.
// Screens decide from the code; the detail is server wording and is not shown as is.
// Rows written before codes existed are read through `legacyCode`.
export const collectionCodes = [
  'done',
  'partial',
  'running',
  'waiting',
  'stopped',
  'needs_reconnect',
  'needs_permission',
  'needs_approval',
  'ai_unavailable',
  'publish_off',
  'not_publisher',
  'sheet_conflict',
  'failed',
] as const;
export type CollectionCode = (typeof collectionCodes)[number];

// githubRepo.ts and the 0147/0153 migrations compare the stored text with '조회 완료'.
const plainDone = '조회 완료';

export function outcomeText(code: CollectionCode, detail: string) {
  return code === 'done' && detail === plainDone ? plainDone : '[' + code + '] ' + detail;
}

function legacyCode(outcome: string): CollectionCode {
  if (outcome === '사용자 요청으로 중지') return 'stopped';
  if (/^(조회 완료|시트 반영 확인 완료|시트 상태 확인 완료)$/.test(outcome)) return 'done';
  if (outcome === '일부 자료 재확인 예정') return 'partial';
  if (/^(시트 )?자동 게시 꺼짐$/.test(outcome)) return 'publish_off';
  if (/관리장 한 파일 편집 연결/.test(outcome)) return 'not_publisher';
  if (/^팀 시트에 수동 변경/.test(outcome)) return 'sheet_conflict';
  if (/^팀 업무 판별 서비스 연결 대기/.test(outcome)) return 'ai_unavailable';
  if (/^AI 결과 검증/.test(outcome)) return 'waiting';
  if (/^자료별 (재검증|업데이트) 중/.test(outcome)) return 'running';
  if (/^AI 업무 분류/.test(outcome)) return 'ai_unavailable';
  if (/다시 연결|^계정 인증|HTTP 401/.test(outcome)) return 'needs_reconnect';
  if (/HTTP 403/.test(outcome)) return 'needs_permission';
  if (/실패|재시도 대기|할 수 없습니다/.test(outcome)) return 'failed';
  if (/중$|중 ·/.test(outcome)) return 'running';
  return 'waiting';
}

export function readOutcome(outcome?: string | null): { code: CollectionCode; detail: string } {
  if (!outcome) return { code: 'waiting', detail: '' };
  const coded = /^\[([a-z_]+)\] ([\s\S]*)$/.exec(outcome);
  if (coded)
    return {
      code: (collectionCodes as readonly string[]).includes(coded[1])
        ? (coded[1] as CollectionCode)
        : 'waiting',
      detail: coded[2],
    };
  return { code: legacyCode(outcome), detail: outcome };
}

const labels: Record<CollectionCode, string> = {
  done: '업데이트 완료',
  partial: '업데이트 완료 · 일부 자료 다시 확인 예정',
  running: '업데이트 중',
  waiting: '자동 업데이트 대기',
  stopped: '사용자 요청으로 중지',
  needs_reconnect: '계정 다시 연결 필요',
  needs_permission: '읽기 권한 필요',
  needs_approval: '승인 필요',
  ai_unavailable: '업무 판별 서비스 연결 대기',
  publish_off: '시트 자동 반영 꺼짐',
  not_publisher: '시트 반영 계정 아님',
  sheet_conflict: '시트에서 고친 행 보존',
  failed: '업데이트 실패',
};

/** Short label for one sync job (sheet report rows, GitHub rows). */
export function collectionStatus(outcome?: string | null) {
  return labels[readOutcome(outcome).code];
}

const kst = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
/** KST `YYYY-MM-DD HH:mm`, or '' when the value is not a time. */
export function kstMinute(value?: string | Date | null) {
  if (!value) return '';
  const time = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(time.getTime())) return '';
  const part = Object.fromEntries(kst.formatToParts(time).map((p) => [p.type, p.value]));
  return part.year + '-' + part.month + '-' + part.day + ' ' + part.hour + ':' + part.minute;
}

export type CollectionNotice = {
  code: CollectionCode;
  tone: 'ok' | 'busy' | 'warn' | 'error';
  /** Badge next to the account name. */
  connection: string;
  title: string;
  action?: string;
  fix?: 'reconnect' | 'retry';
  detail?: string;
};

const operator = '관리장 운영자에게 문의하세요.';

/**
 * The sheet line of an account that has written the team sheet (publish job succeeded once).
 * Null for every other account: members do not publish and need no sheet status.
 */
export function sheetNotice(
  outcome: string | null | undefined,
  publishedAt: string | null | undefined,
): Omit<CollectionNotice, 'connection'> | null {
  const last = kstMinute(publishedAt);
  if (!last) return null;
  const { code, detail } = readOutcome(outcome);
  const title = '시트 반영 계정 · 마지막 반영 ' + last;
  switch (code) {
    case 'needs_reconnect':
      return {
        code,
        tone: 'error',
        title,
        action:
          '연결이 만료되어 시트를 갱신하지 못했습니다. 이 Google 업무 계정에서 ‘다시 연결’을 누르세요.',
        fix: 'reconnect',
      };
    case 'failed':
      return {
        code,
        tone: 'error',
        title: '시트 반영 실패 · 마지막 반영 ' + last,
        action: '다음 자동 업데이트에서 다시 시도합니다. 바로 하려면 ‘다시 시도’를 누르세요.',
        fix: 'retry',
      };
    case 'not_publisher':
      return {
        code,
        tone: 'warn',
        title,
        action:
          '이 계정의 시트 편집 연결이 풀려 시트를 갱신하지 못했습니다. ‘시트 반영 계정으로 지정 (관리자)’을 다시 하세요.',
      };
    case 'publish_off':
      return { code, tone: 'warn', title, action: '시트 자동 반영이 꺼져 있습니다. ' + operator };
    case 'sheet_conflict':
      return {
        code,
        tone: 'warn',
        title,
        action: '시트에서 사람이 고친 행은 갱신하지 않았습니다. ' + operator,
        detail: conflictRows(detail),
      };
    default:
      return { code, tone: 'ok', title };
  }
}

const conflictRows = (detail: string) => /[^.]*\d+행(?:, [^,]*\d+행)*$/.exec(detail)?.[0]?.trim();

/** What did not work and who does what, for one account's sync job. */
export function collectionNotice(
  outcome: string | null | undefined,
  options: { provider: 'Google' | 'GitHub'; lastSuccess?: string | null },
): CollectionNotice {
  const { code, detail } = readOutcome(outcome);
  const account = options.provider === 'Google' ? '이 Google 업무 계정' : '이 GitHub 계정';
  const last = kstMinute(options.lastSuccess);
  const base = { code, connection: '연결됨', title: labels[code] };
  switch (code) {
    case 'done':
    case 'partial':
      return { ...base, tone: 'ok', title: labels[code] + (last ? ' · ' + last : '') };
    case 'running':
    case 'waiting':
      return { ...base, tone: 'busy' };
    case 'stopped':
      return { ...base, tone: 'warn' };
    case 'needs_reconnect':
      return {
        ...base,
        tone: 'error',
        connection: '다시 연결 필요',
        title: '연결이 만료되어 자료를 읽지 못했습니다',
        action: account + '에서 ‘다시 연결’을 누르세요.',
        fix: 'reconnect',
      };
    case 'needs_permission':
      return {
        ...base,
        tone: 'error',
        connection: '권한 부족',
        title: '자료를 읽을 권한이 없습니다',
        action:
          account +
          '을 다시 연결하고 ' +
          (options.provider === 'Google' ? 'Drive·Gmail·Chat' : '저장소') +
          ' 읽기 권한을 모두 허용하세요.',
        fix: 'reconnect',
      };
    case 'needs_approval':
      return {
        ...base,
        tone: 'error',
        title: '조직 관리자의 승인이 필요합니다',
        action: operator,
      };
    case 'ai_unavailable':
      return {
        ...base,
        tone: 'warn',
        title: '업무 판별 서비스에 연결하지 못했습니다',
        action: '연결되면 자동으로 이어 갑니다. 계속되면 ' + operator,
      };
    case 'publish_off':
      return { ...base, tone: 'warn', title: '시트 자동 반영이 꺼져 있습니다', action: operator };
    case 'not_publisher':
      return {
        ...base,
        tone: 'ok',
        title: '시트 반영 계정이 아닙니다',
        action: '팀원은 설정하지 않아도 됩니다.',
      };
    case 'sheet_conflict':
      return {
        ...base,
        tone: 'warn',
        title: '시트에서 사람이 고친 행은 갱신하지 않았습니다',
        action: operator,
        detail: conflictRows(detail),
      };
    case 'failed':
      return {
        ...base,
        tone: 'error',
        title: '업데이트 실패 · 마지막 성공 ' + (last || '시각 없음'),
        action: '다음 자동 업데이트에서 다시 시도합니다. 바로 하려면 ‘다시 시도’를 누르세요.',
        fix: 'retry',
      };
  }
}
