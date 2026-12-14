import { sheetId } from './accounts';

export const ranges = [
  ['프로젝트 현황', 'A'],
  ['이번 주·다음 주', 'C'],
  ['태스크', 'B'],
  ['작업 기록', 'E'],
  ['확인·정정', 'C'],
  ['근거 목록', 'E'],
  ['변경 이력', 'C'],
] as const;

interface GoogleSheetMetadata {
  properties: { title: string };
  sheets: Array<{ properties: { title: string } }>;
}
interface ValueRange {
  values?: unknown[][];
}

// Only messages created here may be persisted for the account owner.
export class ManagerSheetError extends Error {}

async function checkSheetResponse(response: Response) {
  if (response.ok) return;
  if (response.status === 403) {
    const body = await response.json().catch(() => null);
    const details = [body?.error?.details, body?.error?.errors].flatMap((list) =>
      Array.isArray(list) ? list.map((entry) => entry?.reason) : [],
    );
    if (details.includes('SERVICE_DISABLED') || details.includes('accessNotConfigured'))
      throw new ManagerSheetError(
        '관리장의 Google Cloud 프로젝트에서 Google Sheets API를 사용 설정한 후 다시 조회하세요.',
      );
    if (
      details.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') ||
      details.includes('insufficientPermissions')
    )
      throw new ManagerSheetError(
        '연결된 Google 계정에 시트 읽기 동의가 필요합니다. 계정을 다시 연결하고 Google Sheets 읽기를 허용하세요.',
      );
    if (details.includes('rateLimitExceeded') || details.includes('userRateLimitExceeded'))
      throw new ManagerSheetError(
        'Google Sheets 요청 한도에 도달했습니다. 잠시 후 다시 조회하세요.',
      );
    throw new ManagerSheetError(
      'Google이 이 계정의 시트 조회를 거부했습니다(403). 연결한 계정으로 관리장 원본을 열어 보고, 원본이 열리면 조직의 앱 접근 정책을 확인하세요.',
    );
  }
  if (response.status === 404)
    throw new ManagerSheetError(
      '연결한 계정에서 지정된 관리장 시트를 찾을 수 없습니다. 시트 주소와 공유 권한을 확인하세요.',
    );
  if (response.status === 401)
    throw new ManagerSheetError('Google 시트 인증이 만료되었습니다. 업무 계정을 다시 연결하세요.');
  if (response.status === 429)
    throw new ManagerSheetError('Google Sheets 요청 한도에 도달했습니다. 잠시 후 다시 조회하세요.');
  throw new ManagerSheetError(
    `Google Sheets 조회에 실패했습니다(HTTP ${response.status}). 잠시 후 다시 조회하세요.`,
  );
}

export async function readManagerSheet(accessToken: string) {
  const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + sheetId;
  const options = {
    headers: { Authorization: 'Bearer ' + accessToken },
    cache: 'no-store' as const,
    signal: AbortSignal.timeout(15000),
    redirect: 'error' as const,
  };
  const meta = await fetch(base + '?fields=properties(title),sheets(properties(title))', options);
  await checkSheetResponse(meta);
  const metadata = (await meta.json()) as GoogleSheetMetadata;
  const titles = new Set(metadata.sheets.map((s) => s.properties.title));
  const missing = ranges.filter(([name]) => !titles.has(name)).map(([name]) => name);
  if (missing.length)
    throw new ManagerSheetError(
      '관리장에 필요한 탭을 찾을 수 없습니다. 탭 이름을 확인하세요: ' + missing.join(', '),
    );
  const params = new URLSearchParams();
  for (const [title, col] of ranges) params.append('ranges', "'" + title + "'!" + col + '4:' + col);
  const values = await fetch(base + '/values:batchGet?' + params, options);
  await checkSheetResponse(values);
  const data = (await values.json()) as { valueRanges: ValueRange[] };
  if (data.valueRanges.length !== ranges.length)
    throw new ManagerSheetError(
      'Google이 일부 탭의 조회 결과를 반환하지 않았습니다. 다시 조회하세요.',
    );
  const tabs = ranges.map(([title], i) => ({
    title,
    rowCount: (data.valueRanges[i].values ?? []).filter((row) =>
      row.some((v) => v != null && String(v).trim() !== ''),
    ).length,
  }));
  return {
    sheetTitle: metadata.properties.title,
    rowCount: tabs.reduce((sum, s) => sum + s.rowCount, 0),
    tabs,
  };
}
