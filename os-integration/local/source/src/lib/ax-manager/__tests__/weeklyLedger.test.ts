import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Evidence } from '../autoSources';
import {
  judgeTeam,
  projectHint,
  similarTask,
  titleSimilarity,
  type Snapshot,
} from '../autoJudgment';
import type { TaskDecision, TeamDecision } from '../autoJudgmentModel';
import { mergeTasks } from '../projectOps';
import { kind } from '../judgmentChecks';

type Ledger = Snapshot & { autoEvidence: Record<string, unknown>[] };
const day = '2026-12-09T02:00:00Z';
const record = (over: Partial<Evidence> = {}): Evidence => ({
  key: 'drive:file-1:activity:2026-12-09',
  revision: '1',
  title: '이관 대응표',
  text: '3팀 권한 대응표를 작성했다.',
  url: 'https://drive.google.com/open?id=file-1',
  date: day,
  service: 'Google Drive',
  actor: '김하늘',
  location: 'drive:shared-1/folder-mig',
  ...over,
});
const proof = { ref: 0, quote: '3팀 권한 대응표를 작성했다' };
const decision = (over: Partial<TaskDecision> = {}): TaskDecision => ({
  proofs: [proof],
  confidence: 0.9,
  title: '1·3팀 공유 드라이브 이관 완료',
  summary: '남은 팀의 이관을 진행함',
  category: '운영·지원',
  work: [{ title: '권한 대응표 작성', summary: '3팀 권한을 정리함', proof }],
  ...over,
});
const ledger = (): Snapshot =>
  ({
    projects: [
      {
        project_id: 'mig',
        name: '공유 드라이브 이관',
        kind: 'ops',
        locations: ['drive:shared-1/folder-mig'],
      },
      { project_id: 'lab', name: '사내 문서 검색 실험', kind: 'core', locations: [] },
    ],
    tasks: [
      {
        task_id: 'T-mig-13',
        project_id: 'mig',
        title: '1·3팀 공유 드라이브 이관 완료',
        status: 'in_progress',
        due_date: '2026-12-04',
      },
      { task_id: 'T-mig-2', project_id: 'mig', title: '2팀 공유 드라이브 이관 완료', status: 'completed' },
    ],
    persons: [],
    worklogs: [],
    sources: [],
    sourceEvents: [],
    runs: [],
    reviews: [],
    links: [],
    history: [],
    suppressions: [],
  }) as unknown as Snapshot;

const send = vi.fn();
const reply = (value: TeamDecision) =>
  send.mockResolvedValueOnce(
    Response.json({ done: true, message: { content: JSON.stringify(value) } }),
  );
const input = (call: number) =>
  JSON.parse(JSON.parse(send.mock.calls[call][1].body).messages[1].content);

beforeEach(() => {
  vi.stubEnv('AX_MANAGER_AI_PROVIDER', 'ollama');
  vi.stubEnv('AX_MANAGER_AI_MODEL', 'synthetic-test');
  vi.stubEnv('AX_MANAGER_OLLAMA_URL', 'http://localhost:11434');
  vi.stubGlobal('fetch', send.mockReset());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('task identity', () => {
  it('keeps numbered rounds and teams apart and matches reworded titles', () => {
    expect(titleSimilarity('2차 기획 리뷰', '3차 기획 리뷰')).toBe(0);
    expect(titleSimilarity('1·3팀 공유 드라이브 이관 완료', '2팀 공유 드라이브 이관 완료')).toBe(0);
    expect(titleSimilarity('관리장 화면 설계', '관리장 화면 설계 정리')).toBeGreaterThanOrEqual(0.6);
    expect(titleSimilarity('관리장 화면 설계', 'PDF 실험 환경 구축')).toBe(0);
    // Pilot ledger pair: two tools, two deliverables.
    expect(titleSimilarity('Browser Use 실사용·E2E 점검', 'Computer Use 실사용·E2E 점검')).toBe(0);
  });

  it('reuses an unchanged deliverable across draft steps while preserving clients and periods', () => {
    expect(titleSimilarity('분기 안전보고', '분기 안전보고 초안 작성')).toBe(1);
    expect(titleSimilarity('푸른 고객사 분기 안전 자료 정리', '초록 고객사 분기 안전 자료 정리')).toBe(0);
    for (const [a, b] of [['A 고객사', 'B 고객사'], ['고객사 A', '고객사 B'], ['갑 고객사', '을 고객사']]) {
      const title = (client: string) => client + ' 분기 안전 자료 정리';
      expect(titleSimilarity(title(a), title(b))).toBe(0);
      const data = ledger();
      data.tasks.push({ task_id: 'client-a', project_id: 'mig', title: title(a) });
      expect(similarTask(data, 'mig', title(b))).toBeUndefined();
    }
    expect(titleSimilarity('회계팀 분기 안전 자료 정리', '총무팀 분기 안전 자료 정리')).toBe(0);
    expect(titleSimilarity('11월 안전보고 자료 정리', '12월 안전보고 자료 정리')).toBe(0);
  });

  it('returns one clear match, nothing, or ambiguous', () => {
    const data = ledger();
    expect(similarTask(data, 'mig', '1·3팀 공유 드라이브 이관 완료 처리')).toMatchObject({
      task_id: 'T-mig-13',
    });
    expect(similarTask(data, 'mig', '권한 설계 검토')).toBeUndefined();
    data.tasks.push({ task_id: 'T-x', project_id: 'mig', title: '이관 결과 검수 정리', status: 'in_progress' });
    data.tasks.push({ task_id: 'T-y', project_id: 'mig', title: '이관 결과 검수 보고서', status: 'in_progress' });
    expect(similarTask(data, 'mig', '이관 결과 검수 보고')).toBe('ambiguous');
  });

  it('attaches a reworded title to the existing task instead of creating one', async () => {
    reply({
      tasks: [decision({ projectId: 'mig', title: '1·3팀 공유 드라이브 이관 완료 작업' })],
      ignored: [],
    });
    const data = (await judgeTeam(ledger(), [record()])) as Ledger;
    expect(data.tasks).toHaveLength(2);
    expect(data.worklogs).toHaveLength(1);
    expect(data.worklogs[0].task_id).toBe('T-mig-13');
  });
});

describe('project location', () => {
  it('hints only a location that one project uses', () => {
    const data = ledger();
    expect(projectHint(data, 'drive:shared-1/folder-mig')).toBe('mig');
    expect(projectHint(data, 'drive:shared-1/other')).toBeUndefined();
    data.projects[1].locations = ['drive:shared-1/folder-mig'];
    expect(projectHint(data, 'drive:shared-1/folder-mig')).toBeUndefined();
  });

  it('sends the hint to the model and uses it when the model names no project', async () => {
    reply({ tasks: [decision()], ignored: [] });
    const data = (await judgeTeam(ledger(), [record()])) as Ledger;
    expect(input(0).records[0]).toMatchObject({
      location: 'drive:shared-1/folder-mig',
      projectHint: 'mig',
    });
    expect(data.worklogs[0].task_id).toBe('T-mig-13');
  });

  it('learns a new location from confirmed work', async () => {
    reply({ tasks: [decision({ projectId: 'mig' })], ignored: [] });
    const data = (await judgeTeam(ledger(), [
      record({ location: 'github:team/drive-migration' }),
    ])) as Ledger;
    expect(data.projects.find((p) => p.project_id === 'mig')!.locations).toEqual([
      'drive:shared-1/folder-mig',
      'github:team/drive-migration',
    ]);
  });
});

describe('model context budget', () => {
  it('retrieves the right project result in successive attachment batches with 1,312 tasks', async () => {
    const data = ledger();
    const title = '분기 안전보고';
    data.tasks.push(...Array.from({ length: 1309 }, (_, i) => ({
      task_id: 'noise-' + i, project_id: 'lab', title, summary: '산업안전 증빙 자료 정리',
    })));
    data.tasks.push({ task_id: 'report', project_id: 'mig', title, summary: '산업안전 증빙 자료 정리' });
    let current = data;
    for (const [i, date] of ['2026-12-08', '2026-12-09'].entries()) {
      const quote = date + ' 산업안전 증빙 자료 정리';
      const file = record({ key: 'drive:attachment-' + i, title: quote, text: quote + ' 작업을 마쳤다.', url: 'https://example.test/file-' + i, date: date + 'T02:00:00Z' });
      const proof = { ref: 0, quote };
      reply({ tasks: [decision({ projectId: 'mig', title: title + ' 초안 작성', proofs: [proof],
        work: [{ title: '첨부 증빙 확인 ' + date, summary: '분기 보고 첨부자료 정리', proof }] })], ignored: [] });
      current = await judgeTeam(current, [file]) as Snapshot;
      expect(input(i).tasks[0].id).toBe('report');
    }
    expect(current.tasks).toHaveLength(1312);
    expect(current.worklogs.filter((w) => w.task_id === 'report')).toHaveLength(2);
  });

  it('keeps directly linked tasks and their project profiles together within the budget', async () => {
    const data = ledger();
    for (let i = 0; i < 102; i++) {
      data.projects.push({ project_id: 'p' + i, name: '사업 ' + i, aliases: ['별'.repeat(100)], goal: '목'.repeat(160) });
      data.tasks.push({ task_id: 's' + i, project_id: 'p' + i, title: '증빙자료 검수' });
    }
    const batch = [99, 101].map((i) => {
      const key = 'drive:source-' + i;
      data.links.push({ evidence_key: key, target_type: 'task', target_id: 's' + i, status: 'confirmed' });
      return record({ key, location: undefined });
    });
    reply({ tasks: [], ignored: batch.map((_, ref) => ({ ref, reason: 'notice' })) });
    await judgeTeam(data, batch);
    const sent = input(0);
    const ids = new Set(sent.projects.map((p: { id: string }) => p.id));
    expect(sent.tasks.slice(0, 2).map((t: { id: string }) => t.id).sort()).toEqual(['s101', 's99']);
    expect(sent.tasks.every((t: { project: string }) => ids.has(t.project))).toBe(true);
    expect(JSON.stringify({ ...sent, records: undefined }).length).toBeLessThanOrEqual(16000);
  });

  it('keeps every existing task title when evidence is large', async () => {
    const data = ledger();
    for (let i = 0; i < 80; i++)
      data.tasks.push({
        task_id: 'T-' + i,
        project_id: 'lab',
        title: '실험 결과 ' + i,
        summary: '요약 '.repeat(40),
        status: 'in_progress',
      });
    const big = Array.from({ length: 8 }, (_, i) =>
      record({ key: 'drive:big-' + i, text: '긴 본문 '.repeat(600) + i, location: undefined }),
    );
    reply({ tasks: [], ignored: big.map((_, ref) => ({ ref, reason: 'notice' as const })) });
    await judgeTeam(data, big);
    const sent = input(0);
    expect(sent.records).toHaveLength(8);
    expect(sent.tasks.length).toBe(82);
    expect(sent.tasks.every((t: { title: string }) => t.title)).toBe(true);
  });
});

describe('expected end', () => {
  it('stores a stated new finish date as eta and keeps the planned due date', async () => {
    const moved = record({ text: '이관 완료 예정일을 2026-12-18로 변경했다.' });
    const changed = { ref: 0, quote: '이관 완료 예정일을 2026-12-18로 변경했다' };
    reply({
      tasks: [
        decision({
          projectId: 'mig',
          proofs: [changed],
          plan: { eta: '2026-12-18', proof: changed },
          work: [],
        }),
      ],
      ignored: [],
    });
    const data = (await judgeTeam(ledger(), [moved])) as Ledger;
    const task = data.tasks.find((t) => t.task_id === 'T-mig-13')!;
    expect(task).toMatchObject({ due_date: '2026-12-04', eta: '2026-12-18' });
    expect(task.eta_basis).toBeTruthy();
  });
});

describe('merge', () => {
  it('moves work and evidence to the surviving task and starts it', () => {
    const data = ledger();
    data.tasks.push({
      task_id: 'T-plan',
      project_id: 'mig',
      title: '이관 계획',
      status: 'planned',
      start_date: '2026-11-24',
    });
    data.tasks[0].status = 'planned';
    data.worklogs.push({ worklog_id: 'W-1', task_id: 'T-plan', performed_at: '2026-11-25' });
    data.links.push(
      { link_id: 'L-1', target_type: 'task', target_id: 'T-plan', evidence_key: 'drive:a' },
      { link_id: 'L-2', target_type: 'task', target_id: 'T-plan', evidence_key: 'drive:b' },
      { link_id: 'L-3', target_type: 'task', target_id: 'T-mig-13', evidence_key: 'drive:b' },
    );
    const out = mergeTasks(data, ['T-plan'], 'T-mig-13', 'person-1', day);
    expect(out.worklogs[0].task_id).toBe('T-mig-13');
    expect(out.links.find((l) => l.link_id === 'L-1')!.target_id).toBe('T-mig-13');
    expect(out.links.find((l) => l.link_id === 'L-2')!.target_id).toBe('T-plan');
    const target = out.tasks.find((t) => t.task_id === 'T-mig-13')!;
    expect(target).toMatchObject({ status: 'in_progress', start_date: '2026-11-24' });
    expect(out.tasks.find((t) => t.task_id === 'T-plan')!.merged_into).toBe('T-mig-13');
  });
});

describe('record kinds', () => {
  it('recognizes day-bucket commits and AI chats', () => {
    expect(kind(record({ key: 'github:commits:team/repo:2026-12-09' }))).toBe('commit');
    expect(kind(record({ key: 'ai:claude_code:s1:2026-12-09' }))).toBe('ai_chat');
  });
});

describe('one person per name', () => {
  it('reuses the connected member and aliases instead of a new person per source', async () => {
    const { personsNamed } = await import('../autoJudgment');
    const data = ledger();
    data.persons.push(
      { person_id: 'person-os-u1', display_name: 'Eunju Ji', aliases: ['지은주'] },
      { person_id: 'person-source-x', display_name: 'Eunju Ji' },
    );
    data.workspacePersons = [{ user_id: 'u1', person_id: 'person-os-u1' }];
    expect(personsNamed(data, '지은주').map((p) => p.person_id)).toEqual(['person-os-u1', 'person-source-x']);
    reply({
      tasks: [decision({ projectId: 'mig', owner: 'Eunju Ji', work: [{ ...decision().work[0], actor: 'Eunju Ji' }] })],
      ignored: [],
    });
    const out = (await judgeTeam(data, [record({ actor: 'Eunju Ji', key: 'drive:other:activity:2026-12-09' })])) as Ledger;
    expect(out.persons.filter((p) => p.display_name === 'Eunju Ji')).toHaveLength(2);
    expect(out.worklogs[0].performer_id).toBe('person-os-u1');
  });

  it('merges split people into one and keeps their names as aliases', async () => {
    const { mergePersons } = await import('../projectOps');
    const data = ledger();
    data.persons.push(
      { person_id: 'person-os-u1', display_name: 'Eunju Ji' },
      { person_id: 'p-a', display_name: 'Eunju Ji' },
      { person_id: 'p-b', display_name: '지은주' },
    );
    data.tasks[0].assignee_id = 'p-b';
    data.tasks[0].assigned_person_ids = ['p-a', 'p-b'];
    data.worklogs.push({ worklog_id: 'W', task_id: 'T-mig-13', performer_id: 'p-a' });
    const out = mergePersons(data, ['p-a', 'p-b'], 'person-os-u1', 'person-1', day);
    expect(out.tasks[0]).toMatchObject({ assignee_id: 'person-os-u1', assigned_person_ids: ['person-os-u1'] });
    expect(out.worklogs[0].performer_id).toBe('person-os-u1');
    expect(out.persons.find((p) => p.person_id === 'person-os-u1')!.aliases).toEqual(['지은주']);
    expect(out.persons.filter((p) => p.merged_into).map((p) => p.person_id)).toEqual(['p-a', 'p-b']);
  });
});

describe('own work belongs to the connected member', () => {
  it('assigns an uploaded AI chat to its uploader even when the model names someone else', async () => {
    const chat = record({
      key: 'ai:claude_code:s1:2026-12-09',
      service: 'ai_chat',
      title: 'Claude Code · ax-project-manager',
      text: '요청:\n- 주간 보고 화면에 텍스트 복사를 추가해 줘\nAI 정리: 텍스트 복사를 구현했습니다.',
      actor: 'Eunju Ji',
      location: undefined,
      member: { userId: 'u1', name: 'Eunju Ji', author: true, assignee: false },
    });
    const done = { ref: 0, quote: '텍스트 복사를 구현했습니다' };
    reply({
      tasks: [
        decision({
          projectId: 'mig',
          title: '주간 보고 화면 개선',
          owner: '사용자',
          proofs: [done],
          work: [{ title: '텍스트 복사 구현', summary: '복사 기능을 만듦', actor: 'Claude', proof: done }],
        }),
      ],
      ignored: [],
    });
    const out = (await judgeTeam(ledger(), [chat])) as Ledger;
    const task = out.tasks.find((t) => t.title === '주간 보고 화면 개선')!;
    expect(task.assignee_id).toBe('person-os-u1');
    expect(out.worklogs[0].performer_id).toBe('person-os-u1');
  });
});
