import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AxProjectManagerApp from './index';
import { useOsStore } from '@/core/store/osStore';

it.each([
  { role: 'member', isExample: false, hasTeamAccount: true },
  { role: 'admin', isExample: true, hasTeamAccount: true },
  { role: 'admin', isExample: false, hasTeamAccount: false },
])('gates direct admin entry for %o', async (access) => {
  window.history.replaceState(null, '', '/ax-manager?view=admin');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    workspaces: [{ id: 'w', name: '합성팀', ...access }],
  })));
  render(<AxProjectManagerApp />);
  expect(await screen.findByRole('heading', { name: '관리자' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '관리자' })).toBeNull();
  expect(screen.queryByTitle(/관리자 화면/)).toBeNull();
});

it('routes an authorized board to admin, work and accounts and restores the admin history entry', async () => {
  window.history.replaceState(null, '', '/ax-manager?view=admin');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    workspaces: [{ id: 'w', name: '합성팀', role: 'admin', isExample: false, hasTeamAccount: true }],
    accounts: [],
  })));
  render(<AxProjectManagerApp />);
  const admin = await screen.findByTitle(/관리자 화면/) as HTMLIFrameElement;
  expect(new URL(admin.src).searchParams.get('view')).toBe('admin');
  const message = (frame: HTMLIFrameElement, panel: string) => fireEvent(window, new MessageEvent('message', {
    origin: window.location.origin, source: frame.contentWindow, data: { type: 'ax-manager:' + panel },
  }));
  message(admin, 'work');
  expect(window.location.search).toBe('');
  message(screen.getByTitle(/업무 화면/) as HTMLIFrameElement, 'admin');
  expect(window.location.search).toBe('?view=admin');
  message(screen.getByTitle(/관리자 화면/) as HTMLIFrameElement, 'accounts');
  expect(screen.getByRole('heading', { name: '내 업무 계정' })).toBeVisible();
  expect(window.location.search).toBe('?view=accounts');
  window.history.back();
  expect(await screen.findByTitle(/관리자 화면/)).toBeVisible();
  expect(screen.getByRole('button', { name: '관리자' })).toHaveAttribute('aria-current', 'page');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('returns from the standalone app and minimizes the manager inside the OS', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ workspaces: [], accounts: [] })));
  window.history.replaceState(null, '', '/ax-manager');
  const old = useOsStore.getState();
  const minimizeWindow = vi.fn();
  try {
    useOsStore.setState({ windows: [{ appId: 'ax-project-manager', windowId: 'manager-window' } as typeof old.windows[number]], minimizeWindow });
    render(<AxProjectManagerApp />);
    const back = screen.getByRole('link', { name: 'OS 바탕화면' });
    expect(back).toHaveAttribute('href', '/');
    window.history.replaceState(null, '', '/');
    fireEvent.click(back);
    expect(minimizeWindow).toHaveBeenCalledWith('manager-window');
    await screen.findByRole('heading', { name: '프로젝트 현황' });
  } finally {
    useOsStore.setState({ windows: old.windows, minimizeWindow: old.minimizeWindow });
  }
});
it('guides a first visitor through direct consent and refreshes invited membership on focus', async () => {
  let joined = false;
  const fetcher = vi.fn(async (url: string) => {
    if (url === '/api/ax-manager/work')
      return Response.json({
        workspaces: joined ? [{ id: 'team', name: 'AX팀', role: 'member', isExample: false }] : [],
      });
    if (url === '/api/ax-manager/accounts')
      return Response.json({
        configured: true,
        osEmail: 'os@example.test',
        accounts: [],
      });
    if (url === '/api/ax-manager/github') return Response.json({ configured: true, accounts: [] });
    throw new Error('Unexpected URL ' + url);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<AxProjectManagerApp />);
  await screen.findByRole('heading', { name: '프로젝트 현황' });
  fireEvent.click(screen.getByRole('button', { name: '업무 계정 연결' }));
  const join = await screen.findByRole('button', {
    name: 'Google 연결',
  });
  expect(join.closest('form')).toHaveAttribute('action', '/api/ax-manager/accounts/connect');
  expect(join.closest('form')).toHaveAttribute('method', 'post');
  expect(screen.getByText(/팀 초대 후/)).toHaveTextContent('초대');
  expect(screen.queryByRole('button', { name: '팀 공유 공간 설정' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'GitHub 연결' })).toBeNull();
  joined = true;
  fireEvent.focus(window);
  expect(await screen.findByRole('button', { name: 'GitHub 연결' })).toBeTruthy();
});

it.each([false, true])('shows sheet settings only for a permitted account (%s) and keeps personal controls', async (canConfigureSheet) => {
  window.history.replaceState(null, '', '/ax-manager?view=accounts&account=new');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/ax-manager/work')
        return Response.json({
          workspaces: [
            { id: 'team', name: 'AX팀', role: 'member', isExample: false, hasTeamAccount: true },
          ],
        });
      if (url === '/api/ax-manager/accounts')
        return Response.json({
          configured: true,
          osEmail: 'os@example.test',
          accounts: [
            { id: 'old', email: 'private@example.test', provider: 'google', collection: null },
            {
              id: 'new',
              email: 'work@example.test',
              canConfigureSheet,
              provider: 'google',
              collection: '첫 수집 대기',
            },
          ],
        });
      if (url === '/api/ax-manager/github')
        return Response.json({ configured: true, accounts: [] });
      throw new Error('Unexpected URL ' + url);
    }),
  );
  render(<AxProjectManagerApp />);
  expect(await screen.findByRole('button', { name: /Chat.*공간 선택/ })).toBeTruthy();
  const account = screen.getByRole('combobox', { name: /연결 계정/ });
  expect(account).toHaveValue('new');
  fireEvent.click(screen.getByText('계정 관리'));
  expect(Boolean(screen.queryByText('시트 반영 계정으로 지정 (관리자)'))).toBe(canConfigureSheet);
  expect(screen.getByRole('button', { name: 'Google 연결 해제' })).toBeVisible();
  fireEvent.change(account, { target: { value: 'old' } });
  expect(screen.queryByRole('button', { name: /Chat.*공간 선택/ })).toBeNull();
});

it.each([true, false])(
  'says the Google account is connected once after sign-in (%s) and drops the account query',
  async (oauthReturn) => {
    window.history.replaceState(
      null,
      '',
      '/ax-manager?view=accounts&account=new' + (oauthReturn ? '&connected=google' : ''),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/ax-manager/work')
          return Response.json({
            workspaces: [
              { id: 'team', name: 'AX팀', role: 'member', isExample: false, hasTeamAccount: true },
            ],
          });
        if (url === '/api/ax-manager/accounts')
          return Response.json({
            configured: true,
            osEmail: 'os@example.test',
            accounts: [
              { id: 'old', email: 'private@example.test', provider: 'google', collection: null },
              { id: 'new', email: 'work@example.test', provider: 'google', collection: '첫 수집 대기' },
            ],
          });
        if (url === '/api/ax-manager/github') return Response.json({ configured: true, accounts: [] });
        if (url.endsWith('/chat-spaces'))
          return Response.json({ spaces: [], selected: [], revision: 'r' });
        throw new Error('Unexpected URL ' + url);
      }),
    );
    render(<AxProjectManagerApp />);
    const chat = await screen.findByRole('button', { name: 'Chat 수집 공간 선택' });
    expect(screen.getByRole('combobox', { name: /연결 계정/ })).toHaveValue('new');
    expect(window.location.search).toBe('?view=accounts');
    const notice = 'work@example.test Google 업무 계정을 연결했습니다.';
    expect(Boolean(screen.queryByText(notice))).toBe(oauthReturn);
    expect(chat).toHaveAttribute('aria-expanded', String(oauthReturn));
  },
);

it.each([false, true])(
  'opens the right default panel for an invited member with GitHub enrollment %s',
  async (enrolled) => {
    if (!enrolled) window.history.replaceState(null, '', '/ax-manager?view=sheet');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/ax-manager/work')
          return Response.json({
            workspaces: [
              {
                id: 'team',
                name: 'AX팀',
                role: 'member',
                isExample: false,
                hasTeamAccount: enrolled,
              },
            ],
          });
        if (url === '/api/ax-manager/accounts')
          return Response.json({
            configured: true,
            osEmail: 'os@example.test',
            accounts: [
              {
                id: 'private',
                email: 'personal@example.test',
                provider: 'google',
                collection: null,
              },
            ],
          });
        if (url === '/api/ax-manager/github')
          return Response.json({
            configured: true,
            accounts: enrolled ? [{ id: 'gh', login: 'work', collection: '첫 수집 대기' }] : [],
          });
        throw new Error('Unexpected URL ' + url);
      }),
    );
    render(<AxProjectManagerApp />);
    await screen.findByText('AX팀');
    if (enrolled) {
      expect(screen.getByTitle('AX팀 프로젝트 관리장 업무 화면')).toBeVisible();
      expect(screen.getByRole('link', { name: '프로젝트 관리장' })).toHaveAttribute(
        'aria-current',
        'page',
      );
    } else {
      expect(await screen.findByRole('heading', { name: '관리장 시트' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '내 업무 계정으로 시작' }));
      expect(await screen.findByRole('button', { name: 'GitHub 연결' })).toBeVisible();
      expect(screen.getByRole('button', { name: '업무 계정 연결' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      fireEvent.click(screen.getByRole('link', { name: '프로젝트 관리장' }));
      expect(screen.getByRole('heading', { name: '프로젝트 현황' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '관리장 시트' }));
      expect(screen.getByRole('heading', { name: '관리장 시트' })).toBeVisible();
      expect(screen.queryByTitle('AX팀 프로젝트 관리장 업무 화면')).toBeNull();
      expect(fetch).not.toHaveBeenCalledWith(
        expect.stringContaining('view=sheet'),
        expect.anything(),
      );
    }
  },
);
