'use client';
import { useEffect, useRef, useState } from 'react';
import { collectionNotice } from '@/lib/ax-manager/collectionStatus';
import SyncNotice from './SyncNotice';
import styles from './manager.module.css';

export default function GitHubRepositorySetup({
  id,
  login,
  needsRepository,
  collection,
  collectedAt,
  onReconnect,
  onRetried,
}: {
  id: string;
  login: string;
  needsRepository?: boolean;
  /** `[code] detail` outcome of this account's collection job. */
  collection?: string;
  collectedAt?: string | null;
  onReconnect?: () => void;
  onRetried?: () => void;
}) {
  const [retrying, setRetrying] = useState(false);
  const [retryMessage, setRetryMessage] = useState('');
  async function retrySync() {
    setRetrying(true);
    setRetryMessage('');
    try {
      const res = await fetch('/api/ax-manager/github/' + encodeURIComponent(id) + '/retry', {
        method: 'POST',
      });
      const body = await res.json().catch(() => ({}));
      setRetryMessage(
        res.ok
          ? '업데이트를 다시 시작했습니다.'
          : typeof body.error === 'string'
            ? body.error
            : '다시 시도하지 못했습니다. OS 로그인 상태를 확인하고 다시 누르세요.',
      );
      onRetried?.();
    } catch {
      setRetryMessage('다시 시도하지 못했습니다. 네트워크 연결을 확인하고 다시 누르세요.');
    } finally {
      setRetrying(false);
    }
  }
  const [state, setState] = useState<
    'idle' | 'checking' | 'missing' | 'syncing' | 'ready' | 'error'
  >('idle');
  const [retry, setRetry] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const storageKey = 'ax-manager:github-install:' + id;
  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    let timer: ReturnType<typeof setTimeout>;
    const url = new URL(window.location.href);
    const returned = url.searchParams.get('githubAccount') === id;
    async function check() {
      if (busy || controller.signal.aborted) return;
      clearTimeout(timer);
      busy = true;
      try {
        const res = await fetch(
          '/api/ax-manager/github/' + encodeURIComponent(id) + '/repositories',
          {
            method: 'POST',
            cache: 'no-store',
            signal: controller.signal,
          },
        );
        if (!res.ok) throw Error();
        const data = await res.json();
        if (controller.signal.aborted) return;
        setState(!data.ready ? 'missing' : data.syncing ? 'syncing' : 'ready');
        if (data.ready && data.syncing) timer = setTimeout(check, 30000);
        if (data.ready && !data.syncing) sessionStorage.removeItem(storageKey);
        if (returned) {
          const current = new URL(window.location.href);
          if (current.searchParams.get('githubAccount') === id) {
            current.searchParams.delete('githubAccount');
            window.history.replaceState(window.history.state, '', current);
          }
        }
      } catch {
        if (!controller.signal.aborted) setState('error');
      } finally {
        busy = false;
      }
    }
    function onReturn() {
      if (document.visibilityState === 'visible' && sessionStorage.getItem(storageKey))
        void check();
    }
    if (returned || retry || sessionStorage.getItem(storageKey)) {
      setState('checking');
      void check();
      if (returned) {
        panel.current?.scrollIntoView?.({ block: 'nearest' });
      }
    }
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [id, storageKey, retry]);
  const missing = state === 'missing' || (state === 'idle' && needsRepository);
  return (
    <div ref={panel} aria-live="polite">
      {missing ? (
        <div className={styles.installPrompt}>
          <strong>@{login}에서 가져올 저장소를 선택하세요</strong>
          <p>
            GitHub에서 관리장 앱을 설치하고 팀에 공유할 저장소를 고르세요. 조직 승인이 필요하면
            설치를 요청할 수 있습니다.
          </p>
          <a
            className={styles.connectButton}
            href="https://github.com/apps/artience-ax-team-manager/installations/new"
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => sessionStorage.setItem(storageKey, '1')}
          >
            저장소 선택 ↗
          </a>
        </div>
      ) : state === 'error' ? (
        <button onClick={() => setRetry((n) => n + 1)}>저장소 연결 다시 확인</button>
      ) : state === 'checking' || state === 'syncing' ? (
        <p className={styles.syncStatus}>
          {state === 'checking' ? '저장소 확인 중…' : '업데이트 중'}
        </p>
      ) : (
        <SyncNotice
          notice={collectionNotice(collection, { provider: 'GitHub', lastSuccess: collectedAt })}
          busy={retrying}
          onReconnect={onReconnect}
          onRetry={() => void retrySync()}
        />
      )}
      {retryMessage && <p role="status">{retryMessage}</p>}
    </div>
  );
}
