import { z } from 'zod';
import { type Cell, type Grid, TeamSheetConflict } from './autoSheet';
import { tabNames } from './autoSheetProjection';
import { callGwsTool } from './gwsTransport';
import { assertManagerSheet } from './sheetLocation';

const index = z.number().int().nonnegative();
const gridRange = z.object({
  sheetId: index,
  startRow: index,
  endRow: index,
  startColumn: index,
  endColumn: index,
});
const base = z.object({
  pin: z.object({
    fileId: z.string(),
    stable: z.literal(true),
    trashed: z.literal(false),
    driveVersionBefore: z.string().min(1),
    driveVersionAfter: z.string().min(1),
  }),
  completeness: z.object({ state: z.literal('complete'), remaining: z.null() }),
});
const workbook = base.extend({
  title: z.string(),
  sheets: z.array(
    z.object({
      sheetId: index,
      title: z.string(),
      kind: z.string(),
      rowCount: index,
      columnCount: index,
      dataExtent: z.object({ endRow: index, endColumn: index }).nullable(),
    }),
  ),
});
const evidenceCell = z.object({
  src: z.enum(['entered', 'derived', 'formula', 'empty']),
  f: z.string().nullable(),
  nf: index.nullable(),
  v: z.discriminatedUnion('k', [
    z.object({ k: z.literal('text'), s: z.string() }),
    z.object({ k: z.literal('number'), n: z.number() }),
    z.object({ k: z.literal('bool'), b: z.boolean() }),
    z.object({ k: z.literal('error'), e: z.string() }),
    z.object({ k: z.literal('empty') }),
  ]),
});
const windowSchema = base.extend({
  sheet: z.object({ sheetId: index, titleAtRead: z.string() }),
  matchesExpected: z.literal(true),
  window: gridRange,
  merges: z.array(gridRange),
  numberFormats: z.array(z.object({ type: z.string() })),
  rows: z.array(z.object({ row: index, cells: z.array(evidenceCell) })),
});
const envelope = z.object({
  ok: z.literal(true),
  data: z.object({
    value: z.unknown(),
    meta: z.object({
      binding: z.object({
        connectionId: z.string(),
        epoch: index.optional(),
        googleSubject: z.string().min(1).optional(),
      }),
      state: z.literal('fresh'),
    }),
  }),
});
type Range = z.infer<typeof gridRange>;
export type GwsGrid = Grid & { merges: Range[] };
export type GwsSheetBinding = { epoch: number; googleSubject: string };
const invalid = () =>
  new TeamSheetConflict('팀 시트가 변경되었거나 전체 범위를 읽을 수 없습니다. 다시 확인하세요.');

function convert(cell: z.infer<typeof evidenceCell>, formats: { type: string }[]): Cell {
  const { v, src } = cell;
  let value;
  if (v.k === 'text') value = { stringValue: v.s };
  else if (v.k === 'number') value = { numberValue: v.n };
  else if (v.k === 'bool') value = { boolValue: v.b };
  else if (src !== 'empty' && src !== 'derived' && src !== 'formula') throw invalid();
  if (src === 'empty' && v.k !== 'empty') throw invalid();
  if (src === 'formula' && !cell.f) throw invalid();
  return {
    ...(src === 'formula'
      ? { userEnteredValue: { formulaValue: cell.f! }, effectiveValue: value ?? {} }
      : src === 'derived'
        ? { effectiveValue: value ?? {} }
        : { userEnteredValue: value }),
    ...(cell.nf !== null && formats[cell.nf]
      ? { userEnteredFormat: { numberFormat: formats[cell.nf] } }
      : {}),
  };
}

export async function readGwsWorkbookDetails(
  access: string,
  target: string,
  connectionId: string,
  expected?: GwsSheetBinding,
) {
  assertManagerSheet(target);
  async function read(operation: string, input: Record<string, unknown>) {
    const response = envelope.safeParse(
      await callGwsTool(access, 'artiws_gws_read', { operation, input }),
    );
    if (!response.success) throw invalid();
    const observed = response.data.data.meta.binding;
    if (
      observed.connectionId !== connectionId ||
      (expected &&
        (observed.epoch !== expected.epoch || observed.googleSubject !== expected.googleSubject))
    )
      throw invalid();
    return response.data.data.value;
  }
  const parsed = workbook.safeParse(
    await read('sheets.spreadsheets.describe', { spreadsheetId: target, withDataExtent: true }),
  );
  if (!parsed.success) throw invalid();
  const info = parsed.data;
  const version = info.pin.driveVersionAfter;
  if (info.pin.fileId !== target || info.pin.driveVersionBefore !== version) throw invalid();
  const sheets: GwsGrid[] = [];
  for (const title of tabNames) {
    const meta = info.sheets.find((s) => s.title === title);
    if (!meta || meta.kind !== 'grid') throw new TeamSheetConflict(title + ' 탭을 확인하세요.');
    const { sheetId, rowCount, columnCount } = meta;
    const endRow = Math.min(rowCount, meta.dataExtent?.endRow ?? rowCount);
    const endColumn = Math.min(columnCount, meta.dataExtent?.endColumn ?? columnCount);
    if (endColumn === 0 || endColumn > 10000 || endRow < 3) throw invalid();
    const rowData: { values: Cell[] }[] = [];
    const merges: Range[] = [];
    const pageSize = Math.max(1, Math.min(200, Math.floor(2000 / endColumn)));
    for (let startRow = 2; startRow < endRow; startRow += pageSize) {
      const range = {
        sheetId,
        startRow,
        endRow: Math.min(startRow + pageSize, endRow),
        startColumn: 0,
        endColumn,
      };
      const page = windowSchema.safeParse(
        await read('sheets.ranges.read', {
          spreadsheetId: target,
          range,
          expectVersion: version,
          maxCells: 10000,
          include: { formulas: true, formatted: false, numberFormat: true },
        }),
      );
      if (!page.success) throw invalid();
      const p = page.data;
      if (
        p.pin.fileId !== target ||
        p.pin.driveVersionBefore !== version ||
        p.pin.driveVersionAfter !== version ||
        p.sheet.titleAtRead !== title ||
        p.sheet.sheetId !== sheetId ||
        (Object.keys(range) as (keyof Range)[]).some((k) => range[k] !== p.window[k]) ||
        p.rows.length !== range.endRow - startRow
      )
        throw invalid();
      for (const [offset, row] of p.rows.entries()) {
        if (row.row !== startRow + offset || row.cells.length !== endColumn) throw invalid();
        rowData[row.row] = { values: row.cells.map((c) => convert(c, p.numberFormats)) };
      }
      merges.push(...p.merges);
    }
    sheets.push({
      properties: { sheetId, title, gridProperties: { rowCount, columnCount } },
      data: [{ rowData }],
      merges,
    });
  }
  return { title: info.title, version, sheets };
}

export async function readGwsWorkbook(
  access: string,
  target: string,
  connectionId: string,
  expected?: GwsSheetBinding,
) {
  return (await readGwsWorkbookDetails(access, target, connectionId, expected)).sheets;
}
