'use client';

import { useEffect, useState } from 'react';
import styles from './manager.module.css';

type Choice = { id: string; name: string };
const endpoint = '/api/ax-manager/workspace-setup';

export default function WorkspaceSetup({ onReady }: { onReady: () => void }) {
  const [choices, setChoices] = useState<Choice[]>([]);
  const [selected, setSelected] = useState('');
  const [message, setMessage] = useState('연결할 워크스페이스를 확인하고 있습니다.');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
      if (response.status === 403) {
        setMessage(
          '현재 참여 중인 워크스페이스에 AX팀 관리장이 없습니다. 팀 관리자에게 관리장 연결 또는 워크스페이스 초대를 요청하세요.',
        );
        return;
      }
      if (!response.ok) throw new Error();
      const body: { workspaces: Choice[] } = await response.json();
      if (controller.signal.aborted) return;
      setChoices(body.workspaces);
      setMessage(
        body.workspaces.length
          ? 'AX팀이 사용할 OS 워크스페이스를 선택하세요. 선택한 공간의 구성원이 하나의 관리장을 함께 사용합니다.'
          : '연결할 수 있는 워크스페이스가 없습니다. OS 워크스페이스에서 AX팀 공간과 소유자 또는 관리자 권한을 확인하세요.',
      );
    }
    void load().catch(() => {
      if (!controller.signal.aborted)
        setMessage('워크스페이스를 확인하지 못했습니다. 관리장을 다시 열어 주세요.');
    });
    return () => controller.abort();
  }, []);

  async function connect() {
    if (!selected || busy) return;
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: selected }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      onReady();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '워크스페이스를 연결하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.accounts} aria-label="AX팀 워크스페이스 연결">
      <p role="status">{message}</p>
      {choices.length > 0 && (
        <div className={styles.controls}>
          <label>
            팀 워크스페이스{' '}
            <select value={selected} disabled={busy} onChange={(e) => setSelected(e.target.value)}>
              <option value="">선택하세요</option>
              {choices.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
          <button disabled={!selected || busy} onClick={connect}>
            {busy ? '연결 중…' : '이 공간에 AX팀 관리장 만들기'}
          </button>
        </div>
      )}
    </section>
  );
}
