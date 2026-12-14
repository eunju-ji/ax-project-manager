import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import { POST as connect } from '@/app/api/ax-manager/accounts/gws/connect/route';
import { GET as callback } from '@/app/api/ax-manager/accounts/gws/callback/route';
import { encryptToken, decryptToken } from '@/lib/security/tokenCipher';
import { gwsCallbackPath } from '../gwsOAuth';
import {
  disconnectGwsAccount,
  gwsProfile,
  gwsWorkConnection,
  linkGwsAccount,
} from '../gwsWorkAuth';
import { exchangeGrant, registerClient } from '../gwsOAuth';

const mock = vi.hoisted(() => ({
  token: vi.fn(),
  tool: vi.fn(),
  query: vi.fn(),
  enroll: vi.fn(),
  spaces: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock('next-auth/jwt', () => ({ getToken: mock.token }));
vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ id: 'owner', email: 'os@example.test' }],
        }),
      }),
    }),
  },
}));
vi.mock('@/lib/db/withUserScope', () => ({
  withUserScope: (_user: string, run: Function) => run({ execute: mock.query }),
}));
vi.mock('../autoConsent', () => ({ enrollTeamAccount: mock.enroll }));
vi.mock('../work', () => ({ listWorkspaces: mock.spaces }));
vi.mock('../gwsTransport', () => ({
  gwsResource: () => 'https://gws.example/mcp',
  callGwsTool: mock.tool,
}));

const origin = 'https://os.example';
const issuer = 'https://gws.example';
const resource = issuer + '/mcp';
const profile = {
  sub: 'sub',
  email: 'team@example.test',
  googleSubject: 'sub',
  connectionId: 'binding',
  epoch: 2,
};
const grant = { clientId: 'public-client', refreshToken: 'refresh', resource };
const metadata = {
  issuer,
  authorization_endpoint: issuer + '/authorize',
  registration_endpoint: issuer + '/register',
  token_endpoint: issuer + '/token',
  revocation_endpoint: issuer + '/revoke',
  token_endpoint_auth_methods_supported: ['none'],
  code_challenge_methods_supported: ['S256'],
};
const dialect = new PgDialect();
const request = (path: string, method: string, additional: Record<string, string> = {}) =>
  new NextRequest(origin + path, {
    method,
    headers: { host: 'os.example', origin, ...additional },
  });
beforeEach(() => {
  mock.spaces.mockResolvedValue([{ isExample: false }]);
  vi.stubEnv('NEXTAUTH_URL', origin);
  vi.stubEnv('NEXTAUTH_SECRET', 'local-test-secret');
  vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32, 9).toString('base64'));
  vi.stubEnv('AX_MANAGER_LEGACY_GWS_ENABLED', '1');
  vi.stubEnv('AX_MANAGER_GWS_CLIENT_ID', '');
  vi.stubEnv('AUTH_MOCK', '0');
  vi.stubEnv('NEXT_PUBLIC_AUTH_MOCK', '0');
  mock.token.mockResolvedValue({ email: 'os@example.test' });
  mock.fetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/.well-known/oauth-protected-resource/mcp'))
      return Response.json({
        resource,
        authorization_servers: [issuer],
        scopes_supported: ['mcp'],
      });
    if (url.endsWith('/.well-known/oauth-authorization-server')) return Response.json(metadata);
    if (url.endsWith('/register'))
      return Response.json({ client_id: grant.clientId, token_endpoint_auth_method: 'none' });
    if (url.endsWith('/revoke')) return new Response(null, { status: 200 });
    if (url.endsWith('/token'))
      return Response.json({
        access_token: 'access',
        refresh_token: 'rotated',
        token_type: 'Bearer',
      });
    throw new Error('Unexpected URL');
  });
  mock.tool.mockImplementation(async (_access: string, name: string) =>
    name === 'artiws_whoami'
      ? { email: profile.email, sub: profile.sub }
      : { ok: true, data: { binding: profile } },
  );
  vi.stubGlobal('fetch', mock.fetch);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function begin() {
  const start = await connect(request('/api/ax-manager/accounts/gws/connect', 'POST'));
  expect(start.status).toBe(200);
  const auth = new URL((await start.json()).authorizationUrl);
  const cookie = start.headers.get('set-cookie')!.split(';')[0];
  return {
    auth,
    cookie,
    reply: gwsCallbackPath + '?code=example&state=' + auth.searchParams.get('state'),
  };
}

describe('gws-work team consent', () => {
  it('refuses first enrollment when the signed-in OS user has no named team drive membership', async () => {
    vi.stubEnv('AX_MANAGER_GWS_CLIENT_ID', grant.clientId);
    mock.spaces.mockResolvedValue([]);
    const original = mock.tool.getMockImplementation()!;
    mock.tool.mockImplementation((a, name, args) =>
      name !== 'artiws_gws_read'
        ? original(a, name, args)
        : {
            ok: true,
            data: {
              meta: { state: 'fresh', binding: profile },
              nextCursor: null,
              items: [{ type: 'user', email: profile.email, role: 'organizer' }],
            },
          },
    );
    const { reply, cookie } = await begin();
    expect((await callback(request(reply, 'GET', { cookie }))).status).toBe(403);
    expect(mock.query).not.toHaveBeenCalled();
  });
  it('joins after a fresh named drive membership for the OS identity on a later page', async () => {
    vi.stubEnv('AX_MANAGER_GWS_CLIENT_ID', grant.clientId);
    mock.spaces.mockResolvedValue([{ isExample: true }]);
    const original = mock.tool.getMockImplementation()!;
    mock.tool.mockImplementation((a, name, args) =>
      name !== 'artiws_gws_read'
        ? original(a, name, args)
        : {
            ok: true,
            data: {
              meta: { state: 'fresh', binding: profile },
              nextCursor: args.input.cursor ? null : 'next',
              items: args.input.cursor
                ? [{ type: 'user', email: 'os@example.test', role: 'writer' }]
                : [],
            },
          },
    );
    mock.query.mockImplementation(async (q) => {
      const query = dialect.sqlToQuery(q);
      if (query.sql.includes('public.ax_manager_join_verified_member()')) return [{ joined: true }];
      if (query.sql.includes('INSERT INTO ax_manager_google_accounts'))
        return [{ id: 'account', cipher: query.params.at(-1) }];
      throw new Error('Unexpected first-join query');
    });
    const { reply, cookie } = await begin();
    expect((await callback(request(reply, 'GET', { cookie }))).status).toBe(303);
    expect(mock.enroll).toHaveBeenCalledOnce();
  });
  it('registers an exact public callback and binds PKCE, resource, identity and enrollment', async () => {
    const { auth, cookie, reply } = await begin();
    expect(
      JSON.parse(mock.fetch.mock.calls.find(([url]) => url.endsWith('/register'))![1].body),
    ).toMatchObject({
      redirect_uris: [origin + gwsCallbackPath],
      token_endpoint_auth_method: 'none',
    });
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
    expect(auth.searchParams.get('resource')).toBe(resource);
    mock.query.mockImplementation(async (q) => {
      const { params } = dialect.sqlToQuery(q);
      const stored = JSON.parse(decryptToken(String(params.at(-1))));
      expect(stored).toEqual({
        owner: 'owner',
        profile,
        grant: { ...grant, refreshToken: 'rotated' },
      });
      return [{ id: 'account', cipher: params.at(-1) }];
    });
    const end = await callback(request(reply, 'GET', { cookie }));
    expect(end.status).toBe(303);
    expect(end.headers.get('location')).toBe(origin + '/ax-manager?view=accounts&account=account');
    expect(end.headers.get('set-cookie')).toContain('Max-Age=0');
    const fields = mock.fetch.mock.calls.at(-1)![1].body;
    expect(fields.get('code_verifier')).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    expect(fields.get('resource')).toBe(resource);
    expect(fields.get('redirect_uri')).toBe(origin + gwsCallbackPath);
    expect(mock.enroll).toHaveBeenCalledWith(expect.anything(), 'owner', 'account', 'google');
  });
  it('rejects cross-origin initiation, missing session and swapped browser verifier', async () => {
    expect(
      (await connect(request('/connect', 'POST', { origin: 'https://other.example' }))).status,
    ).toBe(401);
    const first = await begin();
    const second = await begin();
    expect((await callback(request(first.reply, 'GET', { cookie: second.cookie }))).status).toBe(
      403,
    );
    mock.token.mockResolvedValue(null);
    expect((await callback(request(first.reply, 'GET', { cookie: first.cookie }))).status).toBe(
      401,
    );
    expect(mock.query).not.toHaveBeenCalled();
    expect(mock.tool).not.toHaveBeenCalled();
  });
  it('refuses off-origin metadata before posting registration data', async () => {
    mock.fetch.mockResolvedValueOnce(Response.json({ resource, authorization_servers: [issuer] }));
    mock.fetch.mockResolvedValueOnce(
      Response.json({ ...metadata, registration_endpoint: 'https://other.example/register' }),
    );
    expect((await connect(request('/connect', 'POST'))).status).toBe(502);
    expect(mock.fetch).toHaveBeenCalledTimes(2);
  });
  it('shows a rejected OS callback without returning upstream error descriptions', async () => {
    const original = mock.fetch.getMockImplementation()!;
    // Register on a fresh issuer endpoint to exercise the registration step.
    mock.fetch.mockImplementation((url, init) => {
      if (url.endsWith('/.well-known/oauth-authorization-server'))
        return Response.json({
          ...metadata,
          registration_endpoint: issuer + '/register-callback-test',
        });
      if (url.endsWith('/register-callback-test'))
        return Response.json(
          { error: 'invalid_redirect_uri', error_description: 'upstream-only' },
          { status: 400 },
        );
      return original(url, init);
    });
    const res = await connect(request('/connect', 'POST'));
    expect(res.status).toBe(502);
    const { error } = await res.json();
    expect(error).toContain(origin + gwsCallbackPath);
    expect(error).not.toContain('upstream-only');
  });
  it('shares a registration across concurrent starts, retrying a failed registration', async () => {
    const endpoint = issuer + '/register';
    vi.stubEnv('NEXTAUTH_URL', 'https://second-os.example');
    mock.fetch.mockRejectedValueOnce(new Error('unavailable'));
    await expect(registerClient(endpoint, resource)).rejects.toThrow('unavailable');
    const ids = await Promise.all([
      registerClient(endpoint, resource),
      registerClient(endpoint, resource),
    ]);
    expect(ids).toEqual([grant.clientId, grant.clientId]);
    expect(mock.fetch).toHaveBeenCalledTimes(2);
  });
  it('drops the cached registration when the server no longer recognizes its client', async () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://third-os.example');
    const endpoint = issuer + '/register';
    const id = await registerClient(endpoint, resource);
    mock.fetch.mockResolvedValueOnce(Response.json({ error: 'invalid_client' }, { status: 401 }));
    await expect(exchangeGrant(issuer + '/token', { client_id: id, resource })).rejects.toThrow();
    mock.fetch.mockResolvedValueOnce(Response.json({ client_id: 'new-registration' }));
    expect(await registerClient(endpoint, resource)).toBe('new-registration');
  });
  it('requires the verified subject to match the connection in capabilities', async () => {
    mock.tool.mockResolvedValueOnce({ email: profile.email, sub: 'other' });
    await expect(gwsProfile('access')).rejects.toMatchObject({ status: 409 });
  });
  it.each([
    ['artiws_whoami', 'gws-work 계정 확인 실패'],
    ['artiws_gws_capabilities', 'gws-work 업무 접근 권한 확인 실패'],
  ])(
    'identifies the failing account check %s without surfacing private data',
    async (tool, label) => {
      mock.tool.mockImplementation(async (_access, name) => {
        if (name === tool) throw Object.assign(new Error('private upstream body'), { status: 403 });
        return name === 'artiws_whoami' ? profile : { ok: true, data: { binding: profile } };
      });
      await expect(gwsProfile('access')).rejects.toMatchObject({ message: label, status: 403 });
    },
  );
  it('distinguishes a rejected refresh from an account check', async () => {
    const cipher = encryptToken(JSON.stringify({ owner: 'owner', profile, grant }));
    mock.query.mockResolvedValueOnce([{ sub: 'sub', generation: 'generation', cipher }]);
    mock.fetch
      .mockResolvedValueOnce(Response.json(metadata))
      .mockResolvedValueOnce(Response.json({ error: 'private upstream body' }, { status: 403 }));
    await expect(gwsWorkConnection('owner', 'account')).rejects.toMatchObject({
      message: 'gws-work 인증 갱신 실패',
      status: 403,
    });
    expect(mock.tool).not.toHaveBeenCalled();
  });
  it('persists a rotated refresh token before rejecting a changed binding', async () => {
    const cipher = encryptToken(JSON.stringify({ owner: 'owner', profile, grant }));
    mock.query
      .mockResolvedValueOnce([{ sub: 'sub', generation: 'generation', cipher }])
      .mockResolvedValueOnce([]);
    mock.tool
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce({ ok: true, data: { binding: { ...profile, epoch: 3 } } });
    await expect(gwsWorkConnection('owner', 'account')).rejects.toMatchObject({ status: 409 });
    const lock = dialect.sqlToQuery(mock.query.mock.calls[0][0]);
    expect(lock.sql).toContain('FOR UPDATE');
    expect(lock.params).toEqual(['owner', 'account']);
    const update = dialect.sqlToQuery(mock.query.mock.calls[1][0]);
    expect(JSON.parse(decryptToken(String(update.params[0]))).grant.refreshToken).toBe('rotated');
    expect(mock.fetch.mock.calls.at(-1)![1].body.get('resource')).toBe(resource);
  });
  it('never exchanges a copied grant belonging to another OS user', async () => {
    const cipher = encryptToken(JSON.stringify({ owner: 'other', profile, grant }));
    mock.query.mockResolvedValueOnce([{ sub: 'sub', generation: 'generation', cipher }]);
    await expect(gwsWorkConnection('owner', 'account')).rejects.toMatchObject({ status: 409 });
    expect(mock.fetch).toHaveBeenCalledTimes(1);
  });
  it('starts new jobs on fresh consent when the old grant can no longer be decrypted', async () => {
    mock.query
      .mockResolvedValueOnce([{ id: 'account', cipher: 'unreadable' }])
      .mockResolvedValue([]);
    expect(await linkGwsAccount('owner', profile, grant)).toBe('account');
    expect(dialect.sqlToQuery(mock.query.mock.calls[1][0]).sql).toContain(
      'DELETE FROM ax_manager_sync_jobs',
    );
    expect(mock.enroll).toHaveBeenCalledWith(expect.anything(), 'owner', 'account', 'google');
  });
  it('revokes the specific token family after removing the OS owner registration', async () => {
    const cipher = encryptToken(JSON.stringify({ owner: 'owner', profile, grant }));
    mock.query.mockResolvedValueOnce([{ sub: profile.sub, cipher }]);
    expect(await disconnectGwsAccount('owner', 'account')).toEqual({
      removed: true,
      revoked: true,
    });
    const [url, init] = mock.fetch.mock.calls.at(-1)!;
    expect(url).toBe(issuer + '/revoke');
    expect(Object.fromEntries(init.body)).toEqual({
      token: 'refresh',
      client_id: grant.clientId,
      token_type_hint: 'refresh_token',
    });
    expect(dialect.sqlToQuery(mock.query.mock.calls[0][0]).params).toEqual(['owner', 'account']);
  });
});
