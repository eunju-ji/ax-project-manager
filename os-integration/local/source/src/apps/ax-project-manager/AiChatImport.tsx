'use client';

import { useState } from 'react';
import styles from './manager.module.css';

type Counts = { received: number; queued: number; duplicate: number; skipped?: number };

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
      if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : String(res.status));
      setCounts(body as Counts);
    } catch (error) {
      setMessage('가져오기 실패 · ' + (error instanceof Error ? error.message : ''));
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
