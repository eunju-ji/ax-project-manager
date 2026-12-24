'use client';

import { useState } from 'react';
import styles from './manager.module.css';

type Counts = { received: number; queued: number; duplicate: number; skipped?: number };

const notAFile = 'AI 대화 수집기가 만든 파일이 아니어서 읽지 못했습니다. 수집기로 만든 .json 파일을 올리세요.';
const askOperator = '관리장 운영자에게 문의하세요.';
// Server error codes from /api/ax-manager/ai-chats, shown as what failed and what to do next.
const uploadErrors: Record<string, string> = {
  too_large: '파일이 2MB를 넘어 가져오지 못했습니다. 더 작은 파일로 다시 올리세요.',
  too_many_items: '대화가 500개를 넘어 가져오지 못했습니다. 500개 이하로 나눠 올리세요.',
  invalid_json: notAFile,
  invalid_upload: notAFile,
  example_workspace: '예시 워크스페이스에는 AI 대화를 가져올 수 없습니다. 팀 워크스페이스를 고른 뒤 올리세요.',
  invalid_workspace: '워크스페이스를 찾지 못했습니다. 화면을 새로고침한 뒤 다시 올리세요.',
  workspace_not_found: '워크스페이스를 찾지 못했습니다. 화면을 새로고침한 뒤 다시 올리세요.',
  unauthenticated: '로그인이 끝나 가져오지 못했습니다. 다시 로그인한 뒤 올리세요.',
  invalid_origin: '이 주소에서는 가져올 수 없습니다. ' + askOperator,
  INSUFFICIENT_SCOPE: '이 계정에는 가져오기 권한이 없습니다. ' + askOperator,
};

export function uploadErrorMessage(code: string) {
  return uploadErrors[code] ?? '서버에서 처리하지 못해 가져오지 못했습니다. 다시 올려 보고, 계속 안 되면 ' + askOperator;
}

export default function AiChatImport({ workspaceId }: { workspaceId: string }) {
  const [busy, setBusy] = useState(false);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [message, setMessage] = useState('');
  async function upload(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file || busy) return;
    setBusy(true);
    setCounts(null);
    setMessage('');
    try {
      const res = await fetch(
        '/api/ax-manager/ai-chats?workspaceId=' + encodeURIComponent(workspaceId),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: await file.text(),
          cache: 'no-store',
        },
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(uploadErrorMessage(typeof body.error === 'string' ? body.error : ''));
        return;
      }
      setCounts(body as Counts);
    } catch {
      setMessage('서버에 연결하지 못해 가져오지 못했습니다. 네트워크를 확인한 뒤 다시 올리세요.');
    } finally {
      input.value = '';
      setBusy(false);
    }
  }
  return (
    <section className={styles.accounts} aria-label="AI 대화">
      <header className={styles.providerHeading}>
        <div>
          <h2>AI 대화</h2>
          <span>Claude · Codex · ChatGPT</span>
        </div>
      </header>
      <label>
        AI 대화 가져오기{' '}
        <input type="file" accept="application/json,.json" disabled={busy} onChange={upload} />
      </label>
      {busy && <p role="status">가져오는 중…</p>}
      {counts && (
        <p role="status">
          받음 {counts.received} · 대기 {counts.queued} · 중복 {counts.duplicate}
          {counts.skipped ? ' · 제외 ' + counts.skipped : ''}
        </p>
      )}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}
