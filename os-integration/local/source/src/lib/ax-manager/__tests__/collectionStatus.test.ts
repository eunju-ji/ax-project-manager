import { describe, expect, it } from 'vitest';
import {
  collectionNotice,
  collectionStatus,
  kstMinute,
  outcomeText,
  readOutcome,
  sheetNotice,
} from '../collectionStatus';

describe('collection status codes', () => {
  it('round-trips a coded outcome and keeps the plain success text for SQL readers', () => {
    expect(outcomeText('needs_reconnect', '계정 인증 갱신 실패')).toBe(
      '[needs_reconnect] 계정 인증 갱신 실패',
    );
    expect(readOutcome('[needs_reconnect] 계정 인증 갱신 실패')).toEqual({
      code: 'needs_reconnect',
      detail: '계정 인증 갱신 실패',
    });
    // githubRepo.ts compares the stored text with '조회 완료'.
    expect(outcomeText('done', '조회 완료')).toBe('조회 완료');
    expect(readOutcome('[unknown_code] 무엇').code).toBe('waiting');
  });

  it.each([
    [null, 'waiting'],
    ['조회 완료', 'done'],
    ['시트 반영 확인 완료', 'done'],
    ['일부 자료 재확인 예정', 'partial'],
    ['수집 중', 'running'],
    ['업데이트 중', 'running'],
    ['자료별 재검증 중 · 근거 불일치', 'running'],
    ['업데이트 시작 대기', 'waiting'],
    ['수집 대기', 'waiting'],
    ['사용자 요청으로 중지', 'stopped'],
    ['계정 인증 갱신 실패 · 연결 상태를 확인하세요 (HTTP 401)', 'needs_reconnect'],
    ['Google 계정을 파일별 편집 권한으로 다시 연결하세요.', 'needs_reconnect'],
    ['자료 조회 실패 · 연결한 서비스의 읽기 권한을 확인하세요 (HTTP 403)', 'needs_permission'],
    ['자료 조회 실패 · 연결한 서비스의 읽기 권한을 확인하세요 (HTTP 401)', 'needs_reconnect'],
    ['자료 조회 실패 · 연결한 서비스의 읽기 권한을 확인하세요 (HTTP 500)', 'failed'],
    ['팀 업무 판별 서비스 연결 대기 · 연결되면 수집을 이어갑니다', 'ai_unavailable'],
    ['AI 업무 분류 (HTTP 500)', 'ai_unavailable'],
    ['AI 결과 검증 · 재시도 대기 (HTTP 502)', 'waiting'],
    ['시트 자동 게시 꺼짐', 'publish_off'],
    ['자동 게시 꺼짐', 'publish_off'],
    ['업무 계정에서 ‘관리장 한 파일 편집 연결’을 열고 편집 가능한 원본을 선택하세요.', 'not_publisher'],
    ['팀 시트에 수동 변경 또는 중복 ID가 있어 해당 행을 보존했습니다. 태스크 5행', 'sheet_conflict'],
    ['시트 갱신 실패 · 대상 시트 편집 권한과 탭 구성을 확인하세요', 'failed'],
    ['수집·판단 재시도 대기 · 연결 권한과 AI 설정을 확인하세요', 'failed'],
    ['예시 작업공간에서는 팀 자료를 수집할 수 없습니다.', 'failed'],
  ])('reads the legacy outcome %s as %s', (outcome, code) => {
    expect(readOutcome(outcome).code).toBe(code);
  });

  it('keeps short labels for the sheet report and GitHub rows', () => {
    expect(collectionStatus('조회 완료')).toBe('업데이트 완료');
    expect(collectionStatus('[needs_reconnect] x')).toBe('계정 다시 연결 필요');
    expect(collectionStatus('사용자 요청으로 중지')).toBe('사용자 요청으로 중지');
    expect(collectionStatus(null)).toBe('자동 업데이트 대기');
  });
});

describe('collection notice', () => {
  it('says what failed, when it last worked and offers a retry', () => {
    const notice = collectionNotice('[failed] 자료 조회 실패 (HTTP 500)', {
      provider: 'Google',
      lastSuccess: '2026-12-24T03:05:00Z',
    });
    expect(notice).toMatchObject({ code: 'failed', tone: 'error', fix: 'retry' });
    expect(notice.title).toBe('업데이트 실패 · 마지막 성공 2026-12-24 12:05');
    expect(JSON.stringify(notice)).not.toMatch(/HTTP|\[failed\]/);
    expect(
      collectionNotice('[failed] x', { provider: 'Google', lastSuccess: null }).title,
    ).toBe('업데이트 실패 · 마지막 성공 시각 없음');
  });

  it('names the account action or sends the member to the operator', () => {
    const reconnect = collectionNotice('[needs_reconnect] x', { provider: 'Google' });
    expect(reconnect).toMatchObject({ tone: 'error', fix: 'reconnect', connection: '다시 연결 필요' });
    expect(reconnect.action).toContain('이 Google 업무 계정');
    const permission = collectionNotice('[needs_permission] x', { provider: 'GitHub' });
    expect(permission.action).toContain('GitHub');
    expect(permission.fix).toBe('reconnect');
    for (const code of ['needs_approval', 'publish_off'] as const)
      expect(collectionNotice('[' + code + '] x', { provider: 'Google' }).action).toContain(
        '관리장 운영자에게 문의하세요',
      );
    expect(collectionNotice('조회 완료', { provider: 'Google' })).toMatchObject({
      tone: 'ok',
      connection: '연결됨',
    });
  });

  it('shows only sheet row positions from a conflict', () => {
    const notice = collectionNotice(
      '[sheet_conflict] 팀 시트에 수동 변경 또는 중복 ID가 있어 해당 행을 보존했습니다. 태스크 5행, 변경 이력 9행',
      { provider: 'Google' },
    );
    expect(notice.detail).toBe('태스크 5행, 변경 이력 9행');
  });

  it('formats KST minutes', () => {
    expect(kstMinute('2026-12-23T15:30:00Z')).toBe('2026-12-24 00:30');
    expect(kstMinute('')).toBe('');
    expect(kstMinute('not a date')).toBe('');
  });
});

describe('sheet publisher line', () => {
  it('is shown only for an account that has written the sheet', () => {
    expect(sheetNotice('[not_publisher] x', null)).toBeNull();
    expect(sheetNotice('[done] 시트 반영 확인 완료', '2026-12-24T06:00:00Z')).toMatchObject({
      tone: 'ok',
      title: '시트 반영 계정 · 마지막 반영 2026-12-24 15:00',
    });
  });

  it('names the fix when the sheet stopped updating', () => {
    const at = '2026-12-24T06:00:00Z';
    expect(sheetNotice('[needs_reconnect] x', at)).toMatchObject({ fix: 'reconnect' });
    expect(sheetNotice('[failed] x', at)).toMatchObject({
      fix: 'retry',
      title: '시트 반영 실패 · 마지막 반영 2026-12-24 15:00',
    });
    expect(sheetNotice('[not_publisher] x', at)?.action).toContain('시트 반영 계정으로 지정');
    expect(sheetNotice('[publish_off] x', at)?.action).toContain('관리장 운영자에게 문의하세요');
    expect(
      sheetNotice('[sheet_conflict] 팀 시트에 수동 변경 또는 중복 ID가 있어 해당 행을 보존했습니다. 태스크 5행', at)
        ?.detail,
    ).toBe('태스크 5행');
  });
});

it('formats KST minutes the same way as the sheet helper', () => {
  const { kstMinute: sheet } = require('../kstTime.cjs') as { kstMinute(v?: string): string };
  for (const at of ['2026-12-23T15:30:00Z', '2026-01-01T00:00:00+09:00', '2026-06-30T23:59:59Z', '', 'x'])
    expect(sheet(at)).toBe(kstMinute(at));
});
