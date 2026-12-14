import { getConnection } from '@/lib/integrations/google/oauthConnectionsRepo';
import { decryptToken } from '@/lib/security/tokenCipher';
import { googleConnection } from '@/lib/ax-manager/googleWorkImport';
import { refreshManagerGoogleGrant } from '@/lib/ax-manager/googleClient';
import { listWorkspaces } from '@/lib/ax-manager/work';
import { joinSharedManager, TeamJoinError } from '@/lib/ax-manager/workspaceSetup';
import { verifyGoogleTeamEditor } from '@/lib/ax-manager/teamDrive';
import { linkAccount } from '@/lib/ax-manager/accountsRepo';
import { enrollTeamAccount } from '@/lib/ax-manager/autoConsent';
import { withUserScope } from '@/lib/db/withUserScope';
import { wakeManagerSync } from '@/lib/ax-manager/syncWake';
import { NextResponse, type NextRequest } from 'next/server';
import { teamAudience, teamScopes } from '@/lib/ax-manager/autoConsent';
import { managerGoogleClient } from '@/lib/ax-manager/googleClient';
import {
  browserUser,
  callbackPath,
  managerStatePrefix,
  configuration,
  noSession,
  notConfigured,
  redirectUri,
  sheetsScope,
  startConsent,
  verifierCookie,
} from '@/lib/ax-manager/accounts';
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
  if (!configuration().configured) return notConfigured();
  if (!team && req.nextUrl.searchParams.get('team') === '1')
    return NextResponse.redirect(redirectUri('/ax-manager?view=accounts'), 303);
  const reuse = team && req.nextUrl.searchParams.get('reuse') === '1';
  if (reuse) {
    const id = req.nextUrl.searchParams.get('account');
    try {
      const verifyTeam = async (access: string) => {
        const first = !(await listWorkspaces(user.id)).some(w => !w.isExample);
        if (first) await verifyGoogleTeamEditor(access, user.email);
        return first;
      };
      if (id && /^[a-f0-9-]{36}$/i.test(id)) {
        const conn = await googleConnection(user.id, id).catch(() => null);
        if (conn && teamScopes.every(scope => conn.scopes.includes(scope))) {
          const first = await verifyTeam(conn.access);
          await withUserScope(user.id, async tx => {
            await conn.verify(tx);
            if (first) await joinSharedManager(tx);
            await enrollTeamAccount(tx, user.id, id, 'google');
          });
          wakeManagerSync();
          return NextResponse.json({ connected: true });
        }
      } else if (!id) {
        const os = await getConnection(user.id);
        if (os?.status === 'active' && teamScopes.every(scope => os.grantedScopes.split(' ').includes(scope))) {
          const token = await refreshManagerGoogleGrant(decryptToken(os.refreshTokenEnc));
          if (token && teamScopes.every(scope => token.scopes.includes(scope))) {
            const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
              headers: { Authorization: 'Bearer ' + token.accessToken }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
            });
            const profile = response.ok ? await response.json() : null;
            if (profile?.email_verified === true && typeof profile.sub === 'string' && profile.sub && typeof profile.email === 'string' && profile.email.toLowerCase() === user.email.toLowerCase()) {
              const first = await verifyTeam(token.accessToken);
              await linkAccount(user.id, profile.sub, profile.email, token.nextGrant, first ? 'verified-join' : true);
              return NextResponse.json({ connected: true });
            }
          }
        }
      }
    } catch (e) {
      return NextResponse.json({ error: e instanceof TeamJoinError ? e.message : '기존 연결을 확인하지 못했습니다. 잠시 후 다시 시도하세요.' }, { status: e instanceof TeamJoinError ? 403 : 503 });
    }
  }
  const { verifier, state, challenge } = startConsent(
    user.id,
    process.env.NEXTAUTH_SECRET!,
    team ? teamAudience : undefined,
  );
  const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  auth.search = new URLSearchParams({
    client_id: managerGoogleClient().clientId,
    redirect_uri: redirectUri(),
    scope: 'openid email ' + (team ? teamScopes.join(' ') : sheetsScope),
    access_type: 'offline',
    prompt: reuse ? 'consent' : 'select_account consent',
    ...(reuse ? { include_granted_scopes: 'true' } : {}),
    ...(reuse && !req.nextUrl.searchParams.has('account') ? { login_hint: user.email } : {}),
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: managerStatePrefix + (team ? 'team.' : '') + state,
  }).toString();
  const res =
    team && req.headers.get('accept') === 'application/json'
      ? NextResponse.json({ authorizationUrl: auth.toString() })
      : NextResponse.redirect(auth, 302);
  res.headers.set('Cache-Control', 'no-store');
  res.cookies.set(verifierCookie, verifier, {
    maxAge: 600,
    httpOnly: true,
    sameSite: 'lax',
    secure: redirectUri().startsWith('https:'),
    path: callbackPath,
  });
  return res;
}
