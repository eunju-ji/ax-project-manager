import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Evidence } from '../autoSources';
import { judgeTeam, sourceGroup, unsettledKeys } from '../autoJudgment';
import { classificationReviews, resolveClassification } from '../autoJudgmentReview';
import type { TeamDecision, TaskDecision } from '../autoJudgmentModel';
import { judgment } from '../autoJudgmentModel';

const { makeView } = require('../upstream/server/core/view.cjs');
const { correct } = require('../upstream/server/core/correction.cjs');
const model = require('../../../../public/ax-manager/model.js');
const monday = '2026-11-30T02:30:00Z';
const evidence: Evidence = {
  key: 'drive:123',
  revision: '1',
  title: '공개 일정표',
  text: '민수와 최종 게시 초안을 검토했다. 공지 게시 마감은 2026-12-09로 합의했다. PRIVATE-BODY-SUFFIX.',
  url: 'https://drive.google.com/open?id=123',
  date: monday,
  service: 'Google Drive',
  actor: '민수',
};
const mail: Evidence = {
  key: 'gmail:shared-message',
  revision: 'A',
  title: '게시 요청 메일',
  text: '12월 9일까지 공지 게시를 요청한다. PRIVATE-MAIL-SUFFIX.',
  url: 'https://mail.google.com/mail/u/0/#inbox/1',
  date: monday,
  service: 'Gmail',
};
const proof = { ref: 0, quote: '최종 게시 초안을 검토했다' };
const action: TaskDecision = {
  projectId: 'existing',
  proofs: [proof],
  confidence: 0.95,
  title: '팀 공지 게시',
  summary: '공지 초안의 검토 의견을 정리함',
  category: '기획·설계',
  stage: '기획',
  owner: '민수',
  plan: {
    due: '2026-12-09',
    proof: { ref: 0, quote: '마감은 2026-12-09로 합의' },
    weekly: '다음 주에 팀 공지를 게시할 계획',
    basis: '일정표에서 공지 게시 기한을 합의했습니다.',
  },
  work: [{ title: '공지 초안 검토', summary: '게시 전 내용을 점검함', actor: '민수', proof }],
};
const snap = () => ({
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
const response = (tasks: TaskDecision[]): TeamDecision => ({ tasks, ignored: [] });
const skip = (...refs: number[]) => refs.map((ref) => ({ ref, reason: 'notice' as const }));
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
function reply(value: TeamDecision) {
  send.mockResolvedValueOnce(
    Response.json({ done: true, message: { content: JSON.stringify(value) } }),
  );
}
describe('team evidence judgment', () => {
  it('makes the connected member who edited the evidence the owner when nothing else names one', async () => {
    const member = { userId: 'u-1', name: '은주', author: true, assignee: false };
    reply(response([{ ...action, owner: undefined, plan: undefined, work: [{ ...action.work[0], actor: undefined }] }]));
    const result = (await judgeTeam(snap(), [{ ...evidence, actor: '은주', member }])) as {
      tasks: { assignee_id: string }[];
      persons: { person_id: string; display_name: string }[];
    };
    const me = result.persons.find((p) => p.display_name === '은주')!.person_id;
    expect(result.tasks[0].assignee_id).toBe(me);
  });

  it('folds an earlier email-less namesake into the connected member once the member appears', async () => {
    const prior = {
      ...snap(),
      persons: [{ person_id: 'person-source-old', display_name: '은주' }],
      tasks: [{ task_id: 'T-old', project_id: 'existing', title: '이전 일', assignee_id: 'person-source-old', status: 'in_progress' }],
      worklogs: [{ worklog_id: 'W-old', task_id: 'T-old', performer_id: 'person-source-old', title: '이전 작업', performed_at: monday }],
    };
    const member = { userId: 'u-1', name: '은주', author: true, assignee: false };
    reply(response([{ ...action, owner: undefined, plan: undefined, work: [{ ...action.work[0], actor: '은주' }] }]));
    const result = (await judgeTeam(prior, [{ ...evidence, actor: '은주', member }])) as {
      persons: { person_id: string; merged_into?: string }[];
      tasks: { task_id: string; assignee_id: string }[];
      worklogs: { worklog_id: string; performer_id: string }[];
    };
    expect(result.persons.find((p) => p.person_id === 'person-source-old')?.merged_into).toBe('person-os-u-1');
    expect(result.tasks.find((t) => t.task_id === 'T-old')?.assignee_id).toBe('person-os-u-1');
    expect(result.worklogs.find((w) => w.worklog_id === 'W-old')?.performer_id).toBe('person-os-u-1');
  });

  it('keeps a person-edited plan until a later source states a new one', async () => {
    reply(response([action]));
    const first = (await judgeTeam(snap(), [evidence])) as Record<string, unknown> & {
      tasks: { task_id: string; due_date: string; version: number }[];
    };
    const t = first.tasks[0];
    const edited = correct(
      first,
      { entity: 'task', op: 'update', id: t.task_id, version: t.version, fields: { due_date: '2026-12-20' } },
      'p-kim',
      'c-1',
      '2026-12-01T00:00:00Z',
    ).dataset;
    // Same plan again from a revised source dated before the edit: the person's date stays.
    reply(response([{ ...action, taskId: t.task_id }]));
    const again = (await judgeTeam(edited, [{ ...evidence, revision: '2' }])) as typeof first;
    expect(again.tasks[0].due_date).toBe('2026-12-20');
    // A source dated after the edit states a new due date: it replaces the person's date.
    const later = { ...evidence, revision: '3', date: '2026-12-03T02:00:00Z', text: evidence.text + ' 마감은 2026-12-24로 변경했다.' };
    reply(response([{ ...action, taskId: t.task_id, plan: { due: '2026-12-24', proof: { ref: 0, quote: '마감은 2026-12-24로 변경' } } }]));
    const changed = (await judgeTeam(again, [later])) as typeof first;
    expect(changed.tasks[0].due_date).toBe('2026-12-24');
  });

  it('completes the task when its PR is merged into main', async () => {
    const pr = {
      ...evidence,
      key: 'github:pr:repo-1:12',
      service: 'GitHub',
      title: '공지 게시 기능',
      text: 'repo · pr · merged · feat/notice → main · 최종 게시 초안을 검토했다',
      completedAt: '2026-12-02T03:00:00Z',
    };
    reply(response([{ ...action, plan: undefined }]));
    const result = (await judgeTeam(snap(), [pr])) as { tasks: Record<string, unknown>[] };
    expect(result.tasks[0]).toMatchObject({ status: 'completed', completed_at: '2026-12-02', completion_basis: 'main 병합' });
  });

  it('gives an ownerless task to the person who did its recorded work', async () => {
    reply(response([{ ...action, owner: undefined, plan: undefined }]));
    const result = (await judgeTeam(snap(), [evidence])) as {
      tasks: { assignee_id: string }[];
      worklogs: { performer_id: string }[];
    };
    expect(result.worklogs[0].performer_id).not.toBe('unknown');
    expect(result.tasks[0].assignee_id).toBe(result.worklogs[0].performer_id);
  });

  it('counts each joint performer once when assigning an ownerless task from work', async () => {
    const taskId = 'joint-task';
    const raw = {
      ...snap(),
      persons: [{ person_id: 'a', display_name: '합성 가' }, { person_id: 'b', display_name: '합성 나' }],
      tasks: [{ task_id: taskId, project_id: 'existing', title: action.title, assignee_id: 'unknown', status: 'in_progress' }],
      worklogs: [
        { worklog_id: 'joint-1', task_id: taskId, performer_id: 'a', performer_ids: ['a', 'a', 'b'] },
        { worklog_id: 'joint-2', task_id: taskId, performer_id: 'a', performer_ids: ['a', 'b'] },
        { worklog_id: 'legacy', task_id: taskId, performer_id: 'b' },
      ],
    };
    reply(response([{ ...action, taskId, owner: undefined, plan: undefined }]));
    const result = await judgeTeam(raw, [evidence]) as { tasks: { assignee_id: string }[] };
    expect(result.tasks[0].assignee_id).toBe('b');
  });

  it('revalidates a failed page in smaller batches against its original evidence', async () => {
    const records = [1, 2, 3].map((i) => ({ ...evidence, key: 'drive:' + i }));
    reply({ tasks: [], ignored: skip(0, 1) });
    reply({ tasks: [], ignored: skip(0) });
    await judgeTeam(snap(), records, undefined, true);
    const inputs = send.mock.calls.map((call) =>
      JSON.parse(JSON.parse(call[1].body).messages[1].content),
    );
    expect(inputs.map((input) => input.records.length)).toEqual([2, 1]);
    expect(inputs.every((input) => input.validationFeedback)).toBe(true);
  });
  it('provides first-run team context and does not reuse evidence decisions between workspaces', async () => {
    const firstTeam = { name: '서비스 공지팀', description: '팀 소식과 공지를 운영합니다.' };
    const secondTeam = { name: '구매팀', description: '계약과 구매를 담당합니다.' };
    reply(response([action]));
    await judgeTeam(snap(), [evidence], firstTeam);
    reply({ tasks: [], ignored: skip(0) });
    const purchase = await judgeTeam(snap(), [evidence], secondTeam);
    const contexts = send.mock.calls.map(
      (call) => JSON.parse(JSON.parse(call[1].body).messages[1].content).team,
    );
    expect(contexts).toEqual([firstTeam, secondTeam]);
    expect(makeView(purchase).projects[0].tasks).toEqual([]);
    expect(JSON.stringify(purchase)).not.toContain(firstTeam.name);
  });
  it('coalesces evidence across accounts and services, exposes work and plan in upstream week views', async () => {
    const data = snap(),
      combined = { ...action, proofs: [proof, { ref: 1, quote: '공지 게시를 요청한다' }] };
    reply(response([combined]));
    const updated = await judgeTeam(data, [
      mail,
      { ...evidence, member: { userId: 'a', name: '민수', author: true, assignee: false } },
      { ...mail, url: 'https://mail.google.com/mail/u/1/#inbox/1' },
    ]);
    expect(data.tasks).toHaveLength(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(String(send.mock.calls[0][0])).toBe('http://localhost:11434/api/chat');
    expect(JSON.stringify(updated)).not.toContain('PRIVATE-');
    const view = makeView(updated),
      task = view.projects[0].tasks[0];
    expect(view.projects).toHaveLength(1);
    expect(view.projects[0].tasks).toHaveLength(1);
    expect(task).toMatchObject({
      title: '팀 공지 게시',
      dueDate: '2026-12-09',
      weeklySummary: action.plan!.weekly,
      plannedReason: '일정표에서 공지 게시 기한을 합의했습니다. · 마감 2026-12-09',
      plannedReasonSourceId: evidence.key,
      owner: '민수',
    });
    expect(task.subtasks).toHaveLength(1);
    expect(task.subtasks[0]).toMatchObject({
      title: '공지 초안 검토',
      owner: '민수',
      performedAt: '2026-11-30',
    });
    expect(view.projects[0].files.map((f: { id: string }) => f.id)).toEqual(['drive:123']);
    expect(model.nextWeekTasks(view.projects, '2026-12-02')).toHaveLength(1);
    expect(model.weekWork(task, model.weekRange('2026-12-02'))).toHaveLength(1);
    expect(await judgeTeam(updated, [mail, evidence])).toBe(updated);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('feeds prior tasks into the next call, respects corrections and suppresses removed evidence on retry', async () => {
    reply(response([action]));
    const first = await judgeTeam(snap(), [evidence]);
    const task = makeView(first).projects[0].tasks[0];
    const edited = correct(
      first,
      {
        entity: 'task',
        op: 'update',
        id: task.id,
        version: 1,
        fields: { title: '사람이 확정한 업무명', due_date: '2026-12-11', status: '진행 중' },
      },
      'person',
      'edit',
      monday,
    ).dataset;
    const newEvidence = {
      ...evidence,
      revision: '2',
      text: evidence.text + ' 최종 게시를 완료했다.',
    };
    reply(response([{ ...action, taskId: task.id }]));
    const result = await judgeTeam(edited, [newEvidence]);
    expect(
      JSON.parse(JSON.parse(send.mock.calls[1][1].body).messages[1].content).tasks[0].title,
    ).toBe('사람이 확정한 업무명');
    const view = makeView(result);
    expect(view.projects[0].tasks).toHaveLength(1);
    expect(view.projects[0].tasks[0]).toMatchObject({
      title: '사람이 확정한 업무명',
      dueDate: '2026-12-11',
    });
    const removed = correct(
      result,
      {
        entity: 'task',
        op: 'remove',
        id: task.id,
        version: view.correctionData.tasks[0].version,
        fields: {},
      },
      'person',
      'remove',
      monday,
    ).dataset;
    expect(await judgeTeam(removed, [{ ...newEvidence, revision: '3' }])).toBe(removed);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps an exact cross-service copy on its confirmed task when the model paraphrases the title', async () => {
    reply(response([action]));
    const first = await judgeTeam(snap(), [evidence]);
    reply(response([{ ...action, title: '팀 소식 발행' }]));
    const second = await judgeTeam(first, [
      {
        ...evidence,
        key: 'github:issue:copy',
        service: 'GitHub',
        url: 'https://github.com/example/news/issues/1',
      },
    ]);
    const view = makeView(second);
    expect(view.projects[0].tasks).toHaveLength(1);
    expect(view.projects[0].tasks[0].title).toBe(action.title);
    expect(JSON.stringify(second)).not.toContain('PRIVATE-BODY-SUFFIX');
  });

  it('links two provider accounts by verified OS member and keeps namesakes separate', async () => {
    const record = (key: string, userId: string) => ({
      ...evidence,
      key,
      url: '',
      member: { userId, name: '민수', author: true, assignee: false },
    });
    reply(response([action]));
    const one = await judgeTeam(snap(), [record('drive:one', 'test-a')]);
    const taskId = makeView(one).projects[0].tasks[0].id;
    const sameTask = { ...action, taskId };
    reply(response([sameTask]));
    const two = await judgeTeam(one, [record('github:issue:two', 'test-a')]);
    reply(response([sameTask]));
    const three = await judgeTeam(two, [record('drive:three', 'test-b')]);
    expect(three).toMatchObject({
      workspacePersons: [
        { user_id: 'test-a', person_id: 'person-os-test-a' },
        { user_id: 'test-b', person_id: 'person-os-test-b' },
      ],
    });
    expect(send.mock.calls.map((call) => call[1].body).join('')).not.toContain('test-a');
  });

  it('enriches a previously credited shared author without another judgment and preserves human corrections', async () => {
    const firstSource = {
      ...evidence,
      key: 'gmail:cross-account',
      service: 'Gmail',
      url: 'https://mail.google.com/mail/u/0/#all/thread1',
    };
    reply(response([action]));
    const first = (await judgeTeam(snap(), [firstSource])) as Awaited<
      ReturnType<typeof judgeTeam>
    > & {
      persons: { person_id: string; display_name: string }[];
      tasks: { assignee_id: string }[];
      worklogs: { worklog_id: string; performer_id: string; version: number }[];
      history: unknown[];
      runs: unknown[];
    };
    const connected = {
      ...firstSource,
      actor: '김민수',
      member: { userId: 'os-a', name: '김민수', author: true, assignee: false },
    };
    const enriched = await judgeTeam(first, [connected]);
    expect(enriched).toMatchObject({
      tasks: [{ assignee_id: 'person-os-os-a' }],
      worklogs: [{ performer_id: 'person-os-os-a' }],
      workspacePersons: [{ user_id: 'os-a', person_id: 'person-os-os-a' }],
    });
    expect(await judgeTeam(enriched, [connected])).toBe(enriched);
    const log = first.worklogs[0];
    first.persons.push({ person_id: 'corrected', display_name: '수진' });
    const corrected = correct(
      first,
      {
        entity: 'worklog',
        op: 'update',
        id: log.worklog_id,
        version: log.version,
        fields: { owner: 'corrected' },
      },
      'human',
      'correction',
      monday,
    ).dataset;
    const after = await judgeTeam(corrected, [connected]);
    expect(after).toMatchObject({ worklogs: [{ performer_id: 'corrected' }] });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('leaves a mentioned colleague unassigned even when the reporter connects later', async () => {
    const reporting = { ...evidence, actor: '보고자' };
    reply(response([action]));
    const first = await judgeTeam(snap(), [reporting]);
    expect(first).toMatchObject({
      persons: [],
      tasks: [{ assignee_id: 'unknown' }],
      worklogs: [{ performer_id: 'unknown' }],
    });
    expect(
      await judgeTeam(first, [
        { ...reporting, member: { userId: 'os-b', name: '보고자', author: true, assignee: false } },
      ]),
    ).toBe(first);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('credits only the verified role, and clears an automated assignment after reassignment', async () => {
    const record = {
      ...evidence,
      key: 'github:issue:123:7',
      actor: '동명이인',
      assignees: ['민수'],
      member: { userId: 'test-a', name: '민수', author: false, assignee: true },
    };
    reply(response([action]));
    const assigned = await judgeTeam(snap(), [record]);
    expect(assigned).toMatchObject({
      tasks: [{ assignee_id: 'person-os-test-a' }],
      worklogs: [{ performer_id: 'unknown' }],
    });
    reply(response([{ ...action, taskId: makeView(assigned).projects[0].tasks[0].id }]));
    const changed = await judgeTeam(assigned, [
      {
        ...record,
        actor: '민수',
        assignees: ['외부인'],
        revision: '2',
        member: { userId: 'test-a', name: '민수', author: true, assignee: false },
      },
    ]);
    expect(changed).toMatchObject({
      tasks: [{ assignee_id: 'unknown' }],
      worklogs: [{ performer_id: 'person-os-test-a' }],
    });
  });

  it('registers a project from one explicit assignment and its evidenced plan', async () => {
    reply(
      response([
        {
          ...action,
          projectId: undefined,
          project: {
            name: '게시판 구축',
            kind: 'core',
            signals: [{ ref: 0, type: 'assignment', quote: '마감은 2026-12-09로 합의' }],
          },
        },
      ]),
    );
    const result = await judgeTeam(snap(), [evidence]);
    expect(
      makeView(result).projects.find((p: { name: string }) => p.name === '게시판 구축').tasks,
    ).toHaveLength(1);
  });

  it('preserves a final exclusion across rule and source revisions', async () => {
    const prior = {
      ...snap(),
      autoEvidence: [
        {
          key: evidence.key,
          revision: 'old',
          date: monday,
          rulesVersion: 'ax-team-v3',
          deferred: false,
        },
      ],
    };
    expect(await judgeTeam(prior, [evidence])).toBe(prior);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps an evidenced external worker separate from connected users', async () => {
    reply(response([action]));
    const result = await judgeTeam(snap(), [{ ...evidence, actorPrincipal: 'drive-user-1' }]);
    const data = result as {
      persons: { person_id: string; display_name: string }[];
      workspacePersons?: object[];
    };
    expect(data.persons).toHaveLength(1);
    expect(data.persons[0].display_name).toBe('민수');
    expect(data.workspacePersons ?? []).toEqual([]);
    expect(result).toMatchObject({
      tasks: [{ assignee_id: data.persons[0].person_id }],
      worklogs: [{ performer_id: data.persons[0].person_id }],
    });
  });
  it('stores the verified file creator as a task owner when the model omits an owner', async () => {
    reply(response([{ ...action, owner: undefined }]));
    const result = await judgeTeam(snap(), [
      { ...evidence, creator: { name: '파일 생성자', principal: 'drive-123' } },
    ]);
    const data = result as {
      tasks: { assignee_id: string; assigned_person_ids: string[] }[];
      persons: { person_id: string; display_name: string }[];
    };
    const id = data.persons.find((p) => p.display_name === '파일 생성자')!.person_id;
    expect(data.tasks[0]).toMatchObject({ assignee_id: id, assigned_person_ids: [id] });
  });

  it('recovers an empty deliverable once from its Drive event without asserting completion', async () => {
    const file = {
      ...evidence,
      title: '광고플랫폼_비교표.xlsx',
      text: '광고 플랫폼 비교표 자료',
      driveFileBytes: 123,
      createdAt: '2026-12-01T01:00:00Z',
      date: monday,
    };
    const match = { ref: 0, quote: '광고 플랫폼 비교표' };
    reply(
      response([
        {
          ...action,
          title: '광고 플랫폼 비교표 작성',
          proofs: [match],
          work: [],
          plan: undefined,
          owner: undefined,
        },
      ]),
    );
    const result = await judgeTeam(snap(), [file]);
    expect(result).toMatchObject({
      tasks: [{ status: 'in_progress' }],
      worklogs: [
        {
          title: '광고플랫폼_비교표.xlsx 파일 등록',
          performed_at: file.createdAt,
          performer_id: 'unknown',
        },
      ],
    });
    expect(await judgeTeam(result, [file])).toBe(result);
  });

  it('stores a confirmed review with an unknown day and worker without inventing either', () => {
    const initial = {
      ...snap(),
      tasks: [
        { task_id: 't', project_id: 'existing', title: '광고 플랫폼 비교', status: 'in_progress' },
      ],
    };
    const input = {
      entity: 'worklog',
      op: 'create',
      version: 0,
      fields: { task_id: 't', title: '비교 결과 공유' },
    };
    const saved = correct(initial, input, 'reviewer', 'log-id', monday, true).dataset;
    const log = makeView(saved).projects[0].tasks[0].subtasks[0];
    expect(log).toMatchObject({
      title: '비교 결과 공유',
      owner: '',
      performedAt: '',
      performedAtPrecision: 'unknown',
    });
    expect(() => correct(initial, input, 'reviewer', 'log-id', monday)).toThrow();
  });

  it('merges independent project signals acquired by separate accounts on different pages', async () => {
    const repo = {
      ...evidence,
      key: 'github:repo:101',
      service: 'GitHub',
      title: '팀 게시판 전용 저장소',
      text: '게시판 서비스를 위한 전용 저장소입니다.',
    };
    reply({
      tasks: [],
      ignored: [{ ref: 0, reason: 'reference' }],
      candidates: [
        {
          name: '게시판 구축',
          kind: 'core',
          signals: [{ ref: 0, type: 'workspace', quote: '전용 저장소' }],
        },
      ],
    });
    const first = await judgeTeam(snap(), [repo]);
    const project: TaskDecision['project'] = {
      name: '게시판 구축',
      kind: 'core',
      signals: [{ ref: 0, type: 'assignment', quote: '마감은 2026-12-09로 합의' }],
    };
    reply(response([{ ...action, projectId: undefined, project }]));
    const second = await judgeTeam(first, [evidence]);
    expect(
      makeView(second).projects.find((p: { name: string }) => p.name === '게시판 구축').tasks,
    ).toHaveLength(1);
    expect(JSON.stringify(second)).not.toContain(repo.text);
  });

  it('defers weak conclusions, shows unresolved completion on an existing task, and preserves human decisions', async () => {
    reply(response([action]));
    const first = await judgeTeam(snap(), [evidence]);
    const task = makeView(first).projects[0].tasks[0];
    const weak: TaskDecision = {
      ...action,
      taskId: task.id,
      confidence: 0.6,
      completion: { proof, status: 'completed', basis: '게시 여부를 확인할 필요가 있음' },
    };
    reply(response([weak]));
    const pending = await judgeTeam(first, [{ ...evidence, revision: '2' }]);
    const partial = makeView(pending);
    expect(partial.projects[0].tasks[0].status).toBe('in_progress');
    expect(partial.reviews).toHaveLength(1);
    const restored = correct(
      pending,
      {
        entity: 'review',
        op: 'decide',
        id: partial.reviews[0].id,
        version: 1,
        task_version: 1,
        fields: { decision: '완료' },
      },
      'human',
      'decision',
      monday,
    ).dataset;
    reply(
      response([
        {
          ...weak,
          confidence: 0.95,
          completion: { proof, status: 'rework', basis: '다시 점검할 요청' },
        },
      ]),
    );
    expect(
      makeView(await judgeTeam(restored, [{ ...evidence, revision: '3' }])).projects[0].tasks[0]
        .status,
    ).toBe('completed');
  });

  it('re-judges a v5 held receipt once under v6 and stores an actionable question', async () => {
    const prior = {
      ...snap(),
      autoEvidence: [
        {
          key: evidence.key,
          date: monday,
          revision: evidence.revision,
          rulesVersion: 'ax-team-v5',
          deferred: true,
        },
      ],
    };
    reply({
      tasks: [],
      ignored: [],
      questions: [
        {
          kind: 'attribution',
          title: '공지의 게시 대상 확인',
          summary: '이 초안은 팀 게시판과 사내 공지 중 어디에 게시하나요?',
          proofs: [proof],
          choices: ['팀 게시판', '사내 공지'],
        },
      ],
    });
    const next = await judgeTeam(prior, [evidence]);
    expect(classificationReviews(next)).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await judgeTeam(next, [evidence])).toBe(next);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('rechecks an earlier deferred receipt and applies a grounded plan without requiring an owner', async () => {
    const prior = {
      ...snap(),
      autoEvidence: [
        { key: evidence.key, date: evidence.date, revision: evidence.revision, deferred: true },
      ],
    };
    reply(response([{ ...action, confidence: 0.74, owner: undefined }]));
    const result = await judgeTeam(prior, [evidence]);
    expect(makeView(result).projects[0].tasks).toHaveLength(1);
    expect(result).toMatchObject({
      autoEvidence: [{ outcome: 'linked', rulesVersion: 'ax-team-v12' }],
    });
    expect(await judgeTeam(result, [evidence])).toBe(result);
  });

  it('closes an earlier classification question after its evidence points to one specific task', async () => {
    reply({
      tasks: [],
      ignored: [],
      questions: [
        {
          kind: 'attribution',
          title: '공지 초안의 기록 위치',
          summary: '관련 태스크를 확인해 주세요.',
          proofs: [proof],
          choices: ['팀 공지 게시', '별도'],
        },
      ],
    });
    const first = await judgeTeam(snap(), [evidence]);
    reply(response([action]));
    const updated = await judgeTeam(first, [{ ...evidence, revision: '2' }]);
    expect(updated).toMatchObject({ reviews: [{ status: 'decided', decision: '자동 연결' }] });
  });

  it('keeps one corrected worklog when a changed source is summarized differently', async () => {
    reply(response([action]));
    const first = await judgeTeam(snap(), [evidence]);
    const task = makeView(first).projects[0].tasks[0];
    const edited = correct(
      first,
      {
        entity: 'worklog',
        op: 'update',
        id: task.subtasks[0].id,
        version: 1,
        fields: { title: '직접 고친 작업명' },
      },
      'human',
      'human-change',
      monday,
    ).dataset;
    reply(
      response([
        { ...action, taskId: task.id, work: [{ ...action.work[0], title: '공지안 품질 검토' }] },
      ]),
    );
    const updated = await judgeTeam(edited, [{ ...evidence, revision: '2' }]);
    const logs = makeView(updated).projects[0].tasks[0].subtasks;
    expect(logs).toHaveLength(1);
    expect(logs[0].title).toBe('직접 고친 작업명');
  });

  it('shows team-safe ambiguities, resolves them with an audited project/task and respects a subsequent explicit assignment', async () => {
    reply({
      tasks: [],
      ignored: [],
      questions: [
        {
          kind: 'new-project',
          title: '팀 공지 게시',
          summary: '게시 업무를 담당할 프로젝트를 선택해 주세요.',
          proofs: [proof],
          choices: ['기존 프로젝트의 태스크', '새 프로젝트', '무시'],
        },
      ],
    });
    const first = await judgeTeam(snap(), [evidence]);
    const [review] = classificationReviews(first);
    expect(review).toMatchObject({
      status: 'open',
      version: 1,
      subjectType: 'team',
      subjectId: null,
      title: '팀 공지 게시',
    });
    const publicText = JSON.stringify(review);
    for (const privateValue of [evidence.title, evidence.url, evidence.key, 'PRIVATE-'])
      expect(publicText).not.toContain(privateValue);
    const resolve = {
      entity: 'review',
      op: 'decide',
      id: review.id,
      version: 1,
      fields: { decision: '생성', project_name: '확정 프로젝트', title: '공개 안내문 작성' },
    };
    const next = resolveClassification(first, resolve, 'user', monday)!.dataset;
    expect(classificationReviews(next)).toEqual([]);
    const teamTask = makeView(next).projects.find(
      (p: { name: string }) => p.name === '확정 프로젝트',
    ).tasks[0];
    expect(teamTask.title).toBe('공개 안내문 작성');
    expect(next.links[0]).toMatchObject({
      target_id: teamTask.id,
      evidence_key: evidence.key,
      human_decision: true,
    });
    expect(() => resolveClassification(next, resolve, 'user', monday)).toThrow();
    reply(response([{ ...action, projectId: 'existing' }]));
    const latest = await judgeTeam(next, [{ ...evidence, revision: '2' }]);
    expect(
      makeView(latest).projects.find((p: { id: string }) => p.id === 'existing').tasks,
    ).toHaveLength(0);
    const ignored = resolveClassification(
      first,
      { ...resolve, fields: { decision: '제외' } },
      'user',
      monday,
    )!.dataset;
    expect(await judgeTeam(ignored, [{ ...evidence, revision: '3' }])).toBe(ignored);
  });

  it('uses the provider completion date and prevents a late historical page from reopening a newer decision', async () => {
    const issue = {
      ...evidence,
      key: 'github:issue:9:2',
      service: 'GitHub',
      completedAt: '2026-11-29T08:00:00Z',
      text: evidence.text + ' 게시 완료를 확인했습니다.',
    };
    reply(
      response([
        {
          ...action,
          completion: {
            status: 'completed',
            proof: { ref: 0, quote: '게시 완료를 확인' },
            basis: '공개 결과를 확인함',
          },
        },
      ]),
    );
    const first = await judgeTeam(snap(), [issue]);
    const task = makeView(first).projects[0].tasks[0];
    expect(task.completedAt).toBe('2026-11-29');
    const earlier = {
      ...evidence,
      date: '2026-11-22T01:00:00Z',
      text: evidence.text + ' 대폭 수정 요청',
    };
    reply(
      response([
        {
          ...action,
          taskId: task.id,
          completion: {
            status: 'rework',
            proof: { ref: 0, quote: '대폭 수정 요청' },
            basis: '구조 변경 요청',
          },
        },
      ]),
    );
    const second = await judgeTeam(first, [earlier]);
    expect(makeView(second).projects[0].tasks[0]).toMatchObject({
      status: 'completed',
      completedAt: '2026-11-29',
    });
  });

  it('applies nothing for ungrounded dates, invented refs, missing decisions or echoed raw content, rechecks once and leaves the record unsettled', async () => {
    const untouched = snap();
    for (const value of [
      response([{ ...action, proofs: [{ ref: 17, quote: 'missing' }] }]),
      response([
        {
          ...action,
          plan: { due: '2025-12-09', proof: { ref: 0, quote: '마감은 2026-12-09로 합의' } },
        },
      ]),
      response([{ ...action, summary: evidence.text }]),
      response([]),
    ]) {
      send.mockReset();
      reply(value);
      reply(value);
      const out = (await judgeTeam(untouched, [evidence])) as { tasks: unknown[]; autoEvidence?: { key: string }[] };
      expect(send).toHaveBeenCalledTimes(2);
      expect(out.tasks).toHaveLength(0);
      expect((out.autoEvidence ?? []).some((r) => r.key === evidence.key)).toBe(false);
      expect(unsettledKeys(out)).toEqual([evidence.key]);
      expect(untouched.tasks).toHaveLength(0);
      // A caller checking one record still gets a rejection.
      reply(value);
      await expect(judgeTeam(untouched, [evidence], undefined, true)).rejects.toMatchObject({ status: 502 });
    }
  });

  it('applies the valid records of a batch and rechecks only the failed one alone', async () => {
    const other = { ...evidence, key: 'drive:456', title: '두 번째 자료', text: '민수가 공지 번역본을 작성했다.' };
    send.mockReset();
    reply({
      tasks: [
        { ...action, proofs: [proof] },
        { ...action, title: '공지 번역', proofs: [{ ref: 1, quote: '없는 문장' }], work: [], plan: undefined },
      ],
      ignored: [],
    });
    reply({ tasks: [], ignored: [{ ref: 0, reason: 'notice' }] });
    const out = (await judgeTeam(snap(), [evidence, other])) as {
      tasks: { title: string }[];
      autoEvidence: { key: string; outcome: string }[];
    };
    expect(out.tasks.map((t) => t.title)).toEqual(['팀 공지 게시']);
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(send.mock.calls[1][1].body).messages.at(-1).content).toContain('두 번째 자료');
    expect(out.autoEvidence.find((r) => r.key === other.key)).toMatchObject({ outcome: 'ignored' });
    expect(unsettledKeys(out)).toEqual([]);
  });

  it.each(['active', 'closed'])('retains exact prior and successful audit entries after a late rejection (project state %s)', async state => {
    const old = {change_id: 'past', actor_id: 'editor', before: {aliases: ['a']}, after: {aliases: ['b']}};
    const initial = {
      ...snap(), projects: [...snap().projects, {project_id: 'other', name: 'Other', kind: 'core', state}],
      history: [old],
    };
    // Both decisions cite the same evidence. The invalid log ID is checked after task and link writes.
    const lateFailure = {...action, projectId: 'other', title: 'Rejected task',
      work: [{...action.work[0], worklogId: 'unknown-log'}]};
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(new Date(monday));
    try {
      const runWith = async (actions: TaskDecision[]) => {
        reply(response(actions));
        const out = await judgeTeam(initial, [evidence]) as {
          runs: {run_id: string}[]; history: {change_id: string}[];
        };
        expect(out.history[0]).toEqual(old);
        // Each independent judgment allocates a new run ID and new audit IDs.
        return JSON.stringify({...out, history: out.history.map((entry, i) =>
          i ? {...entry, change_id: 'generated'} : entry)}).replaceAll(out.runs[0].run_id, 'test-run');
      };
      const accepted = await runWith([action]);
      expect(accepted).toContain(action.work[0].title);
      const validSibling = {...lateFailure, work: action.work};
      expect(await runWith([action, validSibling])).toContain(lateFailure.title);
      expect(JSON.parse(await runWith([action, lateFailure]))).toEqual(JSON.parse(accepted));
      expect(initial.history).toEqual([old]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retains applied siblings when feedback returns invalid JSON', async () => {
    const other = { ...evidence, key: 'drive:456' };
    reply({tasks:[action], ignored:[]});
    send.mockResolvedValueOnce(Response.json({done:true,message:{content:'invalid'}}));
    const out = await judgeTeam(snap(), [evidence, other]);
    expect(out).toMatchObject({autoEvidence:[{key:evidence.key, outcome:'linked'}]});
    expect(unsettledKeys(out)).toEqual([other.key]);
  });

  it('keeps Chat message text and proof quotes out of the stored ledger and its history', async () => {
    const chat = {
      ...evidence,
      key: 'chat:spaces/abc/messages/def',
      service: 'Google Chat',
      url: 'https://chat.google.com/room/abc/def',
      title: '동료가 남긴 비공개 첫 문장',
    };
    chat.text = chat.title + ' ' + evidence.text;
    const leak = response([{ ...action, summary: '메시지에서 ' + chat.title + ' 확인' }]);
    reply(leak);
    reply(leak);
    const refused = await judgeTeam(snap(), [chat]);
    expect(JSON.stringify(refused)).not.toContain(chat.title);
    expect(unsettledKeys(refused)).toEqual([chat.key]);
    reply(response([action]));
    const saved = await judgeTeam(snap(), [chat]);
    expect(saved).toMatchObject({ sources: [{ title: 'Google Chat', uri: chat.url }] });
    for (const raw of [chat.title, chat.text, proof.quote, 'PRIVATE-BODY-SUFFIX']) {
      expect(JSON.stringify(saved)).not.toContain(raw);
    }
  });

  it('bounds raw inputs, makes no provider call for a repeated ignore, and fails closed on configuration', async () => {
    const long = { ...evidence, text: 'word '.repeat(18000) + 'HIDDEN_TAIL' };
    reply({ tasks: [], ignored: skip(0) });
    const ignored = await judgeTeam(snap(), [long]);
    expect(send.mock.calls[0][1].body.length).toBeLessThan(16000);
    expect(send.mock.calls[0][1].body).not.toContain('HIDDEN_TAIL');
    expect(JSON.stringify(ignored)).not.toContain('word ');
    expect(await judgeTeam(ignored, [long])).toBe(ignored);
    vi.stubEnv('AX_MANAGER_AI_MODEL', '');
    vi.stubEnv('OPENAI_API_KEY', 'synthetic');
    await expect(judgeTeam(snap(), [evidence])).rejects.toMatchObject({ status: 503 });
    vi.stubEnv('AX_MANAGER_AI_PROVIDER', 'gemini');
    vi.stubEnv('GEMINI_API_KEY', '');
    await expect(judgeTeam(snap(), [evidence])).rejects.toMatchObject({ status: 503 });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('v6 judgment apply', () => {
  type Ledger = {
    tasks: Record<string, unknown>[];
    worklogs: Record<string, unknown>[];
    persons: { person_id: string; display_name: string }[];
    projects: Record<string, unknown>[];
    reviews: Record<string, unknown>[];
    links: Record<string, unknown>[];
    autoEvidence: Record<string, unknown>[];
  };
  const meeting: Evidence = {
    ...evidence,
    key: 'drive:meeting',
    date: '2026-12-08T00:00:00Z',
    title: '주간 회의록',
    text: '다음 단계: Heechang Lee - 대표 보고 PPT 작성 (12/7 배정). PRIVATE-BODY-SUFFIX.',
    actor: '회의 작성자',
  };
  const assignment = { ref: 0, quote: 'Heechang Lee - 대표 보고 PPT 작성 (12/7 배정)' };
  const planned: TaskDecision = {
    projectId: 'existing',
    proofs: [assignment],
    confidence: 0.9,
    title: '대표 보고 PPT',
    summary: '대표 보고 자료를 준비함',
    category: '제작·구현',
    owner: 'Heechang Lee',
    plan: { assignedAt: '2026-12-07', assignee: 'Heechang Lee', proof: assignment },
    work: [],
  };
  const input = (call: number) =>
    JSON.parse(JSON.parse(send.mock.calls[call][1].body).messages[1].content);

  it.each([
    ['2026-11-26', '2026-11-26'],
    ['2026-12-15', null],
    ['2026-11-25', null],
  ])('uses the cited decision day %s independently of the BGC meeting file revision', async (decidedAt, expected) => {
    const proof = { ref: 0, quote: '11/26 회의에서 BGC 검증을 결정했다. 마감은 12/15.' };
    reply(response([{ ...planned, proofs: [proof], plan: { decidedAt: decidedAt!, due: '2026-12-15', proof } }]));
    const data = await judgeTeam(snap(), [{ ...meeting, text: proof.quote, date: '2026-12-21T00:00:00Z' }]) as unknown as Ledger;
    expect(data.tasks[0].planned_reason_at).toBe(expected);
  });

  it.each([
    ['12/15 회의 예정', '2026-12-15'],
    ['12/15 회의에서 결정할 예정', '2026-12-15'],
    ['회의일: 2026-12-30 (예정)', '2026-12-30'],
    ['12/30 회의에서 논의하겠습니다', '2026-12-30'],
  ])('does not backdate a plan to a future meeting: %s', async (quote, target) => {
    const proof = { ref: 0, quote };
    reply(response([{ ...planned, proofs: [proof], plan: { decidedAt: target, due: target, proof } }]));
    const data = await judgeTeam(snap(), [{ ...meeting, text: quote, date: '2026-12-23T00:00:00Z' }]) as unknown as Ledger;
    expect(data.tasks[0].planned_reason_at).toBeNull();
    expect(data.tasks[0].planned_judged_at).toEqual(expect.any(String));
  });

  it('keeps a private planning message timestamp separate from an undated decision', async () => {
    const proof = { ref: 0, quote: '보고서 초안을 준비해 주세요. 마감은 12/15.' };
    reply(response([{ ...planned, proofs: [proof], plan: { due: '2026-12-15', proof } }]));
    const data = await judgeTeam(snap(), [{ ...mail, text: proof.quote, date: '2026-11-25T15:30:00Z' }]) as unknown as Ledger;
    expect(data.tasks[0]).toMatchObject({ planned_reason_at: null, planned_reason_source_key: null });
    expect(JSON.stringify(data.tasks[0])).not.toContain(proof.quote);
  });

  it('assignment becomes planned', async () => {
    reply(response([planned]));
    const data = (await judgeTeam(snap(), [meeting])) as unknown as Ledger;
    expect(data.worklogs).toHaveLength(0);
    expect(data.tasks).toHaveLength(1);
    expect(data.tasks[0]).toMatchObject({
      status: 'planned',
      assigned_at: '2026-12-07',
      assignment_proof: 'drive:meeting',
      planned_reason_at: '2026-12-07',
    });
    const owner = data.persons.find((p) => p.display_name === 'Heechang Lee');
    expect(owner).toBeDefined();
    expect(data.tasks[0].assignee_id).toBe(owner!.person_id);
    expect(data.autoEvidence[0]).toMatchObject({ outcome: 'linked' });
  });

  it('replaces joint assignments while keeping independent creator evidence', async () => {
    const names = ['합성 가', '합성 나', '합성 다'];
    const quote = names.join(', ') + '에게 검토 배정';
    const joint = { ref: 0, quote };
    reply(response([{ ...planned, owner: names[0], proofs: [joint],
      plan: { assignees: [...names, '근거외'], proof: joint } }]));
    const record = { ...meeting, text: quote, creator: { name: names[2], principal: 'test-writer' } };
    const first = await judgeTeam(snap(), [record]);
    const data = first as unknown as Ledger;
    const ids = names.map(name => data.persons.find(p => p.display_name === name)!.person_id);
    expect(data.tasks[0].explicit_assignee_ids).toEqual(ids);
    const replacement = { ref: 0, quote: names[0] + '에게 검토 재배정' };
    reply(response([{ ...planned, owner: names[0], taskId: String(data.tasks[0].task_id), proofs: [replacement],
      plan: { assignee: names[0], proof: replacement } }]));
    const changed = await judgeTeam(first, [{ ...meeting, text: replacement.quote, revision: '2' }]) as unknown as Ledger;
    expect(changed.tasks[0].explicit_assignee_ids).toEqual([ids[0]]);
    expect(new Set(changed.tasks[0].assigned_person_ids as string[])).toEqual(new Set([ids[0], ids[2]]));
    expect(changed.worklogs).toHaveLength(0);
  });

  it('work flips planned', async () => {
    reply(response([planned]));
    const first = (await judgeTeam(snap(), [meeting])) as unknown as Ledger;
    const taskId = String(first.tasks[0].task_id);
    const progressed = {
      ...meeting,
      key: 'github:pr:repo:5',
      service: 'GitHub',
      url: 'https://github.com/example/report/pull/5',
      text: '12/8 대표 보고 PPT 초안을 작성했다.',
      actor: 'Heechang Lee',
    };
    const done = { ref: 0, quote: '대표 보고 PPT 초안을 작성했다' };
    reply(
      response([
        {
          ...planned,
          taskId,
          plan: undefined,
          proofs: [done],
          work: [{ title: 'PPT 초안 작성', summary: '보고 초안을 만듦', proof: done }],
        },
      ]),
    );
    const second = (await judgeTeam(first, [progressed])) as unknown as Ledger;
    expect(second.tasks[0].status).toBe('in_progress');
    expect(second.worklogs).toHaveLength(1);
    // A later assignment does not downgrade work in progress.
    reply(response([{ ...planned, taskId }]));
    const third = (await judgeTeam(second, [{ ...meeting, revision: '2' }])) as unknown as Ledger;
    expect(third.tasks[0].status).toBe('in_progress');
  });

  it('ignored keeps reason', async () => {
    reply({ tasks: [], ignored: [{ ref: 0, reason: 'notice' }] });
    const data = (await judgeTeam(snap(), [evidence])) as unknown as Ledger;
    expect(data.autoEvidence).toHaveLength(1);
    expect(data.autoEvidence[0]).toMatchObject({ outcome: 'ignored', reason: 'notice' });
    expect(data.autoEvidence[0]).not.toHaveProperty('deferred');
    expect(await judgeTeam(data, [evidence])).toBe(data);
    expect(send).toHaveBeenCalledTimes(1);
    reply(response([action]));
    const revised = await judgeTeam(data, [{ ...evidence, revision: 'new', text: evidence.text + ' approved work' }]) as unknown as Ledger;
    expect(revised.tasks).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('no silent hold', async () => {
    reply({ tasks: [], ignored: [] });
    reply({ tasks: [], ignored: [] });
    // An unclassified record is never dropped silently: it stays unsettled for a record-by-record recheck.
    expect(unsettledKeys(await judgeTeam(snap(), [evidence]))).toEqual([evidence.key]);
    // A code-level rejection of a model task becomes an explicit question, never a bare hold.
    reply(response([{ ...action, confidence: 0.5 }]));
    const weak = (await judgeTeam(snap(), [evidence])) as unknown as Ledger;
    expect(weak.autoEvidence[0]).toMatchObject({ outcome: 'question' });
    const reviewId = weak.autoEvidence[0].reviewId;
    expect(weak.reviews.some((r) => r.review_id === reviewId)).toBe(true);
    reply({
      tasks: [],
      ignored: [],
      questions: [
        {
          kind: 'attribution',
          title: '공지 초안의 귀속',
          summary: '어느 프로젝트의 업무인지 확인해 주세요.',
          proofs: [proof],
          choices: ['팀 게시판', '별도'],
        },
      ],
    });
    const asked = (await judgeTeam(snap(), [evidence])) as unknown as Ledger;
    const receipt = asked.autoEvidence[0];
    expect(receipt).toMatchObject({ outcome: 'question', rulesVersion: 'ax-team-v12' });
    const review = asked.reviews.find((r) => r.review_id === receipt.reviewId);
    expect(review).toMatchObject({
      kind: 'classification',
      question_kind: 'attribution',
      // The model's choices are replaced by the kind's fixed answers (D03).
      choices: ['기존 업무에 연결', '다른 프로젝트', '별도 업무'],
      source_group: 'drive:123',
      team_safe: true,
      status: 'open',
    });
  });

  it('questions grouped by source', async () => {
    // A sheet tab is its own group (D04); the file's other records share the file group.
    expect(sourceGroup('drive:sheet:tab:1:A1')).toBe('drive:sheet:tab:1');
    expect(sourceGroup('drive:sheet:activity:2026-12-01')).toBe('drive:sheet');
    expect(sourceGroup('drive:sheet')).toBe('drive:sheet');
    expect(sourceGroup('gmail:abc')).toBe('gmail:abc');
    const rows = [1, 2].map((i) => ({
      ...evidence,
      key: 'drive:sheet:tab:1:A' + (i * 8 - 7),
      title: '개인 업무일지',
      text: i + '행: 보고서 초안 작성 계획 정리',
    }));
    const ask = (ref: number) => ({
      kind: 'source-owner' as const,
      title: '업무일지 작성자 확인',
      summary: '이 일지가 작성자의 실제 업무인지 확인해 주세요.',
      proofs: [{ ref, quote: '보고서 초안 작성 계획' }],
      choices: ['작성자의 실제 수행', '계획일 뿐', '이 팀 업무 아님'],
    });
    reply({ tasks: [], ignored: [], questions: [ask(0), ask(1)] });
    const data = (await judgeTeam(snap(), rows)) as unknown as Ledger;
    const reviews = data.reviews.filter((r) => r.kind === 'classification');
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({
      source_group: 'drive:sheet:tab:1',
      question_kind: 'source-owner',
    });
    expect([...(reviews[0].basis_links as string[])].sort()).toEqual(rows.map((r) => r.key));
    expect(data.autoEvidence.map((r) => r.reviewId)).toEqual([
      reviews[0].review_id,
      reviews[0].review_id,
    ]);
  });

  it('meeting copies count once', async () => {
    const gemini = {
      ...evidence,
      key: 'drive:gemini',
      title: 'Gemini 회의 메모',
      url: 'https://drive.google.com/open?id=gemini',
    };
    const notes = {
      ...evidence,
      key: 'drive:notes',
      title: '회의 정리본.md',
      url: 'https://drive.google.com/open?id=notes',
    };
    const proofs = [proof, { ...proof, ref: 1 }];
    reply(
      response([
        {
          ...action,
          proofs,
          work: proofs.map((p) => ({ ...action.work[0], proof: p })),
        },
      ]),
    );
    const data = (await judgeTeam(snap(), [gemini, notes])) as unknown as Ledger;
    expect(data.worklogs).toHaveLength(1);
    const logLinks = data.links.filter(
      (l) => l.target_type === 'worklog' && l.target_id === data.worklogs[0].worklog_id,
    );
    expect(logLinks.map((l) => l.evidence_key).sort()).toEqual(['drive:gemini', 'drive:notes']);
  });

  it('unconnected person merge', async () => {
    const known = { person_id: 'person-source-auto-known', display_name: 'Heechang Lee' };
    reply(response([planned]));
    const merged = (await judgeTeam({ ...snap(), persons: [known] }, [
      meeting,
    ])) as unknown as Ledger;
    expect(input(0).persons).toEqual([{ name: 'Heechang Lee' }]);
    expect(merged.tasks[0].assignee_id).toBe(known.person_id);
    expect(merged.persons).toHaveLength(1);
    const twin = { person_id: 'person-source-auto-twin', display_name: 'Heechang Lee' };
    reply(response([planned]));
    // Without emails a name is one person: no third record for the same name.
    const reused = (await judgeTeam({ ...snap(), persons: [known, twin] }, [
      meeting,
    ])) as unknown as Ledger;
    expect(reused.persons).toHaveLength(2);
    expect(reused.tasks[0].assignee_id).toBe(known.person_id);
    // No namesakes (decision 2026-12-15): an email-less mention of the name is that person even when emails differ.
    reply(response([planned]));
    const separate = (await judgeTeam(
      {
        ...snap(),
        persons: [
          { ...known, email_digest: 'a' },
          { ...twin, email_digest: 'b' },
        ],
      },
      [meeting],
    )) as unknown as Ledger;
    expect(separate.persons).toHaveLength(2);
    expect(separate.tasks[0].assignee_id).toBe(known.person_id);
  });

  it('explicit assignee wins over the meeting note creator', async () => {
    reply(response([planned]));
    const data = (await judgeTeam(snap(), [
      { ...meeting, creator: { name: '회의 작성자', principal: 'drive-writer' } },
    ])) as unknown as Ledger;
    const owner = data.persons.find((p) => p.display_name === 'Heechang Lee')!;
    const writer = data.persons.find((p) => p.display_name === '회의 작성자')!;
    expect(data.tasks[0].assignee_id).toBe(owner.person_id);
    expect(data.tasks[0].assigned_person_ids).toContain(writer.person_id);
  });

  it('a task removed by a person is ignored as duplicate, not asked again', async () => {
    reply(response([planned]));
    const first = (await judgeTeam(snap(), [meeting])) as unknown as Ledger;
    const task = makeView(first).projects[0].tasks[0];
    const removed = correct(
      first,
      { entity: 'task', op: 'remove', id: task.id, version: task.version ?? 1, fields: {} },
      'person',
      'remove',
      monday,
    ).dataset;
    reply(response([planned]));
    const next = (await judgeTeam(removed, [
      { ...meeting, key: 'drive:copy', url: 'https://drive.google.com/open?id=copy' },
    ])) as unknown as Ledger;
    const receipt = next.autoEvidence.find((r) => r.key === 'drive:copy');
    expect(receipt).toMatchObject({ outcome: 'ignored', reason: 'duplicate' });
    expect(next.reviews.filter((r) => r.kind === 'classification')).toHaveLength(0);
  });

  it('keeps human dates over a conflicting model plan and still links', async () => {
    reply(response([action]));
    const first = await judgeTeam(snap(), [evidence]);
    const task = makeView(first).projects[0].tasks[0];
    const edited = correct(
      first,
      {
        entity: 'task',
        op: 'update',
        id: task.id,
        version: 1,
        fields: { due_date: '2026-12-01' },
      },
      'person',
      'edit',
      monday,
    ).dataset;
    const later = {
      ...evidence,
      revision: '2',
      text: evidence.text + ' 착수일은 2026-12-05로 정했다.',
    };
    reply(
      response([
        {
          ...action,
          taskId: task.id,
          plan: { start: '2026-12-05', proof: { ref: 0, quote: '착수일은 2026-12-05로 정했다' } },
        },
      ]),
    );
    const next = (await judgeTeam(edited, [later])) as unknown as Ledger;
    expect(next.autoEvidence[0]).toMatchObject({ outcome: 'linked' });
    expect(next.tasks[0]).toMatchObject({ due_date: '2026-12-01' });
    expect(next.tasks[0].start_date).not.toBe('2026-12-05');
    expect(next.reviews.filter((r) => r.kind === 'classification')).toHaveLength(0);
  });

  it('retries without a receipt when the matching task belongs to an incomplete run', async () => {
    const pending = {
      ...snap(),
      runs: [{ run_id: 'run-open', state: 'running' }],
      tasks: [
        { task_id: 't-open', project_id: 'existing', title: action.title, run_id: 'run-open' },
      ],
    };
    reply(response([action]));
    const data = (await judgeTeam(pending, [evidence])) as unknown as Ledger;
    expect(unsettledKeys(data)).toEqual([evidence.key]);
    expect(data.autoEvidence ?? []).toHaveLength(0);
    expect(data.reviews).toHaveLength(0);
    expect(data.tasks).toHaveLength(1);
    reply(response([action]));
    await judgeTeam(data, [evidence]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('attaches to the surviving task when the matching task was merged', async () => {
    const merged = {
      ...snap(),
      projects: [...snap().projects, { project_id: 'other', name: '다른 프로젝트', kind: 'core' }],
      tasks: [
        { task_id: 't-old', project_id: 'existing', title: action.title, merged_into: 't-new' },
        { task_id: 't-new', project_id: 'other', title: '공지 운영', status: 'in_progress' },
      ],
    };
    reply(response([action]));
    const data = (await judgeTeam(merged, [evidence])) as unknown as Ledger;
    expect(data.autoEvidence[0]).toMatchObject({ outcome: 'linked' });
    expect(data.tasks).toHaveLength(2);
    expect(data.worklogs[0]).toMatchObject({ task_id: 't-new' });
  });

  it('separates questions about different deliverables from one source', async () => {
    const two = {
      ...snap(),
      tasks: [
        { task_id: 't1', project_id: 'existing', title: '보고서 작성', status: 'in_progress' },
        { task_id: 't2', project_id: 'existing', title: '발표 준비', status: 'in_progress' },
      ],
    };
    const rows = [1, 2].map((i) => ({
      ...evidence,
      key: 'drive:file:tab:' + i + ':A1',
      text: i + '행: 산출물 정리 내용',
    }));
    const ask = (ref: number, taskId: string) => ({
      kind: 'attribution' as const,
      title: '산출물 귀속 확인',
      summary: '이 산출물이 어느 업무에 속하는지 확인해 주세요.',
      proofs: [{ ref, quote: '산출물 정리 내용' }],
      choices: ['이 업무', '별도'],
      taskId,
    });
    reply({ tasks: [], ignored: [], questions: [ask(0, 't1'), ask(1, 't2')] });
    const data = (await judgeTeam(two, rows)) as unknown as Ledger;
    const reviews = data.reviews.filter((r) => r.kind === 'classification');
    expect(reviews.map((r) => r.subject_id).sort()).toEqual(['t1', 't2']);
    expect(new Set(data.autoEvidence.map((r) => r.reviewId)).size).toBe(2);
  });

  it('stores lifecycle and active state on a new project', async () => {
    const withProject = (kind: 'core' | 'ops', lifecycle?: 'ongoing' | 'oneoff') => ({
      ...action,
      projectId: undefined,
      project: {
        name: kind + ' 프로젝트',
        kind,
        lifecycle,
        signals: [{ ref: 0, type: 'assignment' as const, quote: '마감은 2026-12-09로 합의' }],
      },
    });
    const created = async (decision: TaskDecision) => {
      reply(response([decision]));
      const data = (await judgeTeam(snap(), [evidence])) as unknown as Ledger;
      return data.projects.find((p) => p.project_id !== 'existing');
    };
    expect(await created(withProject('core'))).toMatchObject({
      lifecycle: 'oneoff',
      state: 'active',
    });
    expect(await created(withProject('ops'))).toMatchObject({
      lifecycle: 'ongoing',
      state: 'active',
    });
    expect(await created(withProject('core', 'ongoing'))).toMatchObject({ lifecycle: 'ongoing' });
  });
});

describe('v6 judgment schema', () => {
  const proof = { ref: 0, quote: '근거 문장' };
  const v6 = () => ({
    tasks: [
      {
        proofs: [proof],
        confidence: 0.8,
        title: '작업',
        summary: '요약',
        category: '운영·지원',
        project: { name: '프로젝트', kind: 'ops', lifecycle: 'ongoing', signals: [] },
        plan: { proof, assignedAt: '2026-12-01', assignee: '홍길동' },
        work: [],
      },
    ],
    questions: [
      {
        title: '질문',
        summary: '요약',
        proofs: [proof],
        kind: 'progress',
        choices: ['진행 중', '완료'],
      },
    ],
    ignored: [{ ref: 1, reason: 'private' }],
  });

  it('parses v6 decision', () => {
    expect(judgment.safeParse(v6()).success).toBe(true);
    const noLifecycle = v6();
    delete (noLifecycle.tasks[0].project as { lifecycle?: string }).lifecycle;
    expect(judgment.safeParse(noLifecycle).success).toBe(true);
    expect(judgment.safeParse({ ...v6(), deferred: [] }).success).toBe(false);
    const badReason = v6();
    badReason.ignored[0].reason = 'other';
    expect(judgment.safeParse(badReason).success).toBe(false);
    // Question choices are ignored (D03), so any shape the model writes still parses.
    const oneChoice = v6();
    oneChoice.questions[0].choices = ['하나'];
    expect(judgment.safeParse(oneChoice).success).toBe(true);
  });
});
