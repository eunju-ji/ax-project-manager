'use client';
import { useCallback, useEffect, useState } from 'react';
import styles from './manager.module.css';
import GitHubRepositorySetup from './GitHubRepositorySetup';
import { collectionNotice } from '@/lib/ax-manager/collectionStatus';

const root = '/api/ax-manager/github';
type Account = {
  id: string;
  login: string;
  collection?: string;
  collectedAt?: string | null;
  needsRepository?: boolean;
};
async function jsonResponse(response: Response) {
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'GitHub 요청에 실패했습니다.');
  return data;
}

export default function GitHubAccounts({
  teamSpace,
  onRefreshMembership,
}: {
  teamSpace?: boolean;
  onRefreshMembership?: () => void;
}) {
  const [data, setData] = useState<{ configured: boolean; accounts: Account[] }>();
  const [message, setMessage] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState('');
  async function connect() {
    setConnecting(true);
    setConnectError('');
    try {
      const result = await jsonResponse(
        await fetch(root + '/connect', {
          method: 'POST',
          headers: { Accept: 'application/json' },
          redirect: 'error',
        }),
      );
      const target = new URL(result.authorizationUrl);
      if (target.origin !== 'https://github.com' || target.pathname !== '/login/oauth/authorize')
        throw new Error('GitHub 인증 주소를 확인할 수 없습니다.');
      window.location.assign(target.href);
    } catch (e) {
      setConnectError(e instanceof Error ? e.message : 'GitHub 인증을 시작하지 못했습니다.');
    } finally {
      setConnecting(false);
    }
  }
  const refresh = useCallback(async () => {
    try {
      const status = await jsonResponse(await fetch(root, { cache: 'no-store' }));
      setData(status);
      setMessage('');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '계정을 조회할 수 없습니다.');
    }
  }, []);
  useEffect(() => {
    void refresh();
    window.addEventListener('focus', refresh);
    const interval = window.setInterval(refresh, 15000);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);
  async function disconnect(id: string) {
    try {
      const response = await fetch(root + '/' + encodeURIComponent(id), { method: 'DELETE' });
      if (!response.ok) throw new Error('GitHub 연결 해제에 실패했습니다.');
      onRefreshMembership?.();
      await refresh();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '연결을 해제할 수 없습니다.');
    }
  }
  return (
    <section className={styles.accounts} aria-label="GitHub 업무 계정">
      <header className={styles.providerHeading}>
        <div>
          <h2>GitHub</h2>
          <span>저장소 · 이슈 · PR</span>
        </div>
        {data?.configured && teamSpace && (
          <button
            className={styles.connectButton}
            type="button"
            disabled={connecting}
            onClick={connect}
          >
            {connecting ? '연결 중…' : data.accounts.length ? 'GitHub 계정 추가' : 'GitHub 연결'}
          </button>
        )}
      </header>
      {connectError && <p role="alert">{connectError}</p>}
      {!teamSpace && <p>팀 초대 후 연결 가능</p>}
      {teamSpace && data && !data.configured && <p>현재 GitHub 연결을 사용할 수 없습니다.</p>}
      {data?.accounts.map((account) => {
        const notice =
          teamSpace && account.collection
            ? collectionNotice(account.collection, { provider: 'GitHub' })
            : undefined;
        return (
        <div key={account.id}>
          <div className={styles.identityRow}>
            <strong>@{account.login}</strong>
            <span className={styles.connected} data-tone={notice?.tone}>
              {notice?.connection ?? '연결됨'}
            </span>
          </div>
          {teamSpace && (
            <GitHubRepositorySetup {...account} onReconnect={connect} onRetried={refresh} />
          )}
          <details className={styles.accountOptions}>
            <summary>계정 관리</summary>
            <button
              aria-label={'@' + account.login + ' 연결 해제'}
              onClick={() => disconnect(account.id)}
            >
              연결 해제
            </button>
          </details>
        </div>
        );
      })}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
