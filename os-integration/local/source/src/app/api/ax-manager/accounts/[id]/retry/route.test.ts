import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST } from './route';

const retry = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ax-manager/accounts', () => ({
  browserUser: async () => ({ id: 'user' }),
  noSession: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/ax-manager/accountsRepo', () => ({ retrySync: retry }));

const id = '00000000-0000-4000-8000-000000000001';
const post = (account: string) =>
  POST(new NextRequest('https://os.example.test/api/ax-manager/accounts/' + account + '/retry', { method: 'POST' }), {
    params: { id: account },
  });

it('runs the idle jobs of the selected Google account now', async () => {
  retry.mockResolvedValueOnce(2);
  expect((await post(id)).status).toBe(200);
  expect(retry).toHaveBeenCalledWith('user', id, 'google');
  retry.mockResolvedValueOnce(0);
  const busy = await post(id);
  expect(busy.status).toBe(409);
  expect((await busy.json()).error).not.toMatch(/HTTP|\d{3}/);
  expect((await post('nope')).status).toBe(400);
});
