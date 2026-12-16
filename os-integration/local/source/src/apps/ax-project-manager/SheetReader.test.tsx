import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AxProjectManagerApp from './index';
import { sheetUrl } from '@/lib/ax-manager/sheetLocation';

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});
it('opens one shared sheet without choosing an account and shows both GitHub logins', async () => {
  window.history.replaceState(null, '', '/ax-manager?view=sheet');
  const fetcher = vi.fn(async (url: string) => {
    if (url === '/api/ax-manager/work')
      return Response.json({
        workspaces: [
          { id: 'team', name: 'AX팀', role: 'member', hasTeamAccount: true, isExample: false },
        ],
      });
    if (url.includes('view=sheet'))
      return Response.json([
        { name: '태스크', columns: [{ index: 0, label: '태스크' }], rows: [['팀 업무']] },
      ]);
    if (url === '/api/ax-manager/accounts')
      return Response.json({ configured: true, accounts: [] });
    if (url === '/api/ax-manager/github')
      return Response.json({
        configured: true,
        accounts: [
          { id: 'one', login: 'first', collection: '조회 완료' },
          {
            id: 'two',
            login: 'second',
            collection: 'AI 결과 검증 · 재시도 대기',
            warnings: ['근거 불일치'],
          },
        ],
      });
    throw Error('Unexpected URL');
  });
  vi.stubGlobal('fetch', fetcher);
  render(<AxProjectManagerApp />);
  expect(await screen.findByText('팀 업무')).toBeVisible();
  expect(screen.getByRole('link', { name: /Google 공유 시트 열기/ })).toHaveAttribute(
    'href',
    sheetUrl + '/edit',
  );
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.includes('/accounts'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '업무 계정 연결' }));
  expect(await screen.findByText('@first')).toBeVisible();
  expect(screen.getByText('@second')).toBeVisible();
  expect(screen.queryByText(/근거 불일치|AI 결과 검증/)).toBeNull();
  expect(screen.getByRole('button', { name: 'GitHub 계정 추가' })).toBeVisible();
});
