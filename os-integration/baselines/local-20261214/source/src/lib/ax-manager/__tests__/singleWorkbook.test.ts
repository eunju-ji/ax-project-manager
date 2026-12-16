import { afterEach, expect, it, vi } from 'vitest';
import { publishTeamSheet } from '../autoSheet';
import { publishGwsTeamSheet } from '../gwsSheet';
import { readGwsWorkbookDetails } from '../gwsSheetRead';
import { outputSheet } from '../outputSheet';
import { fileEditScope, hasFileEditGrant, sheetId } from '../sheetLocation';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('rejects a different output file before either publisher contacts Google', async () => {
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  vi.stubEnv('AX_MANAGER_OUTPUT_SHEET_ID', 'another-file');
  expect(outputSheet()).toBe('');
  await expect(publishTeamSheet({}, 'token', 'another-file')).rejects.toThrow('관리장만');
  await expect(publishGwsTeamSheet({}, 'token', 'another-file', 'conn', null)).rejects.toThrow(
    '관리장만',
  );
  await expect(readGwsWorkbookDetails('token', 'another-file', 'conn')).rejects.toThrow('관리장만');
  expect(network).not.toHaveBeenCalled();
});

it('only enables local publication for an explicit canonical ID', () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXTAUTH_URL', 'http://127.0.0.1:3000');
  vi.stubEnv('AX_MANAGER_OUTPUT_SHEET_ID', '');
  expect(outputSheet()).toBe('');
  vi.stubEnv('AX_MANAGER_OUTPUT_SHEET_ID', sheetId);
  expect(outputSheet()).toBe(sheetId);
});

it('requires Google to confirm file authorization and editor access before writing', async () => {
  for (const metadata of [
    { id: sheetId, isAppAuthorized: false, capabilities: { canEdit: true } },
    { id: sheetId, isAppAuthorized: true, capabilities: { canEdit: false } },
    { id: 'other', isAppAuthorized: true, capabilities: { canEdit: true } },
  ]) {
    const network = vi.fn().mockResolvedValue(Response.json({ ...metadata, trashed: false }));
    vi.stubGlobal('fetch', network);
    await expect(publishTeamSheet({}, 'token', sheetId)).rejects.toThrow('편집 연결');
    expect(network).toHaveBeenCalledTimes(1);
  }
});

it('refuses old spreadsheet-wide grants even alongside a file grant', () => {
  expect(hasFileEditGrant(fileEditScope)).toBe(true);
  expect(hasFileEditGrant()).toBe(false);
  for (const broad of ['drive', 'spreadsheets'])
    expect(hasFileEditGrant(fileEditScope + ' https://www.googleapis.com/auth/' + broad)).toBe(
      false,
    );
});
