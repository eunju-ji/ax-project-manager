import { createHash, randomBytes } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { users } from '@/lib/db/schema';
import { managerGoogleClient } from './googleClient';
import { signCompact, verifyCompact } from '@/lib/integrations/hap/compactToken';

export const callbackPath = '/api/integrations/google/callback';
export const managerStatePrefix = 'ax-manager.';
export const verifierCookie = 'ax_manager_pkce';
export const sheetsScope = 'https://www.googleapis.com/auth/spreadsheets.readonly';
export { sheetId } from './sheetLocation';
const audience = 'ax-manager-google-consent';

export function configuration() {
  const missing = ['NEXTAUTH_URL', 'NEXTAUTH_SECRET', 'GOOGLE_TOKEN_CIPHER_KEY'].filter(
    (name) => !process.env[name]?.trim(),
  );
  missing.push(...managerGoogleClient().missing);
  if (
    process.env.GOOGLE_TOKEN_CIPHER_KEY &&
    Buffer.from(process.env.GOOGLE_TOKEN_CIPHER_KEY, 'base64').length !== 32
  ) {
    missing.push('GOOGLE_TOKEN_CIPHER_KEY');
  }
  return { configured: missing.length === 0, missing };
}

// Personal data connections require a signed browser session. OS developer
// header fallbacks and bearer keys must not inherit the local preview account.
export async function browserUser(req: NextRequest) {
  const origin = process.env.NEXTAUTH_URL;
  if (!origin || req.headers.has('authorization') || !process.env.NEXTAUTH_SECRET) return null;
  const canonical = new URL(origin);
  if (req.headers.get('host') !== canonical.host) return null;
  if (process.env.AUTH_MOCK === '1' || process.env.NEXT_PUBLIC_AUTH_MOCK === '1') {
    if (
      process.env.NODE_ENV === 'production' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(canonical.hostname)
    )
      return null;
  }
  if (['POST', 'DELETE'].includes(req.method) && req.headers.get('origin') !== canonical.origin)
    return null;
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  if (typeof token?.email !== 'string') return null;
  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      name: sql<string>`coalesce(nullif(btrim(${users.displayName}), ''), ${users.name})`,
    })
    .from(users)
    .where(sql`lower(${users.email}) = ${token.email.toLowerCase()}`)
    .limit(1);
  return user ?? null;
}

function challenge(verifier: string) {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function startConsent(userId: string, secret: string, consentAudience = audience) {
  const verifier = randomBytes(32).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const digest = challenge(verifier);
  const state = signCompact(
    { iss: 'ontology', aud: consentAudience, sub: userId, iat: now, exp: now + 600, jti: digest },
    secret,
  );
  return { state, verifier, challenge: digest };
}

export function validConsent(
  state: string,
  verifier: string,
  userId: string,
  secret: string,
  consentAudience = audience,
) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(verifier)) return false;
  const result = verifyCompact(state, secret);
  return (
    result.ok &&
    result.claims.iss === 'ontology' &&
    result.claims.aud === consentAudience &&
    result.claims.sub === userId &&
    result.claims.jti === challenge(verifier)
  );
}

export function redirectUri(path = callbackPath) {
  return new URL(path, process.env.NEXTAUTH_URL).href;
}

export function returnToManager(
  cookie: string,
  path: string,
  googleAccount?: string,
  githubAccount?: string,
) {
  const url = new URL(redirectUri('/ax-manager?view=accounts'));
  if (googleAccount) {
    url.searchParams.set('account', googleAccount);
    // Marks an OAuth return, so the accounts screen says "connected" once (other links reuse `account`).
    url.searchParams.set('connected', 'google');
  }
  if (githubAccount) url.searchParams.set('githubAccount', githubAccount);
  const res = NextResponse.redirect(url, 303);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('Referrer-Policy', 'no-referrer');
  res.cookies.set(cookie, '', { maxAge: 0, path });
  return res;
}

export function managerConsentFailure(
  message: string,
  status: number,
  cookie: string,
  path: string,
) {
  const safe = message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const res = new NextResponse(
    `<!doctype html><html lang="ko"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>업무 계정 연결</title></head>
    <body><main><h1>업무 계정을 연결하지 못했습니다</h1><p>${safe}</p>
    <a href="/ax-manager?view=accounts">업무 계정 연결로 돌아가기</a></main></body></html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    },
  );
  res.cookies.set(cookie, '', { maxAge: 0, path });
  return res;
}

export const googleNotReady =
  'Google 업무 계정 연결이 아직 준비되지 않았습니다. 관리장 운영자에게 문의하세요.';
export const noSession = () => Response.json({ error: 'OS 로그인이 필요합니다.' }, { status: 401 });
export const notConfigured = () =>
  Response.json({ error: googleNotReady, ...configuration() }, { status: 503 });
