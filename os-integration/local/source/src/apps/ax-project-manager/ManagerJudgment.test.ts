// @vitest-environment node
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';

const day = (d: string) => ({
  id: 'w-' + d,
  title: '작업',
  owner: '',
  ownerId: '',
  performedAt: d + 'T02:00:00Z',
  performedAtPrecision: 'datetime',
});
const baseTask = { topic: '운영·지원', planSource: 'activity', owner: '', ownerId: '', subtasks: [] };
const projects = [
  {
    id: 'p-open',
    name: '진행 프로젝트',
    kind: 'core',
    state: 'active',
    reopenedAt: '2026-12-08T00:00:00Z',
    files: [],
    tasks: [
      { ...baseTask, id: 't1', title: '끝낸 일', status: 'completed', subtasks: [day('2026-12-01')] },
      { ...baseTask, id: 't2', title: '하는 일', status: 'in_progress', subtasks: [day('2026-12-06')] },
      { ...baseTask, id: 't3', title: '할 일', status: 'planned', assignedAt: '2026-12-07' },
    ],
  },
  {
    id: 'p-other',
    name: '다른 진행 프로젝트',
    kind: 'core',
    state: 'active',
    files: [],
    tasks: [{ ...baseTask, id: 't4', title: '다른 일', status: 'planned', assignedAt: '2026-12-08' }],
  },
  {
    id: 'p-closed',
    name: '끝난 행사',
    kind: 'core',
    state: 'closed',
    lifecycle: 'oneoff',
    closedAt: '2026-12-08T00:00:00Z',
    outcome: '행사를 마쳤습니다.',
    files: [{ id: 'f', name: '결과 보고서', url: 'https://docs.google.com/document/d/x', role: '산출물' }],
    tasks: [
      {
        ...baseTask,
        id: 't5',
        title: '행사 준비',
        status: 'completed',
        // 12/9 is after the close and must not appear in the history.
        subtasks: [day('2026-11-20'), day('2026-12-07'), day('2026-12-09')],
      },
    ],
  },
];
const review = {
  id: 'rv-1',
  version: 3,
  status: 'open',
  subjectType: 'task',
  subjectId: 't2',
  title: '이 자료는 어디에 속하나요?',
  proposal: '하는 일과 관련 있어 보입니다.',
  projectName: '진행 프로젝트',
  questionKind: 'attribution',
  choices: ['기존 업무에 연결', '다른 프로젝트', '별도 업무'],
  evidence: [
    { title: '회의록', url: 'https://docs.google.com/document/d/m' },
    { title: 'Google Chat', url: '' },
  ],
};
const view = (extra: Record<string, unknown> = {}) => ({
  connectedPersonIds: ['person-os-me'],
  viewerConnected: true,
  correctionReady: true,
  role: 'member',
  correctionData: { persons: [{ id: 'person-os-me', name: '나' }], tasks: [], worklogs: [], reviews: [] },
  demoAsOf: '2026-12-09',
  projects: structuredClone(projects),
  classificationReviews: [review],
  taskStates: [],
  reviews: [],
  decisions: [],
  ...extra,
});

let dom: JSDOM | undefined;
afterEach(() => dom?.window.close());

type Reply = (init?: RequestInit) => Response | Promise<Response>;

async function open(responses: Reply[], first = view()) {
  dom = new JSDOM(readFileSync('public/ax-manager/index.html', 'utf8'), {
    url: 'http://localhost/ax-manager/index.html?workspaceId=test',
    runScripts: 'outside-only',
  });
  const posts: unknown[] = [];
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return (responses.shift() ?? (() => Response.json({ ok: true })))(init);
    }
    return Response.json(fetch.mock.calls.length === 1 ? first : view({ classificationReviews: [] }));
  });
  dom.window.fetch = fetch as unknown as typeof dom.window.fetch;
  for (const file of ['model', 'manager'])
    dom.window.eval(readFileSync('public/ax-manager/' + file + '.js', 'utf8'));
  const doc = dom.window.document;
  await vi.waitFor(() => expect(doc.querySelector('.wbs-project-row')).not.toBeNull());
  return { doc, posts, fetch };
}

it('renders the progress bar, period and the closed project section without a reopened badge', async () => {
  const { doc } = await open([]);
  const row = [...doc.querySelectorAll('.wbs-project-row')].find((r) =>
    r.textContent?.includes('진행 프로젝트'),
  )!;
  expect(row.querySelector('.wbs-progress')?.textContent).toContain('완료 1 · 진행 1 · 예정 1');
  expect(row.querySelectorAll('.progress-segments i')).toHaveLength(3);
  expect(row.querySelector('.wbs-period')?.textContent).toContain('12/1–12/6');
  expect(row.querySelector('.wbs-period')?.textContent).toContain('마지막 활동 3일 전');
  expect(row.textContent).not.toContain('다시 열림');
  const other = [...doc.querySelectorAll('.wbs-project-row')].find((r) =>
    r.textContent?.includes('다른 진행 프로젝트'),
  )!;
  expect(other.querySelector('.wbs-period')?.textContent).toContain('12/8 배정 · 마감 없음');
  // Closed projects appear in the separate history section.
  expect([...doc.querySelectorAll('.wbs-project-row')].some((r) => r.textContent?.includes('끝난 행사'))).toBe(false);
  const filters = doc.querySelector('.project-toolbar .status-filters')!.textContent;
  expect(filters).toContain('전체 3');
  expect(filters).toContain('진행 중 2');
  expect(filters).toContain('종료 1');
  const toggle = doc.querySelector<HTMLButtonElement>('[data-action="closed-projects"]')!;
  expect(toggle.textContent).toContain('종료된 프로젝트 1');
  expect(doc.querySelector('.closed-projects-list')).toBeNull();
  toggle.click();
  const list = doc.querySelector('.closed-projects-list')!;
  expect(list.textContent).toContain('끝난 행사');
  expect(list.textContent).toContain('11/20–12/8');
  expect(list.textContent).toContain('행사를 마쳤습니다.');
  expect(list.querySelector('a')?.getAttribute('href')).toBe('https://docs.google.com/document/d/x');
  const scope = (key: string) => doc.querySelector<HTMLButtonElement>(`[data-action="project-status"][data-value="${key}"]`)!;
  scope('closed').click();
  expect(doc.querySelectorAll('.wbs-project-row')).toHaveLength(0);
  expect(doc.querySelectorAll('.closed-projects-list li')).toHaveLength(1);
  scope('active').click();
  expect(doc.querySelectorAll('.wbs-project-row')).toHaveLength(2);
  expect(doc.querySelector('.closed-projects')).toBeNull();
  scope('all').click();
  const search = doc.querySelector<HTMLInputElement>('#homeSearch')!;
  search.value = '행사 준비';
  search.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }));
  expect(scope('all').textContent).toContain('전체 1');
  expect(scope('active').textContent).toContain('진행 중 0');
  expect(scope('closed').textContent).toContain('종료 1');
});

async function openReview(responses: Reply[] = [], first = view()) {
  const ctx = await open(responses, first);
  ctx.doc.querySelector<HTMLButtonElement>('[data-action="reviews"]')!.click();
  const form = ctx.doc.querySelector<HTMLFormElement>('.classification-form[data-review="rv-1"]')!;
  const choice = (label: string) =>
    [...form.querySelectorAll<HTMLButtonElement>('button[name="choice"]')].find(
      (b) => b.value === label,
    )!;
  return { ...ctx, form, choice };
}

it('includes a project without tasks and combines its owner with the search term', async () => {
  const empty = { id: 'p-empty', name: '신규 계획', kind: 'core', state: 'active', ownerId: 'person-os-me', files: [], tasks: [] };
  const { doc } = await open([], view({ projects: [...projects, empty] }));
  const count = () => doc.querySelector('[data-action="project-status"][data-value="all"] span')?.textContent;
  expect(count()).toBe('4');
  const owner = doc.querySelector<HTMLSelectElement>('#ownerFilter')!;
  owner.value = 'person-os-me';
  owner.dispatchEvent(new doc.defaultView!.Event('change', { bubbles: true }));
  expect(count()).toBe('1');
  expect(doc.querySelector('.wbs-project-row')?.textContent).toContain('신규 계획');
  const query = doc.querySelector<HTMLInputElement>('#homeSearch')!;
  query.value = '끝난 행사';
  query.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }));
  expect(count()).toBe('0');
  expect(doc.querySelectorAll('.wbs-project-row')).toHaveLength(0);
});

it('shows choices as buttons with evidence links and sends a choice', async () => {
  const { form, choice, posts, doc } = await openReview();
  expect([...form.querySelectorAll<HTMLButtonElement>('button[name="choice"]')].map((b) => b.value)).toEqual([
    '기존 업무에 연결',
    '다른 프로젝트',
    '별도 업무',
    '다른 태스크에 연결…',
  ]);
  const evidence = form.closest('.review-record')!.querySelector('.review-evidence')!;
  expect(evidence.querySelector('a')?.getAttribute('href')).toBe('https://docs.google.com/document/d/m');
  expect(evidence.textContent).toContain('Google Chat');
  expect(evidence.querySelectorAll('a')).toHaveLength(1);
  choice('별도 업무').click();
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ entity: 'review', id: 'rv-1', version: 3, choice: '별도 업무' });
  await vi.waitFor(() => expect(doc.querySelector('.classification-form[data-review="rv-1"]')).toBeNull());
});

it('asks for a project before sending "다른 프로젝트", excluding closed projects', async () => {
  const { form, choice, posts } = await openReview();
  const picker = form.querySelector<HTMLElement>('.choice-picker')!;
  expect(picker.hidden).toBe(true);
  choice('다른 프로젝트').click();
  await new Promise((r) => setTimeout(r, 0));
  expect(posts).toHaveLength(0);
  expect(picker.hidden).toBe(false);
  const select = picker.querySelector<HTMLSelectElement>('select[name="project_id"]')!;
  expect([...select.options].map((o) => o.value)).toEqual(['', 'p-open', 'p-other']);
  select.value = 'p-other';
  picker.querySelector<HTMLButtonElement>('button[name="choice-confirm"]')!.click();
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({
    entity: 'review',
    id: 'rv-1',
    version: 3,
    choice: '다른 프로젝트',
    project_id: 'p-other',
  });
});

it('opens the free-text answer from "다른 태스크에 연결…" without sending (A09)', async () => {
  const { form, choice, posts } = await openReview();
  const other = form.querySelector<HTMLElement>('.other-answer')!;
  expect(other.hidden).toBe(true);
  choice('다른 태스크에 연결…').click();
  await new Promise((r) => setTimeout(r, 0));
  expect(other.hidden).toBe(false);
  expect(other.querySelector('select[name="task"]')).not.toBeNull();
  expect(posts).toHaveLength(0);
});

it('does not offer the free-text path on a project close question (A09)', async () => {
  const close = {
    ...review,
    subjectType: 'project',
    subjectId: 'p-open',
    questionKind: 'close-project',
    choices: ['종료', '계속 진행'],
  };
  const { form } = await openReview([], view({ classificationReviews: [close] }));
  expect([...form.querySelectorAll<HTMLButtonElement>('button[name="choice"]')].map((b) => b.value)).toEqual([
    '종료',
    '계속 진행',
  ]);
  expect(form.closest('.review-record')!.querySelector('.review-scope')?.textContent).toBe('프로젝트 종료 확인');
});

it('names a question the same on the task tag and the review card (A11)', async () => {
  const owner = { ...review, questionKind: 'source-owner', choices: ['작성자의 실제 수행', '이 팀 업무 아님'] };
  const { doc, form } = await openReview([], view({ classificationReviews: [owner] }));
  expect(form.closest('.review-record')!.querySelector('.review-scope')?.textContent).toBe('작성자 확인');
  doc.querySelector<HTMLElement>('.wbs-title-toggle[data-id="p-open"]')!.click();
  await vi.waitFor(() => expect(doc.querySelector('[data-gantt-task="t2"]')).not.toBeNull());
  const tags = [...doc.querySelectorAll('[data-gantt-task="t2"] .check-tag')].map((t) => t.textContent);
  expect(tags).toContain('작성자 확인');
  expect(tags).not.toContain('담당 확인');
});

it('labels a completion question and its answers the same in the review box and the task (A12)', async () => {
  const completion = { id: 'cr-1', kind: 'completion', project: 'p-open', taskId: 't2', title: '하는 일을 마쳤나요?', desc: '결과 보고가 올라왔습니다.' };
  const { doc } = await open([], view({ classificationReviews: [], reviews: [completion] }));
  doc.querySelector<HTMLButtonElement>('[data-action="reviews"]')!.click();
  const card = [...doc.querySelectorAll('.review-drawer .review-record')].find((r) =>
    r.querySelector('[data-action="review-answer"]'),
  )!;
  const labels = (root: Element) => ({
    heading: root.querySelector('.review-scope')?.textContent,
    answers: [...root.querySelectorAll('[data-action="review-answer"]')].map((b) => b.textContent),
  });
  const inBox = labels(card);
  expect(inBox).toEqual({ heading: '완료 확인', answers: ['완료', '진행 중'] });
  // jsdom has no scrollIntoView; opening the task scrolls to it.
  dom!.window.HTMLElement.prototype.scrollIntoView = () => {};
  card.querySelector<HTMLButtonElement>('[data-action="review-task"]')!.click();
  const inTask = doc.querySelector('[data-review-id="cr-1"]')!;
  expect(labels(inTask)).toEqual(inBox);
});

it('reloads on a stale version and shows a short message', async () => {
  const { choice, doc, fetch } = await openReview([
    () => Response.json({ error: 'stale' }, { status: 409 }),
  ]);
  const gets = fetch.mock.calls.filter(([, init]) => init?.method !== 'POST').length;
  choice('별도 업무').click();
  await vi.waitFor(() =>
    expect(doc.querySelector('.demo-mark[role="status"]')?.textContent).toContain('다른 팀원이 먼저 답했습니다'),
  );
  expect(fetch.mock.calls.filter(([, init]) => init?.method !== 'POST').length).toBe(gets + 1);
  expect(doc.querySelector('.review-drawer .review-save')?.textContent).toBe(
    '다른 팀원이 먼저 답했습니다. 최신 내용으로 다시 불러왔습니다.',
  );
});

it('locks the answer buttons while sending and says the answer was saved (A08)', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const { form, choice, doc } = await openReview([
    async () => {
      await gate;
      return Response.json({ ok: true });
    },
  ]);
  choice('별도 업무').click();
  await vi.waitFor(() => expect(form.querySelector('[role="status"]')?.textContent).toBe('보내는 중'));
  expect([...form.querySelectorAll<HTMLButtonElement>('button')].every((b) => b.disabled)).toBe(true);
  expect(form.getAttribute('aria-busy')).toBe('true');
  release();
  await vi.waitFor(() =>
    expect(doc.querySelector('.review-drawer .review-save')?.textContent).toBe('답변을 저장했습니다.'),
  );
});

it('reloads a free-text answer on a conflict with the same message as the choices (A10)', async () => {
  const work = { ...review, questionKind: undefined, choices: undefined, missingWork: true, canConfirmPlan: true };
  const { doc, fetch, posts } = await openReview(
    [() => Response.json({ error: 'stale' }, { status: 409 })],
    view({ classificationReviews: [work] }),
  );
  const gets = fetch.mock.calls.filter(([, init]) => init?.method !== 'POST').length;
  doc.querySelector<HTMLButtonElement>('.classification-form[data-review="rv-1"] button[value="예정 확인"]')!.click();
  await vi.waitFor(() =>
    expect(doc.querySelector('.review-drawer .review-save')?.textContent).toBe(
      '다른 팀원이 먼저 답했습니다. 최신 내용으로 다시 불러왔습니다.',
    ),
  );
  expect(posts).toHaveLength(1);
  expect(fetch.mock.calls.filter(([, init]) => init?.method !== 'POST').length).toBe(gets + 1);
});

it('sends a free-text answer unchanged and says it was saved (A08)', async () => {
  const work = { ...review, questionKind: undefined, choices: undefined, missingWork: true, canConfirmPlan: true };
  const { doc, posts } = await openReview([], view({ classificationReviews: [work] }));
  doc.querySelector<HTMLButtonElement>('.classification-form[data-review="rv-1"] button[value="예정 확인"]')!.click();
  await vi.waitFor(() =>
    expect(doc.querySelector('.review-drawer .review-save')?.textContent).toBe('답변을 저장했습니다.'),
  );
  expect(posts).toEqual([{ entity: 'review', op: 'decide', id: 'rv-1', version: 3, fields: { decision: '예정 확인' } }]);
});

it('does not report a saved answer as failed when the reload fails (A08)', async () => {
  const { choice, doc, fetch } = await openReview();
  fetch.mockImplementation(async (_url: string, init?: RequestInit) =>
    init?.method === 'POST' ? Response.json({ ok: true }) : new Response('', { status: 500 }),
  );
  choice('별도 업무').click();
  await vi.waitFor(() =>
    expect(doc.querySelector('.review-drawer .review-save')?.textContent).toBe(
      '답변을 저장했습니다. 목록을 다시 불러오지 못했습니다. 목록 새로 불러오기를 누르세요.',
    ),
  );
});

it('surfaces 403 as a message and unlocks the choices', async () => {
  const { choice, form } = await openReview([
    () => Response.json({ error: '업무 계정을 연결한 팀원만 검토에 답할 수 있습니다.' }, { status: 403 }),
  ]);
  choice('별도 업무').click();
  await vi.waitFor(() =>
    expect(form.querySelector('[role="status"]')?.textContent).toContain('업무 계정을 연결한 팀원만'),
  );
  expect(choice('별도 업무').disabled).toBe(false);
  expect(form.getAttribute('aria-busy')).toBe('false');
});

it('disables the choices when the viewer has not connected a work account', async () => {
  const { form } = await openReview([], view({ viewerConnected: false }));
  const buttons = [...form.querySelectorAll<HTMLButtonElement>('button[name="choice"]')];
  expect(buttons.every((b) => b.disabled)).toBe(true);
  expect(form.textContent).toContain('업무 계정을 연결하면 답할 수 있습니다');
});

// Assignee and worker questions appear only for tasks and logs in the correction ledger.
const ledger = { persons: [{ id: 'person-os-me', name: '나' }], tasks: [{ id: 't2' }], worklogs: [{ id: 'w-2026-12-06' }], reviews: [] };

it('offers a way to connect the work account next to the disabled answers (A13)', async () => {
  const { form, doc, posts } = await openReview([], view({ viewerConnected: false, correctionData: ledger }));
  expect(doc.querySelector('[data-worker-review] [data-action="connect-account"]')).not.toBeNull();
  const connect = form.querySelector<HTMLButtonElement>('[data-action="connect-account"]')!;
  expect(connect.textContent).toBe('업무 계정 연결하기');
  expect(connect.type).toBe('button');
  expect(connect.disabled).toBe(false);
  // Questions without choice buttons (missing assignee) get the same way out.
  expect(doc.querySelector('[data-assignee-review] [data-action="connect-account"]')).not.toBeNull();
  const messages: unknown[] = [];
  doc.defaultView!.addEventListener('message', (e) => messages.push(e.data));
  // jsdom has no CSS; closing the drawer escapes the selector of the control that opened it.
  Object.assign(doc.defaultView!, { CSS: { escape: (s: string) => s } });
  connect.click();
  await vi.waitFor(() => expect(messages).toContainEqual({ type: 'ax-manager:accounts' }));
  expect(doc.querySelector('.review-drawer')).toBeNull();
  expect(posts).toHaveLength(0);
});

it('marks an empty review list with a check, not a search icon (A21)', async () => {
  const owned = structuredClone(projects).map((p) => ({
    ...p,
    tasks: p.tasks.map((t) => ({ ...t, owner: '나', ownerId: 'person-os-me' })),
  }));
  const { doc } = await open([], view({ projects: owned, classificationReviews: [] }));
  doc.querySelector<HTMLButtonElement>('[data-action="reviews"]')!.click();
  const empty = doc.querySelector('.review-drawer .empty')!;
  expect(empty.textContent).toContain('모두 확인했습니다.');
  expect(empty.querySelector('path')?.getAttribute('d')).toBe('m5 12 4 4L19 6');
});

it('clears "저장됨" a few seconds after a correction is saved (A21)', async () => {
  const { doc, posts } = await openReview([], view({ correctionData: ledger }));
  const select = doc.querySelector<HTMLSelectElement>('[data-assign-missing]')!;
  select.value = 'person-os-me';
  select.dispatchEvent(new doc.defaultView!.Event('change', { bubbles: true }));
  const status = () => doc.querySelector('.demo-mark[role="status"]')?.textContent;
  await vi.waitFor(() => expect(status()).toBe('저장됨'));
  expect(posts).toHaveLength(1);
  await vi.waitFor(() => expect(status()).toBe(''), { timeout: 6000 });
}, 10000);

it('keeps closed-project work up to the close in the weekly view and heatmap', async () => {
  const { doc } = await open([]);
  // Only the closed project's December 7 work falls within this week.
  const listed = [...doc.querySelectorAll<HTMLElement>('.weekly-report [data-task]')].map(row => row.dataset.task);
  expect(listed).toEqual(['t5']);
  expect(doc.querySelector('.summary-number strong')?.textContent).toBe('1');
  expect(doc.querySelector('.weekly-report')?.textContent).toContain('끝난 행사');
  const cell = (d: string) => doc.querySelector(`.heatmap-cell[data-value="${d}"]`)!;
  expect(cell('2026-11-20').className).toContain('level-1');
  expect(cell('2026-12-07').className).toContain('level-1');
  expect(cell('2026-12-09').className).toContain('level-0');
});

const teamReview = {
  ...review,
  id: 'rv-1',
  subjectType: 'team',
  subjectId: null,
  projectName: null,
  questionKind: 'attribution',
};

it('asks for a project before "별도 업무" when the review has no home project', async () => {
  const { form, choice, posts } = await openReview([], view({ classificationReviews: [teamReview] }));
  choice('별도 업무').click();
  await new Promise((r) => setTimeout(r, 0));
  expect(posts).toHaveLength(0);
  const picker = form.querySelector<HTMLElement>('.choice-picker')!;
  expect(picker.hidden).toBe(false);
  picker.querySelector<HTMLSelectElement>('select[name="project_id"]')!.value = 'p-open';
  picker.querySelector<HTMLButtonElement>('button[name="choice-confirm"]')!.click();
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({ choice: '별도 업무', project_id: 'p-open' });
});

it('opens the project picker when the server still asks for a project', async () => {
  const { form, choice, posts } = await openReview([
    () => Response.json({ error: '업무를 둘 프로젝트를 선택하세요.' }, { status: 400 }),
  ]);
  choice('별도 업무').click();
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  await vi.waitFor(() => expect(form.querySelector<HTMLElement>('.choice-picker')!.hidden).toBe(false));
  form.querySelector<HTMLSelectElement>('select[name="project_id"]')!.value = 'p-other';
  form.querySelector<HTMLButtonElement>('button[name="choice-confirm"]')!.click();
  await vi.waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]).toMatchObject({ choice: '별도 업무', project_id: 'p-other' });
});

it('sends a consolidation proposal answer without a task picker', async () => {
  const proposal = { ...teamReview, hasProposal: true, choices: ['기존 업무에 연결', '별도 업무'] };
  const { form, choice, posts } = await openReview([], view({ classificationReviews: [proposal] }));
  choice('기존 업무에 연결').click();
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ entity: 'review', id: 'rv-1', version: 3, choice: '기존 업무에 연결' });
  expect(form.querySelector<HTMLElement>('.choice-picker')!.hidden).toBe(true);
});

it('says the review list was reloaded instead of claiming a save', async () => {
  const { doc } = await openReview();
  const reload = doc.querySelector<HTMLButtonElement>('[data-action="reset-reviews"]')!;
  expect(reload.textContent).toBe('목록 새로 불러오기');
  reload.click();
  await vi.waitFor(() =>
    expect(doc.querySelector('.demo-mark[role="status"]')?.textContent).toBe('최신 검토 목록을 불러왔습니다'),
  );
  expect(doc.body.textContent).not.toContain('저장됨');
});

it('says what each hiding answer would hide before answering (D04, D05)', async () => {
  const owner = {
    ...review,
    questionKind: 'source-owner',
    choices: ['작성자의 실제 수행', '계획 문서(작업으로 세지 않음)', '이 팀 업무 아님'],
    impact: { notTeam: { tasks: 2, worklogs: 5 }, planOnly: { worklogs: 3 } },
  };
  const { form } = await openReview([], view({ classificationReviews: [owner] }));
  const note = form.querySelector('.review-impact')!.textContent;
  expect(note).toContain("'이 팀 업무 아님': 태스크 2개·작업 내역 5건을 숨깁니다.");
  expect(note).toContain("'계획 문서(작업으로 세지 않음)': 작업 내역 3건을 숨기고");
});

it('counts progress tasks only and shows excluded tasks apart (D11)', async () => {
  const withCancelled = structuredClone(projects);
  withCancelled[0].tasks.push({ ...baseTask, id: 't9', title: '취소한 일', status: 'cancelled', subtasks: [] } as never);
  const { doc } = await open([], view({ projects: withCancelled }));
  const row = [...doc.querySelectorAll('.wbs-project-row')].find((r) => r.textContent?.includes('진행 프로젝트'))!;
  expect(row.querySelector('small')?.textContent).toContain('태스크 3 · 취소 1');
});

it('lists automatic changes in the review box and undoes a move (D14)', async () => {
  const auto = [
    { id: 'RV-auto-1', title: '태스크 이동: 하는 일 → 다른 진행 프로젝트', reason: '목표가 같음', appliedAt: '2026-12-08T00:00:00Z', undoable: true },
    { id: 'RV-auto-2', title: '태스크 합치기: 할 일 → 하는 일', reason: '같은 결과', appliedAt: '2026-12-08T00:00:00Z', undoable: false },
  ];
  const { doc, posts } = await open([], view({ autoActions: auto }));
  doc.defaultView!.confirm = () => true;
  doc.querySelector<HTMLButtonElement>('[data-action="reviews"]')!.click();
  const section = doc.querySelector('.auto-actions')!;
  expect(section.textContent).toContain('자동 처리됨');
  expect(section.textContent).toContain('목표가 같음');
  expect(section.textContent).toContain('합치기는 되돌릴 수 없습니다.');
  expect(section.querySelectorAll('[data-action="auto-undo"]')).toHaveLength(1);
  section.querySelector<HTMLButtonElement>('[data-action="auto-undo"]')!.click();
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ entity: 'auto-action', op: 'undo', id: 'RV-auto-1' });
  await vi.waitFor(() =>
    expect(doc.querySelector('.demo-mark[role="status"]')?.textContent).toBe('자동 처리를 되돌렸습니다.'),
  );
  expect(doc.querySelector('.auto-actions')).toBeNull();
});

it('lets an admin show hidden material again and labels a closed project 종료 (D04)', async () => {
  dom = new JSDOM(readFileSync('public/ax-manager/index.html', 'utf8'), {
    url: 'http://localhost/ax-manager/index.html?workspaceId=test&view=admin',
    runScripts: 'outside-only',
  });
  const posts: unknown[] = [];
  const hidden = [{ id: 'RV-src', version: 2, title: '다른 팀 계획표', answer: '이 팀 업무 아님', decidedAt: '2026-12-08T00:00:00Z', tasks: 1, worklogs: 4 }];
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true });
    }
    return Response.json(view({ role: 'admin', hiddenSources: posts.length ? [] : hidden }));
  });
  dom.window.fetch = fetch as unknown as typeof dom.window.fetch;
  dom.window.confirm = () => true;
  for (const file of ['model', 'manager'])
    dom.window.eval(readFileSync('public/ax-manager/' + file + '.js', 'utf8'));
  const doc = dom.window.document;
  await vi.waitFor(() => expect(doc.querySelector('.hidden-sources')).not.toBeNull());
  const card = [...doc.querySelectorAll('.admin-project')].find((c) => c.textContent?.includes('끝난 행사'))!;
  expect(card.querySelector('.admin-meta small')?.textContent).toBe('종료');
  const section = doc.querySelector('.hidden-sources')!;
  expect(section.textContent).toContain('다른 팀 계획표');
  expect(section.textContent).toContain('태스크 1개 · 작업 내역 4건');
  section.querySelector<HTMLButtonElement>('[data-action="hidden-release"]')!.click();
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ entity: 'hidden', op: 'release', id: 'RV-src', version: 2 });
  await vi.waitFor(() => expect(doc.querySelector('.hidden-sources')?.textContent).toContain('숨긴 자료가 없습니다.'));
  await vi.waitFor(() =>
    expect(doc.querySelector('.admin-status')?.textContent).not.toBe('저장 중'),
  );
});

// project-timeline-and-review.md §2, §4 사례 1·2: one bar (기간), work-day dots, plan evidence only.
it('draws one period bar to today with work-day dots, and only the plan for a planned project', async () => {
  const log = (d: string, id: string) => ({ ...day(d), id });
  const gantt = [
    {
      id: 'p-bar',
      name: '막대 프로젝트',
      kind: 'core',
      state: 'active',
      files: [],
      tasks: [
        {
          ...baseTask,
          id: 'tb',
          title: '하는 중',
          status: 'in_progress',
          subtasks: [log('2026-12-01', 'b1'), log('2026-12-01', 'b2'), log('2026-12-05', 'b3')],
        },
        {
          ...baseTask,
          id: 'tc',
          title: '끝낸 일',
          status: 'completed',
          completedAt: '2026-12-05T09:00:00Z',
          subtasks: [log('2026-12-01', 'c1'), log('2026-12-05', 'c2')],
        },
      ],
    },
    {
      id: 'p-plan',
      name: '계획만 있는 프로젝트',
      kind: 'core',
      state: 'active',
      files: [],
      tasks: [
        {
          ...baseTask,
          id: 'tp',
          title: '1월에 시작',
          status: 'planned',
          startDate: '2027-01-10',
          planEvidenceAt: '2026-12-01T01:00:00Z',
          planEvidenceDateKind: 'decision',
          plannedReason: '12/1 회의에서 1/10 시작으로 정했습니다.',
        },
      ],
    },
  ];
  const { doc } = await open([], view({ projects: gantt, demoAsOf: '2026-12-10' }));
  const labels = [...doc.querySelectorAll('.gantt-legend')[0].querySelectorAll('span')].map((s) => s.textContent);
  expect(labels).toEqual(['기간', '완료', '계획', '작업일']);
  expect(doc.querySelector('.gantt-continue, .lg-open')).toBeNull();
  const projectRow = (name: string) =>
    [...doc.querySelectorAll('.wbs-project-row')].find((r) => r.textContent?.includes(name))!;
  const summary = projectRow('막대 프로젝트').querySelectorAll('.timeline-summary.gantt-period');
  expect(summary).toHaveLength(1);
  expect(summary[0].getAttribute('title')).toContain('기간 12/1–12/10 · 마지막 작업 12/5');
  // A planned project shows its plan outline only: no bar, no work days.
  const planRow = projectRow('계획만 있는 프로젝트');
  expect(planRow.querySelector('.gantt-period')).toBeNull();
  const expand = async (projectId: string, taskId: string) => {
    doc.querySelector<HTMLElement>(`.wbs-title-toggle[data-id="${projectId}"]`)!.click();
    await vi.waitFor(() => expect(doc.querySelector(`[data-gantt-task="${taskId}"]`)).not.toBeNull());
  };
  await expand('p-bar', 'tb');
  const task = (id: string) => doc.querySelector(`[data-gantt-task="${id}"]`)!;
  const bars = task('tb').querySelectorAll('.gantt-period');
  expect(bars).toHaveLength(1);
  // Open: 12/1 to the today line (12/10 middle) in a 31-day month.
  const style = bars[0].getAttribute('style')!;
  expect(style).toMatch(/^left:0%;width:30\.64/);
  const dots = [...task('tb').querySelectorAll('.gantt-day')].map((d) => d.getAttribute('aria-label'));
  expect(dots).toEqual(['12월 1일 · 작업 2건', '12월 5일 · 작업 1건']);
  // Completed: ends on its completion day, not today.
  const done = task('tc').querySelector('.gantt-period')!;
  expect(done.className).toContain('completed');
  expect(done.getAttribute('title')).toBe('기간 12/1–12/5 · 완료');
  await expand('p-plan', 'tp');
  // The plan outline is the only mark: the meeting day is not a work day.
  expect(task('tp').querySelectorAll('.gantt-plan')).toHaveLength(0); // 1/10 is outside December
  expect(task('tp').querySelector('.gantt-period')).toBeNull();
  expect(task('tp').querySelectorAll('.gantt-day')).toHaveLength(0);
  // Next month: the plan outline from 1/10, still no bar and no work day.
  doc.querySelector<HTMLElement>('[data-action="timeline-month"][data-step="1"]')!.click();
  await vi.waitFor(() => expect(task('tp').querySelectorAll('.gantt-plan')).toHaveLength(1));
  expect(task('tp').querySelector('.gantt-period, .gantt-day')).toBeNull();
  expect(projectRow('계획만 있는 프로젝트').querySelector('.gantt-plan')).not.toBeNull();
});
