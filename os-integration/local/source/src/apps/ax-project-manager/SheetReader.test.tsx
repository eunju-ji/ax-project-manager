import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AxProjectManagerApp from './index';
import SheetReader from './SheetReader';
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

it('says why the team record cannot be read instead of promising a retry', async () => {
  for (const [status, text] of [
    [401, '다시 로그인한 뒤 이 화면을 새로 고치세요.'],
    [403, '팀 기록을 볼 권한이 없습니다. 관리장 운영자에게 문의하세요.'],
    [404, '이 워크스페이스를 찾지 못했습니다. 관리장 운영자에게 문의하세요.'],
  ] as const) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'x' }, { status })),
    );
    const view = render(
      <SheetReader workspaceId="00000000-0000-4000-8000-000000000001">{null}</SheetReader>,
    );
    expect(await screen.findByText((content) => content.includes(text))).toBeVisible();
    expect(screen.queryByText(/잠시 후|읽고 있습니다/)).toBeNull();
    view.unmount();
  }
});

it('stops the loading notice when the team record has no tabs', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json([])),
  );
  render(<SheetReader workspaceId="00000000-0000-4000-8000-000000000001">{null}</SheetReader>);
  expect(await screen.findByText('아직 표시할 팀 기록이 없습니다.')).toBeVisible();
  expect(screen.queryByText('OS 팀 기록을 읽고 있습니다.')).toBeNull();
});

it('reads the team record again after access is granted', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: 'x' }, { status: 403 }))
      .mockImplementation(async () =>
        Response.json([
          { name: '태스크', columns: [{ index: 0, label: '태스크' }], rows: [['팀 업무']] },
        ]),
      );
    vi.stubGlobal('fetch', fetcher);
    render(<SheetReader workspaceId="00000000-0000-4000-8000-000000000001">{null}</SheetReader>);
    expect(await screen.findByText(/볼 권한이 없습니다/)).toBeVisible();
    await vi.advanceTimersByTimeAsync(15000);
    expect(await screen.findByText('팀 업무')).toBeVisible();
    expect(screen.queryByText(/볼 권한이 없습니다/)).toBeNull();
    expect(fetcher.mock.calls[1][1].headers).toEqual({});
  } finally {
    vi.useRealTimers();
  }
});
