import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import GwsSheetApproval from './GwsSheetApproval';
import { sheetId } from '@/lib/ax-manager/sheetLocation';
afterEach(() => vi.unstubAllGlobals());
it('displays both previews and confirms only the new key, including after reopening', async () => {
  const preview = {
    key: 'initial',
    title: '관리장',
    email: 'user@example.test',
    target: sheetId,
    availableAt: new Date(0).toISOString(),
    confirmation: false,
    rows: [{ address: '태스크!B4', before: '이전', after: '새 값' }],
  };
  const challenge = {
    confirmation: true,
    key: 'server-challenge',
    serverPreview: '확인할 범위 B4',
    message: '최종 확인을 요청했습니다.',
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(preview))
    .mockResolvedValueOnce(Response.json(challenge))
    .mockResolvedValueOnce(Response.json({ ...preview, ...challenge }))
    .mockResolvedValueOnce(Response.json({ message: '결과 확인 중' }));
  vi.stubGlobal('fetch', fetcher);
  render(<GwsSheetApproval accountId="mine" />);
  fireEvent.click(screen.getByRole('button', { name: '시트 변경 내용 확인' }));
  expect(await screen.findByText('새 값')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '이 변경 승인' }));
  expect(await screen.findByText('확인할 범위 B4')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  fireEvent.click(screen.getByRole('button', { name: '시트 변경 내용 확인' }));
  expect(await screen.findByText('확인할 범위 B4')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '최종 확인하고 반영' }));
  expect(await screen.findByText('결과 확인 중')).toBeInTheDocument();
  expect(fetcher.mock.calls.map((c) => JSON.parse(c[1].body))).toEqual([
    { step: 'preview' },
    { step: 'approve', key: 'initial' },
    { step: 'preview' },
    { step: 'confirm', key: 'server-challenge' },
  ]);
});

it('rejects an approval preview for a different workbook', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ target: 'old-workbook' })));
  render(<GwsSheetApproval accountId="mine" />);
  fireEvent.click(screen.getByRole('button', { name: '시트 변경 내용 확인' }));
  expect(
    await screen.findByText(/대상이 AX팀 프로젝트 관리장 원본과 일치하지 않습니다/),
  ).toBeVisible();
  expect(screen.queryByRole('button', { name: '이 변경 승인' })).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
});
