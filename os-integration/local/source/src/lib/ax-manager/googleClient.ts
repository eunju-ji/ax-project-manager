import { hasFileEditGrant } from './sheetLocation';
import {
  refreshGoogleAccessToken,
  type GoogleTokenState,
} from '@/lib/integrations/google/oauthTokens';

export function managerGoogleClient() {
  const dedicated = Boolean(
    process.env.AX_MANAGER_GOOGLE_CLIENT_ID?.trim() ||
    process.env.AX_MANAGER_GOOGLE_CLIENT_SECRET?.trim(),
  );
  const idName = dedicated ? 'AX_MANAGER_GOOGLE_CLIENT_ID' : 'GOOGLE_CLIENT_ID';
  const secretName = dedicated ? 'AX_MANAGER_GOOGLE_CLIENT_SECRET' : 'GOOGLE_CLIENT_SECRET';
  return {
    clientId: process.env[idName]?.trim() || '',
    clientSecret: process.env[secretName]?.trim() || '',
    dedicated,
    missing: [idName, secretName].filter((name) => !process.env[name]?.trim()),
  };
}

// This entire value is encrypted by accountsRepo. Older rows contain only the OS client's token.
export function managerGoogleGrant(refreshToken: string, clientId?: string) {
  return clientId ? JSON.stringify({ clientId, refreshToken }) : refreshToken;
}

export async function refreshManagerGoogleGrant(stored: string) {
  let refreshToken = stored;
  let clientId: string | undefined;
  let credentials: { clientId: string; clientSecret: string } | undefined;
  if (stored.startsWith('{')) {
    let grant;
    try {
      grant = JSON.parse(stored);
    } catch {
      return null;
    }
    const client = managerGoogleClient();
    if (
      !client.dedicated ||
      client.missing.length ||
      grant?.clientId !== client.clientId ||
      typeof grant.refreshToken !== 'string' ||
      !grant.refreshToken
    )
      return null;
    refreshToken = grant.refreshToken;
    clientId = client.clientId;
    credentials = client;
  }
  const result = await refreshGoogleAccessToken<GoogleTokenState>({ refreshToken }, credentials);
  if (result.error || !result.accessToken) return null;
  return {
    accessToken: result.accessToken,
    fileScoped: hasFileEditGrant(result.grantedScope),
    scopes: (result.grantedScope ?? '').split(' '),
    nextGrant:
      result.refreshToken && result.refreshToken !== refreshToken
        ? managerGoogleGrant(result.refreshToken, clientId)
        : stored,
  };
}
