import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  chatDayRecords,
  collectDailyPages,
  dayStart,
  type ChatLine,
  evidence,
  kstDay,
  mailDayRecords,
  type Evidence,
  type MailLine,
  type collectSourcePage,
} from './autoSources';
import { callGwsTool, GwsError } from './gwsTransport';
import { sheetId } from './sheetLocation';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const spaceName = z.string().regex(/^spaces\/[A-Za-z0-9_-]+$/);
const instant = z.string().datetime({ offset: true });
const text = z.string().nullish();
const paging = { token: z.string().min(1).max(2048).optional() };
// `drive` is the shared drive the file was found in; it becomes the record location.
const fileRef = { file: id, title: z.string().max(180), date: instant, drive: id.optional() };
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
  z.object({ kind: z.literal('activity'), file: id, drive: id.optional(), ...paging }),
  z.object({ kind: z.literal('drives'), ...paging }),
  z.object({ kind: z.literal('folderActivity'), folder: id, ...paging }),
  z.object({ kind: z.literal('fileText'), ...fileRef, mime: z.string() }),
  z.object({ kind: z.literal('tabs'), ...fileRef }),
  z.object({ kind: z.literal('rows'), ...grid }),
  z.object({ kind: z.literal('thread'), thread: id }),
  z.object({
    kind: z.literal('messages'),
    space: spaceName,
    dayPages: z.record(z.string(), z.array(z.string().nullable())).optional(),
    group: z.string().optional(),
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
const base = (fileId: string, title: string, date: string, body = '', drive?: string) => ({
  key: 'drive:' + fileId,
  service: 'Google Drive',
  title,
  text: body,
  date,
  url: driveUrl(fileId),
  ...(drive ? { location: 'drive:' + drive } : {}),
});

function mailLine(m: z.infer<typeof mail>, since?: string): MailLine[] {
  if (
    !newer(m.receivedAt, since) ||
    m.labelIds?.some((x) => ['DRAFT', 'SPAM', 'TRASH'].includes(x))
  )
    return [];
  const msgId = m.rfcMessageId?.trim();
  return [
    {
      id: msgId ? sha(msgId) : m.messageId,
      rfcDigest: msgId ? sha(msgId) : undefined,
      threadId: m.threadId,
      subject: m.subject || '(제목 없는 메일)',
      body: m.body.plainText || m.body.previewText || m.snippet,
      date: m.receivedAt!,
      from: m.from[0]?.displayName || undefined,
      sent: !!m.labelIds?.includes('SENT'),
    },
  ];
}

type DriveEvent = {
  file: string;
  title: string;
  date: string;
  action: 'create' | 'edit' | 'comment';
  actors: z.infer<typeof activity>['actors'];
  mimeType?: string | null;
};
const actionName = { create: '작성', edit: '수정', comment: '댓글' } as const;

function driveEvents(
  item: z.infer<typeof activity>,
  files: Iterable<string>,
  since: string | undefined,
): DriveEvent[] {
  const action = item.action;
  if (!newer(item.at, since) || !(action === 'create' || action === 'edit' || action === 'comment'))
    return [];
  return [...files].flatMap((file) => {
    const target = item.targets.find((t) => t.fileId === file && t.title);
    return target
      ? [{ file, title: target.title!, date: item.at!, action, actors: item.actors, mimeType: target.mimeType }]
      : [];
  });
}

/** One record per file and Korean day, listing that day's actions and people. */
function activityDayRecords(events: DriveEvent[], identity?: Identity, drive?: string) {
  const isSelf = (a: DriveEvent['actors'][number]) =>
    a.isCurrentUser === true || (!!identity?.sub && a.personName === 'people/' + identity.sub);
  const days = new Map<string, DriveEvent[]>();
  for (const e of [...events].sort((a, b) => Date.parse(a.date) - Date.parse(b.date))) {
    const key = 'drive:' + e.file + ':activity:' + kstDay(e.date);
    days.set(key, [...(days.get(key) ?? []), e]);
  }
  return [...days].flatMap(([key, day]) => {
    const last = day[day.length - 1];
    const counts = (['create', 'edit', 'comment'] as const)
      .map((k) => [k, day.filter((e) => e.action === k).length] as const)
      .filter(([, n]) => n)
      .map(([k, n]) => actionName[k] + ' ' + n + '회');
    const people = [
      ...new Set(
        day.flatMap((e) =>
          e.actors
            .filter((a) => a.kind === 'user')
            .map((a) => (isSelf(a) ? '나' : a.personName || '알 수 없음')),
        ),
      ),
    ];
    const created = day.find((e) => e.action === 'create');
    const maker = created?.actors.length === 1 ? created.actors[0] : undefined;
    const makerName = maker && (maker.personName || (isSelf(maker) ? '나' : undefined));
    return evidence(
      {
        ...base(
          last.file,
          last.title,
          last.date,
          ['Drive 활동 · ' + kstDay(last.date), counts.join(', '), people.length ? '참여: ' + people.join(', ') : '']
            .filter(Boolean)
            .join(' · '),
          drive,
        ),
        key,
        createdAt: created?.date,
        actorPrincipal: day.every(
          (e) => e.actors.length === 1 && e.actors[0].kind === 'user' && isSelf(e.actors[0]),
        )
          ? 'self'
          : undefined,
        ...(maker?.kind === 'user' && makerName
          ? {
              creator: {
                name: makerName,
                principal: maker.personName || undefined,
                self: isSelf(maker),
              },
            }
          : {}),
      },
      'drive day',
    );
  });
}

function chatLine(m: z.infer<typeof chat>, space: string, identity?: Identity) {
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
  const self =
    m.sender.isSelf === true ||
    (!!identity?.sub && m.sender.resourceName === 'users/' + identity.sub);
  return [
    {
      name: m.name,
      text: m.text,
      date,
      speaker: m.sender.displayName || undefined,
      principal: self ? 'self' : undefined,
      self,
    },
  ];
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
            task.drive,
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
        tasks: [{ kind: 'drives' }, { kind: 'gmail' }, { kind: 'spaces' }],
        since: since ? new Date(Date.parse(since) - 60_000).toISOString() : undefined,
      };
  // Shared drives only. Drive is read through each shared drive's activity, which also covers
  // comments that leave modifiedTime unchanged. Saved cursors may still hold the retired
  // recent-files listing (which included My Drive) or the My Drive root activity.
  state.tasks = state.tasks.flatMap((t): Task[] => {
    if (t.kind === 'drive') return state.tasks.some((x) => x.kind === 'drives') ? [] : [{ kind: 'drives' }];
    if (t.kind === 'folderActivity' && t.folder === 'root') return [];
    // File pages queued without a shared drive came from that listing and may be personal files.
    if ('file' in t && !t.drive) return [];
    if (t.kind === 'spaces') return allowedSpaces?.size ? [t] : [];
    if (t.kind === 'messages') return t.spaceType === 'SPACE' && allowedSpaces?.has(t.space) ? [t] : [];
    return [t];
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
  async function list<T>(op: string, input: Record<string, unknown>, schema: z.ZodType<T>, pageToken: string | null | undefined = token) {
    const result = z
      .object({
        items: z.array(schema),
        nextCursor: z.string().min(1).nullable(),
        coverage: z.object({ state: z.enum(['page', 'partial', 'completeForQuery']) }),
        meta: metaSchema,
      })
      .parse(await read(op, { ...input, ...(pageToken ? { cursor: pageToken } : {}) }));
    checkMeta(result.meta, op);
    if (result.coverage.state === 'partial') warn(op);
    if (result.nextCursor && result.nextCursor === pageToken) throw new GwsError('CURSOR_STALLED');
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
  async function stillInSharedDrive(file: string, drive?: string) {
    try {
      const current = await value('drive.files.get', { fileId: file }, z.object({
        fileId: id,
        driveId: id.nullish(),
        trashed: z.boolean().optional(),
      }));
      if (current.driveId === undefined || current.trashed === undefined || current.fileId !== file)
        warn('drive.files.get');
      return !!drive && current.fileId === file && current.driveId === drive && current.trashed === false;
    } catch (err) {
      if (err instanceof GwsError && err.code === 'NOT_FOUND') return false;
      if (err instanceof GwsError && ['PERMISSION_DENIED', 'HTTP_403'].includes(err.code)) {
        warn('drive.files.get');
        return false;
      }
      throw err;
    }
  }
  try {
    if ('file' in task && !safeId(task.file, excludedSheetId)) {
      // The configured destination may have changed since this page was queued.
    } else if ('file' in task && !(await stillInSharedDrive(task.file, task.drive))) {
      state.tasks = state.tasks.filter((queued) => !('file' in queued && queued.file === task.file));
    } else if (task.kind === 'folderActivity' && !(await stillInSharedDrive(task.folder, task.folder))) {
      // Only a currently verified shared-drive root can be queried for activity.
    } else if (task.kind === 'drive') {
      // Retired with the recent-files listing; the cursor filter above replaces it with 'drives'.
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
                ...base(task.file, task.title, task.date, body, task.drive),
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
      const drive = task.kind === 'activity' ? task.drive : task.folder;
      const candidates = page.items.flatMap((a) =>
        driveEvents(
          a,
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
              ),
          state.since,
        ),
      );
      let events = candidates;
      if (task.kind === 'folderActivity') {
        const verified = new Set<string>();
        for (const file of new Set(candidates.map((e) => e.file))) {
          if (await stillInSharedDrive(file, drive)) verified.add(file);
        }
        events = candidates.filter((e) => verified.has(e.file));
      }
      const day = activityDayRecords(events, identity, drive);
      records.push(...day);
      if (task.kind === 'folderActivity') {
        // Read the contents of shared-drive files created or edited in this window.
        const queued = new Set(state.tasks.flatMap((t) => ('file' in t ? [t.kind + ':' + t.file] : [])));
        for (const e of events.filter((x) => x.action !== 'comment').reverse()) {
          const record = day.find((r) => r.key.startsWith('drive:' + e.file + ':activity:'));
          const mime = e.mimeType ?? '';
          const kind =
            mime === googleMime + 'spreadsheet'
              ? ('tabs' as const)
              : plainFiles.includes(mime) || googleText.includes(mime)
                ? ('fileText' as const)
                : undefined;
          if (!record || !kind || queued.has(kind + ':' + e.file)) continue;
          queued.add(kind + ':' + e.file);
          const ref = { file: e.file, title: record.title, date: record.date, drive: task.folder };
          state.tasks.unshift(kind === 'tabs' ? { kind, ...ref } : { kind, ...ref, mime });
        }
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
      records.push(...mailDayRecords(thread.messages.flatMap((m) => mailLine(m))).filter((r) => newer(r.date, state.since)));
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
      records.push(...await collectDailyPages<ChatLine>(
        task,
        async (token) => {
          const page = await list('chat.messages.list', { spaceName: task.space, limit: 30 }, chat, token ?? null);
          const start = task.since && dayStart(task.since);
          const lines = page.items.filter((m) => newer(m.updateTime || m.createTime, start))
            .flatMap((m) => chatLine(m, task.space, identity));
          return { lines, next: page.nextCursor };
        },
        (page) => state.tasks.unshift({ ...task, ...page }),
        (line) => kstDay(line.date),
        (lines) => chatDayRecords(task.space, lines).filter((r) => newer(r.date, task.since)),
      ));
    } else if (task.kind === 'tabs' || task.kind === 'rows') {
      const result = await sheetRecords(task, value);
      if (result.partial) warn('sheets');
      state.tasks.unshift(...result.tasks);
      records.push(...result.records);
    }
  } catch (err) {
    if (err instanceof GwsError && err.code === 'STALE_QUERY' &&
        (('token' in task && task.token) || ('group' in task && task.group))) {
      if (task.kind === 'messages')
        state.tasks = state.tasks.filter((queued) => queued.kind !== 'messages' || queued.space !== task.space);
      state.tasks.unshift(task.kind === 'messages'
        ? { ...task, token: undefined, dayPages: undefined, group: undefined }
        : { ...task, token: undefined });
    } else if (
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
