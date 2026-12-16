import { z } from 'zod';
import { redirectUri } from './accounts';
import { gwsResource } from './gwsTransport';

export const gwsCallbackPath = '/api/ax-manager/accounts/gws/callback';
export const gwsCookie = 'ax_manager_gws_consent';
export const gwsAudience = 'ax-manager-gws-work-team-v1';

export function gwsConfigured() {
  if (process.env.AX_MANAGER_LEGACY_GWS_ENABLED !== '1') return false;
  try {
    const url = new URL(redirectUri(gwsCallbackPath));
    gwsResource();
    return (
      !!process.env.NEXTAUTH_SECRET?.trim() &&
      Buffer.from(process.env.GOOGLE_TOKEN_CIPHER_KEY || '', 'base64').length === 32 &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

class InvalidClient extends Error {
  readonly status = 401;
}
export class GwsRedirectRejected extends Error {}
async function oauthJson(url: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const reason = (await res.json().catch(() => null))?.error;
    if (reason === 'invalid_redirect_uri') throw new GwsRedirectRejected();
    if (res.status === 401 && reason === 'invalid_client')
      throw new InvalidClient('gws-work 로그인 앱을 다시 등록해야 합니다.');
    throw Object.assign(new Error('gws-work 인증 서버에서 요청을 처리하지 못했습니다.'), {
      status: res.status,
    });
  }
  return res.json() as Promise<unknown>;
}

const metadataShape = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  registration_endpoint: z.string(),
  token_endpoint: z.string(),
  revocation_endpoint: z.string().optional(),
  code_challenge_methods_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()),
});

export async function oauthServer(resource: string, verifyResource = false) {
  const { origin, pathname } = new URL(resource);
  if (verifyResource) {
    const prm = z
      .object({
        resource: z.string(),
        authorization_servers: z.array(z.string()),
        scopes_supported: z.array(z.string()).optional(),
      })
      .parse(await oauthJson(origin + '/.well-known/oauth-protected-resource' + pathname));
    if (
      prm.resource !== resource ||
      !prm.authorization_servers.includes(origin) ||
      (prm.scopes_supported && !prm.scopes_supported.includes('mcp'))
    )
      throw new Error('gws-work 리소스 주소와 권한을 확인할 수 없습니다.');
  }
  const meta = metadataShape.parse(
    await oauthJson(origin + '/.well-known/oauth-authorization-server'),
  );
  if (
    meta.issuer !== origin ||
    !meta.code_challenge_methods_supported.includes('S256') ||
    !meta.token_endpoint_auth_methods_supported.includes('none') ||
    [
      meta.authorization_endpoint,
      meta.registration_endpoint,
      meta.token_endpoint,
      meta.revocation_endpoint,
    ].some((value) => {
      if (value === undefined) return false;
      const url = new URL(value);
      return url.origin !== origin || !!url.username || !!url.password || !!url.hash;
    })
  )
    throw new Error('gws-work 인증 서버 주소를 확인할 수 없습니다.');
  return meta;
}

const registrations = new Map<string, Promise<string>>();

async function createClient(endpoint: string, callback: string) {
  const result = await oauthJson(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Ontology AX팀 프로젝트 관리장',
      redirect_uris: [callback],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp',
    }),
  });
  const registration = z
    .object({
      client_id: z.string().min(1).max(512),
      token_endpoint_auth_method: z.literal('none').optional(),
      redirect_uris: z.array(z.string()).optional(),
    })
    .parse(result);
  if (
    registration.redirect_uris &&
    (registration.redirect_uris.length !== 1 || registration.redirect_uris[0] !== callback)
  )
    throw new Error('gws-work에 등록된 로그인 복귀 주소가 다릅니다.');
  return registration.client_id;
}

export function registerClient(endpoint: string, resource: string) {
  const configured = process.env.AX_MANAGER_GWS_CLIENT_ID?.trim();
  if (configured) return Promise.resolve(configured);
  const callback = redirectUri(gwsCallbackPath);
  const key = JSON.stringify([endpoint, resource, callback]);
  const cached = registrations.get(key);
  if (cached) return cached;
  const registration = createClient(endpoint, callback).catch((error) => {
    registrations.delete(key);
    throw error;
  });
  registrations.set(key, registration);
  return registration;
}

export async function exchangeGrant(endpoint: string, fields: Record<string, string>) {
  let response;
  try {
    response = await oauthJson(endpoint, { method: 'POST', body: new URLSearchParams(fields) });
  } catch (error) {
    if (error instanceof InvalidClient) {
      for (const [key, pending] of registrations) {
        void pending.then(
          (id) => {
            if (id === fields.client_id && registrations.get(key) === pending)
              registrations.delete(key);
          },
          () => {},
        );
      }
    }
    throw error;
  }
  const result = z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      token_type: z.string().regex(/^bearer$/i),
      scope: z.string().optional(),
    })
    .parse(response);
  if (result.scope !== undefined && !result.scope.split(/\s+/).includes('mcp'))
    throw new Error('gws-work 연결 권한이 필요합니다.');
  return result;
}
