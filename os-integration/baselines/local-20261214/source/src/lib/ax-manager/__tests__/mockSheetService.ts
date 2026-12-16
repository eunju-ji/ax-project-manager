import { sheetId } from '../sheetLocation';
import { expect, vi } from 'vitest';
import { nativeTabs, tabNames, type Tab } from '../autoSheetProjection';

type Extended = { stringValue?: string; numberValue?: number; formulaValue?: string };
export type Cell = {
  userEnteredValue?: Extended;
  effectiveValue?: Extended;
  note?: string;
  userEnteredFormat?: Record<string, unknown>;
};
export const str = (s: string): Cell => ({ userEnteredValue: { stringValue: s } });
export function mockGoogle() {
  const sheets = tabNames.map((title, sheetId) => ({
    properties: { title, sheetId, gridProperties: { rowCount: 30, columnCount: 26 } },
    data: [
      {
        rowData: [
          { values: [str(title)] },
          { values: [str('설명')] },
          { values: nativeTabs[title].map(str) },
        ] as { values: Cell[] }[],
      },
    ],
  }));
  const rows = (tab: Tab) => sheets.find((s) => s.properties.title === tab)!.data[0].rowData;
  const post = vi.fn();
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url);
    if (
      path.origin === 'https://www.googleapis.com' &&
      path.pathname === '/drive/v3/files/' + sheetId
    )
      return Response.json({
        id: sheetId,
        trashed: false,
        isAppAuthorized: true,
        capabilities: { canEdit: true },
      });
    expect(path.origin).toBe('https://sheets.googleapis.com');
    expect([
      '/v4/spreadsheets/' + sheetId,
      '/v4/spreadsheets/' + sheetId + ':batchUpdate',
    ]).toContain(path.pathname);
    if (init.method === 'GET') return Response.json({ sheets });
    const { requests } = JSON.parse(init.body as string);
    post(requests);
    for (const request of requests) {
      const op = request.updateCells;
      if (request.appendDimension) {
        const p = sheets[request.appendDimension.sheetId].properties.gridProperties;
        if (request.appendDimension.dimension === 'COLUMNS')
          p.columnCount += request.appendDimension.length;
        else p.rowCount += request.appendDimension.length;
      } else if (op) {
        const { sheetId, rowIndex, columnIndex } = op.start;
        const data = sheets[sheetId].data[0].rowData;
        while (data.length <= rowIndex) data.push({ values: [] });
        const row = data[rowIndex].values;
        op.rows[0].values.forEach((update: Cell, offset: number) => {
          const col = columnIndex + offset;
          const prior = row[col] ?? {};
          row[col] = {
            ...prior,
            userEnteredValue: update.userEnteredValue,
            ...(update.userEnteredFormat
              ? { userEnteredFormat: { ...prior.userEnteredFormat, ...update.userEnteredFormat } }
              : {}),
          };
        });
      } else expect(request.updateDimensionProperties).toBeDefined();
    }
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  return { rows, post, fetchMock };
}
