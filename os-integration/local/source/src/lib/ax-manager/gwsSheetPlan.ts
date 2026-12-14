import { createHash } from 'node:crypto';
import { marker, planTab, retainImportedIds, TeamSheetConflict, type Cell } from './autoSheet';
import { projectSheet, tabNames, type Tab } from './autoSheetProjection';
import type { GwsGrid } from './gwsSheetRead';

type Native = NonNullable<Cell['userEnteredValue']>;
type Value =
  | { kind: 'text' | 'formula'; value: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'number'; value: number }
  | { kind: 'empty' };
export type Selection = {
  kind: 'sheet-range';
  sheetId: number;
  startRow: number;
  endRow: number;
  startColumn: number;
  endColumn: number;
};
type Change =
  | { kind: 'sheet-cells'; selection: Selection; beforeRangeHash: string; cells: Value[][] }
  | { kind: 'sheet-basic-format'; selection: Selection; bold: null; numberFormat: 'DATE' };
export type Proof = { selection: Selection; digest: string; numberFormat?: 'DATE' };
// The server hashes canonical JSON. Cell keys below are always constructed in canonical order.
export const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
function typed(v?: Native): Value {
  if (v?.stringValue !== undefined) return { kind: 'text', value: v.stringValue };
  if (v?.numberValue !== undefined) return { kind: 'number', value: v.numberValue };
  if (v?.boolValue !== undefined) return { kind: 'boolean', value: v.boolValue };
  if (v?.formulaValue !== undefined) return { kind: 'formula', value: v.formulaValue };
  return { kind: 'empty' };
}
export function readRange(sheet: GwsGrid, s: Selection) {
  const row = sheet.data?.[0]?.rowData?.[s.startRow]?.values;
  return [
    Array.from({ length: s.endColumn - s.startColumn }, (_, i) =>
      typed(row?.[s.startColumn + i]?.userEnteredValue),
    ),
  ];
}
export function verified(sheets: GwsGrid[], proof: Proof[], valuesOnly = false) {
  return (
    proof.length > 0 &&
    proof.every((p) => {
      const sheet = sheets.find((s) => s.properties.sheetId === p.selection.sheetId);
      if (!sheet || digest(readRange(sheet, p.selection)) !== p.digest) return false;
      if (!p.numberFormat || valuesOnly) return true;
      const s = p.selection,
        row = sheet.data?.[0]?.rowData?.[s.startRow]?.values;
      for (let c = s.startColumn; c < s.endColumn; c++)
        if (row?.[c]?.userEnteredFormat?.numberFormat?.type !== p.numberFormat) return false;
      return true;
    })
  );
}

function planChanges(
  sheet: GwsGrid,
  tab: Tab,
  projection: ReturnType<typeof projectSheet>,
  conflicts: string[],
) {
  const { sheetId, gridProperties } = sheet.properties;
  const rows = sheet.data?.[0]?.rowData ?? [];
  let freeMarkerColumn = 0;
  for (const row of rows) {
    row?.values?.forEach((c, i) => {
      if (c.userEnteredValue || c.effectiveValue)
        freeMarkerColumn = Math.max(freeMarkerColumn, i + 1);
    });
  }
  // The direct publisher may reattach metadata after a sort, mutating its input. Hash the original snapshot.
  const requests = planTab(tab, structuredClone(sheet), projection[tab], conflicts, {
    freeMarkerColumn,
    preserveRetiredRows: true,
  });
  const byRow = new Map<number, Map<number, Cell>>();
  let reattaches = false;
  const markerIndex =
    rows[2]?.values?.findIndex((c) => c.userEnteredValue?.stringValue === marker) ?? -1;
  for (const request of requests) {
    if (!request.updateCells)
      throw new TeamSheetConflict(tab + ' 탭에 빈 행이나 열을 추가한 뒤 다시 확인하세요.');
    const update = request.updateCells as {
      start: { rowIndex: number; columnIndex: number };
      rows: { values: Cell[] }[];
    };
    const { rowIndex, columnIndex } = update.start;
    const edits = byRow.get(rowIndex) ?? new Map<number, Cell>();
    update.rows[0].values.forEach((c, i) => {
      const col = columnIndex + i;
      if (rowIndex >= gridProperties.rowCount || col >= gridProperties.columnCount)
        throw new TeamSheetConflict(tab + ' 탭에 빈 행이나 열을 추가한 뒤 다시 확인하세요.');
      if (
        sheet.merges.some(
          (m) =>
            rowIndex >= m.startRow &&
            rowIndex < m.endRow &&
            col >= m.startColumn &&
            col < m.endColumn,
        )
      )
        throw new TeamSheetConflict(tab + ' ' + (rowIndex + 1) + '행의 병합된 셀을 확인하세요.');
      if (col === markerIndex && !c.userEnteredValue) reattaches = true;
      edits.set(col, c);
    });
    byRow.set(rowIndex, edits);
  }
  const bundles: Change[][] = [];
  for (const [r, edits] of byRow) {
    const changes: Change[] = [];
    const columns = [...edits.keys()].sort((a, b) => a - b);
    for (let i = 0; i < columns.length; ) {
      const start = columns[i++];
      let end = start + 1;
      const date = !!edits.get(start)?.userEnteredFormat;
      while (columns[i] === end && !!edits.get(end)?.userEnteredFormat === date) {
        i++;
        end++;
      }
      const selection: Selection = {
        kind: 'sheet-range',
        sheetId,
        startRow: r,
        endRow: r + 1,
        startColumn: start,
        endColumn: end,
      };
      const cells = [
        Array.from({ length: end - start }, (_, j) =>
          typed(edits.get(start + j)?.userEnteredValue),
        ),
      ];
      const beforeRangeHash = digest(readRange(sheet, selection));
      if (beforeRangeHash === digest(cells)) continue;
      changes.push({ kind: 'sheet-cells', selection, beforeRangeHash, cells });
      if (date)
        changes.push({ kind: 'sheet-basic-format', selection, bold: null, numberFormat: 'DATE' });
    }
    if (changes.length) bundles.push(changes);
  }
  // A metadata reattachment can span multiple rows; all affected rows must move atomically.
  return reattaches ? [bundles.flat()] : bundles;
}

export function planGwsSheet(dataset: object, sheets: GwsGrid[], target: string) {
  const projection = projectSheet(dataset);
  retainImportedIds(projection, sheets, target);
  const conflicts: string[] = [];
  const changes: Change[] = [];
  for (const tab of tabNames) {
    const sheet = sheets.find((s) => s.properties.title === tab);
    if (!sheet) throw new TeamSheetConflict(tab + ' 탭을 확인하세요.');
    for (const bundle of planChanges(sheet, tab, projection, conflicts)) {
      if (bundle.length > 50) throw new TeamSheetConflict(tab + ' 탭의 수동 정렬을 확인하세요.');
      if (changes.length + bundle.length > 50) return { changes, conflicts };
      changes.push(...bundle);
    }
  }
  return { changes, conflicts };
}
