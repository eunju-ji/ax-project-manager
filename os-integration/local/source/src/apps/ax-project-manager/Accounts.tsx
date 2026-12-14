'use client';

import { useState } from 'react';
import {
  accountsEndpoint as endpoint,
  type AccountStatus,
  type ManagerAccount,
} from './useManagerAccounts';
import styles from './manager.module.css';

import ChatSpacePicker from './ChatSpacePicker';
import { collectionStatus } from '@/lib/ax-manager/collectionStatus';

type Selection = {
  teamSpace?: boolean;
  account?: ManagerAccount;
  status?: AccountStatus;
  onSelect: (id: string) => void;
  refresh: () => Promise<void>;
  onRefreshMembership?: () => void;
};

export default function Accounts({
  teamSpace,
  account,
  status,
  refresh,
  onSelect,
  onRefreshMembership,
}: Selection) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  async function connectGoogle(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy('google');
    setMessage('');
    try {
      const reuse = new FormData(event.currentTarget).get('reuse') === '1';
      const query = reuse ? '?reuse=1' + (account ? '&account=' + encodeURIComponent(account.id) : '') : '';
      const res = await fetch(endpoint + '/connect' + query, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        redirect: 'error',
        cache: 'no-store',
      });
      const { connected, error, authorizationUrl } = await res.json();
      if (!res.ok) { setMessage(error || '연결하지 못했습니다.'); setBusy(''); return; }
      if (connected) { await refresh(); onRefreshMembership?.(); setBusy(''); return; }
      const url = new URL(authorizationUrl);
      if (url.origin !== 'https://accounts.google.com') throw new Error();
      window.location.assign(url.href);
    } catch {
      setMessage(
        'Google 계정 연결을 시작하지 못했습니다. OS 로그인 상태를 확인하고 다시 시도하세요.',
      );
      setBusy('');
    }
  }
  async function disconnect() {
    if (!account || busy) return;
    const path = endpoint + '/' + encodeURIComponent(account.id);
    setMessage('');
    setBusy('disconnect');
    try {
      const res = await fetch(path, { method: 'DELETE' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body.error === 'string' ? body.error : String(res.status));
      }
      onRefreshMembership?.();
      setMessage(account.email + ' 연결을 해제했습니다.');
    } catch (error) {
      setMessage(
        '요청을 완료하지 못했습니다. ' +
          (error instanceof Error ? error.message : '다시 시도해 주세요.'),
      );
    } finally {
      await refresh();
      setBusy('');
    }
  }

  return (
    <section className={styles.accounts} aria-label="업무 계정">
      <header className={styles.providerHeading}>
        <div>
          <h2>Google Workspace</h2>
          <span>Drive · Gmail · Chat</span>
        </div>
        {status?.configured && (
          <form action={endpoint + '/connect'} method="post" onSubmit={connectGoogle}>
            {!account && <input type="hidden" name="reuse" value="1" />}
            <button className={styles.connectButton} type="submit" disabled={!!busy}>
              {busy === 'google' ? '연결 중…' : account ? 'Google 계정 추가' : 'Google 연결'}
            </button>
          </form>
        )}
      </header>
      {status?.configured && (!account || !account.collection) && (
        <div><p>연결하면 업무 요약을 AX팀 관리장에 공유합니다.</p>
        {account && <form method="post" onSubmit={connectGoogle}>
          <input type="hidden" name="reuse" value="1" />
          <button type="submit" disabled={!!busy}>이 계정으로 팀 관리장 시작</button>
        </form>}</div>
      )}
      {!status && <p role="status">계정 확인 중…</p>}
      {status && !status.configured && <p role="status">Google 연결 설정 필요</p>}
      {message && <p role="status">{message}</p>}
      {account && (
        <>
          <div className={styles.identityRow}>
            {status && status.accounts.length > 1 ? (
              <label>
                연결 계정{' '}
                <select value={account.id} onChange={(e) => onSelect(e.target.value)}>
                  {status.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <strong>{account.email}</strong>
            )}
            <span className={styles.connected}>연결됨</span>
          </div>
          {teamSpace && (
            <p role="status" className={styles.syncStatus}>
              {collectionStatus(account.collection)}
            </p>
          )}
          {teamSpace && account.collection && (
            <ChatSpacePicker key={account.id} accountId={account.id} />
          )}
          <details className={styles.accountOptions}>
            <summary>계정 관리</summary>
            {teamSpace && account.canConfigureSheet === true && account.provider === 'google' && (
              <a href={'/ax-manager/sheet-access?account=' + encodeURIComponent(account.id)}>
                공유 시트 편집 권한 설정
              </a>
            )}
            <button disabled={!!busy} onClick={disconnect}>
              Google 연결 해제
            </button>
          </details>
        </>
      )}
    </section>
  );
}
