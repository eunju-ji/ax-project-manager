import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { googleConnection } from './googleWorkImport';
import { callGwsTool } from './gwsTransport';
import { gwsWorkConnection } from './gwsWorkAuth';

const spaceName = z.string().regex(/^spaces\/[A-Za-z0-9_-]{1,256}$/);
const room = z.object({
  name: z.string(),
  spaceType: z.string(),
  displayName: z.string().nullish(),
});
export const spaceSelection = z
  .object({
    selected: z.array(spaceName).max(200),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export class SpaceSelectionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
const changed = () =>
  new SpaceSelectionError('계정 연결이나 공간 선택이 바뀌었습니다. 목록을 다시 불러오세요.', 409);
const unavailable =
  'Chat 공간 목록을 확인하지 못했습니다. 계정의 Chat 읽기 권한을 확인한 뒤 다시 시도하세요.';

async function settings(tx: UserScopedTx, user: string, id: string, lock = false) {
  const [row] = await tx.execute<{
    provider: 'google' | 'gws-work';
    grant: string;
    selected: string[];
  }>(sql`
    SELECT provider, grant_id AS grant, chat_spaces AS selected FROM ax_manager_google_accounts
    WHERE id=${id} AND user_id=${user} ${lock ? sql`FOR UPDATE` : sql``}`);
  if (!row) throw new SpaceSelectionError('연결된 업무 계정을 찾을 수 없습니다.', 404);
  const revision = createHash('sha256')
    .update(JSON.stringify([id, row.grant, row.selected]))
    .digest('hex');
  return { provider: row.provider, selected: row.selected, revision };
}

const googlePage = z.object({
  spaces: z.array(room).optional(),
  nextPageToken: z.string().min(1).nullish(),
});
const gwsPage = z.object({
  ok: z.literal(true),
  data: z.object({
    items: z.array(room),
    nextCursor: z.string().min(1).nullable(),
    coverage: z.object({ state: z.enum(['page', 'completeForQuery']) }),
    meta: z.object({
      state: z.literal('fresh'),
      issues: z.array(z.unknown()).max(0),
      binding: z.object({ googleSubject: z.string(), connectionId: z.string(), epoch: z.number() }),
    }),
  }),
});

async function discover(user: string, id: string, provider: 'google' | 'gws-work') {
  const conn =
    provider === 'google'
      ? { provider: 'google' as const, ...(await googleConnection(user, id)) }
      : { provider: 'gws-work' as const, ...(await gwsWorkConnection(user, id)) };
  const cursorHistory = new Set<string>();
  const rooms = new Map<string, { name: string; displayName: string }>();
  let cursor: string | null = null;
  do {
    let items: z.infer<typeof room>[];
    if (conn.provider === 'gws-work') {
      const reply = await callGwsTool(conn.access, 'artiws_gws_read', {
        operation: 'chat.spaces.list',
        input: { limit: 30, includeReadState: false, ...(cursor ? { cursor } : {}) },
      });
      const { data } = gwsPage.parse(reply);
      const { binding } = data.meta;
      if (
        binding.connectionId !== conn.connectionId ||
        binding.googleSubject !== conn.googleSubject ||
        binding.epoch !== conn.epoch
      )
        throw changed();
      items = data.items;
      cursor = data.nextCursor;
    } else {
      const url = new URL('https://chat.googleapis.com/v1/spaces');
      url.searchParams.set('pageSize', '100');
      url.searchParams.set('filter', 'spaceType = "SPACE"');
      url.searchParams.set('fields', 'nextPageToken,spaces(name,displayName,spaceType)');
      if (cursor) url.searchParams.set('pageToken', cursor);
      const res = await fetch(url, {
        headers: { Authorization: 'Bearer ' + conn.access },
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new SpaceSelectionError(unavailable, 502);
      const page = googlePage.parse(await res.json());
      items = page.spaces ?? [];
      cursor = page.nextPageToken ?? null;
    }
    for (const item of items) {
      if (item.spaceType === 'SPACE' && spaceName.safeParse(item.name).success) {
        rooms.set(item.name, {
          name: item.name,
          displayName: item.displayName?.trim() || item.name,
        });
      }
    }
    if (cursor && cursorHistory.has(cursor)) throw new SpaceSelectionError(unavailable, 502);
    if (cursor) cursorHistory.add(cursor);
  } while (cursor);
  return { rooms, verify: conn.verify };
}

export async function listChatSpaces(user: string, id: string) {
  const snapshot = await withUserScope(user, (tx) => settings(tx, user, id));
  let catalog: Awaited<ReturnType<typeof discover>>;
  try {
    catalog = await discover(user, id, snapshot.provider);
  } catch {
    // The owner can still withdraw consent while the provider is offline.
    return {
      selected: snapshot.selected,
      revision: snapshot.revision,
      spaces: [],
      error: unavailable,
    };
  }
  await withUserScope(user, async (tx) => {
    await catalog.verify(tx);
    if ((await settings(tx, user, id)).revision !== snapshot.revision) throw changed();
  });
  return {
    selected: snapshot.selected,
    revision: snapshot.revision,
    spaces: [...catalog.rooms.values()].sort((a, b) =>
      a.displayName.localeCompare(b.displayName, 'ko'),
    ),
  };
}

export async function saveChatSpaces(
  user: string,
  id: string,
  input: z.infer<typeof spaceSelection>,
) {
  const snapshot = await withUserScope(user, (tx) => settings(tx, user, id));
  if (snapshot.revision !== input.revision) throw changed();
  const selected = [...new Set(input.selected)].sort();
  const catalog = selected.length ? await discover(user, id, snapshot.provider) : null;
  if (selected.some((name) => !catalog?.rooms.has(name))) {
    throw new SpaceSelectionError(
      '이 계정에서 선택할 수 없는 Chat 공간이 있습니다. 목록을 다시 불러오세요.',
      400,
    );
  }
  return withUserScope(user, async (tx) => {
    const current = await settings(tx, user, id, true);
    if (current.revision !== input.revision) throw changed();
    if (catalog) await catalog.verify(tx);
    if (JSON.stringify(current.selected) !== JSON.stringify(selected)) {
      await tx.execute(sql`UPDATE ax_manager_google_accounts
        SET chat_spaces=ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(selected)}::jsonb))
        WHERE id=${id} AND user_id=${user}`);
      // Preserve Drive/Gmail checkpoints. Re-enabled rooms receive a full first scan.
      await tx.execute(sql`UPDATE ax_manager_sync_jobs SET cursor=NULL, cycle_start=NULL,
        lease=NULL, lease_until=NULL, ready_at=now(), outcome=NULL, warnings='{}', new_collections='{}',
        known_collections=ARRAY(SELECT entry FROM unnest(known_collections) AS entry
          WHERE entry NOT LIKE 'chat:space:%' OR ('spaces/' || substr(entry,12)) = ANY (
            ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(selected.filter((s) => current.selected.includes(s)))}::jsonb))))
        WHERE user_id=${user} AND google_id=${id} AND kind='collect'`);
    }
    const saved = await settings(tx, user, id);
    return { selected: saved.selected, revision: saved.revision };
  });
}
