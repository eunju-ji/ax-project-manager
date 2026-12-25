import { NextResponse, type NextRequest } from 'next/server';
import { browserUser, startConsent, noSession, redirectUri } from '@/lib/ax-manager/accounts';
import {
  githubAudience,
  githubCallback,
  githubConfigured,
  githubCookie,
  githubNotReady,
  githubRedirect,
} from '@/lib/ax-manager/githubApi';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return authorize(req, false);
}

export async function POST(req: NextRequest) {
  return authorize(req, true);
}

async function authorize(req: NextRequest, team: boolean) {
  const user = await browserUser(req);
  if (!user) return noSession();
  if (!githubConfigured())
    return Response.json({ error: githubNotReady }, { status: 503 });
  if (!team && req.nextUrl.searchParams.get('team') === '1')
    return NextResponse.redirect(redirectUri('/ax-manager?view=accounts'), 303);
  const { state, verifier, challenge } = startConsent(
    user.id,
    process.env.NEXTAUTH_SECRET!,
    team ? githubAudience + '.team' : githubAudience,
  );
  const target = new URL('https://github.com/login/oauth/authorize');
  target.search = new URLSearchParams({
    client_id: process.env.AX_GITHUB_CLIENT_ID!,
    redirect_uri: githubRedirect(),
    state: team ? 'team.' + state : state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  const res =
    team && req.headers.get('accept') === 'application/json'
      ? NextResponse.json({ authorizationUrl: target.href })
      : NextResponse.redirect(target, 302);
  res.headers.set('Cache-Control', 'no-store');
  res.cookies.set(githubCookie, verifier, {
    httpOnly: true,
    secure: githubRedirect().startsWith('https:'),
    sameSite: 'lax',
    path: githubCallback,
    maxAge: 600,
  });
  return res;
}
