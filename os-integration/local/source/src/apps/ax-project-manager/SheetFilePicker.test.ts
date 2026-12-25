// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { fileEditScope, sheetId } from '@/lib/ax-manager/sheetLocation';

it('shows only the designated file and verifies it with the connected server account', async () => {
  const source = readFileSync('public/ax-manager/sheet-picker.js', 'utf8');
  const documentStatus = { textContent: '' };
  const button = { disabled: true };
  const dataset = { file: sheetId, scope: fileEditScope, account: 'member@example.test' };
  const setFileIds = vi.fn().mockReturnThis();
  const picker = {
    setAppId: vi.fn().mockReturnThis(),
    setDeveloperKey: vi.fn().mockReturnThis(),
    setOAuthToken: vi.fn().mockReturnThis(),
    setOrigin: vi.fn().mockReturnThis(),
    enableFeature: vi.fn().mockReturnThis(),
    addView: vi.fn().mockReturnThis(),
    setCallback: vi.fn().mockReturnThis(),
    build: vi.fn().mockReturnThis(),
    setVisible: vi.fn(),
  };
  const init = vi.fn().mockReturnValue({ requestAccessToken: vi.fn() });
  const google = {
    accounts: { oauth2: { initTokenClient: init } },
    picker: {
      DocsView: vi.fn().mockImplementation(() => ({ setFileIds, setMode: vi.fn() })),
      PickerBuilder: vi.fn().mockImplementation(() => picker),
      ViewId: {},
      DocsViewMode: {},
      Feature: {},
      Action: { PICKED: 'picked', CANCEL: 'cancel' },
    },
  };
  const fetch = vi.fn().mockResolvedValue(Response.json({ canEdit: true }));
  const gapi = { load: (_: string, o: { callback(): void }) => o.callback() };
  runInNewContext(source, {
    google,
    gapi,
    window: { google, gapi },
    URL,
    location: new URL('https://example.test/ax-manager/sheet-access?account=id'),
    document: {
      querySelector: () => ({ dataset }),
      getElementById: (id: string) => (id === 'choose' ? button : documentStatus),
    },
    fetch,
  });
  const config = init.mock.calls[0][0];
  expect(config).toMatchObject({
    scope: fileEditScope,
    include_granted_scopes: false,
    login_hint: dataset.account,
  });
  config.callback({ scope: fileEditScope, access_token: 'mock-token' });
  expect(setFileIds).toHaveBeenCalledTimes(1);
  expect(setFileIds).toHaveBeenCalledWith(sheetId);
  const picked = picker.setCallback.mock.calls[0][0];
  await picked({ action: 'picked', docs: [{ id: 'other' }] });
  expect(fetch).not.toHaveBeenCalled();
  await picked({ action: 'picked', docs: [{ id: sheetId }] });
  expect(String(fetch.mock.calls[0][0])).toBe(
    'https://example.test/ax-manager/sheet-access?account=id&verify=1',
  );
  expect(documentStatus.textContent).toContain('시트 반영 계정으로 지정했습니다');
  expect(button.disabled).toBe(true);
});

it('offers a working reload when the Google SDK is unavailable', () => {
  const button = { disabled: true, textContent: '', onclick: vi.fn() };
  const reload = vi.fn();
  runInNewContext(readFileSync('public/ax-manager/sheet-picker.js', 'utf8'), {
    window: {},
    location: { reload },
    document: {
      querySelector: () => ({ dataset: {} }),
      getElementById: (id: string) => (id === 'choose' ? button : { textContent: '' }),
    },
  });
  expect(button.disabled).toBe(false);
  expect(button.textContent).toContain('다시 불러오기');
  button.onclick();
  expect(reload).toHaveBeenCalledOnce();
});
