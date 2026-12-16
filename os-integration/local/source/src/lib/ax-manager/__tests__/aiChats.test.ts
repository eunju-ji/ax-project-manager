import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The collector is a dependency-free Node ESM script without type declarations.
import * as collector from '../../../../scripts/ax-manager-ai-chats.mjs';
import {
  AI_CHAT_LIMITS,
  AiChatUploadError,
  aiChatEvidence,
  drainAiChatInbox,
  parseAiChatUpload,
  queueAiChats,
  redactSecrets,
  type AiChatItem,
} from '../aiChats';

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  execute: vi.fn(),
  workspace: vi.fn(),
  wake: vi.fn(),
  claim: vi.fn(),
  judge: vi.fn(),
}));
vi.mock('@/lib/auth/admin', () => ({ getServerUserContext: mocks.user }));
vi.mock('@/lib/db/withUserScope', () => ({
  withUserScope: (_user: string, work: (tx: unknown) => unknown) => work({ execute: mocks.execute }),
}));
vi.mock('../work', () => ({ workspaceData: mocks.workspace }));
vi.mock('@/lib/ax-manager/syncWake', () => ({ wakeManagerSync: mocks.wake }));
vi.mock('@/lib/db/client', () => ({ db: { execute: mocks.claim } }));
vi.mock('../judgeSourcePage', async (original) => ({ ...await original<object>(), judgeSourcePage: mocks.judge }));
vi.mock('@/lib/ax-manager/aiChats', async () => await import('../aiChats'));

const { collect, summarize, redact, parseArgs } = collector as {
  collect: (o: object) => { version: 1; items: AiChatItem[] };
  summarize: (r: object) => { items: number; days: number; tools: Record<string, number> };
  redact: (s: string) => string;
  parseArgs: (a: string[]) => Record<string, unknown>;
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-ai-chats-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const jsonl = (file: string, rows: object[]) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
};
const cwd = 'C:\\work\\ax-project-manager';
// 2026-12-08 23:30 KST and 2026-12-09 00:30 KST fall on different Korean days.
const claudeDir = path.join(root, 'claude');
jsonl(path.join(claudeDir, 'C--work-ax-project-manager', 's1.jsonl'), [
  { type: 'user', sessionId: 's1', cwd, gitBranch: 'feat/x', timestamp: '2026-12-08T14:00:00Z',
    message: { role: 'user', content: '<system-reminder>hidden</system-reminder>주간 보고 화면 설계 정리해줘' } },
  { type: 'user', isMeta: true, timestamp: '2026-12-08T14:01:00Z', message: { content: '메타 메시지' } },
  { type: 'user', timestamp: '2026-12-08T14:02:00Z', message: { content: '<command-name>/clear</command-name>' } },
  { type: 'assistant', timestamp: '2026-12-08T14:10:00Z', message: { content: [
    { type: 'tool_use', name: 'Edit', input: { file_path: cwd + '\\docs\\plan.md' } },
    { type: 'text', text: '설계를 정리했습니다. 키는 sk-abcdefghijklmnopqrstuv 입니다.' } ] } },
  { type: 'user', toolUseResult: {}, timestamp: '2026-12-08T14:11:00Z', message: { content: [{ type: 'tool_result', content: '도구 결과' }] } },
  { type: 'user', isSidechain: true, timestamp: '2026-12-08T14:12:00Z', message: { content: '사이드체인' } },
  { type: 'user', timestamp: '2026-12-08T15:30:00Z', message: { content: 'ejji@example.com 에게 보낼 내용 확인' } },
  { type: 'assistant', timestamp: '2026-12-08T15:40:00Z', message: { content: [{ type: 'text', text: '확인 완료' }] } },
]);
jsonl(path.join(claudeDir, 'C--Users-me-AppData-Local-Temp-x', 'tmp.jsonl'), [
  { type: 'user', timestamp: '2026-12-08T14:00:00Z', message: { content: '임시 폴더' } },
]);
const codexDir = path.join(root, 'codex');
jsonl(path.join(codexDir, '2026', '12', '10', 'rollout-a.jsonl'), [
  { timestamp: '2026-12-10T01:00:00Z', type: 'session_meta', payload: { id: 'cx1', cwd: '/home/me/ledger-app', source: 'vscode', git: { branch: 'main' } } },
  { timestamp: '2026-12-10T01:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] } },
  { timestamp: '2026-12-10T01:00:02Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '테스트 추가해줘 Bearer abc.def-123' }] } },
  { timestamp: '2026-12-10T01:05:00Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: /home/me/ledger-app/src/a.ts\n*** End Patch' } },
  { timestamp: '2026-12-10T01:06:00Z', type: 'response_item', payload: { type: 'function_call_output', output: '출력' } },
  { timestamp: '2026-12-10T01:07:00Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '테스트를 추가했습니다.' }] } },
]);
jsonl(path.join(codexDir, '2026', '12', '10', 'rollout-sub.jsonl'), [
  { timestamp: '2026-12-10T02:00:00Z', type: 'session_meta', payload: { id: 'cx2', cwd: '/home/me/ledger-app', source: { subagent: {} }, thread_source: 'subagent' } },
  { timestamp: '2026-12-10T02:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '하위 작업' }] } },
]);
const claudeExport = path.join(root, 'claude-export.json');
fs.writeFileSync(claudeExport, JSON.stringify([
  { uuid: 'ca1', name: '보고서 초안', created_at: '2026-12-11T00:00:00Z', chat_messages: [
    { sender: 'human', text: '보고서 초안 검토', created_at: '2026-12-11T00:00:00Z' },
    { sender: 'assistant', content: [{ type: 'text', text: '검토 의견입니다.' }], created_at: '2026-12-11T00:01:00Z' } ] },
]));
const chatgptExport = path.join(root, 'chatgpt-export.json');
fs.writeFileSync(chatgptExport, JSON.stringify([
  { id: 'gp1', title: '질문', create_time: 1765411200, mapping: {
    a: { message: { author: { role: 'system' }, content: { content_type: 'text', parts: ['시스템'] }, create_time: 1765411200 } },
    b: { message: { author: { role: 'user' }, content: { content_type: 'text', parts: ['x'.repeat(400)] }, create_time: 1765411201 } },
    c: { message: { author: { role: 'tool' }, content: { content_type: 'text', parts: ['도구'] }, create_time: 1765411202 } },
    d: { message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['y'.repeat(900)] }, create_time: 1765411203 } } } },
]));

describe('AI chat collector', () => {
  const result = collect({ claudeCodeDir: claudeDir, codexDir, claudeExport, chatgptExport });
  const byKey = new Map(result.items.map((i) => [i.key, i]));

  it('splits sessions by Korean day and skips meta, tool, sidechain, subagent and Temp records', () => {
    expect(result.version).toBe(1);
    expect([...byKey.keys()].sort()).toEqual([
      'ai:chatgpt:gp1:2025-12-11',
      'ai:claude_ai:ca1:2026-12-11',
      'ai:claude_code:s1:2026-12-08',
      'ai:claude_code:s1:2026-12-09',
      'ai:codex:cx1:2026-12-10',
    ]);
    const first = byKey.get('ai:claude_code:s1:2026-12-08')!;
    expect(first).toMatchObject({
      tool: 'claude_code',
      workspace: 'ax-project-manager',
      branch: 'feat/x',
      filesEdited: ['docs/plan.md'],
      requests: ['주간 보고 화면 설계 정리해줘'],
      title: '주간 보고 화면 설계 정리해줘',
      startedAt: '2026-12-08T14:00:00.000Z',
      date: '2026-12-08T14:10:00.000Z',
    });
    expect(first.outcome).toContain('설계를 정리했습니다');
    const text = JSON.stringify(result);
    for (const hidden of ['hidden', '메타 메시지', '/clear', '도구 결과', '사이드체인', '임시 폴더', '하위 작업', '시스템', '도구', '<environment_context>'])
      expect(text).not.toContain(hidden);
    const codex = byKey.get('ai:codex:cx1:2026-12-10')!;
    expect(codex).toMatchObject({ workspace: 'ledger-app', branch: 'main', filesEdited: ['src/a.ts'], outcome: '테스트를 추가했습니다.' });
    expect(byKey.get('ai:claude_ai:ca1:2026-12-11')).toMatchObject({ title: '보고서 초안', outcome: '검토 의견입니다.', workspace: '' });
  });

  it('redacts secrets and email addresses before output', () => {
    const text = JSON.stringify(result);
    expect(text).not.toContain('sk-abcdefghijklmnopqrstuv');
    expect(text).not.toContain('abc.def-123');
    expect(text).not.toContain('ejji@');
    expect(text).toContain('***@example.com');
    const sample = [
      '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----',
      'ghp_abcdefghijklmnopqrstuvwxyz0123',
      'AIzaSyA1234567890abcdefghijkl',
      'xoxb-1234567890-abcdef',
      'access_token=abcdef123456',
      'deadbeefdeadbeefdeadbeefdeadbeef01',
      'QWxhZGRpbjpvcGVuIHNlc2FtZQ12345678abcdEFGH',
    ].join(' ');
    const out = redact(sample);
    expect(out).not.toMatch(/MIIabc|ghp_|AIza|xoxb-|abcdef123456|deadbeef|QWxhZGRp/);
    expect(redact('os-integration/local/source/src/app/api/ax-manager')).toBe(
      'os-integration/local/source/src/app/api/ax-manager',
    );
    expect(redactSecrets(sample)).toBe(out);
  });

  it('caps request length, request count and total text', () => {
    const gp = byKey.get('ai:chatgpt:gp1:2025-12-11')!;
    expect(gp.requests[0].length).toBeLessThanOrEqual(300);
    expect(gp.outcome.length).toBeLessThanOrEqual(600);
    const many = path.join(root, 'many');
    jsonl(path.join(many, 'proj', 'm.jsonl'), Array.from({ length: 20 }, (_, n) => ({
      type: 'user', cwd: '/w/proj', timestamp: `2026-12-12T0${n % 9}:0${n % 6}:00Z`,
      message: { content: '요청 '.repeat(200) + n } })));
    const [item] = collect({ claudeCodeDir: many }).items;
    expect(item.requests.length).toBeLessThanOrEqual(8);
    expect(item.requests.every((r) => r.length <= 300)).toBe(true);
    const total = item.title.length + item.outcome.length + item.requests.join('').length + item.filesEdited.join('').length;
    expect(total).toBeLessThanOrEqual(3000);
  });

  it('filters by date and project and reports aggregate counts only', () => {
    const recent = collect({ claudeCodeDir: claudeDir, codexDir, since: '2026-12-09', projectFilter: 'ledger' });
    expect(recent.items.map((i) => i.key)).toEqual(['ai:codex:cx1:2026-12-10']);
    expect(summarize(result)).toEqual({ items: 5, days: 5, tools: { claude_code: 2, codex: 1, claude_ai: 1, chatgpt: 1 } });
    expect(() => parseArgs(['--unknown'])).toThrow();
    expect(parseArgs(['--since', '2026-12-01', '--summary'])).toMatchObject({ since: '2026-12-01', summary: true });
  });
});

const sample: AiChatItem = {
  key: 'ai:claude_code:s1:2026-12-08',
  tool: 'claude_code',
  title: '주간 보고 설계',
  date: '2026-12-08T14:10:00.000Z',
  workspace: 'ax-project-manager',
  branch: 'feat/x',
  filesEdited: ['docs/plan.md'],
  requests: ['주간 보고 화면 설계 정리해줘'],
  outcome: '설계를 정리했습니다.',
};

describe('AI chat records', () => {
  it('converts an item into private evidence with a neutral title and content revision', () => {
    const record = aiChatEvidence(sample)!;
    expect(record).toMatchObject({
      key: sample.key,
      title: 'Claude Code · ax-project-manager',
      url: '',
      service: 'ai_chat',
      location: 'ai:ax-project-manager',
      date: sample.date,
    });
    expect(record.text).toContain('요청:\n- 주간 보고 화면 설계 정리해줘');
    expect(record.text).toContain('수정 파일: docs/plan.md');
    expect(record.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(aiChatEvidence({ ...sample })!.revision).toBe(record.revision);
    expect(aiChatEvidence({ ...sample, outcome: '다른 결과' })!.revision).not.toBe(record.revision);
    expect(aiChatEvidence({ ...sample, tool: 'chatgpt', key: 'ai:chatgpt:g:2026-12-08', workspace: '' }))
      .not.toHaveProperty('location');
    expect(aiChatEvidence({ ...sample, requests: [], outcome: '' })).toBeNull();
    expect(aiChatEvidence({ ...sample, outcome: 'token: sk-abcdefghijklmnopqrstuvwx' })!.text).not.toContain('sk-');
  });

  it('validates uploads and their limits', () => {
    const body = (items: unknown[]) => JSON.stringify({ version: 1, items });
    expect(parseAiChatUpload(body([sample]))).toHaveLength(1);
    const fail = (text: string) => {
      try {
        parseAiChatUpload(text);
      } catch (e) {
        return e instanceof AiChatUploadError ? [e.message, e.status] : ['other'];
      }
      return ['ok'];
    };
    expect(fail('{')).toEqual(['invalid_json', 400]);
    expect(fail(JSON.stringify({ version: 2, items: [] }))).toEqual(['invalid_upload', 400]);
    expect(fail(body([{ ...sample, key: 'drive:x' }]))).toEqual(['invalid_upload', 400]);
    expect(fail(body([{ ...sample, tool: 'codex' }]))).toEqual(['invalid_upload', 400]);
    expect(fail(body([{ ...sample, requests: Array(9).fill('a') }]))).toEqual(['invalid_upload', 400]);
    expect(fail(body([{ ...sample, outcome: 'a'.repeat(601) }]))).toEqual(['invalid_upload', 400]);
    expect(fail(body(Array(AI_CHAT_LIMITS.items + 1).fill(sample)))).toEqual(['too_many_items', 413]);
    expect(fail(' '.repeat(AI_CHAT_LIMITS.bytes + 1))).toEqual(['too_large', 413]);
  });
});

describe('AI chat upload route', () => {
  const id = 'a66b059f-68ae-42d1-a01c-c6fbdcf35cfa';
  const origin = 'http://127.0.0.1:3000';
  const request = (body: string, requestOrigin = origin, workspace = id) =>
    new NextRequest(origin + '/api/ax-manager/ai-chats?workspaceId=' + workspace, {
      method: 'POST',
      headers: { origin: requestOrigin, 'content-type': 'application/json' },
      body,
    });
  const upload = JSON.stringify({ version: 1, items: [sample, sample] });
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('NEXTAUTH_URL', origin);
    mocks.user.mockResolvedValue({ userId: 'u1', session: { role: 'member' } });
    mocks.workspace.mockResolvedValue({ isExample: false, members: [], dataset: {} });
    mocks.execute.mockResolvedValue([{ id: 'row' }]);
  });
  const post = async (req: NextRequest) => (await import('../../../app/api/ax-manager/ai-chats/route')).POST(req);

  it('requires a signed-in user, same origin, a valid workspace and valid content', async () => {
    mocks.user.mockResolvedValueOnce(null);
    expect((await post(request(upload))).status).toBe(401);
    expect((await post(request(upload, 'https://elsewhere.invalid'))).status).toBe(403);
    expect((await post(request(upload, origin, 'nope'))).status).toBe(400);
    expect((await post(request('{"version":1,"items":[{"key":"x"}]}'))).status).toBe(400);
    expect((await post(request('x'.repeat(AI_CHAT_LIMITS.bytes + 10)))).status).toBe(413);
    mocks.workspace.mockRejectedValueOnce(Object.assign(new Error('workspace_not_found'), { status: 404 }));
    expect((await post(request(upload))).status).toBe(404);
    mocks.workspace.mockResolvedValueOnce({ isExample: true });
    expect((await post(request(upload))).status).toBe(400);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it('queues deduplicated records in the uploader inbox and wakes the worker', async () => {
    const res = await post(request(upload));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: 2, queued: 1, duplicate: 1, skipped: 0 });
    expect(mocks.workspace).toHaveBeenCalledWith(expect.anything(), 'u1', id, false);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.wake).toHaveBeenCalledTimes(1);
  });

  it('reports already queued uploads as duplicates without waking the worker', async () => {
    mocks.execute.mockResolvedValueOnce([]);
    expect(await queueAiChats('u1', id, [sample])).toEqual({ received: 1, queued: 0, duplicate: 1, skipped: 0 });
  });
});

describe('AI chat inbox drain', () => {
  const sqlText = (call: unknown[]) => JSON.stringify(call[0]);
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.claim.mockResolvedValue([
      { id: 'r1', user_id: 'u1', workspace_id: 'w1', lease: '2026-12-14 10:10:00+09' },
    ]);
    mocks.workspace.mockResolvedValue({
      isExample: false, name: 'AX', description: null, dataset: { tasks: [] },
      members: [{ id: 'u1', name: '지은' }],
    });
    mocks.execute.mockImplementation(async (query: unknown) =>
      JSON.stringify(query).includes('FROM users')
        ? [{ email: 'x@example.com' }]
        : JSON.stringify(query).includes('SELECT id, record')
          ? [{ id: 'r1', record: aiChatEvidence(sample) }]
          : JSON.stringify(query).includes('FOR UPDATE')
            ? [{ id: 'r1' }]
            : [],
    );
  });

  it('writes nothing when its lease passed to another worker', async () => {
    mocks.judge.mockResolvedValue({ data: { tasks: [{ task_id: 't' }] }, next: null, warning: '' });
    const base = mocks.execute.getMockImplementation()!;
    mocks.execute.mockImplementation(async (query: unknown) =>
      JSON.stringify(query).includes('FOR UPDATE') ? [] : base(query),
    );
    expect(await drainAiChatInbox()).toBe(true);
    const statements = mocks.execute.mock.calls.map(sqlText);
    expect(statements.some((s) => s.includes('UPDATE ax_manager_workspaces'))).toBe(false);
    expect(statements.some((s) => s.includes('DELETE'))).toBe(false);
    expect(statements.some((s) => s.includes('UPDATE ax_manager_ai_chat_inbox'))).toBe(false);
  });

  it('keeps a folder name that needed redaction out of the location', () => {
    expect(aiChatEvidence({ ...sample, workspace: 'me@example.com-notes' })?.location).toBeUndefined();
    expect(aiChatEvidence(sample)?.location).toBe('ai:' + sample.workspace);
  });

  it('returns false when nothing is queued', async () => {
    mocks.claim.mockResolvedValueOnce([]);
    expect(await drainAiChatInbox()).toBe(false);
    expect(mocks.judge).not.toHaveBeenCalled();
  });

  it('judges rows as the uploader own work, saves the dataset and deletes the rows', async () => {
    mocks.judge.mockResolvedValue({ data: { tasks: [{ task_id: 't' }] }, next: null, warning: '' });
    expect(await drainAiChatInbox()).toBe(true);
    const [, records] = mocks.judge.mock.calls[0];
    expect(records[0]).toMatchObject({
      key: sample.key, actor: '지은',
      member: { userId: 'u1', name: '지은', author: true, assignee: false },
    });
    const statements = mocks.execute.mock.calls.map(sqlText);
    expect(statements.some((s) => s.includes('UPDATE ax_manager_workspaces SET dataset'))).toBe(true);
    expect(statements.some((s) => s.includes('DELETE FROM ax_manager_ai_chat_inbox'))).toBe(true);
  });

  it('persists successful judgments and retains only the rejected inbox row', async () => {
    const { recordId } = await import('../judgeSourcePage');
    const first = aiChatEvidence(sample)!;
    const second = { ...first, key: first.key + '-two' };
    const base = mocks.execute.getMockImplementation()!;
    mocks.claim.mockResolvedValue(['r1', 'r2'].map(id => ({id, user_id: 'u1', workspace_id: 'w1', lease: 'lease'})));
    mocks.execute.mockImplementation(async query => {
      const q = JSON.stringify(query);
      if (q.includes('SELECT id, record')) return [{id:'r1',record:first},{id:'r2',record:second}];
      if (q.includes('FOR UPDATE')) return [{id:'r1'},{id:'r2'}];
      return base(query);
    });
    mocks.judge.mockResolvedValue({data:{tasks:['accepted']}, next:'ax-recheck:' + JSON.stringify({source:null,checked:[recordId(second)]})});
    await drainAiChatInbox();
    const statements = mocks.execute.mock.calls.map(sqlText);
    const deletion = statements.find(q => q.includes('DELETE FROM ax_manager_ai_chat_inbox'));
    expect(mocks.judge).toHaveBeenCalledTimes(1);
    expect(statements.find(q => q.includes('UPDATE ax_manager_workspaces'))).toContain('accepted');
    expect(deletion).toContain('r2');
    expect(deletion).not.toContain('r1');
  });

  it('keeps rows for retry when the team dataset changed meanwhile', async () => {
    mocks.judge.mockResolvedValue({ data: { tasks: [1] }, next: null, warning: '' });
    mocks.workspace
      .mockResolvedValueOnce({ isExample: false, name: 'AX', description: null, dataset: { tasks: [] }, members: [{ id: 'u1', name: '지은' }] })
      .mockResolvedValueOnce({ isExample: false, dataset: { tasks: [2] }, members: [] });
    expect(await drainAiChatInbox()).toBe(true);
    const statements = mocks.execute.mock.calls.map(sqlText);
    expect(statements.some((s) => s.includes('DELETE'))).toBe(false);
    expect(statements.some((s) => s.includes('UPDATE ax_manager_workspaces'))).toBe(false);
    expect(statements.at(-1)).toContain('ready_at=now()+');
  });
});
