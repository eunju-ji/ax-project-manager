import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AiChatImport, { uploadErrorMessage } from './AiChatImport';

afterEach(() => vi.unstubAllGlobals());

function choose(name = 'chats.json') {
  const input = screen.getByLabelText(/AI 대화 가져오기/);
  const file = new File(['{}'], name, { type: 'application/json' });
  // jsdom's File has no text(); browsers do.
  Object.defineProperty(file, 'text', { value: () => Promise.resolve('{}') });
  fireEvent.change(input, { target: { files: [file] } });
}

it('shows a Korean sentence instead of the server error code', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'too_large' }, { status: 413 })));
  render(<AiChatImport workspaceId="00000000-0000-4000-8000-000000000001" />);
  choose();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('파일이 2MB를 넘어 가져오지 못했습니다. 더 작은 파일로 다시 올리세요.');
  expect(alert.textContent).not.toMatch(/too_large|413/);
  const input = screen.getByLabelText(/AI 대화 가져오기/) as HTMLInputElement;
  expect(input).not.toBeDisabled();
  expect(input.value).toBe('');
  expect(screen.queryByText('가져오는 중…')).not.toBeInTheDocument();
});

it('still shows the counts after a successful upload', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ received: 3, queued: 2, duplicate: 1 })),
  );
  render(<AiChatImport workspaceId="00000000-0000-4000-8000-000000000001" />);
  choose();
  expect(await screen.findByText('받음 3 · 대기 2 · 중복 1')).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('explains network failures and unknown codes without exposing them', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  render(<AiChatImport workspaceId="00000000-0000-4000-8000-000000000001" />);
  choose();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('서버에 연결하지 못해 가져오지 못했습니다.');
  expect(alert.textContent).not.toMatch(/Failed to fetch/);
  expect(uploadErrorMessage('manager_request_failed')).toBe(
    '서버에서 처리하지 못해 가져오지 못했습니다. 다시 올려 보고, 계속 안 되면 관리장 운영자에게 문의하세요.',
  );
});

it('has a message for every upload error code the server returns', () => {
  for (const code of [
    'too_large',
    'too_many_items',
    'invalid_json',
    'invalid_upload',
    'example_workspace',
    'invalid_workspace',
    'workspace_not_found',
    'unauthenticated',
    'invalid_origin',
    'INSUFFICIENT_SCOPE',
  ]) {
    const message = uploadErrorMessage(code);
    expect(message).not.toContain(code);
    expect(message).not.toMatch(/서버에서 처리하지 못해/);
  }
});
