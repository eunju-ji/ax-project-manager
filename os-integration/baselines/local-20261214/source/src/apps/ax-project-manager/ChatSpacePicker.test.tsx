import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ChatSpacePicker from './ChatSpacePicker';

afterEach(() => vi.unstubAllGlobals());
it('opens the newly connected account on OAuth return and shows its unchecked spaces', async () => {
  const location = window.location.href;
  window.history.replaceState(null, '', '?view=accounts&account=new-account');
  const fetcher = vi.fn().mockResolvedValue(
    Response.json({
      spaces: [{ name: 'spaces/team', displayName: '프로젝트' }],
      selected: [],
      revision: 'new',
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  try {
    render(<ChatSpacePicker accountId="new-account" />);
    expect(await screen.findByRole('checkbox', { name: '프로젝트' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Chat 수집 공간 선택' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe('/api/ax-manager/accounts/new-account/chat-spaces');
  } finally {
    window.history.replaceState(null, '', location);
  }
});
it('loads the opened account, saves selected spaces and clears its choices on account switch', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        spaces: [{ name: 'spaces/one', displayName: '디자인팀' }],
        revision: 'initial',
        selected: [],
      }),
    )
    .mockResolvedValueOnce(Response.json({ revision: 'saved', selected: ['spaces/one'] }))
    .mockResolvedValueOnce(Response.json({ spaces: [], revision: 'other', selected: [] }));
  vi.stubGlobal('fetch', fetcher);
  const { rerender } = render(<ChatSpacePicker accountId="first" />);
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Chat 수집 공간 선택' }));
  const input = await screen.findByRole('checkbox', { name: '디자인팀' });
  expect(input).not.toBeChecked();
  fireEvent.click(input);
  fireEvent.click(screen.getByRole('button', { name: '선택 저장' }));
  expect(await screen.findByText('선택한 Chat 공간을 저장했습니다.')).toBeVisible();
  const [url, init] = fetcher.mock.calls[1];
  expect(url).toBe('/api/ax-manager/accounts/first/chat-spaces');
  expect(JSON.parse(init.body)).toEqual({ revision: 'initial', selected: ['spaces/one'] });
  rerender(<ChatSpacePicker accountId="second" />);
  expect(screen.queryByText('디자인팀')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Chat 수집 공간 선택' }));
  expect(await screen.findByText('저장된 공간 0개')).toBeVisible();
  expect(fetcher.mock.calls[2][0]).toBe('/api/ax-manager/accounts/second/chat-spaces');
});
