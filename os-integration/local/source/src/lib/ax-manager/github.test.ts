import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { validConsent, startConsent } from './accounts';
import {
  githubAudience,
  githubCookie,
  githubCallback,
  exchangeGithub,
  githubHasRepositories,
} from './githubApi';
import { GET as connect, POST as teamConnect } from '@/app/api/ax-manager/github/connect/route';
import { GET as callback } from '@/app/api/ax-manager/github/callback/route';

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  save: vi.fn(),
  active: vi.fn(),
  scope: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock('./accounts', async (original) => ({
  ...(await original<typeof import('./accounts')>()),
  browserUser: mocks.user,
}));
vi.mock('./githubRepo', () => ({
  saveGithubAccount: mocks.save,
  activeGithubAccount: mocks.active,
}));
vi.mock('@/lib/db/withUserScope', () => ({ withUserScope: mocks.scope }));
const id = '00000000-0000-4000-a000-000000000001';
const req = (path: string) => new NextRequest('http://localhost:3000' + path);

beforeEach(() => {
  mocks.user.mockResolvedValue({ id: 'owner', name: 'OS 사용자' });
  mocks.scope.mockImplementation((_id, verify) => verify({}));
  vi.stubEnv('AX_GITHUB_CLIENT_ID', 'client');
  vi.stubEnv('AX_GITHUB_CLIENT_SECRET', 'secret');
  vi.stubEnv('NEXTAUTH_SECRET', 'sign');
  vi.stubEnv('NEXTAUTH_URL', 'http://localhost:3000');
  vi.stubEnv('GOOGLE_TOKEN_CIPHER_KEY', Buffer.alloc(32).toString('base64'));
  vi.stubGlobal('fetch', mocks.fetch);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('AX GitHub account connection', () => {
  it('tells members who to ask when GitHub is not set up, without internal names', async () => {
    vi.stubEnv('AX_GITHUB_CLIENT_ID', '');
    const res = await connect(req('/api/ax-manager/github/connect'));
    expect(res.status).toBe(503);
    const { error } = await res.json();
    expect(error).toContain('관리장 운영자에게 문의하세요');
    expect(error).not.toMatch(/GitHub App|OAuth/);
    const page = await (await callback(req(githubCallback + '?code=code&state=x'))).text();
    expect(page).toContain('업무 계정을 연결하지 못했습니다');
    expect(page).toContain('관리장 운영자에게 문의하세요');
    expect(page).not.toMatch(/GitHub App|OAuth/);
  });
  it('uses consent bound to user, provider and browser, with no repository write scope', async () => {
    const res = await connect(req('/api/ax-manager/github/connect'));
    const target = new URL(res.headers.get('location')!);
    const cookie = res.headers.get('set-cookie') ?? '';
    const verifier = cookie.split(';', 1)[0].slice(githubCookie.length + 1);
    expect(cookie.startsWith(githubCookie + '=')).toBe(true);
    const state = target.searchParams.get('state')!;
    expect(target.origin).toBe('https://github.com');
    expect(target.searchParams.has('scope')).toBe(false);
    expect(target.searchParams.get('code_challenge_method')).toBe('S256');
    expect(validConsent(state, verifier, 'owner', 'sign', githubAudience)).toBe(true);
    expect(validConsent(state, verifier, 'other', 'sign', githubAudience)).toBe(false);
    expect(validConsent(state, verifier, 'owner', 'sign')).toBe(false);
  });
  it('binds team enrollment to a separate consent and the configured callback', async () => {
    const res = await teamConnect(
      new NextRequest('http://localhost:3000/api/ax-manager/github/connect', {
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
      }),
    );
    const target = new URL(res.headers.get('location')!);
    const state = target.searchParams.get('state')!;
    const verifier = (res.headers.get('set-cookie') ?? '')
      .split(';', 1)[0]
      .slice(githubCookie.length + 1);
    expect(target.searchParams.get('redirect_uri')).toBe('http://localhost:3000' + githubCallback);
    expect(state.startsWith('team.')).toBe(true);
    expect(validConsent(state.slice(5), verifier, 'owner', 'sign', githubAudience + '.team')).toBe(
      true,
    );
    expect(validConsent(state.slice(5), verifier, 'owner', 'sign', githubAudience)).toBe(false);
  });
  it('starts browser team consent without an external form redirect', async () => {
    const response = await teamConnect(
      new NextRequest('http://localhost:3000/api/ax-manager/github/connect', {
        method: 'POST',
        headers: { accept: 'application/json' },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.has('location')).toBe(false);
    expect(response.headers.get('set-cookie')).toContain(githubCookie);
    const target = new URL((await response.json()).authorizationUrl);
    expect(target.origin + target.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(target.searchParams.get('state')).toMatch(/^team\./);
    expect(target.searchParams.get('redirect_uri')).toBe('http://localhost:3000' + githubCallback);
  });
  it('supports a non-expiring GitHub App bearer token when expiration fields are absent', async () => {
    mocks.fetch.mockResolvedValueOnce(
      Response.json({ access_token: 'ghu_test', token_type: 'bearer' }),
    );
    await expect(exchangeGithub({ code: 'test' })).resolves.toEqual({
      access: 'ghu_test',
      refresh: null,
      expiresAt: null,
    });
  });
  it('binds the verified numeric GitHub identity after an OAuth exchange', async () => {
    const consent = startConsent('owner', 'sign', githubAudience);
    const request = req(githubCallback + '?code=code&state=' + consent.state);
    request.cookies.set(githubCookie, consent.verifier);
    mocks.fetch
      .mockResolvedValueOnce(
        Response.json({ access_token: 'ghu_test', refresh_token: 'ghr_test', expires_in: 100 }),
      )
      .mockResolvedValueOnce(Response.json({ id: 7, login: 'test' }));
    const connected = await callback(request);
    expect(connected.status).toBe(303);
    expect(connected.headers.get('location')).toBe(
      'http://localhost:3000/ax-manager?view=accounts',
    );
    expect(mocks.save).toHaveBeenCalledWith(
      'owner',
      { githubId: '7', login: 'test' },
      expect.objectContaining({ refresh: 'ghr_test' }),
    );
  });
  it('rejects broad OAuth App tokens', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ access_token: 'gho_other' }));
    await expect(exchangeGithub({ code: 'test' })).rejects.toMatchObject({ status: 403 });
  });
  it('returns team consent to the account that needs the installation check', async () => {
    const consent = startConsent('owner', 'sign', githubAudience + '.team');
    const reqWithConsent = req(githubCallback + '?code=code&state=team.' + consent.state);
    reqWithConsent.cookies.set(githubCookie, consent.verifier);
    mocks.save.mockResolvedValue([{ id }]);
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ access_token: 'ghu_test' }))
      .mockResolvedValueOnce(Response.json({ id: 7, login: 'test' }));
    const res = await callback(reqWithConsent);
    expect(new URL(res.headers.get('location')!).searchParams.get('githubAccount')).toBe(id);
  });
  it('requires at least one accessible repo on an active installation', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ installations: [] }));
    expect(await githubHasRepositories('token')).toBe(false);
    mocks.fetch
      .mockResolvedValueOnce(
        Response.json({ installations: [{ id: 1, suspended_at: 'yesterday' }, { id: 2 }] }),
      )
      .mockResolvedValueOnce(Response.json({ repositories: [{ id: 9 }] }));
    expect(await githubHasRepositories('token')).toBe(true);
  });
});
