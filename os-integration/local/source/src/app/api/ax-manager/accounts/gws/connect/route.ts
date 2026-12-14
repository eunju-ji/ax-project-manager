import { NextResponse, type NextRequest } from 'next/server';
import { browserUser, noSession, redirectUri, startConsent } from '@/lib/ax-manager/accounts';
import {
  gwsAudience,
  gwsCallbackPath,
  gwsConfigured,
  GwsRedirectRejected,
  gwsCookie,
  oauthServer,
  registerClient,
} from '@/lib/ax-manager/gwsOAuth';
import { gwsResource } from '@/lib/ax-manager/gwsTransport';
import { encryptToken } from '@/lib/security/tokenCipher';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const user = await browserUser(req);
  if (!user) return noSession();
  if (!gwsConfigured())
    return new NextResponse('gws-work 계정 연결 설정을 확인하세요.', { status: 503 });
  try {
    const resource = gwsResource();
    const meta = await oauthServer(resource, true);
    const clientId = await registerClient(meta.registration_endpoint, resource);
    const { verifier, state, challenge } = startConsent(
      user.id,
      process.env.NEXTAUTH_SECRET!,
      gwsAudience,
    );
    const callback = redirectUri(gwsCallbackPath);
    const auth = new URL(meta.authorization_endpoint);
    auth.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callback,
      response_type: 'code',
      scope: 'mcp',
      resource,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString();
    const res = NextResponse.json({ authorizationUrl: auth.href });
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('Referrer-Policy', 'no-referrer');
    res.cookies.set(gwsCookie, encryptToken(JSON.stringify({ verifier, clientId, resource })), {
      httpOnly: true,
      secure: callback.startsWith('https:'),
      sameSite: 'lax',
      maxAge: 600,
      path: gwsCallbackPath,
    });
    return res;
  } catch (error) {
    if (error instanceof GwsRedirectRejected)
      return NextResponse.json(
        {
          error:
            'gws-work가 관리장 복귀 주소를 거부했습니다. gws-work 운영 설정에 ' +
            redirectUri(gwsCallbackPath) +
            ' 주소를 허용해야 합니다.',
        },
        { status: 502 },
      );
    return new NextResponse('gws-work 로그인을 시작하지 못했습니다. 잠시 후 다시 연결하세요.', {
      status: 502,
    });
  }
}
