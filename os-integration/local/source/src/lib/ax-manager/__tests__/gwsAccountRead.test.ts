import { beforeEach, expect, it, vi } from 'vitest';
import { readGwsAccountSheet } from '../gwsAccountRead';
import { ranges } from '../accountsSheet';
import { sheetId } from '../sheetLocation';
import { GwsConnectionError } from '../gwsWorkAuth';
const mock = vi.hoisted(() => ({
  read: vi.fn(),
  verify: vi.fn(),
  execute: vi.fn(),
  connection: vi.fn(),
}));
vi.mock('../gwsWorkAuth', async (original) => ({
  ...(await original<typeof import('../gwsWorkAuth')>()),
  gwsWorkConnection: mock.connection,
}));
vi.mock('../gwsSheetRead', () => ({ readGwsWorkbookDetails: mock.read }));
vi.mock('@/lib/db/withUserScope', () => ({
  withUserScope: (_user: string, run: (tx: unknown) => unknown) => run({ execute: mock.execute }),
}));
beforeEach(() => {
  vi.resetAllMocks();
  mock.connection.mockResolvedValue({
    access: 'access',
    connectionId: 'binding',
    epoch: 2,
    googleSubject: 'sub',
    verify: mock.verify,
  });
  mock.read.mockResolvedValue({
    title: 'AX팀 관리장',
    sheets: ranges.map(([title, column]) => {
      const index = column.charCodeAt(0) - 65;
      const values = Array.from({ length: index + 1 }, () => ({
        userEnteredValue: { stringValue: '' },
      }));
      values[index].userEnteredValue.stringValue = '업무';
      return {
        properties: { title },
        data: [{ rowData: [{}, {}, {}, { values }, { values: [] }] }],
      };
    }),
  });
});
it('counts only the manager data column on each tab and verifies the connection before saving', async () => {
  const response = await readGwsAccountSheet('user', 'account');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ sheetTitle: 'AX팀 관리장', rowCount: 7 });
  expect(mock.read).toHaveBeenCalledWith('access', sheetId, 'binding', {
    epoch: 2,
    googleSubject: 'sub',
  });
  expect(mock.verify.mock.invocationCallOrder[0]).toBeLessThan(
    mock.execute.mock.invocationCallOrder[0],
  );
});
it('does not return stale sheet data after disconnect', async () => {
  mock.verify.mockRejectedValue(new Error('gone'));
  const response = await readGwsAccountSheet('user', 'account');
  expect(response.status).toBe(409);
  expect(mock.execute).not.toHaveBeenCalled();
  expect(await response.text()).not.toContain('AX팀 관리장');
});
it('reports the same failed connection step as background collection', async () => {
  mock.connection.mockRejectedValue(
    new GwsConnectionError('gws-work 업무 접근 권한 확인 실패', 403),
  );
  const response = await readGwsAccountSheet('user', 'account');
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'gws-work 업무 접근 권한 확인 실패' });
  expect(mock.read).not.toHaveBeenCalled();
});
