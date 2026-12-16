import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { validConsent, startConsent } from './accounts';
import {
  githubAudience,
  githubCookie,
  githubCallback,
  parseIssueUrl,
  exchangeGithub,
  githubHasRepositories,
} from './githubApi';
import { GET as connect, POST as teamConnect } from '@/app/api/ax-manager/github/connect/route';
import { GET as callback } from '@/app/api/ax-manager/github/callback/route';
import { POST as share } from '@/app/api/ax-manager/github/[id]/issue/route';

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  save: vi.fn(),
  active: vi.fn(),
  work: vi.fn(),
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
vi.mock('./importWork', () => ({ importTeamWork: mocks.work }));
vi.mock('@/lib/db/withUserScope', () => ({ withUserScope: mocks.scope }));
const id = '00000000-0000-4000-a000-000000000001';
const url = 'https://github.com/ax/team/issues/7';
const issue = {
  node_id: 'I_7',
  title: '회의 일정',
  state: 'open',
  html_url: url,
  assignees: [{ id: 7, login: 'test' }],
  body: 'private',
};
const check = vi.fn();
const req = (path: string) => new NextRequest('http://localhost:3000' + path);
function issueRequest(input: object) {
  return share(
    new NextRequest('http://localhost:3000/api/ax-manager/github/' + id + '/issue', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
    { params: { id } },
  );
}

beforeEach(() => {
  mocks.user.mockResolvedValue({ id: 'owner', name: 'OS 사용자' });
  mocks.scope.mockImplementation((_id, verify) => verify({}));
  mocks.active.mockResolvedValue({ access: 'ghu_test', githubId: '7', verifyConnection: check });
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

describe('AX GitHub account and issue sharing', () => {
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
  it('rejects broad OAuth App tokens and non-GitHub issue URLs', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ access_token: 'gho_other' }));
    await expect(exchangeGithub({ code: 'test' })).rejects.toMatchObject({ status: 403 });
    expect(() => parseIssueUrl('https://not-github.test/ax/team/issues/7')).toThrow();
    expect(() => parseIssueUrl('https://github.com/ax/../issues/7')).toThrow();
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
  it('previews only minimal fields and re-reads before publishing a selected issue', async () => {
    const closed = { ...issue, state: 'closed', closed_at: '2026-10-12T04:30:00Z' };
    mocks.fetch.mockImplementation(() => Promise.resolve(Response.json(closed)));
    const preview = await (await issueRequest({ action: 'preview', url })).json();
    expect(preview.issue).not.toHaveProperty('body');
    expect(preview.issue.assignee).toBe('OS 사용자');
    expect(check).toHaveBeenCalledOnce();
    expect(mocks.work).not.toHaveBeenCalled();
    mocks.work.mockResolvedValue({ added: 1, skipped: 0 });
    const result = await issueRequest({
      action: 'publish',
      url,
      workspaceId: id,
      project: 'AX',
      version: preview.version,
      title: 'other',
    });
    expect(result.status).toBe(200);
    expect(mocks.active).toHaveBeenCalledWith('owner', id);
    expect(mocks.work).toHaveBeenCalledWith(
      'owner',
      id,
      [
        expect.objectContaining({
          title: issue.title,
          provider: 'github',
          completedAt: '2026-10-12',
          sourceId: 'I_7',
          assigneeIsActor: true,
        }),
      ],
      check,
    );
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
  it('omits an external assignee from the import preview', async () => {
    mocks.fetch.mockResolvedValueOnce(
      Response.json({
        ...issue,
        assignees: [{ id: 21, login: 'other' }],
        assignee: { id: 21, login: 'other' },
      }),
    );
    const preview = await (await issueRequest({ action: 'preview', url })).json();
    expect(preview.issue.assignee).toBeUndefined();
    expect(JSON.stringify(preview)).not.toContain('other');
  });
  it('requires re-preview after an issue changed and skips denied requests', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json(issue));
    const changed = await issueRequest({
      action: 'publish',
      url,
      workspaceId: id,
      project: 'AX',
      version: 'stale',
    });
    expect(changed.status).toBe(409);
    mocks.user.mockResolvedValue(null);
    expect((await issueRequest({ action: 'preview', url })).status).toBe(401);
    expect(mocks.work).not.toHaveBeenCalled();
  });
});
