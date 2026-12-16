import { sheetId } from '../sheetLocation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { publishGwsTeamSheet } from '../gwsSheet';
import { digest, planGwsSheet, verified } from '../gwsSheetPlan';
import { readGwsWorkbook, type GwsGrid } from '../gwsSheetRead';
import { nativeTabs, tabNames } from '../autoSheetProjection';
import { callGwsTool } from '../gwsTransport';
import type { Cell } from '../autoSheet';

vi.mock('../gwsTransport', () => ({ callGwsTool: vi.fn() }));
const tool = vi.mocked(callGwsTool);
const data = {
  demoAsOf: '2026-12-02',
  projects: [{ project_id: 'P', name: '테스트' }],
  tasks: [],
  persons: [],
  runs: [],
  worklogs: [],
  sources: [],
  sourceEvents: [],
  reviews: [],
  links: [],
  history: [],
};
const pin = {
  fileId: sheetId,
  stable: true,
  trashed: false,
  driveVersionBefore: '12',
  driveVersionAfter: '12',
};
const complete = { state: 'complete', remaining: null };
const policy = {
  protocol: 'artiws.policy-execution.v1',
  policyRevision: 'p1',
  policyDigest: '4'.repeat(64),
};
function fixture() {
  const sheets = tabNames.map(
    (title, sheetId): GwsGrid => ({
      properties: { sheetId, title, gridProperties: { rowCount: 20, columnCount: 26 } },
      data: [
        {
          rowData: [
            {},
            {},
            { values: nativeTabs[title].map((v) => ({ userEnteredValue: { stringValue: v } })) },
          ],
        },
      ],
      merges: [],
    }),
  );
  let auto = false;
  let unknown = false;
  let binding = 'conn';
  let stale = false;
  let batch: ReturnType<typeof planGwsSheet>['changes'] = [];
  const read = (value: unknown) => ({
    ok: true,
    data: {
      value,
      meta: { state: 'fresh', binding: { connectionId: binding, epoch: 1, googleSubject: 'sub' } },
    },
  });
  tool.mockImplementation(async (_access, name, args) => {
    if (name === 'artiws_gws_read') {
      if (args.operation === 'sheets.spreadsheets.describe')
        return read({
          title: '팀 시트',
          pin,
          completeness: complete,
          sheets: sheets.map((s) => ({
            sheetId: s.properties.sheetId,
            title: s.properties.title,
            kind: 'grid',
            rowCount: 20,
            columnCount: 26,
            dataExtent: { endRow: s.data![0].rowData!.length, endColumn: 26 },
          })),
        });
      const input = args.input as {
        range: { sheetId: number; startRow: number; endRow: number; endColumn: number };
      };
      const { range } = input,
        sheet = sheets[range.sheetId];
      return read({
        pin,
        completeness: complete,
        matchesExpected: !stale,
        sheet: { sheetId: range.sheetId, titleAtRead: sheet.properties.title },
        window: range,
        merges: [],
        numberFormats: [],
        rows: Array.from({ length: range.endRow - range.startRow }, (_, i) => {
          const row = i + range.startRow,
            cells = sheet.data![0].rowData![row]?.values ?? [];
          return {
            row,
            cells: Array.from({ length: range.endColumn }, (_, col) => {
              const v = cells[col]?.userEnteredValue;
              return {
                src: v ? 'entered' : 'empty',
                f: null,
                nf: null,
                v:
                  v?.stringValue !== undefined
                    ? { k: 'text', s: v.stringValue }
                    : v?.numberValue !== undefined
                      ? { k: 'number', n: v.numberValue }
                      : { k: 'empty' },
              };
            }),
          };
        }),
      });
    }
    if (name === 'artiws_v15_artifact_prepare') {
      batch = args.changes as typeof batch;
      return {
        proposalId: 'p-1',
        previewHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        preview: {
          service: 'drive',
          action: 'apply_sheet_changes',
          target: { fileId: sheetId, exposure: 'internal', changes: batch },
        },
        risk: 'routine',
        approvalRequired: !auto,
        policy: { ...policy, mode: auto ? 'automatic' : 'human' },
      };
    }
    if (name === 'artiws_v13_capabilities')
      return { connection: { connectionId: binding }, policyExecution: policy };
    if (name === 'artiws_action_execute_policy') {
      if (unknown) throw new Error('timeout');
      return { receiptId: 'r', proposalId: 'p-1', outcome: 'succeeded' };
    }
    throw new Error('unexpected tool');
  });
  return {
    sheets,
    batch: () => batch,
    auto: () => {
      auto = true;
    },
    unknown: () => {
      unknown = true;
    },
    wrongIdentity: () => {
      binding = 'other';
    },
    stale: () => {
      stale = true;
    },
    apply: () => {
      for (const c of batch) {
        if (c.kind !== 'sheet-cells') continue;
        const s = c.selection,
          rows = sheets[s.sheetId].data![0].rowData!;
        const row = (rows[s.startRow] ??= { values: [] }).values!;
        c.cells[0].forEach((v, i) => {
          row[s.startColumn + i] =
            v.kind === 'text'
              ? { userEnteredValue: { stringValue: v.value } }
              : v.kind === 'number'
                ? { userEnteredValue: { numberValue: v.value } }
                : {};
        });
      }
    },
  };
}
const run = (stored?: unknown, dataset = data) =>
  publishGwsTeamSheet(dataset, 'access', sheetId, 'conn', stored);
beforeEach(() => {
  tool.mockReset();
});

describe('gws-work sheet publishing', () => {
  it('verifies the date format for every cell in an explicitly formatted range', () => {
    const f = fixture();
    const selection = {
      kind: 'sheet-range' as const,
      sheetId: 0,
      startRow: 3,
      endRow: 4,
      startColumn: 0,
      endColumn: 2,
    };
    const proof = [
      {
        selection,
        digest: digest([
          [
            { kind: 'number', value: 46000 },
            { kind: 'number', value: 46001 },
          ],
        ]),
        numberFormat: 'DATE' as const,
      },
    ];
    const cells: Cell[] = [
      {
        userEnteredValue: { numberValue: 46000 },
        userEnteredFormat: { numberFormat: { type: 'DATE' } },
      },
      { userEnteredValue: { numberValue: 46001 } },
    ];
    f.sheets[0].data![0].rowData![3] = { values: cells };
    expect(verified(f.sheets, proof, true)).toBe(true);
    expect(verified(f.sheets, proof)).toBe(false);
    cells[1].userEnteredFormat = { numberFormat: { type: 'DATE' } };
    expect(verified(f.sheets, proof)).toBe(true);
  });
  it('leaves an expired human proposal available for manual review without creating another proposal', async () => {
    fixture();
    const first = await run();
    first.state.pending!.expiresAt = new Date(0).toISOString();
    expect((await run(first.state)).state.pending?.operationKey).toBe(
      first.state.pending?.operationKey,
    );
    expect(tool.mock.calls.filter((c) => c[1] === 'artiws_v15_artifact_prepare')).toHaveLength(1);
  });
  it('holds a single human proposal until observed and excludes manual columns from writes', async () => {
    const f = fixture();
    const first = await run();
    expect(first.outcome).toContain('승인');
    expect(first.published).toBe(false);
    expect((await run(first.state)).state.pending?.proposalId).toBe('p-1');
    expect(tool.mock.calls.filter((c) => c[1] === 'artiws_v15_artifact_prepare')).toHaveLength(1);
    const rowChanges = f.batch().filter((c) => c.selection.startRow === 3);
    expect(rowChanges.every((c) => c.selection.endColumn <= 7 || c.selection.startColumn > 8)).toBe(
      true,
    );
    f.apply();
    const manual: Cell = { userEnteredValue: { stringValue: '담당자 메모' } };
    f.sheets[0].data![0].rowData![3].values![7] = manual;
    expect((await run(first.state)).published).toBe(true);
    expect(tool.mock.calls.some((c) => c[1] === 'artiws_action_execute_policy')).toBe(false);
    const newer = await run(first.state, {
      ...data,
      projects: [{ project_id: 'P', name: '변경' }],
    });
    expect(newer.published).toBe(false);
    expect(
      f
        .batch()
        .some(
          (c) =>
            c.kind === 'sheet-cells' &&
            c.cells[0].some((v) => v.kind === 'text' && v.value === '변경'),
        ),
    ).toBe(true);
  });
  it.each([
    { epoch: 2, googleSubject: 'sub' },
    { epoch: 1, googleSubject: 'other' },
  ])('rejects a range returned under a changed Google binding', async (rebound) => {
    fixture();
    const serve = tool.getMockImplementation()!;
    tool.mockImplementation(async (access, name, args) => {
      const reply = await serve(access, name, args);
      if (args.operation === 'sheets.ranges.read')
        Object.assign(
          (reply as { data: { meta: { binding: unknown } } }).data.meta.binding as object,
          rebound,
        );
      return reply;
    });
    await expect(
      readGwsWorkbook('access', sheetId, 'conn', { epoch: 1, googleSubject: 'sub' }),
    ).rejects.toThrow('범위');
    expect(tool).toHaveBeenCalledTimes(2);
  });
  it('preserves manual edits and refuses stale or differently bound source reads', async () => {
    const f = fixture();
    const first = await run();
    f.apply();
    f.sheets[0].data![0].rowData![3].values![0] = {
      userEnteredValue: { stringValue: '사용자 편집' },
    };
    await expect(run()).rejects.toThrow('수동 변경');
    f.stale();
    await expect(run(first.state)).rejects.toThrow('범위');
    f.wrongIdentity();
    await expect(readGwsWorkbook('access', sheetId, 'conn')).rejects.toThrow('범위');
  });
  it('dispatches the exact automatic proposal once and requires read-back to mark it posted', async () => {
    const f = fixture();
    f.auto();
    const first = await run();
    const next = await run(first.state);
    expect(next.state.pending?.phase).toBe('check');
    expect(next.published).toBe(false);
    expect((await run(next.state)).published).toBe(false);
    expect(tool.mock.calls.filter((c) => c[1] === 'artiws_action_execute_policy')).toHaveLength(1);
    f.apply();
    expect((await run(next.state)).published).toBe(true);
  });
  it('never resends a dispatch with an unknown result', async () => {
    const f = fixture();
    f.auto();
    f.unknown();
    const first = await run(),
      next = await run(first.state);
    expect(next.state.pending?.phase).toBe('unknown');
    await run(next.state);
    expect(tool.mock.calls.filter((c) => c[1] === 'artiws_action_execute_policy')).toHaveLength(1);
    expect(
      f
        .batch()
        .some(
          (c) => c.kind === 'sheet-cells' && c.beforeRangeHash === digest([[{ kind: 'empty' }]]),
        ),
    ).toBe(true);
  });
});
