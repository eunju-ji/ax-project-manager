import { createHash } from 'node:crypto';
import { z } from 'zod';
import { evidence, type Evidence, type collectSourcePage } from './autoSources';
import { callGwsTool, GwsError } from './gwsTransport';
import { sheetId } from './sheetLocation';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const spaceName = z.string().regex(/^spaces\/[A-Za-z0-9_-]+$/);
const instant = z.string().datetime({ offset: true });
const text = z.string().nullish();
const paging = { token: z.string().min(1).max(2048).optional() };
const fileRef = { file: id, title: z.string().max(180), date: instant };
const grid = {
  ...fileRef,
  tab: z.number().int().nonnegative(),
  label: z.string().max(180),
  first: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  left: z.number().int().nonnegative(),
  right: z.number().int().positive(),
};
const taskSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('drive'), ...paging }),
  z.object({ kind: z.literal('gmail'), ...paging }),
  z.object({ kind: z.literal('spaces'), ...paging }),
  z.object({ kind: z.literal('activity'), file: id, ...paging }),
  z.object({ kind: z.literal('drives'), ...paging }),
  z.object({ kind: z.literal('folderActivity'), folder: id, ...paging }),
  z.object({ kind: z.literal('fileText'), ...fileRef, mime: z.string() }),
  z.object({ kind: z.literal('tabs'), ...fileRef }),
  z.object({ kind: z.literal('rows'), ...grid }),
  z.object({ kind: z.literal('thread'), thread: id }),
  z.object({
    kind: z.literal('messages'),
    space: spaceName,
    spaceType: z.string().optional(),
    since: instant.optional(),
    ...paging,
  }),
]);
type Task = z.infer<typeof taskSchema>;
function family(task: Task) {
  if (task.kind === 'gmail' || task.kind === 'thread') return 1;
  if (task.kind === 'spaces' || task.kind === 'messages') return 2;
  return 0;
}
const cursorSchema = z.object({
  version: z.literal('gws-work/1'),
  since: instant.optional(),
  tasks: z.array(taskSchema).min(1),
});
type Cursor = z.infer<typeof cursorSchema>;
type Identity = {
  email?: string | null;
  sub?: string | null;
  connectionId?: string;
  epoch?: number;
};
const metaSchema = z.object({
  state: z.enum(['fresh', 'partial', 'stale']),
  binding: z.object({
    googleSubject: z.string().min(1),
    connectionId: z.string().min(1),
    epoch: z.number().int(),
  }),
  issues: z.array(z.unknown()),
});
const mail = z.object({
  messageId: id,
  threadId: id,
  subject: z.string(),
  from: z.array(z.object({ displayName: text })),
  receivedAt: instant.nullable(),
  snippet: z.string(),
  rfcMessageId: text,
  labelIds: z.array(z.string()).nullable(),
  body: z.object({ state: z.string(), plainText: text, previewText: text }),
});
const file = z.object({
  fileId: id,
  name: z.string(),
  mimeType: z.string(),
  modifiedAt: instant.nullable(),
  description: text,
  trashed: z.union([z.boolean(), z.literal('unknown')]),
  capabilities: z.object({ canDownload: z.boolean().optional() }),
});
const activity = z.object({
  at: instant.nullable(),
  action: z.string(),
  actors: z.array(
    z.object({
      kind: z.string(),
      personName: text,
      isCurrentUser: z.union([z.boolean(), z.literal('unknown')]),
    }),
  ),
  targets: z.array(z.object({ fileId: text, title: text, mimeType: text })),
});
const chat = z.object({
  name: z.string(),
  spaceName,
  text: z.string(),
  createTime: instant.nullable(),
  updateTime: instant.nullable(),
  deleteTime: instant.nullable(),
  deletionState: z.string(),
  sender: z.object({ displayName: text, resourceName: text, isSelf: z.boolean().optional() }),
});
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const newer = (date: string | null, since?: string) =>
  !!date && (!since || Date.parse(date) >= Date.parse(since));
const safeId = (fileId: string, excluded?: string) => fileId !== sheetId && fileId !== excluded;
const driveUrl = (fileId: string) => 'https://drive.google.com/open?id=' + fileId;
const googleMime = 'application/vnd.google-apps.';
const plainFiles = ['text/plain', 'text/markdown', 'text/csv'];
const googleText = [googleMime + 'document', googleMime + 'presentation'];
const base = (fileId: string, title: string, date: string, body = '') => ({
  key: 'drive:' + fileId,
  service: 'Google Drive',
  title,
  text: body,
  date,
  url: driveUrl(fileId),
});

function mailRecords(m: z.infer<typeof mail>, since?: string) {
  if (
    !newer(m.receivedAt, since) ||
    m.labelIds?.some((x) => ['DRAFT', 'SPAM', 'TRASH'].includes(x))
  )
    return [];
  const msgId = m.rfcMessageId?.trim();
  return evidence(
    {
      key: 'gmail:' + (msgId ? sha(msgId) : m.messageId),
      service: 'Gmail',
      title: m.subject || '(제목 없는 메일)',
      text: m.body.plainText || m.body.previewText || m.snippet,
      date: m.receivedAt!,
      url: 'https://mail.google.com/mail/u/0/#all/' + m.threadId,
      actor: m.from[0]?.displayName || undefined,
      actorPrincipal: m.labelIds?.includes('SENT') ? 'self' : undefined,
    },
    m.receivedAt!,
  );
}

function activityRecords(
  item: z.infer<typeof activity>,
  fileId: string,
  since: string | undefined,
  identity?: Identity,
) {
  if (!newer(item.at, since) || !['create', 'edit', 'comment'].includes(item.action)) return [];
  const actors = item.actors.filter((a) => a.kind === 'user');
  const author = item.actors.length === 1 ? actors[0] : undefined;
  const people = actors
    .map((a) => a.personName || '')
    .sort()
    .join(',');
  const date = item.at!;
  const action = { create: '작성', edit: '수정', comment: '댓글' }[item.action];
  return item.targets
    .filter((t) => t.fileId === fileId && t.title)
    .flatMap((t) =>
      evidence(
        {
          ...base(fileId, t.title!, date, `Drive 활동 · ${action}`),
          key: 'drive:' + fileId + ':activity:' + sha(JSON.stringify([date, item.action, people])),
          actorPrincipal:
            author?.isCurrentUser === true ||
            (identity?.sub && author?.personName === 'people/' + identity.sub)
              ? 'self'
              : undefined,
        },
        date,
      ),
    );
}

function chatRecords(m: z.infer<typeof chat>, space: string, identity?: Identity) {
  const resource = /^spaces\/([\w-]+)\/messages\/([\w-][\w.-]*)$/.exec(m.name);
  const date = m.updateTime || m.createTime;
  if (
    !resource ||
    resource[0] !== m.name ||
    space !== m.spaceName ||
    space !== 'spaces/' + resource[1] ||
    !date ||
    !m.text.trim() ||
    m.deleteTime ||
    m.deletionState === 'deleted'
  )
    return [];
  const [thread, message = thread] = resource[2].split('.');
  return evidence(
    {
      key: 'chat:' + m.name,
      service: 'Google Chat',
      title: m.text.split('\n')[0].slice(0, 180),
      date,
      text: m.text,
      actor: m.sender.displayName || undefined,
      actorPrincipal:
        m.sender.isSelf === true ||
        (identity?.sub && m.sender.resourceName === 'users/' + identity.sub)
          ? 'self'
          : undefined,
      url: 'https://chat.google.com/room/' + resource[1] + '/' + thread + '/' + message,
    },
    date,
  );
}

function column(index: number) {
  let result = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}

const sheetState = {
  pin: z.object({
    fileId: id,
    driveVersionAfter: text,
    stable: z.boolean(),
    trashed: z.union([z.boolean(), z.literal('unknown')]),
  }),
  completeness: z.object({ state: z.enum(['complete', 'partial', 'unsupported']) }),
};
const dimension = z.number().int().nonnegative();
const sheetInfo = z.object({
  ...sheetState,
  sheets: z.array(
    z.object({
      sheetId: dimension,
      title: z.string(),
      kind: z.string(),
      hidden: z.boolean(),
      rowCount: dimension,
      columnCount: dimension,
      dataExtent: z.union([
        z.object({ endRow: dimension, endColumn: dimension }),
        z.literal('not-requested'),
        z.null(),
      ]),
    }),
  ),
});
const cell = z.object({
  d: text,
  v: z.discriminatedUnion('k', [
    z.object({ k: z.literal('text'), s: z.string() }),
    z.object({ k: z.literal('number'), n: z.number() }),
    z.object({ k: z.literal('bool'), b: z.boolean() }),
    z.object({ k: z.literal('empty') }),
    z.object({ k: z.literal('error') }),
  ]),
});
const rangeInfo = z.object({
  ...sheetState,
  matchesExpected: z.boolean().nullable().optional(),
  sheet: z.object({ sheetId: dimension, hidden: z.boolean() }),
  columns: z.array(z.object({ hiddenByUser: z.boolean() })),
  rows: z.array(
    z.object({
      row: dimension,
      hiddenByUser: z.boolean(),
      hiddenByFilter: z.boolean(),
      cells: z.array(cell),
    }),
  ),
});
function cellText(c: z.infer<typeof cell>) {
  if (c.d) return c.d;
  switch (c.v.k) {
    case 'text':
      return c.v.s;
    case 'number':
      return String(c.v.n);
    case 'bool':
      return String(c.v.b);
    default:
      return '';
  }
}

async function sheetRecords(
  task: Extract<Task, { kind: 'tabs' | 'rows' }>,
  value: <T>(op: string, input: Record<string, unknown>, schema: z.ZodType<T>) => Promise<T>,
) {
  const result = { records: [] as Evidence[], tasks: [] as Task[], partial: false };
  const validate = (data: Pick<z.infer<typeof sheetInfo>, 'pin' | 'completeness'>) => {
    if (data.pin.fileId !== task.file) throw new GwsError('INVALID_RESPONSE');
    if (!data.pin.stable || data.completeness.state !== 'complete') result.partial = true;
    return (
      data.pin.stable && data.pin.trashed !== true && data.completeness.state !== 'unsupported'
    );
  };
  if (task.kind === 'tabs') {
    const data = await value(
      'sheets.spreadsheets.describe',
      { spreadsheetId: task.file, withDataExtent: true },
      sheetInfo,
    );
    if (!validate(data)) return result;
    for (const tab of data.sheets) {
      if (tab.hidden || tab.kind !== 'grid' || tab.dataExtent === null) continue;
      const [safe] = evidence(base(task.file, tab.title, task.date), task.date);
      if (!safe) continue;
      const end = tab.dataExtent === 'not-requested' ? tab.rowCount : tab.dataExtent.endRow;
      const right = tab.dataExtent === 'not-requested' ? tab.columnCount : tab.dataExtent.endColumn;
      if (end && right)
        result.tasks.push({
          ...task,
          kind: 'rows',
          tab: tab.sheetId,
          label: safe.title,
          first: 0,
          end,
          left: 0,
          right,
        });
    }
    return result;
  }
  const last = Math.min(task.first + 32, task.end),
    right = Math.min(task.left + 26, task.right);
  const range = async (startRow: number, endRow: number, expected?: string | null) => {
    const parsed = await value(
      'sheets.ranges.read',
      {
        spreadsheetId: task.file,
        range: { sheetId: task.tab, startRow, endRow, startColumn: task.left, endColumn: right },
        include: { formatted: true },
        ...(expected ? { expectVersion: expected } : {}),
      },
      rangeInfo,
    );
    if (parsed.sheet.sheetId !== task.tab) throw new GwsError('INVALID_RESPONSE');
    if (expected && parsed.matchesExpected !== true) {
      result.partial = true;
      return undefined;
    }
    return validate(parsed) && !parsed.sheet.hidden ? parsed : undefined;
  };
  const body = await range(task.first, last);
  if (!body) return result;
  const headings = task.first === 0 ? body : await range(0, 1, body.pin.driveVersionAfter);
  if (!headings) return result;
  if (last < task.end) result.tasks.push({ ...task, first: last });
  if (right < task.right) result.tasks.push({ ...task, end: last, left: right });
  const headers = headings.rows[0]?.cells.map(cellText) ?? [];
  if (
    headings.completeness.state !== 'complete' ||
    headings.rows[0]?.row !== 0 ||
    headers.length !== right - task.left ||
    body.columns.length !== right - task.left
  ) {
    result.partial = true;
    return result;
  }
  const blocked = headers.map(
    (h, i) =>
      body.columns[i]?.hiddenByUser ||
      (h && !evidence(base(task.file, h, task.date), task.date).length),
  );
  const visible = (line: string[]) =>
    line.map((s, i) => (blocked[i] || body.columns[i]?.hiddenByUser ? '' : s)).join(' | ');
  for (let i = 0; i < body.rows.length; i += 8) {
    const rows = body.rows.slice(i, i + 8);
    const lines = rows
      .filter((r) => !r.hiddenByUser && !r.hiddenByFilter)
      .map((r) => visible(r.cells.map(cellText)));
    if (!lines.some((s) => s.replace(/[|\s]/g, ''))) continue;
    const start = column(task.left) + (rows[0].row + 1);
    result.records.push(
      ...evidence(
        {
          ...base(
            task.file,
            task.title + ' · ' + task.label,
            task.date,
            [
              headings.rows[0].hiddenByUser || headings.rows[0].hiddenByFilter
                ? ''
                : visible(headers),
              ...lines,
            ].join('\n'),
          ),
          key: 'drive:' + task.file + ':tab:' + task.tab + ':' + start,
          url:
            'https://docs.google.com/spreadsheets/d/' +
            task.file +
            '/edit#gid=' +
            task.tab +
            '&range=' +
            start,
        },
        'sheet rows',
      ),
    );
  }
  return result;
}

/** A single replayable worker page. Only provider cursors, identifiers and screened titles enter the job cursor. */
export async function collectGwsSourcePage(
  access: string,
  cursor: string | null,
  since?: string | null,
  excludedSheetId?: string,
  knownCollections?: ReadonlySet<string>,
  identity?: Identity,
  allowedSpaces?: ReadonlySet<string>,
): Promise<Awaited<ReturnType<typeof collectSourcePage>>> {
  const state: Cursor = cursor
    ? cursorSchema.parse(JSON.parse(cursor))
    : {
        version: 'gws-work/1',
        tasks: [{ kind: 'drive' }, { kind: 'gmail' }, { kind: 'spaces' }],
        since: since ? new Date(Date.parse(since) - 60_000).toISOString() : undefined,
      };
  // Comments need not update a file's modifiedTime. Read activity itself after a checkpoint.
  if (!cursor && state.since)
    state.tasks.push({ kind: 'folderActivity', folder: 'root' }, { kind: 'drives' });
  state.tasks = state.tasks.filter((t) => {
    if (t.kind === 'spaces') return !!allowedSpaces?.size;
    if (t.kind === 'messages') return t.spaceType === 'SPACE' && allowedSpaces?.has(t.space);
    return true;
  });
  const task = state.tasks.shift();
  if (!task) return { records: [], next: null };
  const token = 'token' in task ? task.token : undefined;
  const records: Evidence[] = [],
    collections: string[] = [],
    warnings = new Set<string>();
  let pageBinding: z.infer<typeof metaSchema>['binding'] | undefined;
  const warn = (op: string) => warnings.add('GWS ' + op + ' 일부 자료를 확인하지 못했습니다.');
  const checkMeta = (meta: z.infer<typeof metaSchema>, op: string) => {
    if (
      (identity?.sub && meta.binding.googleSubject !== identity.sub) ||
      (identity?.connectionId !== undefined &&
        meta.binding.connectionId !== identity.connectionId) ||
      (identity?.epoch !== undefined && meta.binding.epoch !== identity.epoch)
    )
      throw new GwsError('ACCOUNT_CHANGED');
    if (
      pageBinding &&
      (pageBinding.googleSubject !== meta.binding.googleSubject ||
        pageBinding.epoch !== meta.binding.epoch ||
        pageBinding.connectionId !== meta.binding.connectionId)
    )
      throw new GwsError('ACCOUNT_CHANGED');
    pageBinding = meta.binding;
    if (meta.state !== 'fresh' || meta.issues.length) warn(op);
  };
  async function read(op: string, input: Record<string, unknown>) {
    const reply = await callGwsTool(access, 'artiws_gws_read', { operation: op, input });
    return z.object({ ok: z.literal(true), data: z.unknown() }).parse(reply).data;
  }
  async function list<T>(op: string, input: Record<string, unknown>, schema: z.ZodType<T>) {
    const result = z
      .object({
        items: z.array(schema),
        nextCursor: z.string().min(1).nullable(),
        coverage: z.object({ state: z.enum(['page', 'partial', 'completeForQuery']) }),
        meta: metaSchema,
      })
      .parse(await read(op, { ...input, ...(token ? { cursor: token } : {}) }));
    checkMeta(result.meta, op);
    if (result.coverage.state === 'partial') warn(op);
    if (result.nextCursor === token) throw new GwsError('CURSOR_STALLED');
    return result;
  }
  async function value<T>(op: string, input: Record<string, unknown>, schema: z.ZodType<T>) {
    const result = z.object({ value: z.unknown(), meta: metaSchema }).parse(await read(op, input));
    checkMeta(result.meta, op);
    return schema.parse(result.value);
  }
  const more = (next: string | null) => {
    if (next) state.tasks.unshift({ ...task, token: next } as Task);
  };
  try {
    if ('file' in task && !safeId(task.file, excludedSheetId)) {
      // The configured destination may have changed since this page was queued.
    } else if (task.kind === 'drive') {
      const page = await list(
        'drive.files.list',
        { entry: 'recent', orderBy: 'modifiedTime desc', limit: 8 },
        file,
      );
      if (!page.items.some((f) => f.modifiedAt && !newer(f.modifiedAt, state.since)))
        more(page.nextCursor);
      const children: Task[] = [];
      for (const f of page.items) {
        if (
          !safeId(f.fileId, excludedSheetId) ||
          f.trashed === true ||
          !newer(f.modifiedAt, state.since) ||
          [googleMime + 'folder', googleMime + 'shortcut'].includes(f.mimeType)
        )
          continue;
        const [record] = evidence(
          base(f.fileId, f.name, f.modifiedAt!, f.description || ''),
          f.modifiedAt!,
        );
        if (!record) continue;
        records.push(record);
        const ref = { file: f.fileId, title: record.title, date: record.date };
        children.push({ kind: 'activity', file: f.fileId });
        if (f.capabilities.canDownload === false) continue;
        if (f.mimeType === googleMime + 'spreadsheet') children.push({ kind: 'tabs', ...ref });
        if (plainFiles.includes(f.mimeType) || googleText.includes(f.mimeType))
          children.push({ kind: 'fileText', ...ref, mime: f.mimeType });
      }
      state.tasks.unshift(...children);
    } else if (task.kind === 'fileText') {
      const exportFile = googleText.includes(task.mime);
      const handle = await value(
        exportFile ? 'drive.files.export' : 'drive.files.content',
        exportFile ? { fileId: task.file, mimeType: 'text/plain' } : { fileId: task.file },
        z.object({ handleId: z.string().min(1) }).nullable(),
      );
      if (!handle) warn('drive.files.content');
      else {
        const chunk = await value(
          'content.read',
          { handleId: handle.handleId, length: 65536 },
          z.object({ dataBase64: z.string(), offset: z.literal(0) }),
        );
        const body = Buffer.from(chunk.dataBase64, 'base64').toString('utf8');
        if (body.trim())
          records.push(
            ...evidence(
              {
                ...base(task.file, task.title, task.date, body),
                key: 'drive:' + task.file + ':text',
              },
              task.date,
            ),
          );
      }
    } else if (task.kind === 'drives') {
      const page = await list('drive.drives.list', { limit: 25 }, z.object({ driveId: id }));
      more(page.nextCursor);
      state.tasks.unshift(
        ...page.items.map((d) => ({ kind: 'folderActivity' as const, folder: d.driveId })),
      );
    } else if (task.kind === 'activity' || task.kind === 'folderActivity') {
      const target = task.kind === 'activity' ? { fileId: task.file } : { folderId: task.folder };
      const page = await list('drive.activity.query', { ...target, limit: 30 }, activity);
      if (!page.items.some((a) => a.at && !newer(a.at, state.since))) more(page.nextCursor);
      for (const a of page.items) {
        const files =
          task.kind === 'activity'
            ? [task.file]
            : new Set(
                a.targets.flatMap((t) =>
                  t.fileId &&
                  id.safeParse(t.fileId).success &&
                  safeId(t.fileId, excludedSheetId) &&
                  ![googleMime + 'folder', googleMime + 'shortcut'].includes(t.mimeType || '')
                    ? [t.fileId]
                    : [],
                ),
              );
        for (const f of files) records.push(...activityRecords(a, f, state.since, identity));
      }
    } else if (task.kind === 'gmail') {
      const mailbox = state.since
        ? {
            kind: 'search',
            query: 'after:' + Math.floor(Date.parse(state.since) / 1000),
            includeSpamTrash: false,
          }
        : { kind: 'all' };
      const page = await list(
        'gmail.threads.list',
        { mailbox, limit: 8 },
        z.object({ threadId: id }),
      );
      more(page.nextCursor);
      state.tasks.unshift(
        ...page.items.map((t) => ({ kind: 'thread' as const, thread: t.threadId })),
      );
    } else if (task.kind === 'thread') {
      const thread = await value(
        'gmail.threads.get',
        { threadId: task.thread },
        z.object({
          threadId: id,
          messagesLoaded: z.boolean(),
          messages: z.array(mail),
          messageCount: z.number().nullable(),
        }),
      );
      if (
        thread.threadId !== task.thread ||
        thread.messages.some((m) => m.threadId !== task.thread)
      )
        throw new GwsError('INVALID_RESPONSE');
      if (
        !thread.messagesLoaded ||
        (thread.messageCount !== null && thread.messageCount > thread.messages.length)
      )
        warn('gmail.threads.get');
      for (const m of thread.messages) records.push(...mailRecords(m, state.since));
    } else if (task.kind === 'spaces') {
      const page = await list(
        'chat.spaces.list',
        { limit: 8, includeReadState: false },
        z.object({ name: spaceName, spaceType: z.string() }),
      );
      more(page.nextCursor);
      for (const s of page.items) {
        if (s.spaceType !== 'SPACE' || !allowedSpaces?.has(s.name)) continue;
        const key = 'chat:space:' + s.name.slice(7);
        collections.push(key);
        state.tasks.unshift({
          kind: 'messages',
          space: s.name,
          spaceType: s.spaceType,
          since: knownCollections?.has(key) ? state.since : undefined,
        });
      }
    } else if (task.kind === 'messages') {
      // GWS filters 'since' on creation time. Page the room to include edits to older messages.
      const page = await list('chat.messages.list', { spaceName: task.space, limit: 30 }, chat);
      more(page.nextCursor);
      for (const m of page.items)
        if (newer(m.updateTime || m.createTime, task.since))
          records.push(...chatRecords(m, task.space, identity));
    } else if (task.kind === 'tabs' || task.kind === 'rows') {
      const result = await sheetRecords(task, value);
      if (result.partial) warn('sheets');
      state.tasks.unshift(...result.tasks);
      records.push(...result.records);
    }
  } catch (err) {
    if (err instanceof GwsError && err.code === 'STALE_QUERY' && 'token' in task && task.token)
      state.tasks.unshift({ ...task, token: undefined });
    else if (
      err instanceof GwsError &&
      ([
        'SCOPE_REQUIRED',
        'POLICY_DENIED',
        'NOT_IMPLEMENTED',
        'PERMISSION_DENIED',
        'HTTP_403',
      ].includes(err.code) ||
        ('file' in task &&
          [
            'INVALID_INPUT',
            'FAILED_PRECONDITION',
            'UNSUPPORTED_MIME',
            'TOO_LARGE',
            'DOWNLOAD_BLOCKED',
            'UPSTREAM_UNAVAILABLE',
          ].includes(err.code)))
    )
      warn(task.kind);
    else if (
      !(
        err instanceof GwsError &&
        err.code === 'NOT_FOUND' &&
        ('file' in task ||
          task.kind === 'folderActivity' ||
          task.kind === 'thread' ||
          task.kind === 'messages')
      )
    )
      throw err;
  }
  // Give each service a turn during large Drive or mailbox backfills.
  for (const delta of [1, 2]) {
    const next = state.tasks.findIndex((t) => family(t) === (family(task) + delta) % 3);
    if (next >= 0) {
      state.tasks.unshift(...state.tasks.splice(next, 1));
      break;
    }
  }
  return {
    records,
    next: state.tasks.length ? JSON.stringify(state) : null,
    ...(collections.length ? { collections } : {}),
    ...(warnings.size ? { warnings: [...warnings] } : {}),
  };
}
