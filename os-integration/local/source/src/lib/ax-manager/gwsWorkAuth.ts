import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { decryptToken, encryptToken } from '@/lib/security/tokenCipher';
import { enrollTeamAccount } from './autoConsent';
import { joinSharedManager } from './workspaceSetup';
import { exchangeGrant, oauthServer } from './gwsOAuth';
import { callGwsTool, gwsResource } from './gwsTransport';

const bindingShape = z.object({
  connectionId: z.string().min(1),
  googleSubject: z.string().min(1),
  epoch: z.number().int().nonnegative(),
});
const profileShape = bindingShape.extend({ sub: z.string().min(1), email: z.string().email() });
const grantShape = z.object({
  clientId: z.string().min(1),
  resource: z.string().url(),
  refreshToken: z.string().min(1),
});
const storedShape = z.object({
  owner: z.string().min(1),
  profile: profileShape,
  grant: grantShape,
});
type Profile = z.infer<typeof profileShape>;
type Grant = z.infer<typeof grantShape>;
export class GwsConnectionError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}
const changed = () =>
  new GwsConnectionError('gws-work 연결이 변경되었습니다. 다시 연결해 주세요.', 409);

async function connectionStep<T>(label: string, request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    const status =
      error && typeof error === 'object' && 'status' in error ? error.status : undefined;
    throw new GwsConnectionError(
      label,
      typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
        ? status
        : undefined,
    );
  }
}

export async function gwsProfile(access: string): Promise<Profile> {
  const [who, capabilities] = await Promise.all([
    connectionStep('gws-work 계정 확인 실패', callGwsTool(access, 'artiws_whoami', {})),
    connectionStep(
      'gws-work 업무 접근 권한 확인 실패',
      callGwsTool(access, 'artiws_gws_capabilities', {}),
    ),
  ]);
  const identity = z.object({ sub: z.string().min(1), email: z.string().email() }).parse(who);
  const {
    data: { binding },
  } = z
    .object({ ok: z.literal(true), data: z.object({ binding: bindingShape }) })
    .parse(capabilities);
  if (binding.googleSubject !== identity.sub) throw changed();
  return { ...identity, ...binding };
}

function sameBinding(a: Profile, b: Profile) {
  return (
    a.sub === b.sub &&
    a.googleSubject === b.googleSubject &&
    a.connectionId === b.connectionId &&
    a.epoch === b.epoch
  );
}

function canResumeJobs(cipher: string, owner: string, profile: Profile, resource: string) {
  try {
    const old = storedShape.parse(JSON.parse(decryptToken(cipher)));
    return (
      old.owner === owner && old.grant.resource === resource && sameBinding(profile, old.profile)
    );
  } catch {
    // Freshly authorized accounts can recover after an encryption key change.
    // Without a verifiable previous binding, discard the old job state.
    return false;
  }
}

export async function linkGwsAccount(
  user: string,
  profile: Profile,
  grant: Grant,
  firstTeamJoin = false,
) {
  if (profile.sub !== profile.googleSubject || grant.resource !== gwsResource()) throw changed();
  const stored = storedShape.parse({ owner: user, profile, grant });
  const cipher = encryptToken(JSON.stringify(stored));
  return withUserScope(user, async (tx) => {
    if (firstTeamJoin) await joinSharedManager(tx);
    // Lock an existing registration before inspecting its old binding. A changed
    // binding cannot inherit the previous source cursors or pending sheet proposals.
    const [row] = await tx.execute<{ id: string; cipher: string }>(sql`
      INSERT INTO ax_manager_google_accounts (user_id,provider,google_sub,email,refresh_token_enc)
      VALUES (${user},'gws-work',${profile.sub},${profile.email},${cipher})
      ON CONFLICT (user_id,provider,google_sub) DO UPDATE SET email=EXCLUDED.email
      RETURNING id,refresh_token_enc AS cipher`);
    if (row.cipher !== cipher) {
      const resume = canResumeJobs(row.cipher, user, profile, grant.resource);
      if (!resume)
        await tx.execute(
          sql`DELETE FROM ax_manager_sync_jobs WHERE user_id=${user} AND google_id=${row.id}`,
        );
      await tx.execute(sql`UPDATE ax_manager_google_accounts SET refresh_token_enc=${cipher},
        grant_id=gen_random_uuid(), chat_spaces=CASE WHEN ${resume} THEN chat_spaces ELSE '{}' END
        WHERE user_id=${user} AND id=${row.id}`);
    }
    await enrollTeamAccount(tx, user, row.id, 'google');
    return row.id;
  });
}

export async function gwsWorkConnection(user: string, account: string) {
  if (process.env.AX_MANAGER_LEGACY_GWS_ENABLED !== '1')
    throw new Error('Google Workspace를 직접 연결하세요.');
  const resource = gwsResource();
  const server = await connectionStep('gws-work 인증 서버 확인 실패', oauthServer(resource));
  // Refresh tokens are single-use on a rotating server. Serialize exchanges for
  // this account and commit its replacement before any capability/data request.
  const { profile, generation, access, chatSpaces } = await withUserScope(user, async (tx) => {
    const [row] = await tx.execute<{
      sub: string;
      cipher: string;
      generation: string;
      chat_spaces: string[];
    }>(sql`
      SELECT google_sub AS sub, refresh_token_enc AS cipher, grant_id AS generation, chat_spaces
      FROM ax_manager_google_accounts WHERE user_id=${user} AND id=${account} AND provider='gws-work' FOR UPDATE`);
    if (!row) throw changed();
    const stored = storedShape.parse(JSON.parse(decryptToken(row.cipher)));
    const { grant, profile } = stored;
    if (stored.owner !== user || profile.sub !== row.sub || grant.resource !== resource)
      throw changed();
    const token = await connectionStep(
      'gws-work 인증 갱신 실패',
      exchangeGrant(server.token_endpoint, {
        client_id: grant.clientId,
        resource,
        grant_type: 'refresh_token',
        refresh_token: grant.refreshToken,
      }),
    );
    if (token.refresh_token && token.refresh_token !== grant.refreshToken) {
      grant.refreshToken = token.refresh_token;
      const cipher = encryptToken(JSON.stringify(stored));
      await tx.execute(sql`UPDATE ax_manager_google_accounts SET refresh_token_enc=${cipher}
        WHERE user_id=${user} AND id=${account} AND grant_id=${row.generation}`);
    }
    return {
      profile,
      generation: row.generation,
      access: token.access_token,
      chatSpaces: row.chat_spaces,
    };
  });
  const current = await gwsProfile(access);
  if (!sameBinding(profile, current)) throw changed();
  const verify = async (tx: UserScopedTx) => {
    const found = await tx.execute(sql`SELECT id FROM ax_manager_google_accounts
      WHERE user_id=${user} AND id=${account} AND provider='gws-work' AND grant_id=${generation} FOR SHARE`);
    if (!found.length) throw changed();
  };
  return {
    access,
    email: current.email,
    principal: 'users/' + profile.googleSubject,
    chatSpaces,
    connectionId: profile.connectionId,
    googleSubject: profile.googleSubject,
    epoch: profile.epoch,
    verify,
  };
}

export async function disconnectGwsAccount(user: string, account: string) {
  const [row] = await withUserScope(user, (tx) =>
    tx.execute<{ sub: string; cipher: string }>(sql`
    DELETE FROM ax_manager_google_accounts WHERE user_id=${user} AND id=${account} AND provider='gws-work'
    RETURNING google_sub AS sub, refresh_token_enc AS cipher`),
  );
  if (!row) return { removed: false, revoked: false };
  try {
    const { owner, grant, profile } = storedShape.parse(JSON.parse(decryptToken(row.cipher)));
    if (owner !== user || profile.sub !== row.sub || grant.resource !== gwsResource())
      return { removed: true, revoked: false };
    const { revocation_endpoint: endpoint } = await oauthServer(grant.resource);
    if (!endpoint) return { removed: true, revoked: false };
    const res = await fetch(endpoint, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({
        token: grant.refreshToken,
        client_id: grant.clientId,
        token_type_hint: 'refresh_token',
      }),
    });
    return { removed: true, revoked: res.status === 200 };
  } catch {
    return { removed: true, revoked: false };
  }
}
