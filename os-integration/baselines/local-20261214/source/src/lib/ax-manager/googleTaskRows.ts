import { createHash } from 'node:crypto';
import { sheetId, sheetUrl } from './sheetLocation';
import type { ImportedTask } from './importWork';

const fields = [
  '프로젝트',
  '할 일',
  '담당자',
  '단계',
  '시작일',
  '마감일',
  '상태',
  '완료 기준',
  '완료일',
  '태스크 ID',
] as const;
export const importFailure = (message: string, status: number) =>
  Object.assign(new Error(message), { status });

function googleDate(value: unknown) {
  if (typeof value === 'number' && value > 0 && value < 2958466) {
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000)
      .toISOString()
      .slice(0, 10);
  }
  const match = /^(\d{4})[.\s/-]+(\d{1,2})[.\s/-]+(\d{1,2})\.?$/.exec(String(value ?? '').trim());
  if (!match) return undefined;
  const date = [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-');
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date)
    ? date
    : undefined;
}

export function parseGoogleRows(values: unknown[][], gid: number, accountEmail: string) {
  const headers = values[0]?.map((v) => String(v).trim()) ?? [];
  const index = (field: (typeof fields)[number]) => headers.indexOf(field);
  if (fields.some((field) => index(field) < 0 || index(field) !== headers.lastIndexOf(field)))
    throw importFailure('태스크 탭 3행의 열 제목이 변경되었습니다.', 422);
  const rows = values.slice(1);
  const occurrences = new Map<string, number>();
  const idOf = (row: unknown[]) => String(row[index('태스크 ID')] ?? '').trim();
  for (const row of rows) {
    const id = idOf(row);
    occurrences.set(id, (occurrences.get(id) ?? 0) + 1);
  }
  let omitted = 0;
  const items = rows.flatMap((row, i) => {
    const text = (field: (typeof fields)[number]) => String(row[index(field)] ?? '').trim();
    const id = idOf(row),
      title = text('할 일'),
      projectName = text('프로젝트');
    if (!title && !projectName) return [];
    if (!title || !projectName || !id || occurrences.get(id) !== 1 || projectName.length > 180) {
      omitted++;
      return [];
    }
    const task: ImportedTask = {
      provider: 'google',
      sourceId: sheetId + '/' + gid + '/' + id,
      title,
      projectName,
      sourceLabel: 'Google Sheets · ' + id + ' · ' + title,
      // A selected row can move after sorting. The stored original points to the tab;
      // the stable task ID stays in its label.
      url: sheetUrl + '/edit#gid=' + gid,
      assignee: text('담당자'),
      assigneeIsActor:
        !!accountEmail && text('담당자').toLowerCase() === accountEmail.toLowerCase(),
      stage: text('단계') || undefined,
      completed: text('상태') === '완료',
      startDate: googleDate(row[index('시작일')]),
      dueDate: googleDate(row[index('마감일')]),
      completedAt: googleDate(row[index('완료일')]),
      description: text('완료 기준'),
    };
    const selection = createHash('sha256').update(JSON.stringify(task)).digest('hex');
    return [{ selection, task, previewUrl: task.url + '&range=A' + (i + 4) }];
  });
  return { items, omitted };
}

export async function fetchGoogleRows(token: string, email: string) {
  const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + sheetId;
  const get = async (suffix: string) => {
    const res = await fetch(base + suffix, {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok)
      throw importFailure(
        '태스크 시트 조회에 실패했습니다. 연결 계정의 공유 권한과 Sheets API 설정을 확인하세요.',
        502,
      );
    return res.json();
  };
  const [meta, content] = await Promise.all([
    get('?fields=sheets(properties(sheetId,title))'),
    get(
      '/values/' +
        encodeURIComponent("'태스크'!A3:Z") +
        '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER',
    ),
  ]);
  const gid = (meta.sheets as { properties: { title: string; sheetId: number } }[]).find(
    (s) => s.properties.title === '태스크',
  )?.properties.sheetId;
  if (gid == null) throw importFailure('태스크 탭을 찾을 수 없습니다.', 422);
  return parseGoogleRows(content.values ?? [], gid, email);
}
