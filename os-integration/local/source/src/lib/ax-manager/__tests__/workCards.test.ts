import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Evidence } from '../autoSources';
import { buildCards, cardKind, recordRole, renderCard } from '../workCards';
import { sameProject, type Snapshot } from '../autoJudgment';

const doc = (over: Partial<Evidence> = {}): Evidence => ({
  key: 'drive:f1',
  revision: '1',
  title: '주간 회의록 12/9',
  text:
    '참석: 김하늘, 박도윤\n안건 1. 공유 드라이브 이관 일정\n결정: 3팀 이관은 12/18까지 마친다.\n다음 단계: 박도윤 - 3팀 권한 대응표 작성 (12/12까지)\n' +
    '기타 논의 '.repeat(120),
  url: 'https://drive.google.com/open?id=f1',
  date: '2026-12-09T02:00:00Z',
  service: 'Google Drive',
  ...over,
});

describe('work card kinds and reading order', () => {
  it('reads plans and decisions before execution and messages', () => {
    expect(recordRole(doc({ title: '관리장 기획서' }))).toBe('plan');
    expect(recordRole(doc())).toBe('decision');
    expect(recordRole(doc({ key: 'github:commits:team/repo:2026-12-09' }))).toBe('execution');
    expect(recordRole(doc({ key: 'gmail:abc:2026-12-09' }))).toBe('communication');
    expect(cardKind(doc({ title: 'PoC 제안서' }))).toBe('proposal');
  });

  it('keeps only verbatim quotes and falls back when nothing checkable remains', () => {
    const r = doc();
    const card = renderCard(r, {
      ref: 0,
      kind: 'meeting',
      decisions: ['3팀 이관은 12/18까지 마친다', '없는 문장'],
      plans: ['박도윤 - 3팀 권한 대응표 작성 (12/12까지)'],
      people: ['박도윤'],
    });
    expect(card.text).toContain('결정: 3팀 이관은 12/18까지 마친다');
    expect(card.text).not.toContain('없는 문장');
    expect(card.text.length).toBeLessThan(r.text.length / 4);
    expect(renderCard(r, { ref: 0, kind: 'meeting', decisions: ['지어낸 결정'] })).toBe(r);
  });
});

describe('two card workers', () => {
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

  it('cards long documents in parallel, passes short records through and survives a failed call', async () => {
    let active = 0,
      peak = 0;
    send.mockImplementation(async (_url: string, init: { body: string }) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      const input = JSON.parse(JSON.parse(init.body).messages[1].content);
      if (input.records[0].title === '실패 문서') return new Response('{}', { status: 500 });
      const cards = input.records.map((_: unknown, ref: number) => ({
        ref,
        kind: 'meeting',
        decisions: ['3팀 이관은 12/18까지 마친다'],
      }));
      return Response.json({ done: true, message: { content: JSON.stringify({ cards }) } });
    });
    const long = Array.from({ length: 6 }, (_, i) => doc({ key: 'drive:long-' + i }));
    const records = [
      ...long,
      doc({ key: 'drive:fail', title: '실패 문서' }),
      doc({ key: 'github:commits:team/repo:2026-12-09', text: 'abc123 이관 스크립트 추가' }),
    ];
    const { records: out, stats } = await buildCards(records, { workers: 2, perCall: 2 });
    expect(peak).toBe(2);
    expect(stats).toMatchObject({ records: 8, modelRecords: 7, calls: 4, failedCalls: 1 });
    expect(out[0].text.startsWith('[회의록]')).toBe(true);
    expect(out.find((r) => r.key === 'drive:fail')!.text).toBe(records[6].text);
    expect(out.at(-1)).toBe(records.at(-1));
  });
});

describe('project identity by content', () => {
  const ledger = () =>
    ({
      projects: [
        { project_id: 'P-mig', name: '공유 드라이브 이관', aliases: [] },
        { project_id: 'P-pm', name: 'AX팀 프로젝트 관리장', aliases: [] },
      ],
      tasks: [
        { task_id: 't1', project_id: 'P-mig', title: '3팀 권한 대응표 정리', status: 'in_progress' },
        { task_id: 't2', project_id: 'P-pm', title: '관리장 화면 설계', status: 'in_progress' },
      ],
      persons: [],
      runs: [],
      suppressions: [],
    }) as unknown as Snapshot;

  it('maps a differently named project to the existing one with the same content', () => {
    expect(sameProject(ledger(), '팀 드라이브 이관 작업')).toBe('P-mig');
    expect(sameProject(ledger(), '관리장 화면 개편')).toBe('P-pm');
  });

  it('keeps a different goal separate', () => {
    expect(sameProject(ledger(), '사내 문서 검색 실험')).toBeUndefined();
    expect(sameProject(ledger(), 'AX팀 업무')).toBeUndefined();
  });
});
