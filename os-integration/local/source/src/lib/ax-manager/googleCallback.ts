import { hasFileEditGrant } from './sheetLocation';
import type { NextRequest } from 'next/server';
import {
  browserUser,
  callbackPath,
  legacyCallbackPath,
  managerStatePrefix,
  configuration,
  redirectUri,
  returnToManager,
  managerConsentFailure,
  sheetsScope,
  validConsent,
  verifierCookie,
} from '@/lib/ax-manager/accounts';
import { linkAccount } from '@/lib/ax-manager/accountsRepo';
import { teamAudience, teamScopes } from './autoConsent';
import { managerGoogleClient, managerGoogleGrant } from './googleClient';
import { GOOGLE_TOKEN_ENDPOINT } from '@/lib/integrations/google/oauthTokens';
import { listWorkspaces } from './work';
import { verifyGoogleTeamEditor } from './teamDrive';
import { TeamJoinError } from './workspaceSetup';

export async function completeManagerConsent(req: NextRequest, shared: boolean) {
  const replyPath = shared ? callbackPath : legacyCallbackPath;
  function finish(message: string, status: number) {
    return managerConsentFailure(message, status, verifierCookie, replyPath);
  }

  const user = await browserUser(req);
  if (!user) return finish('OS 로그인 세션이 만료되었습니다. 관리장에서 다시 연결하세요.', 401);
  if (!configuration().configured) return finish('Google OAuth 설정을 확인하세요.', 503);
  const params = req.nextUrl.searchParams;
  const verifier = req.cookies.get(verifierCookie)?.value ?? '';
  const rawState = params.get('state') ?? '';
  const payload = shared ? rawState.slice(managerStatePrefix.length) : rawState;
  const team = shared && payload.startsWith('team.');
  const state = team ? payload.slice(5) : payload;
  if (
    !validConsent(
      state,
      verifier,
      user.id,
      process.env.NEXTAUTH_SECRET!,
      team ? teamAudience : undefined,
    )
  ) {
    return finish(
      '연결 요청이 만료되었거나 로그인 계정이 바뀌었습니다. 관리장에서 다시 연결하세요.',
      403,
    );
  }
  const code = params.get('code');
  if (!code || params.has('error'))
    return finish('Google 계정 연결 동의를 완료하지 않았습니다.', 400);
  try {
    const client = managerGoogleClient();
    const exchange = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({
        code,
        code_verifier: verifier,
        client_id: client.clientId,
        client_secret: client.clientSecret,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri(replyPath),
      }),
    });
    if (!exchange.ok)
      return finish('Google 인증 코드를 교환하지 못했습니다. 연결을 다시 시작하세요.', 400);
    const token = await exchange.json();
    if (
      typeof token.scope !== 'string' ||
      (team && !hasFileEditGrant(token.scope)) ||
      !(team ? teamScopes : [sheetsScope]).every((scope) =>
        token.scope.split(' ').includes(scope),
      ) ||
      typeof token.refresh_token !== 'string' ||
      !token.refresh_token ||
      typeof token.access_token !== 'string' ||
      !token.access_token
    )
      return finish('선택한 연동에 필요한 Google 권한을 모두 허용한 뒤 다시 연결하세요.', 403);
    const identity = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token.access_token },
    });
    if (!identity.ok) return finish('Google 계정을 확인하지 못했습니다.', 403);
    const profile = await identity.json();
    if (
      typeof profile.sub !== 'string' ||
      !profile.sub ||
      profile.email_verified !== true ||
      typeof profile.email !== 'string' ||
      !profile.email
    ) {
      return finish('Google에서 확인한 이메일이 필요합니다.', 403);
    }
    const grant = managerGoogleGrant(
      token.refresh_token,
      client.dedicated ? client.clientId : undefined,
    );
    if (!team) {
      const [saved] = await linkAccount(user.id, profile.sub, profile.email, grant);
      return returnToManager(verifierCookie, replyPath, saved.id);
    }
    const spaces = await listWorkspaces(user.id);
    const firstJoin = !spaces.some((space) => !space.isExample);
    if (firstJoin) {
      await verifyGoogleTeamEditor(token.access_token, user.email);
    }
    const [saved] = await linkAccount(
      user.id,
      profile.sub,
      profile.email,
      grant,
      firstJoin ? 'verified-join' : true,
    );
    return returnToManager(verifierCookie, replyPath, saved.id);
  } catch (error) {
    if (error instanceof TeamJoinError) return finish(error.message, 403);
    return finish('Google 업무 계정 연결을 마치지 못했습니다. 관리장에서 다시 시도하세요.', 502);
  }
}
