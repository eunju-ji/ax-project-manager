import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Evidence } from '../autoSources';
import { judgeTeam, unsettledKeys, type Snapshot } from '../autoJudgment';
import type { TaskDecision, TeamDecision } from '../autoJudgmentModel';
import { digest } from '../judgmentChecks';
import { mergeProjects, mergeTasks, moveTask, renameTask, setProjectState } from '../projectOps';

const now = '2026-12-09T00:00:00Z';
const base = (): Snapshot =>
  ({
    projects: [
      { project_id: 'A', name: '옛 이름', aliases: ['별칭'], state: 'active', lifecycle: 'oneoff' },
      { project_id: 'B', name: '새 이름', aliases: [], state: 'active', lifecycle: 'oneoff' },
    ],
    tasks: [
      { task_id: 't1', project_id: 'A', title: '하나', summary: 's' },
      { task_id: 't2', project_id: 'A', title: '둘' },
    ],
    persons: [],
    worklogs: [],
    sources: [],
    sourceEvents: [],
    runs: [],
    reviews: [{ review_id: 'r1', subject_type: 'project', subject_id: 'A' }],
    links: [{ link_id: 'l1', target_type: 'project', target_id: 'A' }],
    history: [],
    suppressions: [],
    autoProjectSignals: [{ name: '옛 이름', type: 'goal', key: 'k', revision: '1' }],
  }) as unknown as Snapshot;

describe('project ops', () => {
  it('mergeProjects moves children and records alias', () => {
    const input = base();
    const out = mergeProjects(input, 'A', 'B', 'person-1', now);
    expect(input.tasks[0].project_id).toBe('A');
    expect(out.tasks.map((t) => t.project_id)).toEqual(['B', 'B']);
    expect(out.tasks.map((t) => t.task_id)).toEqual(['t1', 't2']);
    expect(out.links[0].target_id).toBe('B');
    expect(out.reviews[0].subject_id).toBe('B');
    expect(out.autoProjectSignals![0].name).toBe('새 이름');
    expect(out.projects[0].merged_into).toBe('B');
    expect(out.projects[1].aliases).toEqual(['옛 이름', '별칭']);
    expect(out.history.every((h) => h.actor_id === 'person-1')).toBe(true);
    expect(out.history.length).toBeGreaterThan(4);
  });

  it('human-decided field is not overwritten', () => {
    const human = renameTask(base(), 't1', '사람 제목', '요약', 'person-1', now);
    expect(human.tasks[0].title).toBe('사람 제목');
    const auto = renameTask(human, 't1', '자동 제목', '자동 요약', 'system', now);
    expect(auto.tasks[0]).toMatchObject({ title: '사람 제목', summary: '요약' });
    const moved = moveTask(human, 't1', 'B', 'person-1', now);
    expect(moveTask(moved, 't1', 'A', 'system', now).tasks[0].project_id).toBe('B');
    expect(moveTask(moved, 't1', 'A', 'person-2', now).tasks[0].project_id).toBe('A');
    const merged = mergeTasks(base(), ['t2'], 't1', 'person-1', now);
    expect(merged.tasks[1].merged_into).toBe('t1');
  });

  it('mergeProjects rejects cycles and resolves merged targets', () => {
    const ab = mergeProjects(base(), 'A', 'B', 'person-1', now);
    expect(mergeProjects(ab, 'B', 'A', 'person-1', now)).toEqual(ab);
    const withC = structuredClone(ab);
    withC.projects.push({ project_id: 'C', name: '셋째', aliases: [], state: 'active' });
    const cIntoA = mergeProjects(withC, 'C', 'A', 'person-1', now);
    expect(cIntoA.projects[2].merged_into).toBe('B');
  });

  it('closing records closed_at and reopening is marked', () => {
    const closed = setProjectState(base(), 'A', 'closed', 'person-1', now, '완료');
    expect(closed.projects[0]).toMatchObject({ state: 'closed', closed_at: now, outcome: '완료' });
    const back = setProjectState(closed, 'A', 'active', 'person-1', '2026-12-10', undefined);
    expect(back.projects[0]).toMatchObject({ state: 'active', reopened_at: '2026-12-10' });
  });
});

describe('project ops with judgment', () => {
  const evidence: Evidence = {
    key: 'drive:123',
    revision: '1',
    title: '공개 일정표',
    text: '민수와 최종 게시 초안을 검토했다. 공지 게시 마감은 2026-12-09로 합의했다.',
    url: 'https://drive.google.com/open?id=123',
    date: '2026-11-30T02:30:00Z',
    service: 'Google Drive',
    actor: '민수',
  };
  const proof = { ref: 0, quote: '최종 게시 초안을 검토했다' };
  const action: TaskDecision = {
    projectId: 'A',
    proofs: [proof],
    confidence: 0.95,
    title: '팀 공지 게시',
    summary: '공지 초안의 검토 의견을 정리함',
    category: '기획·설계',
    stage: '기획',
    owner: '민수',
    work: [{ title: '공지 초안 검토', summary: '게시 전 내용을 점검함', actor: '민수', proof }],
  };
  const send = vi.fn();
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
  const reply = (tasks: TaskDecision[]) =>
    send.mockResolvedValueOnce(
      Response.json({
        done: true,
        message: { content: JSON.stringify({ tasks, ignored: [] } satisfies TeamDecision) },
      }),
    );

  it('merged name resolves to target', async () => {
    const merged = mergeProjects(base(), 'A', 'B', 'person-1', now);
    reply([
      {
        ...action,
        projectId: undefined,
        project: {
          name: '옛 이름',
          kind: 'core',
          signals: [{ ref: 0, type: 'assignment', quote: '마감은 2026-12-09로 합의' }],
        },
      },
    ]);
    const out = (await judgeTeam(merged as never, [evidence])) as unknown as Snapshot;
    expect(out.projects).toHaveLength(2);
    expect(out.tasks.find((t) => t.title === '팀 공지 게시')?.project_id).toBe('B');
  });

  it('closed project stays closed when the decision ends as a question', async () => {
    const closed = setProjectState(base(), 'A', 'closed', 'person-1', now, '완료');
    reply([
      {
        ...action,
        projectId: undefined,
        project: { name: '없는 프로젝트', kind: 'core', signals: [] },
      },
    ]);
    const out = (await judgeTeam(closed as never, [evidence])) as unknown as Snapshot;
    expect(out.projects[0]).toMatchObject({ state: 'closed' });
    expect(out.projects[0].reopened_at).toBeUndefined();
  });

  it('projectId of a merged project redirects to the target', async () => {
    const merged = setProjectState(
      mergeProjects(base(), 'A', 'B', 'person-1', now),
      'B',
      'closed',
      'person-1',
      now,
    );
    reply([action]);
    const out = (await judgeTeam(merged as never, [evidence])) as unknown as Snapshot;
    expect(out.tasks.find((t) => t.title === '팀 공지 게시')?.project_id).toBe('B');
    expect(out.projects[1]).toMatchObject({ state: 'active' });
    expect(out.projects[0].reopened_at).toBeUndefined();
  });

  it.each([false, true])('preserves a retired generated ID when its old name is proposed again (excluded %s)', async (excluded) => {
    const name = '원래 명칭';
    const oldId = 'PR-auto-' + digest(JSON.stringify([name]));
    const data = base();
    data.projects[0].project_id = oldId;
    data.projects[0].name = '수동 변경';
    data.tasks.forEach((task) => { task.project_id = oldId; });
    const merged = mergeProjects(data, oldId, 'B', 'person-1', now);
    merged.projects[1].aliases = [];
    if (excluded) merged.excluded = { projects: ['B'] };
    const proposal: TaskDecision = { ...action, projectId: undefined, project: {
      name, kind: 'core', signals: [{ ref: 0, type: 'assignment', quote: '마감은 2026-12-09로 합의' }],
    } };
    reply([proposal]);
    if (excluded) reply([proposal]);
    const out = await judgeTeam(merged, [evidence]) as Snapshot;
    expect(out.projects).toHaveLength(2);
    expect(out.projects[0]).toEqual(merged.projects[0]);
    expect(out.projects[1].name).toBe('새 이름');
    expect(out.projects[1].aliases).toEqual([]);
    expect(out.tasks.some((t) => t.project_id === oldId)).toBe(false);
    if (excluded) {
      expect(unsettledKeys(out)).toEqual([evidence.key]);
      expect(out.worklogs).toHaveLength(0);
    } else {
      expect(out.tasks.find((t) => t.title === action.title)?.project_id).toBe('B');
      expect(out.worklogs).toHaveLength(1);
    }
  });

  it('accepts a moved task together with its former project ID', async () => {
    const data = mergeProjects(base(), 'A', 'B', 'person-1', now);
    reply([{ ...action, taskId: 't1' }]);
    const out = await judgeTeam(data, [evidence]) as Snapshot;
    expect(unsettledKeys(out)).toEqual([]);
    expect(out.worklogs[0].task_id).toBe('t1');
  });

  it.each(['excluded source', 'excluded target', 'cycle', 'missing target', 'different task project', 'outside context'])(
    'rejects a former project ID with %s', async (reason) => {
      const data = mergeProjects(base(), 'A', 'B', 'person-1', now);
      const decision = { ...action };
      if (reason === 'excluded source') data.excluded = { projects: ['A'] };
      if (reason === 'excluded target') data.excluded = { projects: ['B'] };
      if (reason === 'cycle') data.projects[1].merged_into = 'A';
      if (reason === 'missing target') data.projects[0].merged_into = 'missing';
      if (reason === 'different task project') {
        data.projects.push({ project_id: 'C', name: '별도 사업' });
        data.tasks[0].project_id = 'C';
        decision.taskId = 't1';
      }
      if (reason === 'outside context') {
        data.tasks = [];
        data.projects.unshift(...Array.from({ length: 101 }, (_, i) => ({ project_id: 'other-' + i, name: '다른 사업' })));
      }
      reply([decision]);
      reply([decision]);
      const out = await judgeTeam(data, [evidence]) as Snapshot;
      expect(unsettledKeys(out)).toEqual([evidence.key]);
      expect(out.worklogs).toHaveLength(0);
    },
  );

  it('closed project reopens on new evidence', async () => {
    const closed = setProjectState(base(), 'A', 'closed', 'person-1', now, '완료');
    reply([action]);
    const out = (await judgeTeam(closed as never, [evidence])) as unknown as Snapshot;
    expect(out.projects[0]).toMatchObject({ state: 'active' });
    expect(out.projects[0].reopened_at).toBeTruthy();
    expect(out.history.some((h) => h.entity_id === 'A' && h.actor_id === 'system')).toBe(true);
  });
});
