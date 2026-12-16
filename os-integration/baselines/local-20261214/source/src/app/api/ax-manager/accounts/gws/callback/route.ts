import type { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  browserUser,
  redirectUri,
  returnToManager,
  managerConsentFailure,
  validConsent,
} from '@/lib/ax-manager/accounts';
import {
  exchangeGrant,
  gwsAudience,
  gwsCallbackPath,
  gwsConfigured,
  gwsCookie,
  oauthServer,
} from '@/lib/ax-manager/gwsOAuth';
import { gwsResource } from '@/lib/ax-manager/gwsTransport';
import { gwsProfile, linkGwsAccount } from '@/lib/ax-manager/gwsWorkAuth';
import { decryptToken } from '@/lib/security/tokenCipher';
import { listWorkspaces } from '@/lib/ax-manager/work';
import { verifyFirstTeamJoin } from '@/lib/ax-manager/gwsTeamAccess';
import { TeamJoinError } from '@/lib/ax-manager/workspaceSetup';

export const dynamic = 'force-dynamic';

function finish(message: string, status: number) {
  return managerConsentFailure(message, status, gwsCookie, gwsCallbackPath);
}

export async function GET(req: NextRequest) {
  const user = await browserUser(req);
  if (!user) return finish('OS에 로그인한 뒤 다시 연결하세요.', 401);
  if (!gwsConfigured()) return finish('gws-work 계정 연결 설정을 확인하세요.', 503);
  const params = req.nextUrl.searchParams;
  let consent;
  try {
    consent = z
      .object({ verifier: z.string(), clientId: z.string().min(1), resource: z.string() })
      .parse(JSON.parse(decryptToken(req.cookies.get(gwsCookie)?.value ?? '')));
  } catch {
    return finish('연결 요청이 만료되었습니다. 관리장에서 다시 연결하세요.', 403);
  }
  const { clientId, verifier, resource } = consent;
  if (
    resource !== gwsResource() ||
    !validConsent(
      params.get('state') ?? '',
      verifier,
      user.id,
      process.env.NEXTAUTH_SECRET!,
      gwsAudience,
    )
  )
    return finish('연결 요청이 만료되었거나 로그인 계정이 바뀌었습니다.', 403);
  const code = params.get('code');
  if (!code || params.has('error')) return finish('gws-work 연결 동의를 완료하지 않았습니다.', 400);
  try {
    const server = await oauthServer(resource, true);
    const token = await exchangeGrant(server.token_endpoint, {
      client_id: clientId,
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri(gwsCallbackPath),
      resource,
    });
    if (!token.refresh_token)
      return finish('지속적인 업무 수집 권한이 필요합니다. 다시 연결하세요.', 403);
    const profile = await gwsProfile(token.access_token);
    const spaces = await listWorkspaces(user.id);
    const firstTeamJoin = !spaces.some((space) => !space.isExample);
    if (firstTeamJoin) await verifyFirstTeamJoin(token.access_token, user.email, profile);
    const account = await linkGwsAccount(
      user.id,
      profile,
      {
        clientId,
        resource,
        refreshToken: token.refresh_token,
      },
      firstTeamJoin,
    );
    return returnToManager(gwsCookie, gwsCallbackPath, account);
  } catch (error) {
    if (error instanceof TeamJoinError) return finish(error.message, 403);
    return finish('gws-work 계정 연결을 완료하지 못했습니다. 팀 관리장에서 다시 시도하세요.', 502);
  }
}
