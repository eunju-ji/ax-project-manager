import type { NextRequest } from 'next/server';
import {
  browserUser,
  managerConsentFailure,
  returnToManager,
  validConsent,
} from '@/lib/ax-manager/accounts';
import {
  exchangeGithub,
  githubAudience,
  githubCallback,
  githubConfigured,
  githubCookie,
  GithubFailure,
  githubIdentity,
  githubNotReady,
  githubRedirect,
} from '@/lib/ax-manager/githubApi';
import { saveGithubAccount } from '@/lib/ax-manager/githubRepo';
import { TeamJoinError } from '@/lib/ax-manager/workspaceSetup';
export const dynamic = 'force-dynamic';

function finish(message: string, status: number) {
  return managerConsentFailure(message, status, githubCookie, githubCallback);
}

export async function GET(req: NextRequest) {
  const user = await browserUser(req);
  if (!user) return finish('OS 로그인이 필요합니다.', 401);
  if (!githubConfigured()) return finish(githubNotReady, 503);
  const verifier = req.cookies.get(githubCookie)?.value ?? '';
  const state = req.nextUrl.searchParams.get('state') ?? '';
  const team = state.startsWith('team.');
  if (
    !validConsent(
      team ? state.slice(5) : state,
      verifier,
      user.id,
      process.env.NEXTAUTH_SECRET!,
      team ? githubAudience + '.team' : githubAudience,
    )
  )
    return finish('연결 요청이 만료되었습니다. 관리장에서 다시 연결하세요.', 403);
  const code = req.nextUrl.searchParams.get('code');
  if (!code || req.nextUrl.searchParams.has('error'))
    return finish('GitHub 계정 연결을 취소했습니다.', 400);
  try {
    const tokens = await exchangeGithub({
      code,
      code_verifier: verifier,
      redirect_uri: githubRedirect(),
    });
    const identity = await githubIdentity(tokens.access);
    if (team) {
      const [account] = await saveGithubAccount(user.id, identity, tokens, true);
      return returnToManager(githubCookie, githubCallback, undefined, account.id);
    } else {
      await saveGithubAccount(user.id, identity, tokens);
    }
    return returnToManager(githubCookie, githubCallback);
  } catch (e) {
    if (e instanceof TeamJoinError) return finish(e.message, 403);
    return finish(
      e instanceof GithubFailure ? e.message : 'GitHub 계정 연결에 실패했습니다.',
      e instanceof GithubFailure ? e.status : 502,
    );
  }
}
