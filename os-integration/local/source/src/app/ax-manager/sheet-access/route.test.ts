import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { GET } from './route';

const accounts = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ax-manager/accounts', () => ({ browserUser: async () => ({ id: 'user' }) }));
vi.mock('@/lib/ax-manager/accountsRepo', () => ({ listAccounts: accounts }));

it.each([false, true])('requires team administration on the selected account (%s)', async (allowed) => {
  accounts.mockResolvedValue([
    { id: 'other', email: 'other@example.test', collection: 'ready', provider: 'google', canConfigureSheet: true },
    { id: 'selected', email: 'self@example.test', collection: 'ready', provider: 'google', canConfigureSheet: allowed },
  ]);
  const res = await GET(new NextRequest('https://os.example.test/ax-manager/sheet-access?account=selected'));
  expect(res.status).toBe(allowed ? 200 : 403);
  expect((await res.text()).includes('id="choose"')).toBe(allowed);
});

it('names the page after the sheet account and tells members they need nothing', async () => {
  accounts.mockResolvedValue([
    { id: 'selected', email: 'self@example.test', collection: 'ready', provider: 'google', canConfigureSheet: true },
  ]);
  const html = await (await GET(new NextRequest('https://os.example.test/ax-manager/sheet-access?account=selected'))).text();
  expect(html).toContain('<title>시트 반영 계정으로 지정 (관리자)</title>');
  expect(html).toContain('<h1>시트 반영 계정으로 지정 (관리자)</h1>');
  expect(html).toContain('팀원은 설정하지 않아도 됩니다.');
  expect(html).not.toContain('관리장 한 파일 편집 연결');
});
