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

async function open(responses: Array<(init?: RequestInit) => Response>, first = view()) {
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
  expect(row.querySelector('.wbs-period')?.textContent).toContain('12/1~12/6');
  expect(row.querySelector('.wbs-period')?.textContent).toContain('마지막 활동 3일 전');
  expect(row.textContent).not.toContain('다시 열림');
  const other = [...doc.querySelectorAll('.wbs-project-row')].find((r) =>
    r.textContent?.includes('다른 진행 프로젝트'),
  )!;
  expect(other.querySelector('.wbs-period')?.textContent).toContain('12/8 배정~미정');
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

async function openReview(responses: Array<(init?: RequestInit) => Response> = [], first = view()) {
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
    '기타',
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

it('opens the free-text answer for 기타 without sending', async () => {
  const { form, choice, posts } = await openReview();
  const other = form.querySelector<HTMLElement>('.other-answer')!;
  expect(other.hidden).toBe(true);
  choice('기타').click();
  await new Promise((r) => setTimeout(r, 0));
  expect(other.hidden).toBe(false);
  expect(other.querySelector('select[name="task"]')).not.toBeNull();
  expect(posts).toHaveLength(0);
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
});

it('surfaces 403 as a message', async () => {
  const { choice, form } = await openReview([
    () => Response.json({ error: '업무 계정을 연결한 팀원만 검토에 답할 수 있습니다.' }, { status: 403 }),
  ]);
  choice('별도 업무').click();
  await vi.waitFor(() =>
    expect(form.querySelector('[role="status"]')?.textContent).toContain('업무 계정을 연결한 팀원만'),
  );
});

it('disables the choices when the viewer has not connected a work account', async () => {
  const { form } = await openReview([], view({ viewerConnected: false }));
  const buttons = [...form.querySelectorAll<HTMLButtonElement>('button[name="choice"]')];
  expect(buttons.every((b) => b.disabled)).toBe(true);
  expect(form.textContent).toContain('업무 계정을 연결하면 답할 수 있습니다');
});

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
