import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Accounts from './Accounts';
import type { ManagerAccount } from './useManagerAccounts';

const id = '00000000-0000-4000-8000-000000000001';
const base: ManagerAccount = {
  id,
  email: 'member@example.test',
  provider: 'google',
  canConfigureSheet: true,
  lastReadAt: null,
  rowCount: null,
  lastReadResult: null,
  collection: '조회 완료',
  publication: '[not_publisher] 시트 반영 계정으로 지정되지 않은 계정입니다.',
  collectedAt: '2026-12-24T02:00:00Z',
  publishedAt: null,
  warnings: [],
};
function show(account: Partial<ManagerAccount>) {
  const full = { ...base, ...account };
  const refresh = vi.fn(async () => {});
  render(
    <Accounts
      teamSpace
      account={full}
      status={{ configured: true, osEmail: full.email, accounts: [full] }}
      refresh={refresh}
      onSelect={() => {}}
    />,
  );
  return { refresh };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('shows a finished collection with its KST time and no sheet line for a member', () => {
  show({});
  expect(screen.getByText('업데이트 완료 · 2026-12-24 11:00')).toBeVisible();
  expect(screen.getByText('연결됨')).toBeVisible();
  expect(screen.queryByText(/시트 반영 계정 ·/)).toBeNull();
});

it('names the failure, the last success and retries this account', async () => {
  const fetcher = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetcher);
  const { refresh } = show({ collection: '[failed] 자료 조회 실패 (HTTP 500)' });
  expect(screen.getByText('업데이트 실패 · 마지막 성공 2026-12-24 11:00')).toBeVisible();
  expect(screen.queryByText(/HTTP/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(await screen.findByText('업데이트를 다시 시작했습니다.')).toBeVisible();
  expect(fetcher).toHaveBeenCalledWith('/api/ax-manager/accounts/' + id + '/retry', {
    method: 'POST',
  });
  expect(refresh).toHaveBeenCalled();
});

it('marks an expired account and reconnects the same account', async () => {
  const fetcher = vi.fn(async () => Response.json({ connected: true }));
  vi.stubGlobal('fetch', fetcher);
  show({ collection: '계정 인증 갱신 실패 · 연결 상태를 확인하세요 (HTTP 401)' });
  expect(screen.getByText('다시 연결 필요')).toBeVisible();
  expect(screen.queryByText('연결됨')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '다시 연결' }));
  await vi.waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      '/api/ax-manager/accounts/connect?reuse=1&account=' + id,
      expect.objectContaining({ method: 'POST' }),
    ),
  );
});

it('shows the sheet account, names the admin menu and warns before disconnecting it', async () => {
  const fetcher = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetcher);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  show({
    publication: '[done] 시트 반영 확인 완료',
    publishedAt: '2026-12-24T06:30:00Z',
  });
  expect(screen.getByText('시트 반영 계정 · 마지막 반영 2026-12-24 15:30')).toBeVisible();
  expect(screen.getByRole('link', { name: '시트 반영 계정으로 지정 (관리자)' })).toHaveAttribute(
    'href',
    '/ax-manager/sheet-access?account=' + id,
  );
  expect(
    screen.getByText(
      'OS가 이 계정으로 AX팀 관리장 시트를 갱신합니다. 팀원은 설정하지 않아도 됩니다.',
    ),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Google 연결 해제' }));
  expect(confirm.mock.calls[0][0]).toContain('시트 갱신이 멈춥니다');
  expect(fetcher).not.toHaveBeenCalled();
});

it('disconnects a member account without the sheet warning', async () => {
  const fetcher = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetcher);
  const confirm = vi.spyOn(window, 'confirm');
  show({});
  fireEvent.click(screen.getByRole('button', { name: 'Google 연결 해제' }));
  await vi.waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith('/api/ax-manager/accounts/' + id, { method: 'DELETE' }),
  );
  expect(confirm).not.toHaveBeenCalled();
});
