import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  startConsent,
  validConsent,
  sheetId,
  sheetsScope,
  callbackPath,
  managerStatePrefix,
  verifierCookie,
} from './accounts';
import { readManagerSheet } from './accountsSheet';
import { teamScopes } from './autoConsent';
import { GET as callback } from '@/app/api/integrations/google/callback/route';
import { GET as connect, POST as teamConnect } from '@/app/api/ax-manager/accounts/connect/route';
import { readAccountSheet } from './accountsRead';
import { managerGoogleGrant, refreshManagerGoogleGrant } from './googleClient';
import { encryptToken } from '@/lib/security/tokenCipher';

const stubs = vi.hoisted(() => ({
  osUser: { id: 'os-uid', email: 'os@example.test' },
  list: vi.fn(),
  link: vi.fn(),
  accountToken: vi.fn(),
  recordRead: vi.fn(),
  token: vi.fn(),
  workspaces: vi.fn(),
}));
vi.mock('@/lib/integrations/google/oauthConnectionsRepo', () => ({ getConnection: vi.fn() }));
vi.mock('./work', () => ({ listWorkspaces: stubs.workspaces }));
vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [stubs.osUser] }) }) }),
  },
}));
vi.mock('next-auth/jwt', () => ({ getToken: stubs.token }));
vi.mock('@/lib/auth/admin', () => ({ getServerUserContext: vi.fn() }));
vi.mock('./accountsRepo', () => ({
  listAccounts: stubs.list,
  linkAccount: stubs.link,
  accountToken: stubs.accountToken,
  recordRead: stubs.recordRead,
}));
function env() {
  vi.stubEnv('AX_MANAGER_GOOGLE_CLIENT_ID', '');
  vi.stubEnv('AX_MANAGER_GOOGLE_CLIENT_SECRET', '');
  vi.stubEnv('NEXTAUTH_URL', 'http://127.0.0.1:3000');
  vi.stubEnv('NEXTAUTH_SECRET', 'test-signing-secret');
  vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 7).toString('base64'));
  vi.stubEnv('GOOGLE_CLIENT_ID', 'client-test');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'secret-test');
  stubs.token.mockResolvedValue({ email: stubs.osUser.email });
  stubs.workspaces.mockResolvedValue([{ isExample: false }]);
  stubs.link.mockResolvedValue([{ id: 'linked-account' }]);
}
function request(path: string, headers: Record<string, string> = {}) {
  return new NextRequest('http://127.0.0.1:3000' + path, {
    headers: { host: '127.0.0.1:3000', ...headers },
  });
}
function beginTeam(origin = 'http://127.0.0.1:3000') {
  return teamConnect(
    new NextRequest('http://127.0.0.1:3000/api/ax-manager/accounts/connect', {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', origin },
    }),
  );
}
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe('AX Manager business accounts', () => {
  it('links the signed-in user with an already sufficient OS grant without opening Google consent', async () => {
    env();
    const { getConnection } = await import('@/lib/integrations/google/oauthConnectionsRepo');
    const scope = teamScopes.join(' ');
    vi.mocked(getConnection).mockResolvedValue({
      userId: stubs.osUser.id, status: 'active', grantedScopes: scope, refreshTokenEnc: encryptToken('os-refresh'),
    } as NonNullable<Awaited<ReturnType<typeof getConnection>>>);
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'access', expires_in: 3600, scope }))
      .mockResolvedValueOnce(Response.json({ sub: 'subject', email: stubs.osUser.email, email_verified: true })));
    const origin = 'http://127.0.0.1:3000';
    const res = await teamConnect(new NextRequest(origin + '/api/ax-manager/accounts/connect?reuse=1', {
      method: 'POST', headers: { origin, host: '127.0.0.1:3000', accept: 'application/json' },
    }));
    expect(await res.json()).toEqual({ connected: true });
    expect(stubs.link).toHaveBeenCalledWith(stubs.osUser.id, 'subject', stubs.osUser.email, 'os-refresh', true);
  });
  it('requests incremental consent for an OS connection with incomplete permissions', async () => {
    env();
    const { getConnection } = await import('@/lib/integrations/google/oauthConnectionsRepo');
    vi.mocked(getConnection).mockResolvedValue(undefined);
    const origin = 'http://127.0.0.1:3000';
    const res = await teamConnect(new NextRequest(origin + '/api/ax-manager/accounts/connect?reuse=1', {
      method: 'POST', headers: { origin, host: '127.0.0.1:3000', accept: 'application/json' },
    }));
    const url = new URL((await res.json()).authorizationUrl);
    expect(url.searchParams.get('login_hint')).toBe(stubs.osUser.email);
    expect(url.searchParams.get('include_granted_scopes')).toBe('true');
    expect(stubs.link).not.toHaveBeenCalled();
  });
  it('starts team consent with a Google navigation URL and an HTTP-only verifier', async () => {
    env();
    const origin = 'http://127.0.0.1:3000';
    const response = await teamConnect(
      new NextRequest(origin + '/api/ax-manager/accounts/connect', {
        method: 'POST',
        headers: { origin, host: '127.0.0.1:3000', accept: 'application/json' },
      }),
    );
    expect(response.status).toBe(200);
    expect(new URL((await response.json()).authorizationUrl).origin).toBe(
      'https://accounts.google.com',
    );
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');
  });
  it('uses the dedicated client during team consent and binds the saved grant to it', async () => {
    env();
    vi.stubEnv('AX_MANAGER_GOOGLE_CLIENT_ID', 'manager-id');
    vi.stubEnv('AX_MANAGER_GOOGLE_CLIENT_SECRET', 'manager-secret');
    const response = await beginTeam();
    const target = new URL(response.headers.get('location')!);
    expect(target.searchParams.get('client_id')).toBe('manager-id');
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          access_token: 'access',
          refresh_token: 'refresh',
          scope: teamScopes.join(' '),
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ sub: 'subject', email: 'member@example.test', email_verified: true }),
      );
    vi.stubGlobal('fetch', fetcher);
    const callbackRequest = request(
      callbackPath + '?code=test&state=' + target.searchParams.get('state'),
      {
        cookie: response.headers.get('set-cookie')!.split(';')[0],
      },
    );
    expect((await callback(callbackRequest)).status).toBe(303);
    const body = fetcher.mock.calls[0][1].body as URLSearchParams;
    expect(body.get('client_id')).toBe('manager-id');
    expect(body.get('client_secret')).toBe('manager-secret');
    expect(JSON.parse(stubs.link.mock.calls[0][3])).toEqual({
      clientId: 'manager-id',
      refreshToken: 'refresh',
    });
  });
  it('refreshes each grant with its issuing client and retains the binding on rotation', async () => {
    env();
    vi.stubEnv('AX_MANAGER_GOOGLE_CLIENT_ID', 'manager-id');
    vi.stubEnv('AX_MANAGER_GOOGLE_CLIENT_SECRET', 'manager-secret');
    const clients: string[][] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, { body }) => {
        clients.push([body.get('client_id'), body.get('client_secret')]);
        return Response.json({ access_token: 'access', refresh_token: 'rotated' });
      }),
    );
    expect((await refreshManagerGoogleGrant('legacy'))?.nextGrant).toBe('rotated');
    expect(
      (await refreshManagerGoogleGrant(managerGoogleGrant('new', 'manager-id')))?.nextGrant,
    ).toBe(managerGoogleGrant('rotated', 'manager-id'));
    expect(await refreshManagerGoogleGrant(managerGoogleGrant('new', 'different-id'))).toBeNull();
    expect(await refreshManagerGoogleGrant('{invalid')).toBeNull();
    expect(clients).toEqual([
      ['client-test', 'secret-test'],
      ['manager-id', 'manager-secret'],
    ]);
  });
  it('blocks new consent for an incomplete dedicated client', async () => {
    env();
    vi.stubEnv('AX_MANAGER_GOOGLE_CLIENT_ID', 'manager-id');
    expect((await connect(request('/api/ax-manager/accounts/connect'))).status).toBe(503);
  });
  it('enrolls only an explicit team connection with every required Google scope', async () => {
    env();
    const res = await beginTeam();
    const url = new URL(res.headers.get('location')!);
    const state = url.searchParams.get('state')!;
    expect(url.searchParams.get('scope')?.split(' ')).toEqual(['openid', 'email', ...teamScopes]);
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    const reply = () => request(callbackPath + '?code=example&state=' + state, { cookie });
    const fetcher = vi.fn().mockResolvedValueOnce(
      Response.json({
        access_token: 'access',
        refresh_token: 'refresh',
        scope: sheetsScope,
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    expect((await callback(reply())).status).toBe(403);
    expect(stubs.link).not.toHaveBeenCalled();
    fetcher
      .mockResolvedValueOnce(
        Response.json({
          access_token: 'access',
          refresh_token: 'refresh',
          scope: teamScopes.join(' '),
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ sub: 'subject', email: 'team@example.test', email_verified: true }),
      );
    expect((await callback(reply())).status).toBe(303);
    expect(stubs.link).toHaveBeenCalledWith(
      stubs.osUser.id,
      'subject',
      'team@example.test',
      'refresh',
      true,
    );
  });
  it('binds consent to the signed OS account and browser verifier', () => {
    const c = startConsent('a', 'secret');
    expect(validConsent(c.state, c.verifier, 'a', 'secret')).toBe(true);
    expect(validConsent(c.state, c.verifier, 'b', 'secret')).toBe(false);
    expect(validConsent(c.state, 'z'.repeat(43), 'a', 'secret')).toBe(false);
    expect(validConsent(c.state, c.verifier, 'a', 'other')).toBe(false);
  });
  it('requires the same-origin team action before issuing a team consent', async () => {
    env();
    expect((await beginTeam('https://other.example')).status).toBe(401);
    const response = await connect(request('/api/ax-manager/accounts/connect?team=1'));
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('location')).toBe('http://127.0.0.1:3000/ax-manager?view=accounts');
  });
  it.each([true, false])(
    'checks named, live editor access for the OS identity before a first join (%s)',
    async (permitted) => {
      env();
      stubs.workspaces.mockResolvedValue([{ isExample: true }]);
      const start = await beginTeam();
      const state = new URL(start.headers.get('location')!).searchParams.get('state');
      const cookie = start.headers.get('set-cookie')!.split(';')[0];
      const emailAddress = stubs.osUser.email;
      const editor = { type: 'user', role: 'writer', emailAddress };
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            access_token: 'access',
            refresh_token: 'refresh',
            scope: teamScopes.join(' '),
          }),
        )
        .mockResolvedValueOnce(
          Response.json({ sub: 'work-sub', email: 'other@example.test', email_verified: true }),
        )
        .mockResolvedValueOnce(
          Response.json({
            nextPageToken: 'next',
            permissions: [
              { ...editor, emailAddress: 'other@example.test' },
              { ...editor, role: 'reader' },
              { ...editor, type: 'group' },
              { ...editor, type: 'anyone' },
              { ...editor, deleted: true },
              { ...editor, expirationTime: '2000-01-01T00:00:00Z' },
            ],
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            permissions: permitted ? [{ ...editor, emailAddress: emailAddress.toUpperCase() }] : [],
          }),
        );
      vi.stubGlobal('fetch', fetcher);
      const res = await callback(request(callbackPath + '?code=test&state=' + state, { cookie }));
      expect(new URL(fetcher.mock.calls[2][0]).pathname).toBe(
        '/drive/v3/files/0APlC9uLUXvp8Uk9PVA/permissions',
      );
      expect(new URL(fetcher.mock.calls[3][0]).searchParams.get('pageToken')).toBe('next');
      if (permitted) {
        expect(res.status).toBe(303);
        expect(stubs.link).toHaveBeenCalledWith(
          stubs.osUser.id,
          'work-sub',
          'other@example.test',
          'refresh',
          'verified-join',
        );
      } else {
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('AX_TF');
        expect(stubs.link).not.toHaveBeenCalled();
      }
    },
  );
  it('requires a signed session even when mock identity headers are supplied', async () => {
    env();
    stubs.token.mockResolvedValue(null);
    expect(
      (
        await connect(
          request('/api/ax-manager/accounts/connect', { 'x-mock-user-email': stubs.osUser.email }),
        )
      ).status,
    ).toBe(401);
  });
  it('does not connect using an address inferred from the OS email', async () => {
    env();
    const response = await connect(request('/api/ax-manager/accounts/connect'));
    expect(response.status).toBe(302);
    const target = new URL(response.headers.get('location')!);
    expect(target.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:3000' + callbackPath);
    expect(target.searchParams.get('state')).toMatch(/^ax-manager\./);
    expect(response.headers.get('set-cookie')).toContain('Path=' + callbackPath);
    expect(target.searchParams.has('login_hint')).toBe(false);
    expect(target.searchParams.get('scope')?.split(' ')).toEqual(['openid', 'email', sheetsScope]);
    expect(target.searchParams.get('prompt')).toContain('select_account');
    expect(target.searchParams.get('code_challenge_method')).toBe('S256');
  });
  it('links a verified Google identity to the OS user only after code exchange', async () => {
    env();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ access_token: 'access', refresh_token: 'refresh', scope: sheetsScope }),
      )
      .mockResolvedValueOnce(
        Response.json({
          sub: 'google-permanent-id',
          email: 'other@example.test',
          email_verified: true,
        }),
      );
    vi.stubGlobal('fetch', fetcher);
    const c = startConsent(stubs.osUser.id, 'test-signing-secret');
    const response = await callback(
      request(callbackPath + '?code=test-code&state=' + managerStatePrefix + c.state, {
        cookie: verifierCookie + '=' + c.verifier,
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      'http://127.0.0.1:3000/ax-manager?view=accounts&account=linked-account',
    );
    expect(stubs.workspaces).not.toHaveBeenCalled();
    expect(stubs.link).toHaveBeenCalledWith(
      stubs.osUser.id,
      'google-permanent-id',
      'other@example.test',
      'refresh',
    );
    expect(fetcher.mock.calls[0][1].body.get('redirect_uri')).toBe(
      'http://127.0.0.1:3000' + callbackPath,
    );
    expect(fetcher.mock.calls[0][1].body.get('code_verifier')).toBe(c.verifier);
  });
  it('does not persist a connection following denial of the sheets scope', async () => {
    env();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ access_token: 'access', refresh_token: 'refresh', scope: 'email' }),
        ),
    );
    const c = startConsent(stubs.osUser.id, 'test-signing-secret');
    const response = await callback(
      request(callbackPath + '?code=code&state=' + managerStatePrefix + c.state, {
        cookie: verifierCookie + '=' + c.verifier,
      }),
    );
    expect(response.status).toBe(403);
    expect(stubs.link).not.toHaveBeenCalled();
  });
  it('reads only the designated workbook; seven header-only tabs are a successful empty result', async () => {
    const titles = [
      '프로젝트 현황',
      '이번 주·다음 주',
      '태스크',
      '작업 기록',
      '확인·정정',
      '근거 목록',
      '변경 이력',
    ];
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          properties: { title: 'AX팀 프로젝트 관리장' },
          sheets: titles.map((title) => ({ properties: { title } })),
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ valueRanges: titles.map(() => ({ values: [['']] })) }),
      );
    vi.stubGlobal('fetch', fetcher);
    const summary = await readManagerSheet('access');
    expect(summary.rowCount).toBe(0);
    expect(summary.tabs).toHaveLength(7);
    for (const [url] of fetcher.mock.calls)
      expect(url).toContain('sheets.googleapis.com/v4/spreadsheets/' + sheetId);
    const queried = new URL(fetcher.mock.calls[1][0]).searchParams.getAll('ranges');
    expect(queried).toEqual(
      titles.map(
        (n, i) => "'" + n + "'!" + ['A4:A', 'C4:C', 'B4:B', 'E4:E', 'C4:C', 'E4:E', 'C4:C'][i],
      ),
    );
  });
  it.each([
    ['SERVICE_DISABLED', 'Google Sheets API를 사용 설정'],
    ['ACCESS_TOKEN_SCOPE_INSUFFICIENT', '시트 읽기 동의'],
    ['unknown_reason', '거부했습니다(403)'],
  ])('reports the safe Sheets failure to the account owner (%s)', async (reason, hint) => {
    env();
    stubs.accountToken.mockResolvedValue(encryptToken('mock-refresh'));
    stubs.recordRead.mockResolvedValue([{ id: 'account' }]);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ access_token: 'mock-access' }))
        .mockResolvedValueOnce(
          Response.json(
            { error: { message: 'private diagnostic', details: [{ reason }] } },
            { status: 403 },
          ),
        ),
    );
    const response = await readAccountSheet('user', 'account');
    const { error } = await response.json();
    expect(error).toContain(hint);
    expect(error).not.toContain('private diagnostic');
    expect(stubs.recordRead.mock.calls[0][4].result).toBe(error);
  });

  it('never contacts Google after the active OS user disconnects an account', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    stubs.accountToken.mockResolvedValue(undefined);
    expect((await readAccountSheet('user-a', 'account-b')).status).toBe(404);
    expect(stubs.accountToken).toHaveBeenCalledWith('user-a', 'account-b');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
