import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import GitHubRepositorySetup from './GitHubRepositorySetup';

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});
it('shows a collection stopped by the user', () => {
  render(<GitHubRepositorySetup id="a" login="member" collection="사용자 요청으로 중지" />);
  expect(screen.getByText('사용자 요청으로 중지')).toBeVisible();
});
it('prompts after login and checks the same account when the installer returns', async () => {
  window.history.replaceState(null, '', '/ax-manager?view=accounts&githubAccount=a');
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ready: false, syncing: false }))
    .mockResolvedValueOnce(Response.json({ ready: true, syncing: true }));
  vi.stubGlobal('fetch', fetcher);
  render(<GitHubRepositorySetup id="a" login="member" />);
  const install = await screen.findByRole('link', { name: /저장소 선택/ });
  expect(screen.getByText('@member에서 가져올 저장소를 선택하세요')).toBeVisible();
  expect(install).toHaveAttribute(
    'href',
    'https://github.com/apps/artience-ax-team-manager/installations/new',
  );
  fireEvent.click(install);
  fireEvent.focus(window);
  expect(await screen.findByText('업데이트 중')).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(
    fetcher.mock.calls.every(
      ([url, options]) => url.endsWith('/a/repositories') && options.method === 'POST',
    ),
  ).toBe(true);
});
it('shows a failed collection with its last success and retries the same account', async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetcher);
  const onRetried = vi.fn();
  render(
    <GitHubRepositorySetup
      id="a"
      login="member"
      collection="[failed] 자료 조회 실패 (HTTP 500)"
      collectedAt="2026-12-24T02:00:00Z"
      onRetried={onRetried}
    />,
  );
  expect(screen.getByText('업데이트 실패 · 마지막 성공 2026-12-24 11:00')).toBeVisible();
  expect(screen.queryByText(/HTTP/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await vi.waitFor(() => expect(onRetried).toHaveBeenCalled());
  expect(fetcher).toHaveBeenCalledWith('/api/ax-manager/github/a/retry', { method: 'POST' });
});
it('asks to reconnect an expired GitHub account', () => {
  const onReconnect = vi.fn();
  render(
    <GitHubRepositorySetup
      id="a"
      login="member"
      collection="[needs_reconnect] 계정 인증 갱신 실패 (HTTP 401)"
      onReconnect={onReconnect}
    />,
  );
  expect(screen.getByText('연결이 만료되어 자료를 읽지 못했습니다')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '다시 연결' }));
  expect(onReconnect).toHaveBeenCalled();
});
