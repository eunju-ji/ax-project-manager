// @vitest-environment node
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';

it.each([false, true])('filters same-name people by ID, including in example workspaces (example=%s)', async (isExample) => {
  const dom = new JSDOM(readFileSync('public/ax-manager/index.html', 'utf8'), {
    url: 'http://localhost/ax-manager/index.html?workspaceId=test',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  const name = '동명 팀원';
  const persons = ['a', 'b'].map((id) => ({ id: 'person-os-' + id, name }));
  const project = {
    id: 'p',
    name: '테스트',
    kind: 'core',
    files: [],
    tasks: [
      {
        id: 't',
        title: '서로 다른 담당 기록',
        topic: '운영·지원',
        status: 'in_progress',
        planSource: 'activity',
        owner: name,
        ownerId: persons[0].id,
        subtasks: [
          {
            id: 'l',
            title: '확인',
            owner: name,
            ownerId: persons[0].id,
            ...(isExample ? { ownerIds: persons.map(p => p.id), owners: [name, name] } : {}),
            performedAt: '2026-12-07T02:00:00Z',
          },
        ],
      },
    ],
  };
  window.fetch = vi.fn().mockResolvedValue(
    Response.json({
      isExample,
      connectedPersonIds: persons.map(person => person.id),
      correctionData: { persons: [...persons, { id: 'contributor', name: '연결 전 작업자' }], tasks: [], worklogs: [], reviews: [] },
      demoAsOf: '2026-12-07',
      projects: [project],
      taskStates: [],
      reviews: [],
      decisions: [],
    }),
  );
  try {
    for (const file of ['model', 'manager'])
      window.eval(readFileSync('public/ax-manager/' + file + '.js', 'utf8'));
    const tabs = () => [
      ...window.document.querySelectorAll<HTMLButtonElement>('[data-action="week-person"]'),
    ];
    await vi.waitFor(() =>
      expect(tabs().map((tab) => tab.textContent)).toEqual(['전체', name, name]),
    );
    expect(tabs().map((tab) => tab.dataset.value)).toEqual(['전체', persons[0].id, persons[1].id]);
    const count = () => window.document.querySelector('.summary-number strong')?.textContent;
    tabs()[1].click();
    expect(count()).toBe('1');
    tabs()[2].click();
    expect(count()).toBe(isExample ? '1' : '0');
    expect(window.document.body.textContent).not.toContain('person-os-');
  } finally {
    window.close();
  }
});
