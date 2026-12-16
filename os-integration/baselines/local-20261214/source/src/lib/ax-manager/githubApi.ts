export const githubCallback = '/api/ax-manager/github/callback';
export const githubAudience = 'ax-manager-github-consent';
export const githubCookie = 'ax_manager_github_pkce';

export class GithubFailure extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function githubConfigured() {
  return !!(
    process.env.AX_GITHUB_CLIENT_ID &&
    process.env.AX_GITHUB_CLIENT_SECRET &&
    process.env.NEXTAUTH_URL &&
    process.env.NEXTAUTH_SECRET &&
    Buffer.from(process.env.GOOGLE_TOKEN_CIPHER_KEY || '', 'base64').length === 32
  );
}

export function githubFailure(e: unknown) {
  const status = e instanceof GithubFailure ? e.status : 502;
  const error = e instanceof GithubFailure ? e.message : 'GitHub 요청을 완료하지 못했습니다.';
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export function githubRedirect() {
  return new URL(githubCallback, process.env.NEXTAUTH_URL).href;
}

export interface GithubTokens {
  access: string;
  refresh: string | null;
  expiresAt: number | null;
}

export async function exchangeGithub(parameters: Record<string, string>): Promise<GithubTokens> {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: process.env.AX_GITHUB_CLIENT_ID!,
      client_secret: process.env.AX_GITHUB_CLIENT_SECRET!,
      ...parameters,
    }),
  });
  const data = await res.json();
  if (!res.ok || typeof data.access_token !== 'string' || !data.access_token.startsWith('ghu_'))
    throw new GithubFailure(403, '읽기 전용 GitHub App 연결을 다시 시작하세요.');
  return {
    access: data.access_token,
    refresh: typeof data.refresh_token === 'string' ? data.refresh_token : null,
    expiresAt: typeof data.expires_in === 'number' ? Date.now() + data.expires_in * 1000 : null,
  };
}

async function githubGet(path: string, access: string) {
  const res = await fetch('https://api.github.com/' + path, {
    headers: { Authorization: 'Bearer ' + access, Accept: 'application/vnd.github+json' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 401) throw new GithubFailure(401, 'GitHub 계정을 다시 연결하세요.');
  if (res.status === 404 || res.status === 403)
    throw new GithubFailure(403, 'GitHub 계정과 설치된 앱의 저장소·이슈 읽기 권한을 확인하세요.');
  if (!res.ok) throw new GithubFailure(502, 'GitHub 조회에 실패했습니다.');
  return res.json();
}

export async function githubIdentity(access: string) {
  const profile = await githubGet('user', access);
  if (!Number.isSafeInteger(profile.id) || !profile.login || typeof profile.login !== 'string')
    throw new GithubFailure(403, 'GitHub 계정을 확인하지 못했습니다.');
  return { githubId: String(profile.id), login: profile.login };
}

export async function githubHasRepositories(access: string) {
  for (let page = 1; ; page++) {
    const { installations } = await githubGet(
      'user/installations?per_page=100&page=' + page,
      access,
    );
    if (!Array.isArray(installations))
      throw new GithubFailure(502, '설치 상태를 확인하지 못했습니다.');
    for (const item of installations) {
      if (item.suspended_at || !Number.isSafeInteger(item.id)) continue;
      const list = await githubGet(
        'user/installations/' + item.id + '/repositories?per_page=1',
        access,
      );
      if (!Array.isArray(list.repositories))
        throw new GithubFailure(502, '저장소를 확인하지 못했습니다.');
      if (list.repositories.length > 0) return true;
    }
    if (installations.length < 100) return false;
  }
}

// Parse identifiers only. Never fetch the submitted URL or follow redirects with a user token.
export function parseIssueUrl(input: unknown) {
  const parts =
    typeof input === 'string' &&
    /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([\w.-]+)\/issues\/([1-9]\d{0,9})\/?$/.exec(
      input.trim(),
    );
  if (!parts || parts[2] === '.' || parts[2] === '..')
    throw new GithubFailure(400, 'GitHub 이슈 주소를 입력하세요.');
  return { owner: parts[1], repo: parts[2], num: parts[3] };
}

export async function readGithubIssue(input: unknown, access: string, githubId: string) {
  const { owner, repo, num } = parseIssueUrl(input);
  const issue = await githubGet(['repos', owner, repo, 'issues', num].join('/'), access);
  if (
    issue.pull_request ||
    typeof issue.node_id !== 'string' ||
    !issue.node_id ||
    typeof issue.title !== 'string'
  )
    throw new GithubFailure(400, '공유할 수 있는 GitHub 이슈를 선택하세요.');
  const target = parseIssueUrl(issue.html_url);
  const assignees: { id: number; login: string }[] = Array.isArray(issue.assignees)
    ? issue.assignees
    : [];
  const own = assignees.find((a) => a && String(a.id) === githubId);
  const closed =
    issue.state === 'closed' && typeof issue.closed_at === 'string'
      ? Date.parse(issue.closed_at)
      : NaN;
  return {
    sourceId: issue.node_id as string,
    title: issue.title as string,
    url: issue.html_url as string,
    repo: target.repo,
    completed: issue.state === 'closed',
    completedAt: Number.isFinite(closed) ? new Date(closed).toISOString().slice(0, 10) : undefined,
    assignee: own?.login,
    assigneeIsActor: !!own,
  };
}
