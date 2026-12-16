#!/usr/bin/env node
// Reads the user's own AI chat sessions on this PC and writes one item per session and
// Korean (Asia/Seoul) day. Only typed requests, the last assistant summary of the day,
// edited file paths and the work folder remain. Secret-like values are masked here,
// before the file leaves the PC. No network access.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const LIMITS = { request: 300, requests: 8, outcome: 600, title: 120, files: 20, item: 3000 };
const TOOLS = ['claude_code', 'codex', 'claude_ai', 'chatgpt'];

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export const seoulDay = (iso) => dayFormat.format(new Date(iso));

function iso(value) {
  if (value == null || value === '') return null;
  const date = new Date(typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

// Trim by UTF-16 length (what the server validates) without splitting a code point.
export function clip(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (value.length <= max) return value;
  let out = '';
  for (const ch of value) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return out + '…';
}

const masked = '[비공개]';
const tokenLike = (s) =>
  /\d/.test(s) && /[a-z]/i.test(s) && (/^[0-9a-f]+$/i.test(s) || (/[a-z]/.test(s) && /[A-Z]/.test(s)));
export function redact(text) {
  return String(text ?? '')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, masked)
    .replace(/\bsk-[\w-]{16,}/g, masked)
    .replace(/\b(?:gh[pousr]_\w{16,}|github_pat_\w{16,})/g, masked)
    .replace(/\bAIza[\w-]{20,}/g, masked)
    .replace(/\bxox[abposr]-[\w-]{8,}/g, masked)
    .replace(/\bBearer\s+[\w.~+/-]+=*/gi, 'Bearer ' + masked)
    .replace(
      /\b((?:access|refresh|id)_token|api[_-]?key|client[_-]?secret|secret|password|passwd|SMTP_PASSWORD|KEY_JSON|token)(["']?\s*[:=]\s*["']?)[^\s"',;]{6,}/gi,
      (_, name, sep) => name + sep + masked,
    )
    .replace(/[A-Za-z0-9+/_=-]{32,}/g, (run) => (tokenLike(run.replace(/[-_+/=]/g, '')) ? masked : run))
    .replace(/[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g, (_, domain) => '***@' + domain);
}

// Machine-inserted blocks: reminders, command wrappers, environment context, notifications.
function typedText(raw) {
  let text = String(raw ?? '')
    .replace(/<(system-reminder|ide_[\w-]+|local-command-[\w-]+|command-[\w-]+|image)\b[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/<image\b[^>]*\/?>/g, '')
    .trim();
  if (!text || /^<\/?[\w-]+(\s[^>]*)?>/.test(text) || /^# AGENTS\.md instructions/.test(text))
    return '';
  return text;
}

const workDir = (cwd) => (cwd ? (/^[A-Za-z]:[\\/]|^\\\\/.test(cwd) ? path.win32 : path.posix).basename(cwd) : '');
function relative(cwd, file) {
  const api = /^[A-Za-z]:[\\/]|^\\\\/.test(cwd || file) ? path.win32 : path.posix;
  const out = cwd ? api.relative(cwd, api.resolve(cwd, file)) : api.basename(file);
  // A file outside the work folder keeps only its name: the path can carry the local user name.
  if (out.startsWith('..') || api.isAbsolute(out)) return api.basename(file);
  return out.split('\\').join('/');
}
const isTemp = (cwd) => /[\\/](?:Temp|tmp)(?:[\\/]|$)/i.test(cwd || '') || /AppData-Local-Temp/i.test(cwd || '');

// A session = {tool, id, cwd, branch, title?, events:[{at, kind:'user'|'assistant'|'edit', text}]}
function toItems(session, since) {
  const byDay = new Map();
  for (const e of session.events) {
    if (!e.at) continue;
    const day = seoulDay(e.at);
    if (since && day < since) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(e);
  }
  const items = [];
  for (const [day, events] of [...byDay].sort(([a], [b]) => a.localeCompare(b))) {
    events.sort((a, b) => a.at.localeCompare(b.at));
    const requests = events
      .filter((e) => e.kind === 'user')
      .map((e) => clip(redact(e.text), LIMITS.request))
      .filter(Boolean);
    const said = events.filter((e) => e.kind === 'assistant');
    if (!requests.length && !said.length) continue;
    const files = [...new Set(events.filter((e) => e.kind === 'edit').map((e) => relative(session.cwd, e.text)))]
      .slice(0, LIMITS.files);
    const key = 'ai:' + session.tool + ':' + session.id + ':' + day;
    // The server accepts only well-formed keys. One bad item would reject the whole upload.
    if (!/^ai:[a-z_]+:[^\s:]{1,200}:\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    const item = {
      key,
      tool: session.tool,
      title: clip(redact(session.title || requests[0] || ''), LIMITS.title),
      date: events.at(-1).at,
      startedAt: events[0].at,
      workspace: clip(workDir(session.cwd), 200),
      ...(session.branch ? { branch: clip(session.branch, 200) } : {}),
      filesEdited: files.map((f) => clip(f, 300)),
      requests: requests.slice(0, LIMITS.requests),
      outcome: said.length ? clip(redact(said.at(-1).text), LIMITS.outcome) : '',
    };
    items.push(capItem(item));
  }
  return items;
}

const itemSize = (i) =>
  i.title.length + i.outcome.length + i.requests.join('').length + i.filesEdited.join('').length;
export function capItem(item) {
  while (itemSize(item) > LIMITS.item && item.requests.length > 1) item.requests.pop();
  while (itemSize(item) > LIMITS.item && item.filesEdited.length) item.filesEdited.pop();
  const over = itemSize(item) - LIMITS.item;
  if (over > 0) item.outcome = clip(item.outcome, Math.max(0, item.outcome.length - over));
  return item;
}

function readLines(file) {
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row === 'object') rows.push(row);
    } catch {
      /* partial line */
    }
  }
  return rows;
}

export function parseClaudeCode(file) {
  const session = { tool: 'claude_code', id: path.basename(file, '.jsonl'), cwd: '', branch: '', title: '', events: [] };
  for (const r of readLines(file)) {
    if (r.isSidechain || r.isMeta || r.isCompactSummary || r.isVisibleInTranscriptOnly) continue;
    if (typeof r.sessionId === 'string' && r.sessionId) session.id = r.sessionId;
    if (typeof r.cwd === 'string' && r.cwd) session.cwd = r.cwd;
    if (typeof r.gitBranch === 'string' && r.gitBranch && r.gitBranch !== 'HEAD') session.branch = r.gitBranch;
    if (r.type === 'summary' && typeof r.summary === 'string') session.title = r.summary;
    const at = iso(r.timestamp);
    if (r.type !== 'user' && r.type !== 'assistant') continue;
    if (r.type === 'user' && r.toolUseResult) continue;
    const content = r.message?.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    if (r.type === 'user' && blocks.some((b) => b?.type === 'tool_result')) continue;
    const text = blocks
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => (r.type === 'user' ? typedText(b.text) : b.text.trim()))
      .filter(Boolean)
      .join('\n');
    if (text) session.events.push({ at, kind: r.type, text });
    if (r.type === 'assistant')
      for (const b of blocks) {
        const target = b?.input?.file_path || b?.input?.notebook_path;
        if (b?.type === 'tool_use' && ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(b.name) && typeof target === 'string')
          session.events.push({ at, kind: 'edit', text: target });
      }
  }
  return session;
}

export function parseCodex(file) {
  const session = { tool: 'codex', id: path.basename(file, '.jsonl'), cwd: '', branch: '', events: [], sub: false };
  const eventUsers = [];
  const eventAgents = [];
  for (const r of readLines(file)) {
    const p = r.payload || {};
    const at = iso(r.timestamp);
    if (r.type === 'session_meta') {
      if (typeof p.id === 'string' && p.id) session.id = p.id;
      if (typeof p.cwd === 'string' && p.cwd) session.cwd = p.cwd;
      if (typeof p.git?.branch === 'string') session.branch = p.git.branch;
      // Subagent and review threads are not the user's own conversation.
      if ((p.source && typeof p.source === 'object') || ['subagent', 'guardian_review'].includes(p.thread_source))
        session.sub = true;
    } else if (r.type === 'turn_context' && !session.cwd && typeof p.cwd === 'string') session.cwd = p.cwd;
    if (r.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string') {
      const text = typedText(p.message);
      if (text) eventUsers.push({ at, kind: 'user', text });
    }
    if (r.type === 'event_msg' && p.type === 'agent_message' && typeof p.message === 'string')
      eventAgents.push({ at, kind: 'assistant', text: p.message.trim() });
    if (r.type === 'response_item' && p.type === 'message' && ['user', 'assistant'].includes(p.role)) {
      const text = (Array.isArray(p.content) ? p.content : [])
        .filter((c) => ['input_text', 'output_text', 'text'].includes(c?.type) && typeof c.text === 'string')
        .map((c) => (p.role === 'user' ? typedText(c.text) : c.text.trim()))
        .filter(Boolean)
        .join('\n');
      if (text) session.events.push({ at, kind: p.role, text, response: true });
    }
    if (['function_call', 'custom_tool_call'].includes(p.type) && /(^|\.)apply_patch$/.test(p.name || '')) {
      let input = p.input ?? p.arguments;
      if (typeof input === 'string' && input.trimStart().startsWith('{'))
        try {
          input = JSON.parse(input);
        } catch {
          /* raw patch */
        }
      const patch = typeof input === 'string' ? input : input?.patch || input?.input;
      if (typeof patch === 'string')
        for (const m of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): ([^\r\n]+)\r?$/gm))
          session.events.push({ at, kind: 'edit', text: m[1].trim() });
    }
  }
  // Older logs carry user/agent text both as event messages and response items.
  const users = session.events.filter((e) => e.kind === 'user');
  const agents = session.events.filter((e) => e.kind === 'assistant');
  session.events = [
    ...session.events.filter((e) => e.kind === 'edit'),
    ...(eventUsers.length ? eventUsers : users),
    ...(eventAgents.length && !agents.length ? eventAgents : agents),
  ];
  return session;
}

function exportText(message) {
  if (typeof message.text === 'string' && message.text) return message.text;
  const parts = Array.isArray(message.content)
    ? message.content.filter((c) => c?.type === 'text').map((c) => c.text)
    : Array.isArray(message.content?.parts)
      ? message.content.parts.filter((p) => typeof p === 'string')
      : [];
  return parts.join('\n');
}

export function parseClaudeExport(rows) {
  return rows
    .filter((r) => r && typeof r.uuid === 'string')
    .map((r) => ({
      tool: 'claude_ai',
      id: r.uuid,
      cwd: '',
      title: typeof r.name === 'string' ? r.name : '',
      events: (Array.isArray(r.chat_messages) ? r.chat_messages : [])
        .filter((m) => m && ['human', 'assistant'].includes(m.sender))
        .map((m) => ({
          at: iso(m.created_at),
          kind: m.sender === 'human' ? 'user' : 'assistant',
          text: m.sender === 'human' ? typedText(exportText(m)) : exportText(m).trim(),
        }))
        .filter((e) => e.text),
    }));
}

export function parseChatgptExport(rows) {
  return rows
    .filter((r) => r && typeof (r.id || r.conversation_id) === 'string')
    .map((r) => ({
      tool: 'chatgpt',
      id: r.id || r.conversation_id,
      cwd: '',
      title: typeof r.title === 'string' ? r.title : '',
      events: Object.values(r.mapping || {})
        .map((node) => node?.message)
        .filter(
          (m) =>
            m &&
            ['user', 'assistant'].includes(m.author?.role) &&
            !m.metadata?.is_visually_hidden_from_conversation &&
            (!m.content?.content_type || m.content.content_type === 'text'),
        )
        .map((m) => ({
          at: iso(m.create_time),
          kind: m.author.role,
          text: m.author.role === 'user' ? typedText(exportText(m)) : exportText(m).trim(),
        }))
        .filter((e) => e.text),
    }));
}

function jsonlFiles(dir, recursive, since) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const floor = since ? Date.parse(since + 'T00:00:00+09:00') : 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && recursive) out.push(...jsonlFiles(full, true, since));
    else if (entry.isFile() && entry.name.endsWith('.jsonl') && fs.statSync(full).mtimeMs >= floor) out.push(full);
  }
  return out;
}

export function collect(options = {}) {
  const since = options.since || '';
  if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error('invalid_since');
  const filters = String(options.projectFilter || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const wanted = (cwd) => !isTemp(cwd) && (!filters.length || filters.some((f) => cwd.includes(f)));
  const sessions = [];
  const claudeDir = options.claudeCodeDir;
  if (claudeDir && fs.existsSync(claudeDir))
    for (const folder of fs.readdirSync(claudeDir, { withFileTypes: true })) {
      if (!folder.isDirectory() || /AppData-Local-Temp/i.test(folder.name)) continue;
      // Top-level files only: subagent transcripts live in nested folders.
      for (const file of jsonlFiles(path.join(claudeDir, folder.name), false, since)) {
        const s = parseClaudeCode(file);
        if (wanted(s.cwd || folder.name)) sessions.push(s);
      }
    }
  for (const file of jsonlFiles(options.codexDir, true, since)) {
    const s = parseCodex(file);
    if (!s.sub && wanted(s.cwd)) sessions.push(s);
  }
  const readExport = (file) => {
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(rows)) throw new Error('invalid_export');
    return rows;
  };
  if (options.claudeExport) sessions.push(...parseClaudeExport(readExport(options.claudeExport)));
  if (options.chatgptExport) sessions.push(...parseChatgptExport(readExport(options.chatgptExport)));
  const items = sessions.flatMap((s) => toItems(s, since));
  items.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  return { version: 1, items };
}

export function summarize(result) {
  const days = new Set(result.items.map((i) => i.key.slice(i.key.lastIndexOf(':') + 1)));
  const tools = Object.fromEntries(TOOLS.map((t) => [t, result.items.filter((i) => i.tool === t).length]));
  return { items: result.items.length, days: days.size, tools };
}

const flags = {
  '--since': 'since',
  '--out': 'out',
  '--claude-code-dir': 'claudeCodeDir',
  '--codex-dir': 'codexDir',
  '--claude-export': 'claudeExport',
  '--chatgpt-export': 'chatgptExport',
  '--project-filter': 'projectFilter',
};
export function parseArgs(argv) {
  const options = {
    claudeCodeDir: path.join(os.homedir(), '.claude', 'projects'),
    codexDir: path.join(os.homedir(), '.codex', 'sessions'),
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--summary') options.summary = true;
    else if (flags[argv[i]] && argv[i + 1] !== undefined) options[flags[argv[i]]] = argv[++i];
    else throw new Error('usage');
  }
  return options;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch {
    console.error(
      'node ax-manager-ai-chats.mjs [--since YYYY-MM-DD] [--out 파일] [--claude-code-dir 경로] [--codex-dir 경로] [--claude-export conversations.json] [--chatgpt-export conversations.json] [--project-filter 이름,이름] [--summary]',
    );
    process.exitCode = 2;
    return;
  }
  const result = collect(options);
  if (options.summary) console.log(JSON.stringify(summarize(result)));
  if (options.out) fs.writeFileSync(options.out, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  else if (!options.summary) process.stdout.write(JSON.stringify(result) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error('collector_failed', error instanceof Error ? error.message : '');
    process.exitCode = 1;
  }
}
