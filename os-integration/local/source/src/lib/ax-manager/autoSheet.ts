import { createHash } from 'node:crypto';
import { assertManagerSheet } from './sheetLocation';
import { canEditManagerSheet } from './googleSheetAccess';
import {
  addedHeaders,
  legacyHeaders,
  legacyTabTitles,
  nativeTabs,
  projectSheet,
  tabNames,
  type Tab,
  type OutputRow,
} from './autoSheetProjection';

export const marker = '_AX_MANAGER_SYNC_V1';
// This error contains only native tab titles and row numbers, so it is safe for the team's status UI.
export class TeamSheetConflict extends Error {
  constructor(
    message: string,
    readonly code: 'sheet_conflict' | 'not_publisher' = 'sheet_conflict',
  ) {
    super(message);
  }
}
type Extended = {
  stringValue?: string;
  numberValue?: number;
  boolValue?: boolean;
  formulaValue?: string;
};
export type Cell = {
  userEnteredValue?: Extended;
  effectiveValue?: Extended;
  note?: string;
  userEnteredFormat?: { numberFormat?: { type: string } };
};
export type Grid = {
  properties: {
    sheetId: number;
    title: string;
    gridProperties: { rowCount: number; columnCount: number };
  };
  data?: { rowData?: { values?: Cell[] }[] }[];
};
type Request = Record<string, unknown>;
type Baseline = { key: string; cells: Record<string, string> };
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('base64url');
const text = (cell?: Cell) => cell?.userEnteredValue?.stringValue ?? '';
const filled = (cell?: Cell) => !!(cell?.userEnteredValue || cell?.effectiveValue || cell?.note);
const literal = (value: string | number): Extended | undefined =>
  value === ''
    ? undefined
    : typeof value === 'number'
      ? { numberValue: value }
      : { stringValue: value };
const fingerprint = (value?: Extended) => hash(value ?? null);
/**
 * Hidden row identity. A renamed tab keeps its first title here, so rows published
 * before the rename stay owned by the publisher instead of becoming conflicts.
 */
export const rowKey = (tab: Tab, key: string) => hash([legacyTabTitles[tab]?.[0] ?? tab, key]);
const dates = new Set(['시작일', '마감일', '최근 작업일', '완료일', '작업일', '발생일']);
const keyHeaders: Record<Tab, string[]> = {
  '프로젝트 현황': ['프로젝트 ID'],
  '주간 보고': ['기간', '프로젝트', '할 일'],
  태스크: ['태스크 ID'],
  '작업 기록': ['작업 ID'],
  '확인·정정': ['요청 ID'],
  '근거 목록': ['근거 ID', '대상 ID'],
  '변경 이력': ['변경 ID'],
};
function readBaseline(value: string): Baseline {
  try {
    const b = JSON.parse(value) as Baseline;
    if (
      typeof b.key === 'string' &&
      b.cells &&
      typeof b.cells === 'object' &&
      !Array.isArray(b.cells) &&
      Object.entries(b.cells).every(([k, v]) => /^\d+$/.test(k) && typeof v === 'string')
    )
      return b;
  } catch {
    /* Only rows marked by this publisher may be adopted. */
  }
  throw new Error('관리장 동기화 표시가 변경되었습니다. 시트의 수정 기록을 확인하세요.');
}
export function planTab(
  tab: Tab,
  sheet: Grid,
  wanted: OutputRow[],
  conflicts: string[],
  options?: { freeMarkerColumn: number; preserveRetiredRows: boolean },
) {
  const requests: Request[] = [];
  const {
    sheetId,
    gridProperties: { rowCount, columnCount },
  } = sheet.properties;
  const rows = sheet.data?.[0]?.rowData?.map((r) => r.values || []) || [];
  const names = rows[2]?.map(text) ?? [];
  const headers: readonly string[] = nativeTabs[tab];
  // A column may still carry an earlier title. It is renamed in this batch.
  const titles = headers.map(
    (h) => [h, ...(legacyHeaders[tab]?.[h] ?? [])].find((t) => names.includes(t)) ?? h,
  );
  const columns = titles.map((h) => names.indexOf(h));
  // A column added to the tab later is appended to an older workbook, after every used column.
  // Row baselines are keyed by the column's place in nativeTabs, so existing rows keep their
  // cells and only gain the new ones.
  let width = columnCount;
  const added: Request[] = [];
  const missing = headers.flatMap((h, i) => (columns[i] < 0 ? [i] : []));
  if (missing.length && missing.every((i) => addedHeaders[tab]?.includes(headers[i]))) {
    added.push({ appendDimension: { sheetId, dimension: 'COLUMNS', length: missing.length } });
    for (const i of missing) {
      columns[i] = width++;
      added.push({
        updateCells: {
          start: { sheetId, rowIndex: 2, columnIndex: columns[i] },
          rows: [{ values: [{ userEnteredValue: { stringValue: headers[i] } }] }],
          fields: 'userEnteredValue',
        },
      });
    }
  }
  if (
    columns.some(
      (c, i) => c < 0 || (!(missing.includes(i) && added.length) && c !== names.lastIndexOf(titles[i])),
    )
  )
    throw new Error(tab + ' 탭의 3행 열 제목을 확인하세요.');
  const renamedHeaders = headers.flatMap((h, i) =>
    titles[i] === h
      ? []
      : [
          {
            updateCells: {
              start: { sheetId, rowIndex: 2, columnIndex: columns[i] },
              rows: [{ values: [{ userEnteredValue: { stringValue: h } }] }],
              fields: 'userEnteredValue',
            },
          },
        ],
  );
  const reportFormulas =
    tab === '주간 보고' &&
    rows.slice(3).some((r) =>
      columns.some((c) => {
        const formula = r[c]?.userEnteredValue?.formulaValue;
        return (
          formula?.includes('태스크') &&
          /\b(?:ARRAYFORMULA|FILTER|QUERY|VSTACK|SORT|LET)\s*\(/i.test(formula)
        );
      }),
    );
  if (reportFormulas) return [...added, ...renamedHeaders]; // The workbook already derives its own weekly report from tasks.
  let markerColumn = names.indexOf(marker);
  if (markerColumn !== names.lastIndexOf(marker))
    throw new Error(tab + ' 탭에 중복된 동기화 열이 있습니다.');
  const baselineAt = new Map<number, Baseline>(),
    rowByKey = new Map<string, number>();
  const identityColumns = keyHeaders[tab].map((h) => headers.indexOf(h));
  const originalRows = new Map<string, number[]>();
  let next = 3;
  for (let i = 3; i < rows.length; i++) {
    const row = rows[i];
    if (row.some(filled)) next = i + 1;
    const meta = markerColumn >= 0 ? row[markerColumn] : undefined;
    if (meta?.userEnteredValue) {
      const b = readBaseline(text(meta));
      if (rowByKey.has(b.key)) throw new Error(tab + ' 탭의 동기화 행이 중복됩니다.');
      rowByKey.set(b.key, i);
      baselineAt.set(i, b);
    }
    const parts = identityColumns.map((j) => text(row[columns[j]]));
    if (parts.every(Boolean)) {
      const k = JSON.stringify(parts);
      originalRows.set(k, [...(originalRows.get(k) ?? []), i]);
    }
  }
  let span: { row: number; nextCol: number; fields: string; values: Cell[] } | undefined;
  const setCell = (r: number, c: number, value?: Extended, addDateFormat = false) => {
    const cell = {
      ...(value ? { userEnteredValue: value } : {}),
      ...(addDateFormat
        ? { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } }
        : {}),
    };
    const fields = addDateFormat
      ? 'userEnteredValue,userEnteredFormat.numberFormat'
      : 'userEnteredValue';
    // Batch adjacent owned cells, never including intervening human columns.
    if (span && span.row === r && span.nextCol === c && span.fields === fields) {
      span.values.push(cell);
      span.nextCol++;
      return;
    }
    span = { row: r, nextCol: c + 1, fields, values: [cell] };
    requests.push({
      updateCells: {
        start: { sheetId, rowIndex: r, columnIndex: c },
        rows: [{ values: span.values }],
        fields,
      },
    });
  };
  const ensureMarker = () => {
    if (markerColumn >= 0) return;
    if (options) {
      markerColumn = options.freeMarkerColumn;
      setCell(2, markerColumn, { stringValue: marker });
      return;
    }
    markerColumn = width;
    requests.unshift({ appendDimension: { sheetId, dimension: 'COLUMNS', length: 1 } });
    setCell(2, markerColumn, { stringValue: marker });
    requests.push({
      updateDimensionProperties: {
        range: {
          sheetId,
          dimension: 'COLUMNS',
          startIndex: markerColumn,
          endIndex: markerColumn + 1,
        },
        properties: { hiddenByUser: true },
        fields: 'hiddenByUser',
      },
    });
  };
  // A sort of only the visible columns can move the records independently of their hidden
  // tracking cells. Reattach them only when all native identity fields match unambiguously.
  const nativePositions = new Map<string, number[]>();
  for (let r = 3; r < rows.length; r++) {
    const identity = identityColumns.map((j) => rows[r][columns[j]]?.userEnteredValue);
    if (identity.some((v) => !v)) continue;
    const digest = identity.map(fingerprint).join('.');
    nativePositions.set(digest, [...(nativePositions.get(digest) ?? []), r]);
  }
  const moves = new Map<number, number>();
  for (const [r, b] of baselineAt) {
    const digest = identityColumns.map((j) => b.cells[String(j)]).join('.');
    const matches = nativePositions.get(digest);
    if (matches?.length === 1 && matches[0] !== r) moves.set(r, matches[0]);
  }
  const recoverable =
    [...moves.values()].every((r) => !baselineAt.has(r) || moves.has(r)) &&
    new Set(moves.values()).size === moves.size;
  if (recoverable && moves.size) {
    const restored = [...moves].map(([from, to]) => ({ from, to, b: baselineAt.get(from)! }));
    for (const { from } of restored) {
      setCell(from, markerColumn);
      rows[from][markerColumn] = {};
      baselineAt.delete(from);
    }
    for (const { to, b } of restored) {
      const value = { stringValue: JSON.stringify(b) };
      setCell(to, markerColumn, value);
      rows[to][markerColumn] = { userEnteredValue: value };
      baselineAt.set(to, b);
      rowByKey.set(b.key, to);
    }
  }
  const seen = new Set<string>();
  const identities = new Map<string, number>();
  for (const entry of wanted) {
    const identity = JSON.stringify(identityColumns.map((j) => entry.cells[j]));
    identities.set(identity, (identities.get(identity) ?? 0) + 1);
  }
  const conflict = (r: number) => conflicts.push(tab + ' ' + (r + 1) + '행');
  for (const entry of wanted) {
    if (!entry.key || entry.cells.length !== headers.length)
      throw new Error(tab + ' 탭의 원본 데이터가 올바르지 않습니다.');
    const key = rowKey(tab, entry.key);
    if (seen.has(key)) throw new Error(tab + ' 탭의 원본 ID가 중복됩니다.');
    seen.add(key);
    const identity = JSON.stringify(identityColumns.map((j) => entry.cells[j]));
    const matches = originalRows.get(identity) || [];
    const owned = rowByKey.get(key);
    const ambiguousWeekly = tab === '주간 보고' && (identities.get(identity) ?? 0) > 1;
    const legacyRows = matches.filter((i) => !baselineAt.has(i));
    if (
      (!ambiguousWeekly && (matches.length > 1 || (identities.get(identity) ?? 0) > 1)) ||
      (owned !== undefined && matches.length > 0 && !matches.includes(owned)) ||
      (ambiguousWeekly && legacyRows.length)
    ) {
      conflict(owned ?? matches[0] ?? next);
      continue;
    }
    const r = owned ?? (ambiguousWeekly ? undefined : matches[0]) ?? next;
    const isNew = r === next;
    const previous = baselineAt.get(r);
    if (previous && previous.key !== key) {
      conflict(r);
      continue;
    }
    const row = rows[r] ?? [];
    const cells: Record<string, string> = {};
    const edits: { j: number; value?: Extended }[] = [];
    let collision = false;
    entry.cells.forEach((v, j) => {
      if (v === null) return; // Team-owned request, notes, and folder columns.
      const field = String(j),
        current = row[columns[j]]?.userEnteredValue;
      const expected = literal(v),
        actualHash = fingerprint(current),
        expectedHash = fingerprint(expected);
      // A pre-existing sheet formula continues to calculate this field.
      if (
        !previous?.cells[field] &&
        (current?.formulaValue || (!current && row[columns[j]]?.effectiveValue))
      )
        return;
      if (actualHash !== expectedHash) {
        if (previous?.cells[field] ? previous.cells[field] !== actualHash : !!current) {
          collision = true;
          return;
        }
        edits.push({ j, value: expected });
      }
      cells[field] = expectedHash;
    });
    if (collision) {
      conflict(r);
      continue;
    }
    if (isNew) next++;
    ensureMarker();
    for (const { j, value } of edits) {
      const c = columns[j];
      setCell(
        r,
        c,
        value,
        !!value?.numberValue && dates.has(headers[j]) && !row[c]?.userEnteredFormat?.numberFormat,
      );
    }
    const metadata = JSON.stringify({ key, cells });
    if (metadata !== text(row[markerColumn])) setCell(r, markerColumn, { stringValue: metadata });
  }
  for (const [r, b] of baselineAt) {
    if (seen.has(b.key)) continue;
    // The GWS evidence reader omits notes. Keep retired rows if their annotations cannot be checked.
    if (options?.preserveRetiredRows) {
      conflict(r);
      continue;
    }
    const row = rows[r],
      controlled = new Set(Object.keys(b.cells).map((f) => columns[Number(f)]));
    const changed = Object.entries(b.cells).some(
      ([f, h]) => fingerprint(row[columns[Number(f)]]?.userEnteredValue) !== h,
    );
    // Leave annotated records intact so the team can resolve a deletion without orphaning notes.
    if (
      changed ||
      row.some(
        (cell, c) => cell?.note || (c !== markerColumn && !controlled.has(c) && filled(cell)),
      )
    ) {
      conflict(r);
      continue;
    }
    for (const c of controlled) if (row[c]?.userEnteredValue) setCell(r, c);
    setCell(r, markerColumn);
  }
  if (next > rowCount)
    requests.unshift({ appendDimension: { sheetId, dimension: 'ROWS', length: next - rowCount } });
  return [...added, ...renamedHeaders, ...requests];
}

// Imported Google tasks use a digest internally. Retain the native task and project IDs when
// publishing back to their source workbook, including the references on the other six tabs.
export function retainImportedIds(
  projection: ReturnType<typeof projectSheet>,
  sheets: Grid[],
  sheetId: string,
) {
  const sheet = sheets.find((s) => s.properties.title === '태스크');
  if (!sheet) return;
  const rows = sheet.data?.[0]?.rowData ?? [];
  const titles = rows[2]?.values?.map(text) ?? [];
  const taskCol = titles.indexOf('태스크 ID'),
    projectCol = titles.indexOf('프로젝트 ID');
  const entries = new Map(projection['태스크'].map((entry) => [entry.key, entry]));
  const ids = new Map<string, string>();
  for (const { values = [] } of rows.slice(3)) {
    const taskId = text(values[taskCol]);
    if (!taskId) continue;
    const digest = createHash('sha256')
      .update('google:' + sheetId + '/' + sheet.properties.sheetId + '/' + taskId)
      .digest('hex');
    const task = entries.get('T-import-' + digest);
    if (!task) continue;
    ids.set(task.key, taskId);
    const project = String(task.cells[nativeTabs['태스크'].indexOf('프로젝트 ID')]);
    const nativeProject = text(values[projectCol]);
    if (!project.startsWith('P-import-') || !nativeProject) continue;
    if (ids.has(project) && ids.get(project) !== nativeProject)
      throw new Error('원본 태스크의 프로젝트 ID가 서로 다릅니다.');
    ids.set(project, nativeProject);
  }
  for (const tab of tabNames)
    for (const entry of projection[tab]) {
      nativeTabs[tab].forEach((header, i) => {
        if (['태스크 ID', '프로젝트 ID', '대상 ID'].includes(header))
          entry.cells[i] = ids.get(String(entry.cells[i])) ?? entry.cells[i];
      });
    }
}

export async function publishTeamSheet(
  dataset: object,
  access: string,
  sheetId: string,
): Promise<void> {
  assertManagerSheet(sheetId);
  if (!access) throw new Error('관리장 시트 연결을 확인하세요.');
  const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + sheetId;
  const headers = { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' };
  if (!(await canEditManagerSheet(access)))
    throw new TeamSheetConflict('시트 반영 계정으로 지정되지 않은 계정입니다.', 'not_publisher');
  const request = async (url: string, body?: string) => {
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      body,
      headers,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok)
      throw new Error(
        '팀 시트 ' +
          (body ? '반영' : '조회') +
          ' 실패 (HTTP ' +
          res.status +
          '). 시트 권한과 탭 구성을 확인하세요.',
      );
    return res;
  };
  const projection = projectSheet(dataset);
  // Asking for a range whose tab does not exist fails, so read the current titles first.
  const listed = (await (
    await request(base + '?' + new URLSearchParams({ fields: 'sheets.properties(sheetId,title)' }))
  ).json()) as { sheets: Pick<Grid, 'properties'>[] };
  const titleOf = new Map(
    tabNames.map((name) => {
      const found = [name, ...(legacyTabTitles[name] ?? [])].find((t) =>
        listed.sheets.some((s) => s.properties.title === t),
      );
      if (!found) throw new Error(name + ' 탭을 찾을 수 없습니다.');
      return [name, found] as const;
    }),
  );
  const query = new URLSearchParams({
    fields:
      'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),data(rowData(values(userEnteredValue,effectiveValue,note,userEnteredFormat(numberFormat)))))',
  });
  for (const name of tabNames) query.append('ranges', "'" + titleOf.get(name) + "'");
  const { sheets } = (await (await request(base + '?' + query)).json()) as { sheets: Grid[] };
  retainImportedIds(projection, sheets, sheetId);
  const conflicts: string[] = [];
  const requests = tabNames.flatMap((name) => {
    const sheet = sheets.find((s) => s.properties.title === titleOf.get(name));
    if (!sheet) throw new Error(name + ' 탭을 찾을 수 없습니다.');
    const renamed =
      sheet.properties.title === name
        ? []
        : [
            {
              updateSheetProperties: {
                properties: { sheetId: sheet.properties.sheetId, title: name },
                fields: 'title',
              },
            },
          ];
    return [...renamed, ...planTab(name, sheet, projection[name], conflicts)];
  });
  // Google applies all requests in this batch atomically, including the written baselines.
  if (requests.length) await request(base + ':batchUpdate', JSON.stringify({ requests }));
  if (conflicts.length)
    throw new TeamSheetConflict(
      '팀 시트에 수동 변경 또는 중복 ID가 있어 해당 행을 보존했습니다. ' +
        conflicts.slice(0, 5).join(', '),
    );
}
