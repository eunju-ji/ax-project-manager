import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { withUserScope } from '@/lib/db/withUserScope';
import type { Evidence } from './autoSources';
import { judgeSourcePage } from './judgeSourcePage';
import { secret } from './judgmentChecks';
import { workerOnline } from './judgmentRelay';
import { historyStart } from './historyWindow';
import { workspaceData } from './work';

// AI chat uploads stay in the uploader-scoped inbox (RLS) until judged, then are deleted.
// Only judgment output (titles, short summaries, dates) reaches the team dataset.
export const AI_CHAT_LIMITS = { items: 500, bytes: 2 * 1024 * 1024, text: 3000, batch: 8 };

const tools = ['claude_code', 'codex', 'claude_ai', 'chatgpt'] as const;
const toolLabel: Record<(typeof tools)[number], string> = {
  claude_code: 'Claude Code',
  codex: 'Codex',
  claude_ai: 'claude.ai',
  chatgpt: 'ChatGPT',
};
const isoDate = z
  .string()
  .max(40)
  .refine((s) => Number.isFinite(Date.parse(s)), 'invalid_date');
const item = z
  .object({
    key: z.string().regex(/^ai:(claude_code|codex|claude_ai|chatgpt):[^\s:]{1,200}:\d{4}-\d{2}-\d{2}$/),
    tool: z.enum(tools),
    title: z.string().max(300).default(''),
    date: isoDate,
    startedAt: isoDate.optional(),
    workspace: z.string().max(200).default(''),
    branch: z.string().max(200).optional(),
    filesEdited: z.array(z.string().max(500)).max(20).default([]),
    requests: z.array(z.string().max(300)).max(8).default([]),
    outcome: z.string().max(600).default(''),
  })
  .refine((i) => i.key.split(':')[1] === i.tool, 'tool_mismatch');
export const aiChatUpload = z.object({
  version: z.literal(1),
  items: z.array(item).max(AI_CHAT_LIMITS.items),
});
export type AiChatItem = z.infer<typeof item>;
export type AiChatEvidence = Evidence & { location?: string };

export class AiChatUploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// Server-side copy of the collector's masking, applied again to everything stored.
const masked = '[비공개]';
const tokenLike = (s: string) =>
  /\d/.test(s) &&
  /[a-z]/i.test(s) &&
  (/^[0-9a-f]+$/i.test(s) || (/[a-z]/.test(s) && /[A-Z]/.test(s)));
export function redactSecrets(text: string) {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, masked)
    .replace(/\bsk-[\w-]{16,}/g, masked)
    .replace(/\b(?:gh[pousr]_\w{16,}|github_pat_\w{16,})/g, masked)
    .replace(/\bAIza[\w-]{20,}/g, masked)
    .replace(/\bxox[abposr]-[\w-]{8,}/g, masked)
    .replace(/\bBearer\s+[\w.~+/-]+=*/gi, 'Bearer ' + masked)
    .replace(
      /\b((?:access|refresh|id)_token|api[_-]?key|client[_-]?secret|secret|password|passwd|SMTP_PASSWORD|KEY_JSON|token)(["']?\s*[:=]\s*["']?)[^\s"',;]{6,}/gi,
      (_, name: string, sep: string) => name + sep + masked,
    )
    .replace(/[A-Za-z0-9+/_=-]{32,}/g, (run) =>
      tokenLike(run.replace(/[-_+/=]/g, '')) ? masked : run,
    )
    .replace(/[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g, (_, domain: string) => '***@' + domain);
}

export function parseAiChatUpload(body: string) {
  if (Buffer.byteLength(body, 'utf8') > AI_CHAT_LIMITS.bytes)
    throw new AiChatUploadError('too_large', 413);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new AiChatUploadError('invalid_json', 400);
  }
  if (
    json &&
    typeof json === 'object' &&
    Array.isArray((json as { items?: unknown }).items) &&
    (json as { items: unknown[] }).items.length > AI_CHAT_LIMITS.items
  )
    throw new AiChatUploadError('too_many_items', 413);
  const parsed = aiChatUpload.safeParse(json);
  if (!parsed.success) throw new AiChatUploadError('invalid_upload', 400);
  return parsed.data.items;
}

// One Evidence per session × day. The title is a neutral label because judgment may keep
// it as the team-visible source title; the conversation itself only goes into `text`.
export function aiChatEvidence(i: AiChatItem): AiChatEvidence | null {
  const label = toolLabel[i.tool];
  const lines = [
    'AI 도구: ' + label,
    i.workspace && '작업 폴더: ' + i.workspace,
    i.branch && '브랜치: ' + i.branch,
    i.title && '대화 제목: ' + i.title,
    i.requests.length && '요청:\n' + i.requests.map((r) => '- ' + r).join('\n'),
    i.outcome && 'AI 정리: ' + i.outcome,
    i.filesEdited.length && '수정 파일: ' + i.filesEdited.join(', '),
  ].filter((line): line is string => typeof line === 'string' && !!line);
  const text = redactSecrets(lines.join('\n')).slice(0, AI_CHAT_LIMITS.text);
  if (!i.requests.length && !i.outcome) return null;
  const title = label + (i.workspace ? ' · ' + redactSecrets(i.workspace) : ' 대화');
  if (secret.test(title + '\n' + text)) return null;
  const revision = createHash('sha256')
    .update(JSON.stringify([text, new Date(i.date).toISOString()]))
    .digest('hex')
    .slice(0, 40);
  return {
    key: i.key,
    revision,
    title,
    text,
    url: '',
    date: new Date(i.date).toISOString(),
    service: 'ai_chat',
    // A folder name that needed redaction never becomes a team-visible location.
    ...(i.workspace && redactSecrets(i.workspace) === i.workspace
      ? { location: 'ai:' + i.workspace }
      : {}),
  };
}

export async function queueAiChats(userId: string, workspaceId: string, items: AiChatItem[]) {
  const records = new Map<string, AiChatEvidence>();
  let skipped = 0;
  for (const i of items) {
    const record = aiChatEvidence(i);
    if (record) records.set(record.key + '\n' + record.revision, record);
    else skipped++;
  }
  const queued = await withUserScope(userId, async (tx) => {
    const team = await workspaceData(tx, userId, workspaceId, false);
    if (team.isExample) throw new AiChatUploadError('example_workspace', 400);
    if (!records.size) return 0;
    const rows = await tx.execute(sql`INSERT INTO ax_manager_ai_chat_inbox (user_id, workspace_id, record)
      SELECT ${userId}::uuid, ${workspaceId}::uuid, r
      FROM jsonb_array_elements(${JSON.stringify([...records.values()])}::jsonb) r
      ON CONFLICT DO NOTHING RETURNING id`);
    return rows.length;
  });
  return {
    received: items.length,
    queued,
    duplicate: items.length - skipped - queued,
    skipped,
  };
}

type Claimed = { id: string; user_id: string; workspace_id: string; lease: string };

// One worker step: judge a leased batch of one uploader's inbox rows as that uploader's own
// work, save with the team_changed guard, then delete the judged rows. Failures keep rows.
export async function drainAiChatInbox(): Promise<boolean> {
  if (process.env.AX_MANAGER_AI_PROVIDER === 'codex-worker' && !workerOnline()) return false;
  const claimed = (await db.execute(
    sql`SELECT * FROM public.ax_manager_claim_ai_chats(${AI_CHAT_LIMITS.batch})`,
  )) as unknown as Claimed[];
  if (!claimed.length) return false;
  const user = claimed[0].user_id,
    workspace = claimed[0].workspace_id;
  const ids = JSON.stringify(claimed.map((c) => c.id));
  const lease = claimed[0].lease;
  try {
    const initial = await withUserScope(user, async (tx) => {
      const team = await workspaceData(tx, user, workspace, false);
      const actor = team.members.find((m) => m.id === user);
      if (team.isExample || !actor) throw new Error('workspace_not_found');
      const [identity] = await tx.execute<{ email: string }>(
        sql`SELECT email FROM users WHERE id=${user}`,
      );
      const rows = await tx.execute<{ id: string; record: AiChatEvidence }>(
        sql`SELECT id, record FROM ax_manager_ai_chat_inbox WHERE user_id=${user}
          AND workspace_id=${workspace}
          AND id IN (SELECT jsonb_array_elements_text(${ids}::jsonb)::uuid) ORDER BY created_at, id`,
      );
      return { ...team, actorName: actor.name, earliest: historyStart(identity?.email ?? null), rows };
    });
    const records: AiChatEvidence[] = initial.rows
      .map((row) => row.record)
      .filter((r) => Date.parse(r.date) >= Date.parse(initial.earliest))
      .map((r) => ({
        ...r,
        actor: initial.actorName,
        member: { userId: user, name: initial.actorName, author: true, assignee: false },
      }));
    const team = {
      name: initial.name,
      description: initial.description,
      historyStart: initial.earliest,
    };
    let result = await judgeSourcePage(initial.dataset, records, team, null, null, null);
    let done = initial.rows.map((row) => row.id);
    if (result.next !== null) {
      // The batch was rejected as a whole. Check one record; it is settled either way.
      result = await judgeSourcePage(initial.dataset, records.slice(0, 1), team, null, null, {
        source: null,
        checked: [],
      });
      const first = initial.rows.find((row) => row.record.key === records[0]?.key);
      done = first ? [first.id] : done.slice(0, 1);
      if (result.warning) console.warn('[ax-manager] AI 대화 자료 재검증 보류');
    }
    await withUserScope(user, async (tx) => {
      const current = await workspaceData(tx, user, workspace, true);
      // An expired lease may have passed to another worker. Only the holder writes.
      const held = await tx.execute(sql`SELECT id FROM ax_manager_ai_chat_inbox WHERE user_id=${user}
        AND ready_at::text=${lease}
        AND id IN (SELECT jsonb_array_elements_text(${ids}::jsonb)::uuid) FOR UPDATE`);
      if (held.length !== claimed.length) throw new Error('lease_lost');
      if (records.length && !isDeepStrictEqual(current.dataset, initial.dataset))
        throw new Error('team_changed');
      if (!isDeepStrictEqual(result.data, initial.dataset))
        await tx.execute(sql`UPDATE ax_manager_workspaces SET dataset=${JSON.stringify(result.data)}::jsonb,
          updated_at=clock_timestamp() WHERE workspace_id=${workspace}`);
      await tx.execute(sql`DELETE FROM ax_manager_ai_chat_inbox WHERE user_id=${user}
        AND id IN (SELECT jsonb_array_elements_text(${JSON.stringify(done)}::jsonb)::uuid)`);
      // Rows of this lease that were not settled become due again right away.
      await tx.execute(sql`UPDATE ax_manager_ai_chat_inbox SET ready_at=now() WHERE user_id=${user}
        AND ready_at::text=${lease} AND id IN (SELECT jsonb_array_elements_text(${ids}::jsonb)::uuid)`);
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'lease_lost') return true;
    await withUserScope(user, (tx) =>
      message === 'workspace_not_found'
        ? // The uploader left the team or disconnected: transient chat text is not kept.
          tx.execute(sql`DELETE FROM ax_manager_ai_chat_inbox WHERE user_id=${user}
            AND workspace_id=${workspace}`)
        : tx.execute(sql`UPDATE ax_manager_ai_chat_inbox
            SET ready_at=now()+${message === 'team_changed' ? 1 : 60}*interval '1 second'
            WHERE user_id=${user} AND ready_at::text=${lease} AND id IN (SELECT jsonb_array_elements_text(${ids}::jsonb)::uuid)`),
    ).catch(() => undefined);
    if (message !== 'team_changed' && message !== 'workspace_not_found')
      console.warn('[ax-manager] AI 대화 판별 재시도 대기', message);
  }
  return true;
}
