// Review box decisions D01-D05, D09, D14 and the closing question (2026-12-24).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '../autoJudgment';

const model = vi.hoisted(() => vi.fn());
const judge = vi.hoisted(() => vi.fn());
vi.mock('../autoJudgmentModel', async (original) => ({
  ...(await original<typeof import('../autoJudgmentModel')>()),
  requestModel: model,
  requestJudgment: judge,
}));
const { judgeTeam } = await import('../autoJudgment');
const { classificationReviews, resolveClassification } = await import('../autoJudgmentReview');
const { closeCandidates, consolidate } = await import('../consolidate');
const { sourceGroup, sourceGroups, canonicalChoice } = await import('../judgmentOutcome');
const { autoActionItems, hiddenSources, releaseHidden, undoAutoAction } = await import(
  '../reviewUndo'
);
const { makeView } = require('../upstream/server/core/view.cjs');

type Row = Record<string, unknown>;
type Data = Record<string, Row[]> & { autoEvidence?: Row[]; autoActions?: Row[] };
const now = '2026-12-09T03:00:00.000Z';
const actor = 'user-a';
const tabA = 'drive:sheet:tab:111:A1';
const tabA2 = 'drive:sheet:tab:111:A9';
const tabB = 'drive:sheet:tab:222:A1';

const link = (type: string, target: string, key: string) => ({
  link_id: `L-${type}-${target}-${key}`,
  target_type: type,
  target_id: target,
  evidence_key: key,
  evidence_type: 'source',
  status: 'confirmed',
  version: 1,
});
const task = (id: string, extra: Row = {}) => ({
  task_id: id,
  project_id: 'p1',
  title: '태스크 ' + id,
  status: 'in_progress',
  version: 1,
  ...extra,
});
const log = (id: string, taskId: string, day: string) => ({
  worklog_id: id,
  task_id: taskId,
  title: '작업 ' + id,
  performed_at: day + 'T02:00:00Z',
  version: 1,
});

function ledger(): Data {
  return {
    projects: [
      { project_id: 'p1', name: '팀 게시판', kind: 'core', lifecycle: 'oneoff', state: 'active' },
      { project_id: 'p2', name: '검색 서비스', kind: 'core', lifecycle: 'ongoing', state: 'active' },
    ],
    tasks: [task('t-a'), task('t-b'), task('t-plan', { status: 'planned', assigned_at: '2026-11-20' })],
    worklogs: [log('w-a', 't-a', '2026-12-01'), log('w-b', 't-b', '2026-12-02')],
    sources: [],
    sourceEvents: [],
    links: [
      link('task', 't-a', tabA),
      link('worklog', 'w-a', tabA2),
      link('task', 't-b', tabB),
      link('worklog', 'w-b', tabB),
    ],
    reviews: [],
    runs: [],
    history: [],
    suppressions: [],
    persons: [],
    autoEvidence: [],
  };
}

function question(id: string, kind: string, extra: Row = {}): Row {
  return {
    review_id: id,
    kind: 'classification',
    question_kind: kind,
    choices: ['모델이 쓴 선택지', '다른 선택지'],
    source_group: sourceGroup(tabA),
    subject_type: 'team',
    subject_id: null,
    proposed_title: '질문 ' + id,
    proposal: '확인해 주세요.',
    team_safe: true,
    status: 'open',
    version: 1,
    basis_links: [tabA],
    evidence: [{ source_key: tabA, service: 'Google Drive', date: '2026-12-03T01:00:00Z' }],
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
const find = (d: Data, table: string, key: string, id: string) =>
  d[table].find((r) => r[key] === id)!;
type View = { correctionData: { tasks: { id: string }[]; worklogs: { id: string }[] } };
const view = (d: Data) => (makeView({ ...d }) as View).correctionData;
const visibleTasks = (d: Data) => view(d).tasks.map((t) => t.id);
const visibleLogs = (d: Data) => view(d).worklogs.map((w) => w.id);

describe('D01 progress answer 진행 중', () => {
  it('marks the plan under way and restarts the seven-day check', () => {
    const data = ledger();
    data.reviews.push(
      question('RV-p', 'progress', {
        subject_type: 'task',
        subject_id: 't-plan',
        source_group: 'consolidate:t-plan',
      }),
    );
    const next = answer(data, 'RV-p', '진행 중');
    expect(find(next, 'tasks', 'task_id', 't-plan')).toMatchObject({
      status: 'in_progress',
      plan_confirmed_at: now,
    });
    const screen = require('../../../../public/ax-manager/model.js');
    // The screen shows it as active instead of a question that stays open.
    expect(
      screen.taskState(
        { status: 'in_progress', assignedAt: '2026-11-20', planConfirmedAt: now, subtasks: [] },
        '2026-12-20',
      ),
    ).toBe('active');
  });
});

describe('D02 proposal choices', () => {
  const proposal = (id: string, type: string, extra: Row = {}) =>
    question(id, type === 'merge_projects' ? 'new-project' : 'attribution', {
      subject_type: 'task',
      subject_id: 't-a',
      source_group: 'consolidate:t-a',
      proposed_action: { type, ids: ['t-a'], into: type === 'move_task' ? 'p2' : 't-b', title: '새 이름', summary: '요약' },
      ...extra,
    });

  it('lists accept and keep choices for each proposal type', () => {
    const data = ledger();
    data.reviews.push(
      proposal('RV-m', 'merge_tasks'),
      proposal('RV-v', 'move_task'),
      proposal('RV-r', 'rename_task'),
      question('RV-pm', 'new-project', {
        subject_type: 'project',
        subject_id: 'p1',
        source_group: 'consolidate:p1',
        proposed_action: { type: 'merge_projects', ids: ['p1'], into: 'p2' },
      }),
    );
    const choices = Object.fromEntries(classificationReviews(data).map((r) => [r.id, r.choices]));
    expect(choices).toEqual({
      'RV-m': ['합치기', '따로 두기'],
      'RV-v': ['옮기기', '그대로 두기'],
      'RV-r': ['이름 바꾸기', '그대로 두기'],
      'RV-pm': ['합치기', '따로 두기'],
    });
  });

  it('accepts or keeps with the new labels and keeps the meaning of old labels', () => {
    const data = ledger();
    data.reviews.push(proposal('RV-m', 'merge_tasks'), proposal('RV-v', 'move_task'));
    expect(find(answer(data, 'RV-m', '합치기'), 'tasks', 'task_id', 't-a').merged_into).toBe('t-b');
    expect(find(answer(data, 'RV-m', '따로 두기'), 'tasks', 'task_id', 't-a').merged_into).toBeUndefined();
    expect(find(answer(data, 'RV-v', '옮기기'), 'tasks', 'task_id', 't-a').project_id).toBe('p2');
    expect(find(answer(data, 'RV-v', '그대로 두기'), 'tasks', 'task_id', 't-a').project_id).toBe('p1');
    // An answer sent from a page with the old buttons.
    const old = answer(data, 'RV-m', '기존 업무에 연결');
    expect(find(old, 'tasks', 'task_id', 't-a').merged_into).toBe('t-b');
    expect(find(old, 'reviews', 'review_id', 'RV-m')).toMatchObject({ decision: '합치기' });
    expect(find(answer(data, 'RV-v', '다른 프로젝트'), 'tasks', 'task_id', 't-a').project_id).toBe('p2');
  });

  it('asks a low-confidence proposal with its own choices', async () => {
    model.mockReset();
    model.mockResolvedValue({
      actions: [{ type: 'move_task', ids: ['t-a'], into: 'p2', confidence: 0.5, reason: '목표가 다름' }],
    });
    const out = (await consolidate(ledger() as unknown as Snapshot, ['p1'], now, false)) as unknown as Data;
    const asked = out.reviews.find((r) => r.status === 'open')!;
    expect(asked.choices).toEqual(['옮기기', '그대로 두기']);
  });
});

describe('D03 fixed choices per kind', () => {
  it('shows the kind choices instead of stored model choices and rejects other answers clearly', () => {
    const data = ledger();
    data.reviews.push(question('RV-c', 'completion', { subject_type: 'task', subject_id: 't-a' }));
    expect(classificationReviews(data)[0].choices).toEqual(['완료', '진행 중']);
    expect(() => answer(data, 'RV-c', '모델이 쓴 선택지')).toThrow(
      expect.objectContaining({ status: 400, message: expect.stringContaining('완료, 진행 중') }),
    );
  });

  it('maps old labels only where they kept their meaning', () => {
    expect(canonicalChoice('close-project', undefined, '완료')).toBe('종료');
    expect(canonicalChoice('source-owner', undefined, '계획일 뿐')).toBe('계획 문서(작업으로 세지 않음)');
    expect(canonicalChoice('completion', undefined, '종료')).toBeNull();
    expect(canonicalChoice('attribution', undefined, '검색 서비스')).toBeNull();
  });
});

describe('D04 이 팀 업무 아님 by sheet tab', () => {
  it('groups a sheet tab apart from the file and its other tabs', () => {
    expect(sourceGroup(tabA)).toBe('drive:sheet:tab:111');
    expect(sourceGroup('drive:sheet:activity:2026-12-01')).toBe('drive:sheet');
    expect(sourceGroups(tabA)).toEqual(['drive:sheet:tab:111', 'drive:sheet']);
    expect(sourceGroup('github:pr:1')).toBe('github:pr:1');
  });

  it('hides only the answered tab, says so before answering, and an admin can show it again', () => {
    const data = ledger();
    data.reviews.push(question('RV-src', 'source-owner'));
    const [card] = classificationReviews(data);
    expect(card.impact).toEqual({ notTeam: { tasks: 1, worklogs: 1 }, planOnly: { worklogs: 1 } });
    const next = answer(data, 'RV-src', '이 팀 업무 아님');
    expect(visibleTasks(next)).toEqual(['t-b', 't-plan']);
    expect(visibleLogs(next)).toEqual(['w-b']);
    expect(next.suppressions.find((s) => s.target_type === 'review')).toMatchObject({
      source_group: 'drive:sheet:tab:111',
    });

    const [hidden] = hiddenSources(next);
    expect(hidden).toMatchObject({ id: 'RV-src', tasks: 1, worklogs: 1, answer: '이 팀 업무 아님' });
    const release = { entity: 'hidden', op: 'release', id: 'RV-src', version: hidden.version };
    expect(() => releaseHidden(next, release, 'member', now, 'member')).toThrow(
      expect.objectContaining({ status: 403 }),
    );
    const shown = releaseHidden(next, release, 'admin-1', now, 'admin')!.dataset as Data;
    expect(visibleTasks(shown)).toEqual(['t-a', 't-b', 't-plan']);
    expect(visibleLogs(shown)).toEqual(['w-a', 'w-b']);
    expect(shown.suppressions.every((s) => s.released_at)).toBe(true);
    expect(find(shown, 'reviews', 'review_id', 'RV-src')).toMatchObject({ released_at: now });
    expect(hiddenSources(shown)).toEqual([]);
    expect(shown.history.filter((h) => h.actor_id === 'admin-1').length).toBeGreaterThan(0);
  });

  it('narrows a question asked while tabs shared the file group', () => {
    const data = ledger();
    data.reviews.push(question('RV-old', 'source-owner', { source_group: 'drive:sheet' }));
    const next = answer(data, 'RV-old', '이 팀 업무 아님');
    expect(visibleTasks(next)).toContain('t-b');
  });
});

describe('D05 계획 문서', () => {
  it('hides the work instead of deleting it and blocks only the tab', () => {
    const data = ledger();
    data.reviews.push(question('RV-src', 'source-owner', { subject_type: 'task', subject_id: 't-a' }));
    const next = answer(data, 'RV-src', '계획 문서(작업으로 세지 않음)');
    expect(next.worklogs.map((w) => w.worklog_id)).toEqual(['w-a', 'w-b']);
    expect(visibleLogs(next)).toEqual(['w-b']);
    expect(find(next, 'tasks', 'task_id', 't-a')).toMatchObject({ status: 'planned' });
    expect(next.suppressions.find((s) => s.scope === 'work')).toMatchObject({
      source_group: 'drive:sheet:tab:111',
    });
    expect(hiddenSources(next)[0]).toMatchObject({ answer: '계획 문서(작업으로 세지 않음)', worklogs: 1 });
    // The old label still means the same.
    const old = answer(data, 'RV-src', '계획일 뿐');
    expect(visibleLogs(old)).toEqual(['w-b']);
  });
});

describe('D09 completion day', () => {
  const ask = (data: Data, taskId: string) =>
    data.reviews.push(question('RV-c', 'completion', { subject_type: 'task', subject_id: taskId }));

  it('uses the last work day, then the evidence date, then the answer day', () => {
    const data = ledger();
    data.worklogs.push(log('w-a2', 't-a', '2026-12-05'));
    ask(data, 't-a');
    expect(find(answer(data, 'RV-c', '완료'), 'tasks', 'task_id', 't-a').completed_at).toBe('2026-12-05');

    const noWork = ledger();
    ask(noWork, 't-plan');
    expect(find(answer(noWork, 'RV-c', '완료'), 'tasks', 'task_id', 't-plan').completed_at).toBe('2026-12-03');

    const nothing = ledger();
    ask(nothing, 't-plan');
    nothing.reviews[0].evidence = [];
    expect(find(answer(nothing, 'RV-c', '완료'), 'tasks', 'task_id', 't-plan').completed_at).toBe('2026-12-09');
  });
});

describe('close question', () => {
  it('answers 종료 and keeps 완료 from old buttons', () => {
    const data = ledger();
    data.reviews.push(
      question('RV-x', 'close-project', { subject_type: 'project', subject_id: 'p1', source_group: 'consolidate:p1' }),
    );
    expect(classificationReviews(data)[0].choices).toEqual(['종료', '계속 진행', '보류']);
    expect(find(answer(data, 'RV-x', '종료'), 'projects', 'project_id', 'p1')).toMatchObject({ state: 'closed' });
    expect(find(answer(data, 'RV-x', '완료'), 'projects', 'project_id', 'p1')).toMatchObject({ state: 'closed' });
  });

  it('never proposes closing a 본부 프로젝트', () => {
    const data = ledger();
    data.projects[0].kind = 'hq';
    for (const t of data.tasks) t.status = 'completed';
    const out = closeCandidates(data as unknown as Snapshot, now) as unknown as Data;
    expect(out.reviews).toHaveLength(0);
    expect(find(out, 'projects', 'project_id', 'p1').state).toBe('active');
  });
});

describe('D14 automatic consolidation', () => {
  beforeEach(() => model.mockReset());
  const run = async (actions: Row[]) => {
    model.mockResolvedValue({ actions });
    return (await consolidate(ledger() as unknown as Snapshot, ['p1'], now, false)) as unknown as Data;
  };

  it('records the reason, lists the change and undoes a move once', async () => {
    const out = await run([{ type: 'move_task', ids: ['t-a'], into: 'p2', confidence: 0.9, reason: '검색 목표의 일' }]);
    expect(find(out, 'tasks', 'task_id', 't-a').project_id).toBe('p2');
    expect(out.history.some((h) => h.entity_id === 't-a' && String(h.reason).includes('검색 목표의 일'))).toBe(true);
    const [item] = autoActionItems(out);
    expect(item).toMatchObject({ reason: '검색 목표의 일', undoable: true });
    expect(item.title).toContain('태스크 이동');

    const undone = undoAutoAction(out, { entity: 'auto-action', op: 'undo', id: item.id }, actor, now)!
      .dataset as Data;
    expect(find(undone, 'tasks', 'task_id', 't-a').project_id).toBe('p1');
    expect(autoActionItems(undone)).toEqual([]);
    // The next round neither applies nor asks the same proposal again.
    model.mockResolvedValue({
      actions: [{ type: 'move_task', ids: ['t-a'], into: 'p2', confidence: 0.9, reason: '검색 목표의 일' }],
    });
    const again = (await consolidate(undone as unknown as Snapshot, ['p1'], now, false)) as unknown as Data;
    expect(find(again, 'tasks', 'task_id', 't-a').project_id).toBe('p1');
    expect(again.reviews.filter((r) => r.status === 'open')).toHaveLength(0);
  });

  it('undoes a rename and lists a merge without undo', async () => {
    const out = await run([
      { type: 'rename_task', ids: ['t-a'], title: '게시판 개편', summary: '개편', confidence: 0.9, reason: '결과 이름' },
      { type: 'merge_tasks', ids: ['t-plan'], into: 't-b', confidence: 0.9, reason: '같은 결과' },
    ]);
    const items = autoActionItems(out);
    const rename = items.find((i) => i.title.startsWith('이름 변경'))!;
    const merge = items.find((i) => i.title.startsWith('태스크 합치기'))!;
    expect(merge.undoable).toBe(false);
    expect(() => undoAutoAction(out, { entity: 'auto-action', op: 'undo', id: merge.id }, actor, now)).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    const undone = undoAutoAction(out, { entity: 'auto-action', op: 'undo', id: rename.id }, actor, now)!
      .dataset as Data;
    expect(find(undone, 'tasks', 'task_id', 't-a').title).toBe('태스크 t-a');
  });
});

// Review fixes after the D01-D15 code review (2026-12-24).
const { moveTask, renameTask } = await import('../projectOps');
const { judgment } = await import('../autoJudgmentModel');
const later = '2026-12-10T03:00:00.000Z';
const release = (d: Data, id: string) =>
  releaseHidden(d, { entity: 'hidden', op: 'release', id, version: 2 }, 'admin-1', later, 'admin')!
    .dataset as Data;
const undo = (d: Data, id: string) =>
  undoAutoAction(d, { entity: 'auto-action', op: 'undo', id }, actor, later)!.dataset as Data;
// One new sheet row judged with a source-owner question about it.
async function judgeRow(data: Data, key: string) {
  judge.mockReset();
  judge.mockResolvedValue({
    tasks: [],
    ignored: [],
    questions: [
      {
        kind: 'source-owner',
        title: '새 행의 성격',
        summary: '실제 수행 기록인가요?',
        proofs: [{ ref: 0, quote: '새 행을 작성했다' }],
      },
    ],
  });
  const row = {
    key,
    revision: '1',
    title: '팀 시트',
    text: '새 행을 작성했다.',
    url: 'https://drive.google.com/open?id=sheet',
    date: '2026-12-10T01:00:00Z',
    service: 'Google Drive',
    actor: '민수',
  };
  const out = (await judgeTeam(data, [row])) as Data;
  return (out.autoEvidence ?? []).find((r) => r.key === key);
}

describe('fix 1: showing an answer again releases the questions answered with it', () => {
  it('releases sibling questions so new rows of the tab are asked again', async () => {
    const data = ledger();
    data.reviews.push(
      question('RV-1', 'source-owner'),
      question('RV-2', 'source-owner', {
        basis_links: [tabA2],
        evidence: [{ source_key: tabA2, service: 'Google Drive', date: '2026-12-03T01:00:00Z' }],
      }),
    );
    const next = answer(data, 'RV-1', '이 팀 업무 아님');
    expect(find(next, 'reviews', 'review_id', 'RV-2')).toMatchObject({ answer: '이 팀 업무 아님' });
    const shown = release(next, 'RV-1');
    expect(find(shown, 'reviews', 'review_id', 'RV-2')).toMatchObject({ released_at: later });
    expect(hiddenSources(shown)).toEqual([]);
    const receipt = await judgeRow(shown, 'drive:sheet:tab:111:B2');
    expect(receipt).toMatchObject({ outcome: 'question' });
  });
});

describe('fix 2: an old file question answered for one tab covers only that tab', () => {
  it('stores the narrowed group so other tabs of the file are asked again', async () => {
    const data = ledger();
    data.reviews.push(question('RV-old', 'source-owner', { source_group: 'drive:sheet' }));
    const next = answer(data, 'RV-old', '이 팀 업무 아님');
    expect(find(next, 'reviews', 'review_id', 'RV-old').source_group).toBe('drive:sheet:tab:111');
    const other = await judgeRow(next, 'drive:sheet:tab:222:A7');
    expect(other).toMatchObject({ outcome: 'question' });
    // The answered tab stays excluded.
    const same = await judgeRow(next, 'drive:sheet:tab:111:B2');
    expect(same?.outcome).not.toBe('question');
  });
});

describe('fix 3: showing 계획 문서 again restores the task state', () => {
  const plan = () => {
    const data = ledger();
    data.tasks.push(task('t-done', { status: 'completed', completed_at: '2026-12-02' }));
    data.worklogs.push(log('w-d', 't-done', '2026-12-02'));
    data.links.push(link('worklog', 'w-d', 'drive:sheet:tab:111:C3'));
    data.reviews.push(question('RV-src', 'source-owner', { subject_type: 'task', subject_id: 't-a' }));
    return answer(data, 'RV-src', '계획 문서(작업으로 세지 않음)');
  };

  it('leaves a completed task completed', () => {
    expect(find(plan(), 'tasks', 'task_id', 't-done')).toMatchObject({ status: 'completed' });
  });

  it('puts back the status and plan reason the answer changed', () => {
    const next = plan();
    expect(find(next, 'tasks', 'task_id', 't-a')).toMatchObject({ status: 'planned' });
    const shown = release(next, 'RV-src');
    const t = find(shown, 'tasks', 'task_id', 't-a');
    expect(t.status).toBe('in_progress');
    expect(t.planned_reason ?? null).toBeNull();
    expect(t.planned_judged_at ?? null).toBeNull();
  });

  it('keeps a field a person changed after the answer', () => {
    const next = plan();
    const t = find(next, 'tasks', 'task_id', 't-a');
    next.history.push({
      change_id: 'H-person',
      entity_type: 'tasks',
      entity_id: 't-a',
      actor_id: 'user-b',
      applied_at: '2026-12-09T05:00:00.000Z',
      result: 'applied',
      before: { planned_reason: t.planned_reason },
      after: { planned_reason: '사람이 쓴 사유' },
      reason: 'human correction update',
    });
    t.planned_reason = '사람이 쓴 사유';
    const restored = find(release(next, 'RV-src'), 'tasks', 'task_id', 't-a');
    expect(restored).toMatchObject({ status: 'in_progress', planned_reason: '사람이 쓴 사유' });
  });
});

describe('fix 4: an older hiding by another member is not released', () => {
  it('matches legacy hidden rows only by the answer time', () => {
    const data = ledger();
    data.tasks.push(task('t-x'));
    data.links.push(link('task', 't-x', tabA));
    data.suppressions.push(
      { suppression_id: 'S-other', target_type: 'task', target_id: 't-x', hidden: true, scope: 'source', released_at: null },
    );
    data.history.push({
      change_id: 'H-other',
      entity_type: 'suppressions',
      entity_id: 'S-other',
      actor_id: 'user-b',
      applied_at: '2026-11-01T00:00:00.000Z',
      before: null,
      after: { hidden: true },
      reason: '검토 답변: 이 팀 업무 아님',
    });
    data.reviews.push(question('RV-src', 'source-owner'));
    const next = answer(data, 'RV-src', '이 팀 업무 아님');
    // A legacy row hidden by this answer (no origin) is still released.
    next.suppressions.push({ suppression_id: 'S-own', target_type: 'task', target_id: 't-x', hidden: true, released_at: null });
    next.history.push({ change_id: 'H-own', entity_type: 'suppressions', entity_id: 'S-own', actor_id: actor, applied_at: now, before: null, after: {} });
    const shown = release(next, 'RV-src');
    expect(find(shown, 'suppressions', 'suppression_id', 'S-other').released_at).toBeNull();
    expect(find(shown, 'suppressions', 'suppression_id', 'S-own').released_at).toBe(later);
    expect(visibleTasks(shown)).not.toContain('t-x');
  });
});

describe('fix 6: an automatic change is applied once and never over a person', () => {
  beforeEach(() => model.mockReset());
  const rename = { type: 'rename_task', ids: ['t-a'], title: '게시판 개편', summary: '개편', confidence: 0.9, reason: '결과 이름' };

  it('does not list the same change twice', async () => {
    model.mockResolvedValue({ actions: [rename] });
    const once = (await consolidate(ledger() as unknown as Snapshot, ['p1'], now, false)) as unknown as Data;
    const twice = (await consolidate(once as unknown as Snapshot, ['p1'], later, false)) as unknown as Data;
    expect(twice.autoActions).toHaveLength(1);
  });

  it('asks instead of moving a task a person placed', async () => {
    const data = ledger();
    find(data, 'tasks', 'task_id', 't-a').project_id = 'p2';
    const placed = moveTask(data as unknown as Snapshot, 't-a', 'p1', actor, now) as unknown as Data;
    model.mockResolvedValue({
      actions: [{ type: 'move_task', ids: ['t-a'], into: 'p2', confidence: 0.9, reason: '검색 목표의 일' }],
    });
    const out = (await consolidate(placed as unknown as Snapshot, ['p1'], later, false)) as unknown as Data;
    expect(find(out, 'tasks', 'task_id', 't-a').project_id).toBe('p1');
    expect(out.autoActions ?? []).toHaveLength(0);
    const [q] = out.reviews.filter((r) => r.status === 'open');
    expect(q).toMatchObject({ subject_id: 't-a', proposed_action: { type: 'move_task', into: 'p2' } });
    expect(classificationReviews(out).find((r) => r.id === q.review_id)?.choices).toEqual(['옮기기', '그대로 두기']);
  });
});

describe('fix 7: undoing an automatic change', () => {
  beforeEach(() => model.mockReset());
  const auto = async (data: Data, action: Row) => {
    model.mockResolvedValue({ actions: [action] });
    const out = (await consolidate(data as unknown as Snapshot, ['p1'], now, false)) as unknown as Data;
    return { out, id: autoActionItems(out)[0].id };
  };
  const rename = { type: 'rename_task', ids: ['t-a'], title: '게시판 개편', summary: '개편', confidence: 0.9, reason: '결과 이름' };

  it('puts the summary back only when nobody changed it since', async () => {
    const base = ledger();
    find(base, 'tasks', 'task_id', 't-a').summary = '원래 요약';
    const { out, id } = await auto(base, rename);
    expect(find(undo(out, id), 'tasks', 'task_id', 't-a')).toMatchObject({ title: '태스크 t-a', summary: '원래 요약' });

    const edited = structuredClone(out);
    find(edited, 'tasks', 'task_id', 't-a').summary = '사람 요약';
    expect(find(undo(edited, id), 'tasks', 'task_id', 't-a')).toMatchObject({ title: '태스크 t-a', summary: '사람 요약' });
  });

  it('answers 409 when the original project was merged away', async () => {
    const { out, id } = await auto(ledger(), {
      type: 'move_task', ids: ['t-a'], into: 'p2', confidence: 0.9, reason: '검색 목표의 일',
    });
    find(out, 'projects', 'project_id', 'p1').merged_into = 'p2';
    expect(() => undo(out, id)).toThrow(
      expect.objectContaining({ status: 409, message: expect.stringContaining('합쳐') }),
    );
  });
});

describe('fix 8: a 본부 프로젝트 the system moved to closing', () => {
  const hq = (actorId: string) => {
    const data = ledger();
    Object.assign(data.projects[0], { kind: 'hq', state: 'closing' });
    data.history.push({
      change_id: 'H-close',
      entity_type: 'projects',
      entity_id: 'p1',
      actor_id: actorId,
      applied_at: '2026-12-01T00:00:00.000Z',
      result: 'applied',
      before: { state: 'active' },
      after: { state: 'closing' },
      reason: '프로젝트 상태 변경',
    });
    data.reviews.push(
      question('RV-x', 'close-project', { subject_type: 'project', subject_id: 'p1', source_group: 'consolidate:p1' }),
    );
    return closeCandidates(data as unknown as Snapshot, now) as unknown as Data;
  };

  it('returns to active and its closing question is settled', () => {
    const out = hq('system');
    expect(find(out, 'projects', 'project_id', 'p1').state).toBe('active');
    expect(find(out, 'reviews', 'review_id', 'RV-x')).toMatchObject({ status: 'resolved', decision: '근거 확인' });
  });

  it('keeps a state a person set', () => {
    const out = hq('user-b');
    expect(find(out, 'projects', 'project_id', 'p1').state).toBe('closing');
    expect(find(out, 'reviews', 'review_id', 'RV-x').status).toBe('open');
  });
});

describe('fix 11 and 12: model choices and old rename answers', () => {
  it('accepts a question whose ignored choices are long', () => {
    const parsed = judgment.safeParse({
      tasks: [],
      ignored: [],
      questions: [
        {
          kind: 'source-owner',
          title: '시트의 성격',
          summary: '확인해 주세요.',
          proofs: [{ ref: 0, quote: '작성했다' }],
          choices: ['가'.repeat(200), '나', '다', '라', '마'],
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('keeps the old rename answers: 기존 업무에 연결 and 다른 프로젝트 accepted it', () => {
    const action = { type: 'rename_task' };
    expect(canonicalChoice('attribution', action, '기존 업무에 연결')).toBe('이름 바꾸기');
    expect(canonicalChoice('attribution', action, '다른 프로젝트')).toBe('이름 바꾸기');
    expect(canonicalChoice('attribution', action, '별도 업무')).toBe('그대로 두기');
  });
});
