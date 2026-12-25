import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import GitHubAccounts from './GitHubAccounts';

const id = '00000000-0000-4000-8000-000000000002';
const listed = { configured: true, accounts: [{ id, login: 'member', collection: '조회 완료' }] };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubFetch(remove: () => Promise<Response>) {
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === 'DELETE' ? remove() : Response.json(listed),
  );
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
const deletes = (fetcher: ReturnType<typeof stubFetch>) =>
  fetcher.mock.calls.filter(([, init]) => init?.method === 'DELETE');

it('asks before disconnecting and does nothing when cancelled', async () => {
  const fetcher = stubFetch(async () => new Response(null, { status: 204 }));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  render(<GitHubAccounts />);
  fireEvent.click(await screen.findByRole('button', { name: '@member 연결 해제' }));
  expect(confirm.mock.calls[0][0]).toContain('@member 연결을 해제할까요?');
  expect(deletes(fetcher)).toHaveLength(0);
});

it('locks the button while disconnecting so a second click sends nothing', async () => {
  let finish: (response: Response) => void = () => {};
  const fetcher = stubFetch(() => new Promise<Response>((resolve) => (finish = resolve)));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<GitHubAccounts />);
  const button = await screen.findByRole('button', { name: '@member 연결 해제' });
  fireEvent.click(button);
  await vi.waitFor(() => expect(button).toHaveTextContent('해제 중…'));
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(deletes(fetcher)).toHaveLength(1);
  finish(new Response(null, { status: 204 }));
  expect(await screen.findByText('@member 연결을 해제했습니다.')).toBeVisible();
});

it('treats an already removed GitHub account as disconnected', async () => {
  stubFetch(async () => Response.json({ error: '연결된 계정을 찾을 수 없습니다.' }, { status: 404 }));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<GitHubAccounts />);
  fireEvent.click(await screen.findByRole('button', { name: '@member 연결 해제' }));
  expect(await screen.findByText('@member 연결은 이미 해제되어 있습니다.')).toBeVisible();
  expect(screen.queryByText(/찾을 수 없습니다|404/)).toBeNull();
});
