import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/client', () => ({ db: {} }));
vi.mock('@/lib/db/withUserScope', () => ({ withUserScope: vi.fn() }));

const { collectOutcome, failureOutcome, stageCode } = await import('../autoWorker');
const { TeamSheetConflict } = await import('../autoSheet');
const { readOutcome } = await import('../collectionStatus');

describe('sync outcomes carry a status code', () => {
  it('keeps the plain success text and codes the other collection results', () => {
    expect(collectOutcome('', null, 0)).toBe('조회 완료');
    expect(readOutcome(collectOutcome('', null, 2)).code).toBe('partial');
    expect(readOutcome(collectOutcome('', 'drive:next', 0)).code).toBe('running');
    expect(readOutcome(collectOutcome('자료별 재검증 중', 'x', 0))).toEqual({
      code: 'running',
      detail: '자료별 재검증 중',
    });
  });

  it.each([
    ['account', 401, 'needs_reconnect'],
    ['account', 0, 'failed'],
    ['account', 503, 'failed'],
    ['source', 401, 'needs_reconnect'],
    ['source', 403, 'needs_permission'],
    ['source', 500, 'failed'],
    ['ai', 502, 'waiting'],
    ['ai', 500, 'ai_unavailable'],
  ] as const)('maps a %s failure with HTTP %i to %s', (stage, status, code) => {
    expect(stageCode(stage, status)).toBe(code);
  });

  it('asks to reconnect only when the account connection is gone', () => {
    expect(stageCode('account', 0, 'account_disconnected')).toBe('needs_reconnect');
    expect(stageCode('account', 0, 'fetch failed')).toBe('failed');
    expect(stageCode('account', 0, 'The operation was aborted due to timeout')).toBe('failed');
  });

  it('codes sheet and unexpected failures', () => {
    const code = (error: unknown, kind: 'collect' | 'publish' = 'publish') =>
      readOutcome(failureOutcome(error, kind)).code;
    expect(code(new TeamSheetConflict('x', 'not_publisher'))).toBe('not_publisher');
    expect(code(new TeamSheetConflict('팀 시트에 수동 변경 … 태스크 5행'))).toBe('sheet_conflict');
    expect(code(new Error('test_sheet_required'))).toBe('publish_off');
    expect(code(new Error('team_changed'), 'collect')).toBe('running');
    expect(code(new Error('boom'))).toBe('failed');
    expect(code(new Error('boom'), 'collect')).toBe('failed');
  });
});

describe('source warnings name the service, not the internal task kind', async () => {
  const { sourceName } = await import('../autoSources');
  it.each([
    ['drive', 'Drive'],
    ['messages', 'Chat'],
    ['sheetRows', 'Google 시트'],
    ['commits', 'GitHub'],
  ])('%s → %s', (kind, name) => expect(sourceName(kind)).toBe(name));
});
