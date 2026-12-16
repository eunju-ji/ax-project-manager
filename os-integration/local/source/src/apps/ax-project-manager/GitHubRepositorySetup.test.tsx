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
