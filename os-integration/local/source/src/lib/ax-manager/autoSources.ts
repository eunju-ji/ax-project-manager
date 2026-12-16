import { createHash } from 'node:crypto';
import { redactSensitivePatterns } from '@/lib/aces/dlp';
import { SECRET_PATTERNS } from '@/lib/ade/redaction';
import { sheetId } from './sheetLocation';

export interface Evidence {
  demoSource?: import("./prDemo").DemoSource;
  driveFileBytes?: number;
  creator?: { name: string; principal?: string; self?: boolean; userId?: string };
  key: string;
  revision: string;
  title: string;
  text: string;
  url: string;
  date: string;
  service: string;
  actor?: string;
  // Used only to resolve the author against the connected OS identity before judgment.
  actorPrincipal?: string;
  assigneePrincipals?: (string | undefined)[];
  // Added by the worker only after it verifies the provider identity.
  // alias: the provider's display name for the connected user (another script or spelling).
  member?: { userId: string; name: string; author: boolean; assignee: boolean; alias?: string };
  assignees?: string[];
  createdAt?: string;
  completedAt?: string;
  // Where the work happened: drive:<driveId>/<folderId>, github:<owner/repo>, chat:spaces/<id>.
  location?: string;
}

type Provider = 'google' | 'github';
type SheetTask = { file: string; title: string; date: string; driveId?: string } & (
  | { kind: 'sheetTabs'; offset?: number }
  | {
      kind: 'sheetRows';
      tab: string;
      gid: number;
      first: number;
      last: number;
      left: number;
      right: number;
    }
);
type Task =
  | { kind: 'drive'; driveId?: string; catalog?: true; filesOnly?: true; token?: string }
  | { kind: 'spaces'; token?: string }
  | ({ kind: 'gmail' } & DailyPaging)
  | ({ kind: 'messages'; space: string; spaceType?: string; since?: string } & DailyPaging)
  | SheetTask
  | { kind: 'installations'; page?: number }
  | { kind: 'repositories'; install: number; page?: number }
  | {
      kind: 'readme' | 'issues' | 'commits' | 'branches' | 'tree' | 'document' | 'pull' | 'reviews';
      repo: string;
      id: number;
      install: number;
      repoPage: number;
      head?: string;
      branch?: string;
      path?: string;
      tree?: string;
      offset?: number;
      number?: number;
      page?: number;
      since?: string;
    };

interface Cursor {
  version: 1;
  provider: Provider;
  since?: string;
  historyStart?: string;
  tasks: Task[];
  lastGoogleSource?: GoogleSource;
  // Commits seen during this scan, per repository day, so branch pages only ever grow a day record.
  commitDays?: Record<string, CommitLine[]>;
}
type CommitLine = { sha: string; line: string; date: string; author?: string; principal?: string };

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
/** Korean calendar day (Asia/Seoul, no DST) of an instant. */
export const kstDay = (iso: string) =>
  new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(0, 10);
const googleId = /^[A-Za-z0-9_-]+$/;
const repoName = /^[a-z\d-]+\/[\w.-]+$/i;
const secretFile =
  /(?:^|[\s/._-])(?:env|pem|pfx|p12|key|id_rsa|credentials?|passwords?|secrets?|tokens?|service.account)(?:[\s./_-]|$)|비밀번호|인증번호|verification code|one.time (?:password|code)/i;
const secretText =
  /-----BEGIN[ A-Z]*PRIVATE KEY-----|(?:password|passwd|api[_-]?key|secret|access[_-]?token|refresh[_-]?token|비밀번호|인증번호)\s*["']?\s*[:=]|\b(?:ya29\.|github_pat_)\S+/i;
const hasCredential = (value: string) =>
  secretText.test(value) ||
  SECRET_PATTERNS.some(({ re }) => new RegExp(re.source, re.ignoreCase ? 'i' : '').test(value));

function concise(value: string, limit: number) {
  return redactSensitivePatterns(value)
    .replace(/https?:\/\/[^\s<>]+/gi, '[링크]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

const contextBytes = 64 * 1024;
const contextChars = 3200;
const actionLine =
  /배포|완료|검토|담당|마감|기한|일정|계획|결정|요청|진행|승인|액션|체크|단계|목표|시작|결과|납기|\b(?:wbs|todo|owner|deliverable|deadline|due|milestone|action|review|complete|approved|decision|blocked|next steps)\b|\d{4}[-./]\d{1,2}|\[[ xX]\]/i;

function workExcerpt(value: string, limit = contextChars) {
  if (value.length <= limit) return concise(value, limit);
  const share = (n: number) => Math.floor((n * limit) / contextChars);
  const lines = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const actions = lines.filter((line) => actionLine.test(line)).map((line) => line.slice(0, 350));
  // Retain openings, decision/task lines, and the end of long documents and mail.
  const middle = actions.length
    ? actions.join('\n').slice(0, share(1350))
    : value.slice(Math.floor(value.length / 2), Math.floor(value.length / 2) + share(1350));
  return concise(
    [value.slice(0, share(850)), middle, value.slice(-share(900))].join(' … '),
    limit,
  );
}

export function evidence(row: Omit<Evidence, 'revision'>, version: string): Evidence[] {
  if (
    !row.title ||
    secretFile.test(row.title) ||
    hasCredential([row.title, row.text, row.actor, ...(row.assignees ?? [])].join('\n'))
  )
    return [];
  const date = Date.parse(row.date);
  if (!Number.isFinite(date)) return [];
  const result = {
    ...row,
    title: concise(row.title, 180),
    text: workExcerpt(row.text),
    date: new Date(date).toISOString(),
  };
  if (row.actor) result.actor = concise(row.actor, 80);
  if (row.assignees) result.assignees = row.assignees.slice(0, 20).map((name) => concise(name, 80));
  // The same delivered mail can have a different mailbox thread and receipt time in each account.
  const comparable =
    row.service === 'Gmail' || version === 'sheet rows'
      ? [row.key, result.title, result.text, result.actor]
      : [
          version,
          { ...result, actorPrincipal: undefined, assigneePrincipals: undefined, location: undefined },
        ];
  return [{ ...result, revision: digest(JSON.stringify(comparable)) }];
}

function byDay<T extends { date: string }>(items: T[], group: (item: T) => string) {
  const days = new Map<string, T[]>();
  for (const item of [...items].sort((a, b) => Date.parse(a.date) - Date.parse(b.date))) {
    const key = group(item) + ':' + kstDay(item.date);
    days.set(key, [...(days.get(key) ?? []), item]);
  }
  return days;
}
const latest = <T extends { date: string }>(items: T[]) => items[items.length - 1].date;
// Excerpt each entry so a busy day still fits the judgment context limit.
const linesWithin = (lines: string[]) => {
  const each = Math.max(300, Math.floor((contextChars - 40) / lines.length) - 1);
  return lines.map((line) => '· ' + workExcerpt(line, each)).join('\n');
};

// Store only page references in the durable cursor. Bodies are read transiently when a
// multi-page daily group is complete. Replaying a worker page produces the same record.
interface DailyPaging {
  token?: string;
  dayPages?: Record<string, (string | null)[]>;
  group?: string;
}
export async function collectDailyPages<T extends { date: string }>(
  task: DailyPaging,
  read: (token?: string) => Promise<{ lines: T[]; next?: string | null }>,
  queue: (page: DailyPaging) => void,
  group: (line: T) => string,
  build: (lines: T[]) => Evidence[],
): Promise<Evidence[]> {
  const dated = (line: T) => Number.isFinite(Date.parse(line.date));
  if (task.group) {
    const lines: T[] = [];
    for (const token of task.dayPages?.[task.group] ?? []) {
      const page = await read(token ?? undefined);
      lines.push(...page.lines.filter((line) => dated(line) && group(line) === task.group));
    }
    return build(lines);
  }
  // Older cursors lack a group index. Rebuild it from the first page.
  const token = task.dayPages ? task.token : undefined;
  const page = await read(token);
  if (!page.next && !Object.keys(task.dayPages ?? {}).length) return build(page.lines);
  const index = task.dayPages ?? {};
  const keys = new Set(page.lines.filter(dated).map(group));
  for (const key of keys) (index[key] ??= []).push(token ?? null);
  if (page.next) {
    if (page.next === token) throw new Error('Daily collection cursor stalled');
    queue({ token: page.next, dayPages: index });
  } else {
    for (const [key, tokens] of Object.entries(index).reverse()) {
      queue({ token: undefined, group: key, dayPages: { [key]: tokens } });
    }
  }
  return [];
}

export const dayStart = (instant: string) =>
  new Date(kstDay(instant) + 'T00:00:00+09:00').toISOString();

export interface ChatLine {
  name: string;
  text: string;
  date: string;
  speaker?: string;
  principal?: string;
  self?: boolean;
}

/** One record per Chat space and Korean day. `space` is the full `spaces/<id>` name. */
export function chatDayRecords(space: string, messages: ChatLine[]): Evidence[] {
  const unique = new Map<string, ChatLine>();
  for (const m of messages) {
    if (m.text.trim() && !hasCredential(m.text) && Number.isFinite(Date.parse(m.date))) {
      const previous = unique.get(m.name);
      if (!previous || Date.parse(m.date) >= Date.parse(previous.date)) unique.set(m.name, m);
    }
  }
  return [...byDay([...unique.values()], () => 'chat:' + space)].flatMap(([key, day]) => {
    const speakers = new Set(day.map((m) => m.principal ?? m.speaker ?? '?'));
    const single = speakers.size === 1 ? day[0] : undefined;
    const allSelf = day.every((m) => m.self);
    return evidence(
      {
        key,
        service: 'Google Chat',
        title: day[0].text.split('\n')[0].slice(0, 180),
        text: linesWithin(day.map((m) => (m.speaker || '알 수 없음') + ': ' + m.text)),
        date: latest(day),
        actor: single?.speaker,
        actorPrincipal: allSelf ? 'self' : single?.principal,
        url: 'https://chat.google.com/room/' + space.slice(7),
        location: 'chat:' + space,
      },
      'chat day',
    );
  });
}

export interface MailLine {
  id: string;
  threadId: string;
  subject: string;
  body: string;
  date: string;
  from?: string;
  sent: boolean;
  // SHA-256 of the RFC Message-ID header, identical in every mailbox that received the mail.
  rfcDigest?: string;
}

/**
 * One record per Gmail thread and Korean day. Thread IDs differ per mailbox, so the key uses the
 * earliest message's RFC Message-ID digest (threadId only when it has none) to match across accounts.
 */
export function mailDayRecords(messages: MailLine[]): Evidence[] {
  const unique = new Map<string, MailLine>();
  for (const m of messages)
    if (
      Number.isFinite(Date.parse(m.date)) &&
      !secretFile.test(m.subject) &&
      !hasCredential(m.subject + '\n' + m.body)
    )
      unique.set(m.id, m);
  return [...byDay([...unique.values()], (m) => m.threadId)].flatMap(([bucket, day]) => {
    const key = 'gmail:' + (day[0].rfcDigest ?? day[0].threadId) + ':' + bucket.slice(-10);
    const senders = new Set(day.map((m) => (m.sent ? 'self' : m.from ?? '?')));
    return evidence(
      {
        key,
        service: 'Gmail',
        title: day[0].subject || '(제목 없는 메일)',
        text: linesWithin(
          day.map((m) => (m.from || (m.sent ? '나' : '알 수 없음')) + ': ' + m.body),
        ),
        date: latest(day),
        url: 'https://mail.google.com/mail/u/0/#all/' + day[0].threadId,
        actor: senders.size === 1 ? day[0].from || undefined : undefined,
        actorPrincipal: day.every((m) => m.sent) ? 'self' : undefined,
      },
      'mail day',
    );
  });
}

class SourceError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    service: string,
  ) {
    super(`${service} 조회에 실패했습니다 (HTTP ${status}).`);
  }
}

const origin = {
  drive: 'https://www.googleapis.com/drive/v3/',
  sheets: 'https://sheets.googleapis.com/v4/spreadsheets/',
  gmail: 'https://gmail.googleapis.com/gmail/v1/users/me/',
  chat: 'https://chat.googleapis.com/v1/',
  github: 'https://api.github.com/',
};

async function get(
  service: keyof typeof origin,
  path: string,
  access: string,
  query: Record<string, string | string[] | undefined> = {},
  accept = 'application/json',
) {
  const url = new URL(origin[service] + path);
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) value.forEach((v) => url.searchParams.append(key, v));
    else if (value !== undefined) url.searchParams.set(key, value);
  }
  // Authenticate fixed provider origins only. Pagination headers and content links are never fetched.
  const res = await fetch(url, {
    headers: { Authorization: 'Bearer ' + access, Accept: accept },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(service === 'drive' ? 30_000 : 8000),
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    const reason = error.error?.errors?.[0]?.reason ?? error.error?.status ?? '';
    const throttled =
      res.headers.get('x-ratelimit-remaining') === '0' ||
      res.headers.has('retry-after') ||
      /ratelimit|resource_exhausted|quotaexceeded|dailylimitexceeded/i.test(reason) ||
      /rate limit|abuse detection/i.test(error.message ?? '');
    throw new SourceError(throttled ? 429 : res.status, reason, service);
  }
  return res;
}

async function readText(res: Response, limit: number) {
  const reader = res.body?.getReader();
  if (!reader) return { text: '', truncated: false };
  const bytes = new Uint8Array(limit + 1);
  let used = 0;
  try {
    while (used < bytes.length) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, bytes.length - used);
      bytes.set(chunk, used);
      used += chunk.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return {
    text: new TextDecoder().decode(bytes.subarray(0, Math.min(used, limit))),
    truncated: used > limit,
  };
}

async function excerpt(res: Response) {
  return (await readText(res, contextBytes)).text;
}

function missing(error: unknown) {
  return error instanceof SourceError && error.status === 404;
}

interface DriveFile {
  size?: string;
  id: string;
  driveId?: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  description?: string;
  createdTime?: string;
  parents?: string[];
  lastModifyingUser?: { displayName?: string; me?: boolean; permissionId?: string };
  capabilities?: { canDownload?: boolean };
}
/** Shared-drive folder of a file: `drive:<driveId>/<parentFolderId>`, or `drive:<driveId>` at the root. */
export function driveLocation(driveId: string, parents?: string[] | null) {
  const parent = parents?.find((p) => googleId.test(p) && p !== driveId);
  return 'drive:' + driveId + (parent ? '/' + parent : '');
}
const driveExports: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.presentation': 'text/plain',
};

export async function driveFile(file: DriveFile, access: string, excluded?: string) {
  if (
    !file.driveId ||
    file.id === sheetId ||
    file.id === excluded ||
    !googleId.test(file.id) ||
    secretFile.test(file.name) ||
    hasCredential(file.name) ||
    file.mimeType === 'application/vnd.google-apps.shortcut' ||
    file.mimeType === 'application/vnd.google-apps.folder'
  )
    return [];
  // A file can leave the shared drive after files.list, including metadata-only files.
  const path = 'files/' + file.id;
  let current: { driveId?: string; trashed?: boolean };
  try {
    current = await (await get('drive', path, access, {
      supportsAllDrives: 'true', fields: 'driveId,trashed',
    })).json();
  } catch (err) {
    if (missing(err)) return [];
    throw err;
  }
  if (current.driveId !== file.driveId || current.trashed !== false) return [];
  let body = file.description ?? '';
  const mime = driveExports[file.mimeType];
  if (
    file.capabilities?.canDownload !== false &&
    (mime || ['text/plain', 'text/markdown', 'text/csv'].includes(file.mimeType))
  ) {
    try {
      const res = mime
        ? await get('drive', path + '/export', access, { mimeType: mime })
        : await get('drive', path, access, { alt: 'media', supportsAllDrives: 'true' });
      body += '\n' + (await excerpt(res));
    } catch (e) {
      if (missing(e)) return [];
      // Some files disallow export or exceed Google's export limit. Retain the readable metadata.
      if (!(e instanceof SourceError && e.status === 403)) throw e;
    }
  }
  const records = evidence(
    {
      key: 'drive:' + file.id,
      driveFileBytes: Number(file.size) > 0 ? Number(file.size) : undefined,
      service: 'Google Drive',
      title: file.name,
      text: body,
      url: 'https://drive.google.com/open?id=' + file.id,
      date: file.modifiedTime,
      actor: file.lastModifyingUser?.displayName,
      createdAt: file.createdTime,
      actorPrincipal: file.lastModifyingUser?.me ? 'self' : file.lastModifyingUser?.permissionId,
      location: driveLocation(file.driveId, file.parents),
    },
    file.modifiedTime,
  );
  if (records.length && file.createdTime && Date.parse(file.createdTime) === Date.parse(file.modifiedTime) && file.lastModifyingUser?.displayName)
    records[0].creator = {name:file.lastModifyingUser.displayName, principal:file.lastModifyingUser.permissionId, self:file.lastModifyingUser.me};
  if (!records.length || !file.createdTime || file.createdTime === file.modifiedTime ||
      !mime && !['text/plain', 'text/markdown'].includes(file.mimeType)) return records;
  // A shared drive has no per-file owner. Credit creation only if a retained
  // revision has the actual creation timestamp and identifies its author.
  const revisions = await get('drive', 'files/' + file.id + '/revisions', access, {
    pageSize: '1', fields: 'revisions(modifiedTime,lastModifyingUser(displayName,permissionId,me))',
  }).catch(() => null);
  if (!revisions) return records;
  const first = (await revisions.json()).revisions?.[0];
  const creator = first?.lastModifyingUser;
  if (!creator?.displayName || Date.parse(first.modifiedTime) !== Date.parse(file.createdTime)) return records;
  records[0].creator = {name:creator.displayName, principal:creator.permissionId, self:creator.me};
  // One activity record per file and Korean day. This API only exposes the creation event.
  const day = kstDay(file.createdTime);
  const activity = evidence({
    key: 'drive:' + file.id + ':activity:' + day, service: 'Google Drive',
    title: file.name, text: 'Drive 활동 · ' + day + ' · 작성: ' + creator.displayName,
    date: file.createdTime, createdAt: file.createdTime,
    actor: creator.displayName, actorPrincipal: creator.me ? 'self' : creator.permissionId,
    url: records[0].url, location: records[0].location,
  }, 'drive day');
  if (activity[0]) activity[0].creator = records[0].creator;
  return [...records, ...activity];
}

interface Mail {
  id: string;
  threadId: string;
  internalDate: string;
  labelIds?: string[];
  snippet?: string;
  payload?: { headers?: { name: string; value: string }[] };
}

interface MimePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { size?: number; attachmentId?: string; data?: string };
  parts?: MimePart[];
}

function partFields(fields: string) {
  const nestedFields = fields + ',headers(name,value)';
  let nested = nestedFields;
  for (let level = 1; level < 4; level++) nested = nestedFields + ',parts(' + nested + ')';
  return 'payload(' + fields + ',parts(' + nested + '))';
}

async function plainMail(id: string, access: string, fallback: string) {
  // Gmail projects fields by nesting level, not individual part ID. Inspect MIME structure before
  // requesting bytes, and exclude levels containing inline attachment bytes or oversized bodies.
  const path = 'messages/' + id;
  const shape: { snippet?: string; payload?: MimePart } = await (
    await get('gmail', path, access, {
      format: 'full',
      fields: 'snippet,' + partFields('partId,mimeType,filename,body(size,attachmentId)'),
    })
  ).json();
  const snippet = shape.snippet || fallback;
  if (!shape.payload) return snippet;
  const plain = new Set<string>();
  const levels = new Map<number, { safe: boolean; bytes: number; hasText: boolean }>();
  function inspect(part: MimePart, depth: number, attached: boolean) {
    const unit = levels.get(depth) ?? { safe: true, bytes: 0, hasText: false };
    const attachment =
      attached ||
      !!part.filename ||
      part.mimeType === 'message/rfc822' ||
      part.headers?.some(
        (h) => h.name.toLowerCase() === 'content-disposition' && /^attachment\b/i.test(h.value),
      ) === true;
    const inline = !part.body?.attachmentId && (part.body?.size ?? 0) > 0;
    if (inline) {
      unit.bytes += part.body!.size!;
      if (attachment || !['text/plain', 'text/html'].includes(part.mimeType ?? ''))
        unit.safe = false;
      if (!attachment && part.mimeType === 'text/plain') {
        unit.hasText = true;
        plain.add(part.partId ?? '');
      }
    }
    levels.set(depth, unit);
    for (const child of part.parts ?? []) inspect(child, depth + 1, attachment);
  }
  inspect(shape.payload, 0, false);
  let bytesLeft = contextBytes;
  const allowed = new Set<number>();
  for (const [level, unit] of levels) {
    if (unit.safe && unit.hasText && unit.bytes <= bytesLeft) {
      allowed.add(level);
      bytesLeft -= unit.bytes;
    }
  }
  if (!allowed.size) return snippet;
  let bodyFields = '';
  for (let level = Math.max(...allowed); level >= 0; level--) {
    bodyFields = [
      'partId',
      allowed.has(level) ? 'body/data' : '',
      bodyFields && 'parts(' + bodyFields + ')',
    ]
      .filter(Boolean)
      .join(',');
  }
  const result: { payload?: MimePart } = await (
    await get('gmail', path, access, { format: 'full', fields: 'payload(' + bodyFields + ')' })
  ).json();
  const texts: string[] = [];
  function extract(part: MimePart) {
    if (plain.has(part.partId ?? '') && part.body?.data) {
      const value = Buffer.from(part.body.data, 'base64url')
        .toString('utf8')
        .split(/\r?\n(?:On [^\n]+ wrote:|--\s*$|-----Original Message-----)/im)[0];
      texts.push(
        value
          .split(/\r?\n/)
          .filter((line) => !line.startsWith('>'))
          .join('\n'),
      );
    }
    for (const child of part.parts ?? []) extract(child);
  }
  if (result.payload) extract(result.payload);
  return texts.join('\n').trim() || snippet;
}

async function mailMessage(id: string, access: string): Promise<MailLine[]> {
  if (!googleId.test(id)) return [];
  let message: Mail;
  try {
    // Check the subject before requesting any message body.
    const res = await get('gmail', 'messages/' + id, access, {
      format: 'metadata',
      metadataHeaders: ['Subject', 'From', 'Message-ID', 'Content-Disposition'],
      fields: 'id,threadId,internalDate,snippet,labelIds,payload(headers(name,value))',
    });
    message = await res.json();
  } catch (e) {
    if (missing(e)) return [];
    throw e;
  }
  const header = (name: string) =>
    message.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? '';
  const mailId = header('message-id').trim();
  const stamp = Number(message.internalDate);
  if (!Number.isFinite(new Date(stamp).getTime()) || !googleId.test(message.threadId)) return [];
  const subject = header('subject') || '(제목 없는 메일)';
  if (secretFile.test(subject) || hasCredential(subject)) return [];
  if (/^attachment\b/i.test(header('content-disposition'))) return [];
  let body: string;
  try {
    body = await plainMail(id, access, message.snippet ?? '');
  } catch (e) {
    if (missing(e)) return [];
    throw e;
  }
  const from = header('from').split('<')[0].trim().replace(/^"|"$/g, '');
  return [
    {
      id: mailId ? digest(mailId) : id,
      rfcDigest: mailId ? digest(mailId) : undefined,
      threadId: message.threadId,
      subject,
      body,
      date: new Date(stamp).toISOString(),
      from: from && !from.includes('@') ? from : undefined,
      sent: !!message.labelIds?.includes('SENT'),
    },
  ];
}

type GoogleTask = Extract<
  Task,
  { kind: 'drive' | 'gmail' | 'spaces' | 'messages' | 'sheetTabs' | 'sheetRows' }
>;
interface ChatMessage {
  name: string;
  text?: string;
  createTime: string;
  lastUpdateTime?: string;
  sender?: { displayName?: string; name?: string };
  thread?: { name?: string };
}

function columnName(index: number) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

async function sheetPage(task: SheetTask, state: Cursor, access: string, excluded?: string) {
  if (task.file === sheetId || task.file === excluded || !googleId.test(task.file)) return [];
  // Saved cursors may contain personal files queued before the shared-drive policy.
  const file: { driveId?: string; trashed?: boolean; parents?: string[] } = await (
    await get('drive', 'files/' + task.file, access, {
      supportsAllDrives: 'true',
      fields: 'driveId,trashed,parents',
    })
  ).json();
  if (!file.driveId || file.trashed !== false || (task.driveId && task.driveId !== file.driveId)) {
    state.tasks = state.tasks.filter((item) => !('file' in item && item.file === task.file));
    return [];
  }
  if (task.kind === 'sheetTabs') {
    const meta: {
      sheets: {
        properties: {
          sheetId: number;
          title: string;
          hidden?: boolean;
          gridProperties?: { rowCount: number; columnCount: number };
        };
      }[];
    } = await (
      await get('sheets', task.file, access, {
        fields: 'sheets/properties(sheetId,title,hidden,gridProperties(rowCount,columnCount))',
      })
    ).json();
    const tabs = meta.sheets
      .map((s) => s.properties)
      .filter(
        (s) =>
          !s.hidden &&
          !secretFile.test(s.title) &&
          !hasCredential(s.title) &&
          s.gridProperties?.rowCount &&
          s.gridProperties.columnCount,
      );
    const offset = task.offset ?? 0;
    if (offset + 8 < tabs.length) state.tasks.unshift({ ...task, offset: offset + 8 });
    state.tasks.unshift(
      ...tabs.slice(offset, offset + 8).map((s) => ({
        kind: 'sheetRows' as const,
        file: task.file,
        driveId: file.driveId,
        title: task.title,
        date: task.date,
        tab: s.title,
        gid: s.sheetId,
        first: 0,
        last: s.gridProperties!.rowCount,
        left: 0,
        right: s.gridProperties!.columnCount,
      })),
    );
    return [];
  }
  const last = Math.min(task.first + 100, task.last),
    right = Math.min(task.left + 26, task.right);
  if (last < task.last) state.tasks.unshift({ ...task, first: last });
  if (right < task.right) state.tasks.unshift({ ...task, last, left: right });
  const tab = "'" + task.tab.replace(/'/g, "''") + "'!";
  const leftCol = columnName(task.left),
    rightCol = columnName(right - 1);
  const block = leftCol + (task.first + 1) + ':' + rightCol + last;
  const res = await get('sheets', task.file + '/values:batchGet', access, {
    ranges: [tab + leftCol + '1:' + rightCol + '1', tab + block],
    valueRenderOption: 'FORMATTED_VALUE',
    fields: 'valueRanges/values',
  });
  const content = await readText(res, 512 * 1024);
  if (content.truncated) {
    // Split an unusually dense block and retry it. A Sheets cell is limited to 50,000 characters.
    const tile = { ...task, last, right };
    if (right - tile.left > 1) {
      const mid = Math.floor((tile.left + right) / 2);
      state.tasks.unshift({ ...tile, right: mid }, { ...tile, left: mid });
    } else if (last - tile.first > 1) {
      const mid = Math.floor((tile.first + last) / 2);
      state.tasks.unshift({ ...tile, last: mid }, { ...tile, first: mid });
    } else throw new Error('시트 셀의 크기 제한을 초과했습니다.');
    return [];
  }
  const { valueRanges }: { valueRanges: { values?: string[][] }[] } = JSON.parse(content.text);
  const headers = valueRanges[0]?.values?.[0] ?? [];
  const rows = valueRanges[1]?.values ?? [];
  const evidenceRows: Evidence[] = [];
  for (let i = 0; i < rows.length; i += 8) {
    const group = rows.slice(i, i + 8);
    const readable = group.map((row) =>
      row
        .map((v, n) =>
          secretFile.test(headers[n] ?? '') || hasCredential(headers[n] ?? '') ? '' : v,
        )
        .join(' | '),
    );
    if (!readable.some((line) => line.replace(/[|\s]/g, ''))) continue;
    const rowStart = task.first + i + 1;
    const range = leftCol + rowStart + ':' + rightCol + (rowStart + group.length - 1);
    const title = task.title + ' · ' + task.tab;
    evidenceRows.push(
      ...evidence(
        {
          key: 'drive:' + task.file + ':tab:' + task.gid + ':' + leftCol + rowStart,
          title,
          service: 'Google Drive',
          text: [headers.map((h) => (secretFile.test(h) ? '' : h)).join(' | '), ...readable].join(
            '\n',
          ),
          date: task.date,
          url:
            'https://docs.google.com/spreadsheets/d/' +
            task.file +
            '/edit#gid=' +
            task.gid +
            '&range=' +
            range,
          location: driveLocation(file.driveId, file.parents),
        },
        'sheet rows',
      ),
    );
  }
  return evidenceRows;
}

async function googlePage(
  task: GoogleTask,
  state: Cursor,
  access: string,
  collections: string[],
  excluded?: string,
  known?: ReadonlySet<string>,
  allowedSpaces?: ReadonlySet<string>,
) {
  if (task.kind === 'sheetTabs' || task.kind === 'sheetRows')
    return sheetPage(task, state, access, excluded);
  const next = (token?: string) => {
    if (token) state.tasks.push({ ...task, token });
  };
  if (task.kind === 'drive') {
    if (!task.driveId) {
      const page: { drives?: { id: string }[]; nextPageToken?: string } = await (
        await get('drive', 'drives', access, {
          pageSize: '100',
          pageToken: task.catalog ? task.token : undefined,
          fields: 'nextPageToken,drives(id)',
        })
      ).json();
      if (page.nextPageToken)
        state.tasks.push({ kind: 'drive', catalog: true, token: page.nextPageToken });
      state.tasks.push(
        ...(page.drives ?? [])
          .filter((drive) => googleId.test(drive.id))
          .map((drive) => ({ kind: 'drive' as const, driveId: drive.id })),
      );
      return [];
    }
    const query = ['trashed = false'];
    // A saved continuation must use the same query that produced its page token.
    const filesOnly = !task.token || task.filesOnly;
    if (filesOnly) query.push(
      "mimeType != 'application/vnd.google-apps.folder'",
      "mimeType != 'application/vnd.google-apps.shortcut'",
    );
    if (state.since) query.push(`modifiedTime >= '${state.since}'`);
    const res = await get('drive', 'files', access, {
      q: query.join(' and '),
      orderBy: 'modifiedTime desc',
      pageSize: '8',
      pageToken: task.token,
      corpora: 'drive',
      driveId: task.driveId,
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      fields:
          'nextPageToken,incompleteSearch,files(id,driveId,parents,name,mimeType,size,createdTime,modifiedTime,description,lastModifyingUser(displayName,me,permissionId),capabilities(canDownload))',
    });
    const data: { files?: DriveFile[]; nextPageToken?: string; incompleteSearch?: boolean } =
      await res.json();
    if (data.incompleteSearch)
      throw new Error('Google Drive가 전체 검색 결과를 반환하지 않았습니다.');
    if (data.nextPageToken)
      state.tasks.push({ ...task, filesOnly: filesOnly || undefined, token: data.nextPageToken });
    const sharedFiles = (data.files ?? []).filter((file) => file.driveId === task.driveId);
    const perFile = await Promise.all(sharedFiles.map((file) => driveFile(file, access, excluded)));
    for (const [i, file] of sharedFiles.entries()) {
      const record = perFile[i][0];
      if (record && file.mimeType === 'application/vnd.google-apps.spreadsheet' &&
          file.capabilities?.canDownload !== false) {
        state.tasks.push({
          kind: 'sheetTabs',
          file: file.id,
          driveId: task.driveId,
          title: record.title,
          date: record.date,
        });
      }
    }
    return perFile.flat();
  }
  // Daily paging emits finished groups in reverse order for insertion at one position.
  const dailyTail = state.tasks.length;
  if (task.kind === 'gmail') {
    return collectDailyPages<MailLine>(
      task,
      async (token) => {
        const since = state.since && dayStart(state.since);
        const res = await get('gmail', 'messages', access, {
          maxResults: '8', pageToken: token,
          q: since ? 'after:' + (Math.floor(Date.parse(since) / 1000) - 1) : undefined,
          fields: 'nextPageToken,messages/id',
        });
        const data: { messages?: { id: string }[]; nextPageToken?: string } = await res.json();
        const lines = (await Promise.all((data.messages ?? []).map((m) => mailMessage(m.id, access)))).flat();
        return { lines: lines.filter((m) => !state.historyStart || m.date >= state.historyStart), next: data.nextPageToken };
      },
      (page) => state.tasks.splice(dailyTail, 0, { ...task, ...page }),
      (line) => line.threadId + ':' + kstDay(line.date),
      (lines) => mailDayRecords(lines).filter((r) => !state.since || r.date >= state.since),
    );
  }
  if (task.kind === 'spaces') {
    const res = await get('chat', 'spaces', access, {
      pageSize: '8',
      pageToken: task.token,
      fields: 'nextPageToken,spaces(name,spaceType)',
    });
    const data: { spaces?: { name: string; spaceType: string }[]; nextPageToken?: string } =
      await res.json();
    next(data.nextPageToken);
    for (const { name, spaceType } of data.spaces ?? []) {
      if (spaceType !== 'SPACE' || !allowedSpaces?.has(name)) continue;
      if (!/^spaces\/[\w-]+$/.test(name)) continue;
      const space = name.slice(7);
      const key = 'chat:space:' + space;
      collections.push(key);
      state.tasks.push({
        kind: 'messages',
        space,
        spaceType,
        since:
          known?.has(key) && state.since && Date.parse(state.since) >= Date.now() - 27 * 86400_000
            ? state.since
            : undefined,
      });
    }
    return [];
  }
  if (task.kind !== 'messages' || !googleId.test(task.space))
    throw new Error('잘못된 Chat 수집 위치입니다.');
  // Older saved cursors lack a verified space type. Rediscover those spaces on the next scan.
  if (task.spaceType !== 'SPACE' || !allowedSpaces?.has('spaces/' + task.space)) return [];
  const spacePath = 'spaces/' + task.space;
  return collectDailyPages<ChatLine>(task, async (token) => {
    const parameters = { pageSize: '30', pageToken: token };
    let nextToken: string | undefined;
    const messageFields = 'name,text,createTime,lastUpdateTime,sender(displayName,name)';
    let messages: ChatMessage[];
    if (task.since) {
      // A creation-date message query misses edits of older messages. The events feed supplies both.
      const eventData = ['messageCreatedEventData', 'messageUpdatedEventData'];
      const batches = ['messageBatchCreatedEventData', 'messageBatchUpdatedEventData'];
      const fields = [
        ...eventData.map((k) => k + '/message(' + messageFields + ')'),
        ...batches.map((k) => k + '/messages/message(' + messageFields + ')'),
      ];
      const res = await get('chat', spacePath + '/spaceEvents', access, {
        ...parameters,
        filter: `startTime="${dayStart(task.since)}" AND (eventTypes:"google.workspace.chat.message.v1.created" OR eventTypes:"google.workspace.chat.message.v1.updated")`,
        fields: 'nextPageToken,spaceEvents(' + fields.join(',') + ')',
      });
      type MessageData = { message: ChatMessage };
      interface Event {
        messageCreatedEventData?: MessageData;
        messageUpdatedEventData?: MessageData;
        messageBatchCreatedEventData?: { messages: MessageData[] };
        messageBatchUpdatedEventData?: { messages: MessageData[] };
      }
      const data: { spaceEvents?: Event[]; nextPageToken?: string } = await res.json();
      nextToken = data.nextPageToken;
      const events: ChatMessage[] = [];
      for (const e of data.spaceEvents ?? []) {
        const entries = [
          e.messageCreatedEventData,
          e.messageUpdatedEventData,
          ...(e.messageBatchCreatedEventData?.messages ?? []),
          ...(e.messageBatchUpdatedEventData?.messages ?? []),
        ];
        for (const entry of entries)
          if (entry?.message) events.push(entry.message);
      }
      messages = events;
    } else {
      const res = await get('chat', spacePath + '/messages', access, {
        ...parameters,
        filter: state.historyStart
          ? `createTime > "${new Date(Date.parse(state.historyStart) - 1).toISOString()}"`
          : undefined,
        orderBy: 'createTime DESC',
        fields: 'nextPageToken,messages(' + messageFields + ')',
      });
      const data: { messages?: ChatMessage[]; nextPageToken?: string } = await res.json();
      nextToken = data.nextPageToken;
      messages = data.messages ?? [];
    }
    const lines = messages.flatMap((m) => {
      const id = m.name.split('/')[3];
      if (
        !m.name.startsWith('spaces/' + task.space + '/messages/') ||
        !/^[\w.-]+$/.test(id) ||
        !m.text?.trim()
      )
        return [];
      return [
        {
          name: m.name,
          text: m.text,
          date: m.lastUpdateTime ?? m.createTime,
          speaker: m.sender?.displayName,
          principal: m.sender?.name,
        },
      ];
    });
    return { lines, next: nextToken };
  }, (page) => state.tasks.splice(dailyTail, 0, { ...task, ...page }), (line) => kstDay(line.date),
  (lines) => chatDayRecords(spacePath, lines).filter((r) => !task.since || r.date >= task.since));
}

type GithubTask = Exclude<Task, GoogleTask>;
interface Repo {
  id: number;
  full_name: string;
  description?: string;
  updated_at: string;
  default_branch?: string;
  pushed_at?: string;
}
type GithubUser = { id?: number; login: string };
function githubPrincipal(user?: GithubUser) {
  return user?.id && Number.isSafeInteger(user.id) && user.id > 0 ? String(user.id) : undefined;
}
interface Issue {
  number: number;
  node_id: string;
  title: string;
  body?: string;
  state: string;
  state_reason?: string;
  pull_request?: { merged_at?: string };
  updated_at: string;
  created_at?: string;
  closed_at?: string;
  user?: GithubUser;
  assignees?: GithubUser[];
}
interface Commit {
  sha: string;
  author?: GithubUser;
  commit: {
    message: string;
    author?: { name?: string; date?: string };
    committer: { date: string };
  };
}

interface Pull extends Issue {
  draft?: boolean;
  merged_at?: string;
  head: { ref: string; sha?: string };
  base: { ref: string };
  requested_reviewers?: { login: string }[];
}
type RepoTask = Extract<GithubTask, { repo: string }>;
interface TreeEntry {
  path: string;
  type: string;
  mode: string;
  sha: string;
}
const shaId = /^[\da-f]{40,64}$/i;
const docDir =
  /^(?:docs?|documentation|plans?|planning|designs?|specs?|requirements?|projects?|product|roadmaps?|wbs|reports?|deliverables?|문서|기획|계획|업무|산출물|설계|요구사항)$/i;
const workFile =
  /wbs|roadmap|plan|spec|req(uirement)?s?|milestone|todo|task|report|release|handoff|meeting|기획|계획|요구사항|명세|회의|작업|업무|일정|인수인계|결과|보고/i;
const excludedDir =
  /^(?:\.|node_modules$|vendor$|assets?$|images?$|dist$|build$|fixtures?$|examples?$|secrets?$|credentials?$)/i;
const safePath = (name: string) =>
  !!name &&
  !name.includes('/') &&
  !name.includes('\\') &&
  name !== '.' &&
  name !== '..' &&
  !/[\u0000-\u001f]/.test(name) &&
  !secretFile.test(name);
const markdownText = (body: string) =>
  body.replace(
    /^`{3,}[^\n]*\n[\s\S]*?(?:^`{3,}[^\n]*$|(?![\s\S]))|^~{3,}[^\n]*\n[\s\S]*?(?:^~{3,}[^\n]*$|(?![\s\S]))/gm,
    '',
  );

async function projectTree(task: RepoTask, state: Cursor, base: string, access: string) {
  if (!task.tree || !shaId.test(task.tree)) return [];
  const data: { tree: TreeEntry[]; truncated?: boolean } = await (
    await get('github', base + 'git/trees/' + task.tree, access)
  ).json();
  // Non-recursive trees avoid the recursive endpoint's repository-wide 100k-file cap.
  if (data.truncated) throw new Error('GitHub 문서 디렉터리의 전체 목록을 확인하지 못했습니다.');
  const eligible = data.tree.filter((entry) => {
    if (!safePath(entry.path) || !shaId.test(entry.sha) || entry.path.startsWith('.')) return false;
    if (entry.type === 'tree')
      return !excludedDir.test(entry.path) && (!!task.path || docDir.test(entry.path));
    if (
      entry.type !== 'blob' ||
      entry.mode !== '100644' ||
      (!task.path && /^readme(?:\.|$)/i.test(entry.path))
    )
      return false;
    return (
      /\.(?:md|markdown|rst)$/i.test(entry.path) ||
      (workFile.test(entry.path) && /\.(?:txt|csv|tsv)$/i.test(entry.path))
    );
  });
  const offset = task.offset ?? 0;
  if (offset + 8 < eligible.length) state.tasks.unshift({ ...task, offset: offset + 8 });
  const batch: Task[] = eligible.slice(offset, offset + 8).map((entry) => ({
    ...task,
    kind: entry.type === 'tree' ? 'tree' : 'document',
    offset: 0,
    tree: entry.sha,
    path: task.path ? task.path + '/' + entry.path : entry.path,
  }));
  state.tasks.unshift(...batch);
  return [];
}

export async function githubFileCreator(base: string, path: string, sha: string, access: string, history?: Response) {
  if (!shaId.test(sha) || !/^repos\/[\w.-]+\/[\w.-]+\/$/.test(base)) return undefined;
  try {
    const query = {path,sha,per_page:'1'};
    const response = history ?? await get('github',base+'commits',access,query);
    const last = (response.headers.get('link') || '').split(',').find(part=>part.includes('rel="last"'));
    const page = last?.match(/[?&]page=(\d+)/)?.[1];
    const first = page ? (await (await get('github',base+'commits',access,{...query,page})).json())[0] : undefined;
    const commit = first?.sha ?? sha;
    if (!shaId.test(commit)) return undefined;
    const detail = await (await get('github',base+'commits/'+commit,access)).json();
    if (!detail.files?.some((f:{filename:string;status:string})=>f.filename===path && f.status==='added')) return undefined;
    const name = detail.author?.login || detail.commit?.author?.name;
    return name ? {name:String(name),principal:githubPrincipal(detail.author)} : undefined;
  } catch { return undefined; }
}

async function projectDocument(task: RepoTask, base: string, url: string, access: string) {
  if (!task.path || !task.head || !task.tree || !shaId.test(task.head) || !shaId.test(task.tree))
    return [];
  const [blob, history] = await Promise.all([
    get('github', base + 'git/blobs/' + task.tree, access, {}, 'application/vnd.github.raw+json'),
    get('github', base + 'commits', access, { path: task.path, sha: task.head, per_page: '1' }),
  ]);
  const body = markdownText(await excerpt(blob));
  const [last]: Commit[] = await history.json();
  if (!last || !body.trim()) return [];
  return evidence(
    {
      key: 'github:doc:' + task.id + ':' + digest(task.path),
      creator: await githubFileCreator(base,task.path,last.sha,access,history),
      service: 'GitHub',
      title: task.path,
      text: task.repo + ' · ' + body,
      date: last.commit.committer.date,
      actor: last.author?.login ?? last.commit.author?.name,
      actorPrincipal: githubPrincipal(last.author),
      url: url + '/blob/' + last.sha + '/' + task.path.split('/').map(encodeURIComponent).join('/'),
    },
    task.tree,
  );
}

function issueEvidence(row: Issue, task: RepoTask, url: string, pull?: Pull) {
  const status = pull?.merged_at
    ? 'merged'
    : [row.state, row.state_reason].filter(Boolean).join('/');
  const type = pull ? 'pr' : 'issue';
  const context = pull
    ? [
        pull.draft ? 'draft' : '',
        pull.head.ref + ' → ' + pull.base.ref,
        pull.requested_reviewers?.length
          ? '검토 요청 ' + pull.requested_reviewers.map((r) => r.login).join(', ')
          : '',
      ]
    : [];
  return evidence(
    {
      key: `github:${type}:${task.id}:${row.number}`,
      service: 'GitHub',
      title: row.title,
      url: url + (pull ? '/pull/' : '/issues/') + row.number,
      date: row.updated_at,
      createdAt: row.created_at,
      // A PR completes its task only when merged into the main branch.
      completedAt: pull
        ? pull.merged_at && /^(main|master)$/.test(pull.base.ref)
          ? pull.merged_at
          : undefined
        : row.state_reason === 'completed'
          ? row.closed_at
          : undefined,
      text: [
        task.repo,
        type,
        status,
        ...context,
        markdownText(row.body?.slice(0, contextBytes) ?? ''),
      ]
        .filter(Boolean)
        .join(' · '),
      actor: row.user?.login,
      actorPrincipal: githubPrincipal(row.user),
      assignees: (row.assignees ?? []).map((a) => a.login),
      assigneePrincipals: row.assignees?.map(githubPrincipal),
    },
    row.updated_at,
  );
}

function installedRepos(install: number, page: number, access: string) {
  if (!Number.isSafeInteger(install) || install < 1 || !Number.isSafeInteger(page) || page < 1)
    throw new Error('잘못된 GitHub 설치 위치입니다.');
  return get('github', `user/installations/${install}/repositories`, access, {
    per_page: '8',
    page: String(page),
  });
}

async function githubPage(
  task: GithubTask,
  state: Cursor,
  access: string,
  collections: string[],
  known?: ReadonlySet<string>,
) {
  const page = task.page ?? 1;
  const next = (res: Response, nextTask = task) => {
    if (/;\s*rel="next"/.test(res.headers.get('link') ?? ''))
      state.tasks.unshift({ ...nextTask, page: page + 1 });
  };
  if (task.kind === 'installations') {
    const res = await get('github', 'user/installations', access, {
      per_page: '8',
      page: String(page),
    });
    const data: { installations: { id: number; suspended_at?: string | null }[] } =
      await res.json();
    next(res);
    for (const item of data.installations.reverse())
      if (!item.suspended_at && Number.isSafeInteger(item.id))
        state.tasks.unshift({ kind: 'repositories', install: item.id });
    return [];
  }
  if (task.kind === 'repositories') {
    const res = await installedRepos(task.install, page, access);
    const data: { repositories: Repo[] } = await res.json();
    next(res);
    const records: Evidence[] = [];
    for (const repo of data.repositories.reverse()) {
      if (
        !Number.isSafeInteger(repo.id) ||
        !repoName.test(repo.full_name) ||
        ['.', '..'].includes(repo.full_name.split('/')[1])
      )
        continue;
      const key = 'github:repo:' + repo.id;
      collections.push(key);
      records.push(
        ...evidence(
          {
            key,
            service: 'GitHub',
            title: repo.full_name,
            text: repo.description ?? '',
            date: repo.updated_at,
            url: 'https://github.com/' + repo.full_name,
            location: 'github:' + repo.full_name,
          },
          repo.updated_at,
        ),
      );
      const common = {
        repo: repo.full_name,
        id: repo.id,
        install: task.install,
        repoPage: page,
        since: known?.has(key) ? state.since : state.historyStart,
      };
      state.tasks.unshift(
        { kind: 'readme', ...common },
        { kind: 'issues', ...common },
        { kind: 'commits', ...common },
        { kind: 'branches', ...common },
      );
    }
    return records;
  }
  // Access can change while a long backfill is suspended. Public visibility alone must never admit a repository.
  const membership: { repositories: Repo[] } = await (
    await installedRepos(task.install, task.repoPage, access)
  ).json();
  const current = membership.repositories.find(
    (r) => r.id === task.id && r.full_name === task.repo,
  );
  if (!current) return [];
  const base = 'repos/' + task.repo + '/';
  const url = 'https://github.com/' + task.repo;
  if (task.kind === 'branches') {
    const res = await get('github', base + 'branches', access, {
      per_page: '8',
      page: String(page),
    });
    const branches: { name: string; commit: { sha: string } }[] = await res.json();
    next(res);
    for (const branch of branches.reverse()) {
      const head = branch.commit.sha;
      if (!shaId.test(head) || !branch.name || hasCredential(branch.name)) continue;
      const key = 'github:branch:' + task.id + ':' + digest(branch.name);
      const snapshot = key + ':' + head;
      collections.push(key, snapshot);
      if (known?.has(snapshot) && state.since) continue;
      if (branch.name === current.default_branch) {
        state.tasks.unshift({
          ...task,
          kind: 'tree',
          tree: head,
          head,
          path: undefined,
          page: undefined,
        });
      } else {
        state.tasks.unshift({
          ...task,
          kind: 'commits',
          branch: branch.name,
          head,
          page: undefined,
          since: known?.has(key) ? state.since : state.historyStart,
        });
      }
    }
    return [];
  }
  if (task.kind === 'tree') return projectTree(task, state, base, access);
  if (task.kind === 'document') return projectDocument(task, base, url, access);
  if (task.kind === 'readme') {
    const res = await get('github', base + 'readme', access);
    const file: { path: string; content?: string; encoding?: string; sha: string } =
      await res.json();
    const body =
      file.encoding === 'base64' && file.content
        ? Buffer.from(file.content.slice(0, contextBytes * 1.4), 'base64')
            .toString('utf8')
            .slice(0, contextBytes)
        : await excerpt(
            await get('github', base + 'readme', access, {}, 'application/vnd.github.raw+json'),
          );
    if (!body.trim() || !file.path) return [];
    // Only a commit that touched this README establishes its author and date.
    const history = await get('github', base + 'commits', access, {
      path: file.path,
      per_page: '1',
    });
    const [last]: Commit[] = await history.json();
    if (!last) return [];
    return evidence(
      {
        key: 'github:readme:' + task.id,
        creator: await githubFileCreator(base,file.path,last.sha,access,history),
        service: 'GitHub',
        title: task.repo + ' README',
        text: markdownText(body),
        url: url + '#readme',
        date: last.commit.committer.date,
        actor: last.author?.login ?? last.commit.author?.name,
        actorPrincipal: githubPrincipal(last.author),
      },
      file.sha,
    );
  }
  if (task.kind === 'issues') {
    // The repository issues API includes PRs. Their stable numbers and updated_at share a single paginated feed.
    const res = await get('github', base + 'issues', access, {
      state: 'all',
      sort: 'created',
      direction: 'asc',
      since: task.since,
      per_page: '16',
      page: String(page),
    });
    const rows: Issue[] = await res.json();
    next(res);
    return rows.flatMap((row) => {
      if (!Number.isSafeInteger(row.number)) return [];
      if (!row.pull_request) return issueEvidence(row, task, url);
      state.tasks.unshift({ ...task, kind: 'pull', number: row.number, page: undefined });
      return [];
    });
  }
  if (task.kind === 'pull' || task.kind === 'reviews') {
    if (!task.number || !Number.isSafeInteger(task.number)) return [];
    const path = base + 'pulls/' + task.number;
    if (task.kind === 'pull') {
      const pull: Pull = await (await get('github', path, access)).json();
      state.tasks.unshift({ ...task, kind: 'reviews' });
      const records = issueEvidence(pull, task, url, pull);
      if (pull.head.sha && records[0]) records[0].demoSource = {
        repo: task.repo, ref: "pull/"+pull.number, head: pull.head.sha, updated: pull.updated_at
      };
      return records;
    }
    const res = await get('github', path + '/reviews', access, {
      page: String(page),
      per_page: '16',
    });
    const reviews: {
      id: number;
      body: string;
      submitted_at?: string;
      state: string;
      user?: GithubUser;
    }[] = await res.json();
    next(res);
    return reviews.flatMap((r) =>
      !r.submitted_at || !Number.isSafeInteger(r.id)
        ? []
        : evidence(
            {
              key: 'github:review:' + task.id + ':' + r.id,
              service: 'GitHub',
              title: task.repo + ' #' + task.number + ' 검토',
              text: [r.state, markdownText(r.body?.slice(0, contextBytes) ?? '')].join(' · '),
              date: r.submitted_at,
              actor: r.user?.login,
              actorPrincipal: githubPrincipal(r.user),
              url: url + '/pull/' + task.number + '#pullrequestreview-' + r.id,
            },
            r.state,
          ),
    );
  }
  const res = await get('github', base + 'commits', access, {
    since: task.since,
    sha: task.head,
    per_page: '24',
    page: String(page),
  });
  const rows: Commit[] = await res.json();
  // A new push during a long backfill must not shift pagination beneath the worker.
  next(res, { ...task, head: task.head ?? rows[0]?.sha });
  // One record per repository and Korean day. A commit reachable from several branches counts once.
  const days = (state.commitDays ??= {});
  const touched = new Set<string>();
  for (const row of rows) {
    const date = row.commit.committer.date;
    if (!/^[0-9a-f]{40,64}$/i.test(row.sha) || !Number.isFinite(Date.parse(date))) continue;
    const line = row.commit.message.split('\n')[0].slice(0, 300);
    if (!line.trim() || hasCredential(line)) continue;
    const key = 'github:commits:' + task.repo + ':' + kstDay(date);
    const seen = (days[key] ??= []);
    if (seen.some((c) => c.sha === row.sha)) continue;
    seen.push({
      sha: row.sha,
      line,
      date,
      author: row.author?.login ?? row.commit.author?.name,
      principal: githubPrincipal(row.author),
    });
    touched.add(key);
  }
  const records = [...touched].flatMap((key) => {
    const day = [...days[key]].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const last = day[day.length - 1];
    const authors = [...new Set(day.map((c) => c.author ?? '알 수 없음'))];
    const single = authors.length === 1 ? day[0] : undefined;
    const evidenceRows = evidence(
      {
        key,
        service: 'GitHub',
        title: last.line + (day.length > 1 ? ' 외 ' + (day.length - 1) + '건' : ''),
        text: [
          task.repo + ' · 커밋 ' + day.length + '건' + (single ? '' : ' · 작성자 ' + authors.join(', ')),
          ...day.map(
            (c) =>
              '· ' +
              c.sha.slice(0, 7) +
              ' ' +
              c.line +
              (single ? '' : ' (' + (c.author ?? '알 수 없음') + ')'),
          ),
        ].join('\n'),
        url: url + '/commit/' + last.sha,
        date: last.date,
        actor: single?.author,
        actorPrincipal: single?.principal,
      },
      'commit day',
    );
    if (evidenceRows[0] && task.repo.toLowerCase()==='eunju-ji/data_lab')
      evidenceRows[0].demoSource = {repo:task.repo,ref:'commit/'+last.sha,head:last.sha,updated:last.date};
    return evidenceRows;
  });
  const tip = rows[0];
  if (task.branch && page === 1 && tip && tip.sha === task.head)
    records.push(
      ...evidence(
        {
          key: 'github:branch:' + task.id + ':' + digest(task.branch),
          service: 'GitHub',
          title: task.repo + ' · ' + task.branch,
          text: '브랜치 최신 커밋 · ' + tip.commit.message,
          date: tip.commit.committer.date,
          actor: tip.author?.login ?? tip.commit.author?.name,
          actorPrincipal: githubPrincipal(tip.author),
          url: url + '/tree/' + task.branch.split('/').map(encodeURIComponent).join('/'),
        },
        tip.sha,
      ),
    );
  return records;
}

const googleSources = ['drive', 'gmail', 'chat', 'sheets'] as const;
type GoogleSource = (typeof googleSources)[number];

function googleSource(task: Task): GoogleSource | undefined {
  switch (task.kind) {
    case 'drive': case 'gmail': return task.kind;
    case 'spaces': case 'messages': return 'chat';
    case 'sheetTabs': case 'sheetRows': return 'sheets';
  }
}

// Older v1 cursors can already contain thousands of sheet tasks before the first mail page.
// Rotate source types, then take the oldest pending page within that source.
function takeGoogleTask(state: Cursor) {
  // A worker may be rechecking the evidence produced by an older cursor. Replay its
  // original first choice once before persisting the new rotation.
  const previous = state.lastGoogleSource;
  const order: readonly GoogleSource[] = previous === undefined
    ? ['drive', 'sheets', 'gmail', 'chat']
    : googleSources;
  const start = previous === undefined ? 0 : order.indexOf(previous) + 1;
  for (let offset = 0; offset < order.length; offset++) {
    const source = order[(start + offset) % order.length];
    const index = state.tasks.findIndex(task => googleSource(task) === source);
    if (index < 0) continue;
    state.lastGoogleSource = source;
    return state.tasks.splice(index, 1)[0];
  }
  return state.tasks.shift();
}

function start(provider: Provider, since?: string | null): Cursor {
  const stamp = since ? Date.parse(since) : NaN;
  return {
    version: 1,
    provider,
    since: Number.isFinite(stamp) ? new Date(stamp - 60_000).toISOString() : undefined,
    tasks:
      provider === 'google'
        ? [{ kind: 'drive' }, { kind: 'gmail' }, { kind: 'spaces' }]
        : [{ kind: 'installations' }],
  };
}

/** All cursors are server-owned. Commit records and next together; reusing either input replays the same page safely. */
export async function collectSourcePage(
  provider: Provider,
  access: string,
  cursor: string | null,
  since?: string | null,
  excludedSheetId?: string,
  knownCollections?: ReadonlySet<string>,
  allowedSpaces?: ReadonlySet<string>,
  historyStart?: string,
): Promise<{
  records: Evidence[];
  next: string | null;
  warnings?: string[];
  collections?: string[];
}> {
  const state: Cursor = cursor ? JSON.parse(cursor) : start(provider, since);
  if (historyStart) {
    state.historyStart = historyStart;
    if (!state.since || state.since < historyStart) state.since = historyStart;
  }
  if (
    state.version !== 1 ||
    state.provider !== provider ||
    !Array.isArray(state.tasks) ||
    !state.tasks.length
  )
    throw new Error('수집 위치를 확인할 수 없습니다.');
  if (provider === 'google') {
    state.tasks = state.tasks.filter((t) => {
      if (t.kind === 'spaces') return !!allowedSpaces?.size;
      if (t.kind === 'messages')
        return t.spaceType === 'SPACE' && allowedSpaces?.has('spaces/' + t.space);
      return true;
    });
  }
  const task = provider === 'google' ? takeGoogleTask(state) : state.tasks.shift();
  if (!task) return { records: [], next: null };
  const google = ['drive', 'gmail', 'spaces', 'messages', 'sheetTabs', 'sheetRows'].includes(
    task.kind,
  );
  if (google !== (provider === 'google'))
    throw new Error('수집 위치와 연결 계정이 일치하지 않습니다.');
  let records: Evidence[] = [];
  const warnings: string[] = [];
  const collections: string[] = [];
  try {
    records = google
      ? await googlePage(
          task as GoogleTask,
          state,
          access,
          collections,
          excludedSheetId,
          knownCollections,
          allowedSpaces,
        )
      : await githubPage(task as GithubTask, state, access, collections, knownCollections);
    if ('repo' in task) for (const r of records) r.location ??= 'github:' + task.repo;
  } catch (e) {
    if (task.kind === 'sheetRows' && e instanceof SourceError && e.status === 400) {
      // A tab can be renamed or resized during a multi-page scan. The next cycle reloads its grid.
      state.tasks = state.tasks.filter((item) => !('file' in item && item.file === task.file));
      warnings.push('조회 중 시트 범위가 변경되었습니다. 다음 수집 때 다시 확인합니다.');
    } else if (e instanceof SourceError && e.status === 403) {
      warnings.push(`${task.kind} 읽기 권한을 확인하세요.`);
    } else if (
      e instanceof SourceError &&
      (('token' in task && task.token) || ('group' in task && task.group)) &&
      (e.status === 410 || (e.status === 400 && /invalid/i.test(e.reason)))
    ) {
      // A provider token may expire between worker invocations. Replay this list from page one.
      if (task.kind === 'gmail' || task.kind === 'messages') {
        state.tasks = state.tasks.filter((queued) => !(
          (task.kind === 'gmail' && queued.kind === 'gmail') ||
          (task.kind === 'messages' && queued.kind === 'messages' && queued.space === task.space)
        ));
      }
      const retry = task.kind === 'gmail' || task.kind === 'messages'
        ? { ...task, token: undefined, dayPages: undefined, group: undefined }
        : { ...task, token: undefined };
      if (provider === 'google') state.tasks.push(retry);
      else state.tasks.unshift(retry);
    } else if (
      !missing(e) &&
      !(task.kind === 'commits' && e instanceof SourceError && e.status === 409)
    ) {
      throw e;
    }
  }
  if (state.commitDays) {
    // Forget a repository's commit days once none of its pages remain in this scan.
    const pending = new Set(state.tasks.flatMap((t) => ('repo' in t ? [t.repo] : [])));
    for (const key of Object.keys(state.commitDays))
      if (![...pending].some((repo) => key.startsWith('github:commits:' + repo + ':')))
        delete state.commitDays[key];
    if (!Object.keys(state.commitDays).length) delete state.commitDays;
  }
  return {
    records,
    next: state.tasks.length ? JSON.stringify(state) : null,
    ...(warnings.length ? { warnings } : {}),
    ...(collections.length ? { collections } : {}),
  };
}
