import type { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/ax-manager/accounts/[id]/sheet-approval/route';
import { browserUser } from '../accounts';
import { withUserScope } from '@/lib/db/withUserScope';
import { gwsWorkConnection } from '../gwsWorkAuth';
import { readGwsWorkbookDetails } from '../gwsSheetRead';
import { callGwsTool, GwsError } from '../gwsTransport';
import { digest, planGwsSheet } from '../gwsSheetPlan';
import { workspaceData } from '../work';
import { nativeTabs, tabNames } from '../autoSheetProjection';
import { gwsSheetState } from '../gwsSheet';
import { sheetId } from '../sheetLocation';
import type { z } from 'zod';
vi.mock('../accounts', () => ({
  browserUser: vi.fn(),
  noSession: () => Response.json({}, { status: 401 }),
}));
vi.mock('../accountsRead', () => ({ validAccountId: (v: string) => v === 'account' }));
vi.mock('@/lib/db/withUserScope', () => ({ withUserScope: vi.fn() }));
vi.mock('../gwsWorkAuth', () => ({ gwsWorkConnection: vi.fn() }));
vi.mock('../work', () => ({ workspaceData: vi.fn() }));
vi.mock('../gwsSheetRead', () => ({ readGwsWorkbookDetails: vi.fn() }));
vi.mock('../gwsTransport', async (original) => ({
  ...(await original<typeof import('../gwsTransport')>()),
  callGwsTool: vi.fn(),
}));
const tool = vi.mocked(callGwsTool);
const data = {
  projects: [{ project_id: 'P', name: '프로젝트' }],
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
const post = (body: unknown) =>
  POST(
    new Request('https://test/api', { method: 'POST', body: JSON.stringify(body) }) as NextRequest,
    { params: { id: 'account' } },
  );
function setup() {
  const sheets = tabNames.map((title, sheetId) => ({
    properties: { sheetId, title, gridProperties: { rowCount: 50, columnCount: 26 } },
    merges: [],
    data: [
      {
        rowData: [
          {},
          {},
          { values: nativeTabs[title].map((s) => ({ userEnteredValue: { stringValue: s } })) },
        ],
      },
    ],
  }));
  const changes = planGwsSheet(data, sheets, sheetId).changes;
  const result = { title: '관리장', sheets, version: '3' };
  vi.mocked(readGwsWorkbookDetails).mockResolvedValue(result);
  vi.mocked(browserUser).mockResolvedValue({
    id: 'user',
    email: 'user@example.test',
    name: 'OS 팀원',
  });
  const team = {
    dataset: data,
    isExample: false,
    revision: 'v1',
    name: '팀',
    description: null,
    role: 'member' as const,
    members: [{ id: 'user', name: 'OS 팀원' }],
  };
  vi.mocked(workspaceData).mockResolvedValue(team);
  const verify = vi.fn().mockResolvedValue(undefined);
  vi.mocked(gwsWorkConnection).mockResolvedValue({
    access: 'access',
    chatSpaces: [],
    connectionId: 'conn',
    epoch: 1,
    googleSubject: 'me',
    principal: 'me',
    email: 'user@example.test',
    verify,
  });
  let state: z.infer<typeof gwsSheetState> = {
    target: sheetId,
    connectionId: 'conn',
    generation: 0,
    binding: { epoch: 1, googleSubject: 'me' },
    pending: {
      phase: 'review',
      proposalId: 'p',
      exposure: 'internal',
      fileVersion: '3',
      expiresAt: new Date(Date.now() - 60000).toISOString(),
      previewHash: 'a'.repeat(64),
      operationKey: 'axsheet-' + digest([sheetId, 'conn', 0, 1, 'me', changes]),
      proof: changes.flatMap((c) =>
        c.kind === 'sheet-cells' ? [{ selection: c.selection, digest: digest(c.cells) }] : [],
      ),
    },
  };
  let owns = true;
  const execute = async (q: SQL) => {
    const stmt = new PgDialect().sqlToQuery(q);
    if (stmt.sql.startsWith('SELECT id,workspace_id'))
      return owns ? [{ id: 'job', workspace_id: 'team' }] : [];
    if (stmt.sql.startsWith('SELECT j.gws_sheet_state')) return [{ state: structuredClone(state) }];
    if (stmt.sql.startsWith('UPDATE ax_manager_sync_jobs')) {
      state = JSON.parse(String(stmt.params[0]));
      return [];
    }
    throw new Error('unexpected query');
  };
  vi.mocked(withUserScope).mockImplementation(async (user, cb) => {
    expect(user).toBe('user');
    return cb({ execute } as never);
  });
  return {
    state: () => state,
    result,
    team,
    disown: () => {
      owns = false;
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('AX_MANAGER_OUTPUT_SHEET_ID', sheetId);
  vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 6).toString('base64'));
});
afterEach(() => {
  vi.unstubAllEnvs();
});
describe('sheet approval HTTP route', () => {
  it('refuses stored proposals for another spreadsheet before reading or dispatching them', async () => {
    const h = setup();
    h.state().target = 'previous-test-copy';
    expect((await post({ step: 'preview' })).status).toBe(409);
    expect(readGwsWorkbookDetails).not.toHaveBeenCalled();
    expect(tool).not.toHaveBeenCalled();
  });
  it('requires separate explicit clicks bound to the displayed sheet, then to the server preview and token', async () => {
    const h = setup();
    const preview = await (await post({ step: 'preview' })).json();
    expect(preview.rows[0].address).toContain('프로젝트 현황!');
    expect(tool).not.toHaveBeenCalled();
    tool.mockResolvedValueOnce({
      status: 'CONFIRMATION_REQUIRED',
      confirmToken: 'server-secret',
      preview: { service: 'drive', action: 'apply_sheet_changes', target: { fileId: sheetId } },
    });
    const confirmation = await (await post({ step: 'approve', key: preview.key })).json();
    expect(confirmation.serverPreview).toContain(sheetId);
    expect(confirmation.key).not.toBe(preview.key);
    expect(JSON.stringify([h.state(), confirmation])).not.toContain('server-secret');
    expect((await post({ step: 'confirm', key: preview.key })).status).toBe(409);
    tool.mockResolvedValueOnce({ status: 'OK' });
    expect((await post({ step: 'confirm', key: confirmation.key })).status).toBe(200);
    expect(tool.mock.calls[1][2]).toEqual({
      ...tool.mock.calls[0][2],
      confirmToken: 'server-secret',
    });
    expect(h.state().pending?.phase).toBe('check');
    expect((await post({ step: 'confirm', key: confirmation.key })).status).toBe(409);
    expect(tool).toHaveBeenCalledTimes(2);
  });
  it('rejects changed target in the server challenge and handles a definite refusal distinctly from lost dispatch', async () => {
    const h = setup(),
      { key } = await (await post({ step: 'preview' })).json();
    tool.mockResolvedValueOnce({
      status: 'CONFIRMATION_REQUIRED',
      confirmToken: 'secret',
      preview: { service: 'drive', action: 'apply_sheet_changes', target: { fileId: 'other' } },
    });
    expect((await (await post({ step: 'approve', key })).json()).message).toContain('일치하지');
    expect(h.state().pending?.manual).toBeUndefined();
    tool.mockRejectedValueOnce(new GwsError('TOOL_ERROR', undefined, { status: 'REJECTED' }));
    expect((await (await post({ step: 'approve', key })).json()).message).toContain('거절');
    expect(h.state().pending?.phase).toBe('review');
    tool.mockRejectedValueOnce(new GwsError('TIMEOUT'));
    await post({ step: 'approve', key });
    expect(h.state().pending?.phase).toBe('unknown');
    expect((await post({ step: 'approve', key })).status).toBe(409);
  });
  it('restores review after a failed read before dispatch', async () => {
    const h = setup(),
      { key } = await (await post({ step: 'preview' })).json();
    vi.mocked(readGwsWorkbookDetails)
      .mockResolvedValueOnce(h.result)
      .mockRejectedValueOnce(new Error('timeout'));
    expect((await (await post({ step: 'approve', key })).json()).message).toContain('반영 전 확인');
    expect(h.state().pending?.phase).toBe('review');
    expect(tool).not.toHaveBeenCalled();
  });
  it('rechecks file and team versions, membership, live proposal expiry and session before dispatch', async () => {
    const h = setup(),
      { key } = await (await post({ step: 'preview' })).json();
    h.result.version = '4';
    expect((await post({ step: 'approve', key })).status).toBe(409);
    h.result.version = '3';
    h.team.revision = 'v2';
    expect((await post({ step: 'approve', key })).status).toBe(409);
    h.team.revision = 'v1';
    h.state().pending!.expiresAt = new Date(Date.now() + 600000).toISOString();
    expect((await post({ step: 'approve', key })).status).toBe(409);
    h.disown();
    expect((await post({ step: 'preview' })).status).toBe(409);
    vi.mocked(browserUser).mockResolvedValue(null);
    expect((await post({ step: 'preview' })).status).toBe(401);
    expect(tool).not.toHaveBeenCalled();
  });
});
