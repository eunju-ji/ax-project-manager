import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Evidence } from '../autoSources';
import { judgeTeam } from '../autoJudgment';
import type { TaskDecision } from '../autoJudgmentModel';
import { classificationReviews, resolveClassification } from '../autoJudgmentReview';
import { PLAN_ONLY } from '../judgmentOutcome';

type Row = Record<string, unknown>;
type Data = Record<string, Row[]> & { autoEvidence?: Row[] };
const now = '2026-12-09T03:00:00.000Z';
const actor = 'user-a';

function ledger(): Data {
  const link = (type: string, target: string, key: string) => ({
    link_id: `L-${type}-${target}-${key}`,
    target_type: type,
    target_id: target,
    evidence_key: key,
    evidence_type: 'source',
    status: 'confirmed',
    version: 1,
  });
  return {
    projects: [
      { project_id: 'p1', name: '팀 게시판', kind: 'core', lifecycle: 'oneoff', state: 'closing' },
      {
        project_id: 'p2',
        name: '검색 서비스',
        kind: 'core',
        lifecycle: 'ongoing',
        state: 'active',
      },
    ],
    tasks: [
      {
        task_id: 't-plan',
        project_id: 'p1',
        title: '공지 게시',
        status: 'planned',
        assigned_at: '2026-11-20',
        version: 1,
      },
      {
        task_id: 't-only',
        project_id: 'p1',
        title: '게시판 점검',
        status: 'in_progress',
        version: 1,
      },
      {
        task_id: 't-mixed',
        project_id: 'p1',
        title: '게시판 개편',
        status: 'in_progress',
        version: 1,
      },
      {
        task_id: 't-other',
        project_id: 'p2',
        title: '검색 색인',
        status: 'in_progress',
        version: 1,
      },
    ],
    worklogs: [
      {
        worklog_id: 'w-only',
        task_id: 't-only',
        title: '점검 계획 작성',
        performed_at: '2026-12-01',
        version: 1,
      },
      {
        worklog_id: 'w-plan-mixed',
        task_id: 't-mixed',
        title: '개편 일정',
        performed_at: '2026-12-01',
        version: 1,
      },
      {
        worklog_id: 'w-both',
        task_id: 't-mixed',
        title: '개편 시안',
        performed_at: '2026-12-02',
        version: 1,
      },
      {
        worklog_id: 'w-elsewhere',
        task_id: 't-other',
        title: '색인 구축',
        performed_at: '2026-12-02',
        version: 1,
      },
    ],
    sources: [
      {
        source_key: 'drive:plan',
        title: '주간 계획 시트',
        uri: 'https://drive.google.com/open?id=plan',
        service: 'drive',
      },
      {
        source_key: 'drive:other',
        title: '개편 시안',
        uri: 'https://drive.google.com/open?id=other',
        service: 'drive',
      },
    ],
    sourceEvents: [],
    links: [
      link('task', 't-only', 'drive:plan'),
      link('worklog', 'w-only', 'drive:plan'),
      link('task', 't-mixed', 'drive:plan'),
      link('task', 't-mixed', 'drive:other'),
      link('worklog', 'w-plan-mixed', 'drive:plan:activity:edit'),
      link('worklog', 'w-both', 'drive:plan'),
      link('worklog', 'w-both', 'drive:other'),
      link('task', 't-other', 'drive:other'),
      link('worklog', 'w-elsewhere', 'drive:other'),
    ],
    reviews: [],
    runs: [],
    history: [],
    suppressions: [],
    autoEvidence: [
      {
        key: 'drive:plan',
        revision: '1',
        date: now,
        outcome: 'question',
        reviewId: 'RV-src',
        sourceKey: 'drive:plan',
      },
      {
        key: 'drive:plan:activity:edit',
        revision: '1',
        date: now,
        outcome: 'linked',
        sourceKey: 'drive:plan:activity:edit',
      },
      { key: 'drive:other', revision: '1', date: now, outcome: 'linked', sourceKey: 'drive:other' },
    ],
  };
}

function question(id: string, kind: string, extra: Row = {}): Row {
  const choices: Record<string, string[]> = {
    progress: ['진행 중', '취소', '계속 예정'],
    'source-owner': ['작성자의 실제 수행', '계획일 뿐', '이 팀 업무 아님'],
    attribution: ['기존 업무에 연결', '다른 프로젝트', '별도 업무'],
    'new-project': ['기존 프로젝트의 태스크', '새 프로젝트', '무시'],
    completion: ['완료', '진행 중'],
    'close-project': ['완료', '계속 진행', '보류'],
  };
  return {
    review_id: id,
    kind: 'classification',
    question_kind: kind,
    choices: choices[kind],
    source_group: 'drive:plan',
    subject_type: 'team',
    subject_id: null,
    proposed_title: '질문 ' + id,
    proposal: '확인해 주세요.',
    team_safe: true,
    status: 'open',
    version: 1,
    basis_links: ['drive:plan'],
    evidence: [
      {
        source_key: 'drive:plan',
        kind: 'document',
        service: 'Google Drive',
        uri: 'https://drive.google.com/open?id=plan',
        date: now,
      },
    ],
    ...extra,
  };
}

function answer(data: Data, id: string, choice: string, extra: Row = {}) {
  const result = resolveClassification(
    data,
    { entity: 'review', id, version: 1, choice, ...extra },
    actor,
    now,
  );
  if (!result) throw Error('not routed');
  return result.dataset as Data;
}
const task = (d: Data, id: string) => d.tasks.find((t) => t.task_id === id);
const project = (d: Data, id: string) => d.projects.find((p) => p.project_id === id);
const review = (d: Data, id: string) => d.reviews.find((r) => r.review_id === id);
const receipt = (d: Data, key: string) => d.autoEvidence!.find((r) => r.key === key);
const { makeView } = require('../upstream/server/core/view.cjs');
type View = { correctionData: { tasks: { id: string }[]; worklogs: { id: string }[] } };
const view = (d: Data) => (makeView({ persons: [], ...d }) as View).correctionData;
const visibleTasks = (d: Data) => view(d).tasks.map((t) => t.id);
const visibleLogs = (d: Data) => view(d).worklogs.map((w) => w.id);

describe('review answer effects', () => {
  it('progress: 진행 중 starts the plan, 취소 cancels, 계속 예정 renews the plan date', () => {
    const data = ledger();
    data.reviews.push(
      question('RV-p', 'progress', {
        subject_type: 'task',
        subject_id: 't-plan',
        source_group: 'consolidate:t-plan',
      }),
    );
    expect(task(answer(data, 'RV-p', '진행 중'), 't-plan')).toMatchObject({
      status: 'in_progress',
      plan_confirmed_at: now,
    });
    const cancelled = answer(data, 'RV-p', '취소');
    expect(task(cancelled, 't-plan')).toMatchObject({ status: 'cancelled' });
    expect(review(cancelled, 'RV-p')).toMatchObject({
      status: 'decided',
      decision: '취소',
      decided_by: actor,
      version: 2,
    });
    expect(cancelled.history.some((h) => h.entity_id === 't-plan' && h.actor_id === actor)).toBe(
      true,
    );
    expect(task(answer(data, 'RV-p', '계속 예정'), 't-plan')).toMatchObject({
      status: 'planned',
      plan_confirmed_at: now,
    });
    expect(classificationReviews(cancelled)).toEqual([]);
  });

  it('source-owner: 계획 문서 hides work only from the source group and returns empty tasks to planned', () => {
    const data = ledger();
    data.reviews.push(
      question('RV-src', 'source-owner', { subject_type: 'task', subject_id: 't-only' }),
    );
    const next = answer(data, 'RV-src', PLAN_ONLY);
    // Hidden, not deleted: releasing the answer shows the work again (D05).
    expect(next.worklogs).toHaveLength(4);
    expect(visibleLogs(next)).toEqual(['w-both', 'w-elsewhere']);
    expect(task(next, 't-only')).toMatchObject({ status: 'planned' });
    expect(task(next, 't-mixed')).toMatchObject({ status: 'in_progress' });
    expect(next.links.some((l) => l.target_id === 'w-only')).toBe(true);
    expect(review(next, 'RV-src')).toMatchObject({ status: 'decided', decision: PLAN_ONLY });
  });

  it('source-owner: 이 팀 업무 아님 hides rows only from the group and excludes its receipts', () => {
    const data = ledger();
    data.reviews.push(question('RV-src', 'source-owner'));
    const next = answer(data, 'RV-src', '이 팀 업무 아님');
    // Hidden, not deleted: the ledger keeps every row.
    expect(next.tasks).toHaveLength(4);
    expect(next.worklogs).toHaveLength(4);
    expect(visibleTasks(next)).toEqual(['t-plan', 't-mixed', 't-other']);
    expect(visibleLogs(next)).toEqual(['w-both', 'w-elsewhere']);
    expect(next.suppressions.some((s) => s.target_id === 't-only' && s.hidden === true)).toBe(true);
    expect(next.suppressions.some((s) => s.source_group === 'drive:plan' && !s.released_at)).toBe(
      true,
    );
    expect(receipt(next, 'drive:plan')).toMatchObject({ outcome: 'ignored', reason: 'not-team' });
    expect(receipt(next, 'drive:plan')!.reviewId).toBeUndefined();
    expect(receipt(next, 'drive:plan:activity:edit')).toMatchObject({
      outcome: 'ignored',
      reason: 'not-team',
    });
    expect(receipt(next, 'drive:other')).toMatchObject({ outcome: 'linked' });
  });

  it('이 팀 업무 아님 keeps outside or manual work visible, audits every change and is reversible', () => {
    const data = ledger();
    const link = (type: string, target: string, key: string) => ({
      link_id: `L-${type}-${target}-${key}`,
      target_type: type,
      target_id: target,
      evidence_key: key,
      evidence_type: 'source',
      status: 'confirmed',
      version: 1,
    });
    data.tasks.push(
      {
        task_id: 't-outside',
        project_id: 'p1',
        title: '외부 근거 작업',
        status: 'in_progress',
        version: 1,
      },
      {
        task_id: 't-manual',
        project_id: 'p1',
        title: '수동 작업',
        status: 'in_progress',
        version: 1,
      },
    );
    data.worklogs.push(
      {
        worklog_id: 'w-outside',
        task_id: 't-outside',
        title: '다른 출처 작업',
        performed_at: '2026-12-03',
        version: 1,
      },
      {
        worklog_id: 'w-manual',
        task_id: 't-manual',
        title: '직접 기록',
        performed_at: '2026-12-03',
        version: 1,
      },
    );
    data.links.push(
      link('task', 't-outside', 'drive:plan'),
      link('worklog', 'w-outside', 'drive:other'),
      link('task', 't-manual', 'drive:plan'),
    );
    data.reviews.push(question('RV-src', 'source-owner'));
    const next = answer(data, 'RV-src', '이 팀 업무 아님');
    expect(visibleTasks(next)).toEqual(
      expect.arrayContaining(['t-outside', 't-manual', 't-mixed']),
    );
    expect(visibleTasks(next)).not.toContain('t-only');
    expect(visibleLogs(next)).toEqual(expect.arrayContaining(['w-outside', 'w-manual', 'w-both']));
    // Kept rows lose only this group's evidence, as an audited human change.
    const rejected = next.links.find((l) => l.link_id === 'L-task-t-outside-drive:plan')!;
    expect(rejected).toMatchObject({ status: 'rejected', decided_by: actor });
    const audited = (entity: unknown) =>
      next.history.some((h) => h.entity_id === entity && h.actor_id === actor && h.reason);
    expect(audited(rejected.link_id)).toBe(true);
    for (const s of next.suppressions) expect(audited(s.suppression_id)).toBe(true);
    // Releasing the hide shows the rows again.
    const released = structuredClone(next);
    for (const s of released.suppressions) if (s.hidden) s.released_at = now;
    expect(visibleTasks(released)).toContain('t-only');
    expect(visibleLogs(released)).toContain('w-only');
  });

  it('계획 문서 audits its hiding suppressions', () => {
    const data = ledger();
    data.reviews.push(
      question('RV-src', 'source-owner', { subject_type: 'task', subject_id: 't-only' }),
    );
    const next = answer(data, 'RV-src', PLAN_ONLY);
    const byActor = (entity: unknown) =>
      next.history.filter((h) => h.entity_id === entity && h.actor_id === actor);
    expect(next.suppressions.some((s) => s.target_id === 'w-only' && s.hidden === true)).toBe(true);
    for (const s of next.suppressions) expect(byActor(s.suppression_id)).toHaveLength(1);
  });

  it('source-owner: 작성자의 실제 수행 keeps what was applied', () => {
    const data = ledger();
    data.reviews.push(question('RV-src', 'source-owner'));
    const next = answer(data, 'RV-src', '작성자의 실제 수행');
    expect(next.worklogs).toHaveLength(4);
    expect(receipt(next, 'drive:plan')).toMatchObject({ outcome: 'linked' });
  });

  it('attribution / new-project: move to a named project, create a new project, ignore, or apply a proposal', () => {
    const data = ledger();
    data.reviews.push(
      question('RV-a', 'attribution', {
        subject_type: 'task',
        subject_id: 't-only',
        choices: ['검색 서비스', '팀 게시판', '별도 업무'],
      }),
      question('RV-n', 'new-project', {
        proposed_project: '신규 과제',
        proposed_title: '신규 과제 기획',
        source_group: 'drive:new',
        basis_links: ['drive:new'],
        evidence: [
          {
            source_key: 'drive:new',
            kind: 'document',
            service: 'Google Drive',
            uri: 'https://drive.google.com/open?id=new',
            date: now,
          },
        ],
      }),
      question('RV-m', 'attribution', {
        subject_type: 'task',
        subject_id: 't-only',
        source_group: 'consolidate:t-only',
        proposed_action: { type: 'merge_tasks', ids: ['t-only'], into: 't-mixed' },
      }),
    );
    const moved = answer(data, 'RV-a', '다른 프로젝트', { project_id: 'p2' });
    expect(task(moved, 't-only')).toMatchObject({ project_id: 'p2' });

    const created = answer(data, 'RV-n', '새 프로젝트');
    const fresh = created.projects.find((p) => p.name === '신규 과제')!;
    const freshTask = created.tasks.find((t) => t.project_id === fresh.project_id)!;
    expect(freshTask).toMatchObject({ title: '신규 과제 기획' });
    expect(
      created.links.some(
        (l) =>
          l.target_id === freshTask.task_id &&
          l.evidence_key === 'drive:new' &&
          l.human_decision === true,
      ),
    ).toBe(true);

    const ignored = answer(data, 'RV-n', '무시');
    expect(
      ignored.suppressions.some((s) => (s.source_keys as string[]).includes('drive:new')),
    ).toBe(true);
    expect(ignored.tasks).toHaveLength(4);

    const merged = answer(data, 'RV-m', '기존 업무에 연결');
    expect(task(merged, 't-only')).toMatchObject({ merged_into: 't-mixed' });
    const kept = answer(data, 'RV-m', '별도 업무');
    expect(task(kept, 't-only')!.merged_into).toBeUndefined();
    expect(review(kept, 'RV-m')).toMatchObject({ status: 'decided' });

    expect(() => answer(data, 'RV-a', '아무 답')).toThrow();
  });

  it('completion: 완료 completes the task, 진행 중 keeps it in progress', () => {
    const data = ledger();
    data.reviews.push(
      question('RV-c', 'completion', { subject_type: 'task', subject_id: 't-other' }),
    );
    // The default completion day is the task's last work day (D09).
    expect(task(answer(data, 'RV-c', '완료'), 't-other')).toMatchObject({
      status: 'completed',
      completed_at: '2026-12-02',
    });
    expect(task(answer(data, 'RV-c', '진행 중'), 't-other')).toMatchObject({
      status: 'in_progress',
    });
  });

  it('close-project: 완료 closes, 계속 진행 activates, 보류 pauses', () => {
    const data = ledger();
    data.reviews.push(
      question('RV-x', 'close-project', {
        subject_type: 'project',
        subject_id: 'p1',
        source_group: 'consolidate:p1',
      }),
    );
    expect(project(answer(data, 'RV-x', '완료'), 'p1')).toMatchObject({
      state: 'closed',
      closed_at: now,
    });
    expect(project(answer(data, 'RV-x', '계속 진행'), 'p1')).toMatchObject({ state: 'active' });
    expect(project(answer(data, 'RV-x', '보류'), 'p1')).toMatchObject({ state: 'paused' });
  });

  it('bulk applies to source group', () => {
    const data = ledger();
    data.reviews.push(
      question('RV-src', 'source-owner'),
      question('RV-src2', 'source-owner', { basis_links: ['drive:plan:activity:edit'] }),
      question('RV-other-kind', 'attribution'),
      question('RV-other-group', 'source-owner', {
        source_group: 'drive:other',
        basis_links: ['drive:other'],
      }),
    );
    const next = answer(data, 'RV-src', '계획일 뿐');
    expect(review(next, 'RV-src2')).toMatchObject({ status: 'decided', decision: PLAN_ONLY });
    expect(review(next, 'RV-other-kind')).toMatchObject({ status: 'open' });
    expect(review(next, 'RV-other-group')).toMatchObject({ status: 'open' });
    // Retroactive: work already applied from the group, not just the question's basis.
    expect(visibleLogs(next)).not.toContain('w-plan-mixed');
  });

  it('rejects a stale version and a choice outside the question', () => {
    const data = ledger();
    data.reviews.push(
      question('RV-c', 'completion', { subject_type: 'task', subject_id: 't-other' }),
    );
    expect(() =>
      resolveClassification(
        data,
        { entity: 'review', id: 'RV-c', version: 2, choice: '완료' },
        actor,
        now,
      ),
    ).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => answer(data, 'RV-c', '보류')).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('lists question kind, choices and up to three evidence references', () => {
    const data = ledger();
    const evidence = ['plan', 'other', 'a', 'b'].map((k) => ({
      source_key: 'drive:' + k,
      service: 'Google Drive',
      uri: 'https://drive.google.com/open?id=' + k,
    }));
    data.reviews.push(question('RV-src', 'source-owner', { evidence }));
    const [listed] = classificationReviews(data);
    expect(listed).toMatchObject({
      questionKind: 'source-owner',
      choices: ['작성자의 실제 수행', PLAN_ONLY, '이 팀 업무 아님'],
    });
    expect(listed.evidence).toEqual([
      { title: '주간 계획 시트', url: 'https://drive.google.com/open?id=plan' },
      { title: '개편 시안', url: 'https://drive.google.com/open?id=other' },
      { title: 'Google Drive', url: '' },
    ]);
  });
});

describe('answer survives rejudgment', () => {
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
  const reply = (value: object) =>
    send.mockResolvedValueOnce(
      Response.json({ done: true, message: { content: JSON.stringify(value) } }),
    );
  const sheet: Evidence = {
    key: 'drive:plansheet',
    revision: '1',
    title: '개인 주간 계획',
    text: '공지 초안을 작성했다. 다음 주 공지 게시 예정.',
    url: 'https://drive.google.com/open?id=plansheet',
    date: '2026-12-01T02:00:00Z',
    service: 'Google Drive',
    actor: '민수',
  };
  const proof = { ref: 0, quote: '공지 초안을 작성했다' };
  const action: TaskDecision = {
    projectId: 'existing',
    proofs: [proof],
    confidence: 0.95,
    title: '팀 공지 게시',
    summary: '공지 초안을 준비함',
    category: '기획·설계',
    work: [{ title: '공지 초안 작성', summary: '초안을 씀', proof }],
  };
  const ownerQuestion = {
    kind: 'source-owner',
    title: '주간 계획의 성격',
    summary: '이 시트는 실제 수행 기록인가요?',
    proofs: [proof],
    choices: ['작성자의 실제 수행', '계획일 뿐', '이 팀 업무 아님'],
  };
  const empty = () => ({
    projects: [{ project_id: 'existing', name: '팀 게시판', kind: 'core' }],
    tasks: [],
    persons: [],
    worklogs: [],
    sources: [],
    sourceEvents: [],
    runs: [],
    reviews: [],
    links: [],
    history: [],
    suppressions: [],
  });

  it('keeps 계획일 뿐 and 이 팀 업무 아님 after the same source is judged again', async () => {
    reply({ tasks: [action], ignored: [], questions: [ownerQuestion] });
    const first = (await judgeTeam(empty(), [sheet])) as Data;
    expect(first.worklogs).toHaveLength(1);
    const [open] = classificationReviews(first);
    expect(open.questionKind).toBe('source-owner');

    const planOnly = resolveClassification(
      first,
      { entity: 'review', id: open.id, version: 1, choice: '계획일 뿐' },
      actor,
      now,
    )!.dataset as Data;
    expect(visibleLogs(planOnly)).toHaveLength(0);
    expect(planOnly.tasks[0]).toMatchObject({ status: 'planned', planned_judged_at: now });
    // A new revision and a new activity record from the same file, summarized differently.
    const edit = {
      ...sheet,
      key: 'drive:plansheet:activity:edit',
      revision: '1',
      date: '2026-12-02T02:00:00Z',
    };
    reply({
      tasks: [{ ...action, work: [{ title: '공지 초안 보완', summary: '초안을 다듬음', proof }] }],
      ignored: [],
      questions: [{ ...ownerQuestion, proofs: [{ ref: 1, quote: '공지 초안을 작성했다' }] }],
    });
    const again = (await judgeTeam(planOnly, [{ ...sheet, revision: '2' }, edit])) as Data;
    expect(send.mock.calls.length).toBe(2);
    expect(visibleLogs(again)).toHaveLength(0);
    expect(again.tasks[0]).toMatchObject({ status: 'planned' });
    expect(classificationReviews(again)).toEqual([]);

    const notTeam = resolveClassification(
      first,
      { entity: 'review', id: open.id, version: 1, choice: '이 팀 업무 아님' },
      actor,
      now,
    )!.dataset as Data;
    expect(visibleTasks(notTeam)).toHaveLength(0);
    const calls = send.mock.calls.length;
    const later = await judgeTeam(notTeam, [
      { ...sheet, revision: '3' },
      { ...sheet, key: 'drive:plansheet:activity:edit', revision: '1' },
    ]);
    expect(send.mock.calls.length).toBe(calls);
    expect(visibleTasks(later as Data)).toHaveLength(0);
  });

  it('keeps an answer about a whole sheet file in force for its tabs', async () => {
    const data = empty();
    data.suppressions.push({
      suppression_id: 'S-old',
      scope: 'source',
      human_decision: true,
      released_at: null,
      source_keys: ['drive:plansheet'],
      source_group: 'drive:plansheet',
      target_type: 'review',
      target_id: 'RV-old',
    } as never);
    const tab = { ...sheet, key: 'drive:plansheet:tab:7:A1' };
    reply({ tasks: [action], ignored: [], questions: [] });
    const out = (await judgeTeam(data, [tab])) as Data;
    expect(send).not.toHaveBeenCalled();
    expect(out.tasks).toHaveLength(0);
  });

  it('applies an answered attribution to new evidence from the same group', async () => {
    const base = {
      ...empty(),
      projects: [
        { project_id: 'existing', name: '팀 게시판', kind: 'core' },
        { project_id: 'search', name: '검색 서비스', kind: 'core' },
      ],
    };
    const ask = {
      kind: 'attribution',
      title: '공지 초안 작성',
      summary: '어느 프로젝트의 업무인가요?',
      proofs: [proof],
      choices: ['팀 게시판', '검색 서비스'],
    };
    reply({ tasks: [], ignored: [], questions: [ask] });
    const first = (await judgeTeam(base, [sheet])) as Data;
    const [open] = classificationReviews(first);
    // The model's project-name choices are replaced by the kind's fixed answers (D03).
    expect(open.choices).toEqual(['기존 업무에 연결', '다른 프로젝트', '별도 업무']);
    const answered = resolveClassification(
      first,
      { entity: 'review', id: open.id, version: 1, choice: '다른 프로젝트', project_id: 'search' },
      actor,
      now,
    )!.dataset as Data;
    const placed = answered.tasks.find((t) => t.project_id === 'search')!;
    expect(placed).toMatchObject({ title: '공지 초안 작성' });
    expect(answered.autoEvidence!.find((r) => r.key === sheet.key)).toMatchObject({
      outcome: 'linked',
    });

    const edit = {
      ...sheet,
      key: 'drive:plansheet:activity:edit',
      revision: '1',
      date: '2026-12-02T02:00:00Z',
    };
    reply({ tasks: [], ignored: [], questions: [ask] });
    const again = (await judgeTeam(answered, [sheet, edit])) as Data;
    expect(send).toHaveBeenCalledTimes(2);
    expect(again.autoEvidence!.find((r) => r.key === edit.key)).toMatchObject({
      outcome: 'linked',
    });
    expect(again.autoEvidence!.find((r) => r.key === edit.key)!.reviewId).toBeUndefined();
    expect(
      again.links.some(
        (l) =>
          l.target_id === placed.task_id && l.evidence_key === edit.key && l.status === 'confirmed',
      ),
    ).toBe(true);
    expect(classificationReviews(again)).toEqual([]);
  });
});
