'use client';

import { useEffect, useRef, useState } from 'react';
import {
  accountsEndpoint as endpoint,
  type AccountStatus,
  type ManagerAccount,
} from './useManagerAccounts';
import styles from './manager.module.css';

import ChatSpacePicker from './ChatSpacePicker';
import SyncNotice from './SyncNotice';
import { collectionNotice, sheetNotice } from '@/lib/ax-manager/collectionStatus';

const sheetAccountHelp =
  'OS가 이 계정으로 AX팀 관리장 시트를 갱신합니다. 팀원은 설정하지 않아도 됩니다.';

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
  // Google sign-in returns with ?account=<id>&connected=google; say so once, then drop the query.
  const [returnedAccount] = useState(() => {
    if (typeof window === 'undefined' || window.location.pathname !== '/ax-manager') return '';
    const params = new URLSearchParams(window.location.search);
    return params.get('connected') === 'google' ? params.get('account') || '' : '';
  });
  const returnHandled = useRef(false);
  useEffect(() => {
    if (!status || returnHandled.current) return;
    returnHandled.current = true;
    if (returnedAccount && account?.id === returnedAccount)
      setMessage(account.email + ' Google 업무 계정을 연결했습니다.');
    if (window.location.pathname !== '/ax-manager') return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('account') && !url.searchParams.has('connected')) return;
    url.searchParams.delete('account');
    url.searchParams.delete('connected');
    window.history.replaceState(window.history.state, '', url);
  }, [status, account, returnedAccount]);
  async function connectGoogle(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await startGoogle(new FormData(event.currentTarget).get('reuse') === '1');
  }
  async function startGoogle(reuse: boolean) {
    if (busy) return;
    setBusy('google');
    setMessage('');
    try {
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
  async function retry() {
    if (!account || busy) return;
    setBusy('retry');
    setMessage('');
    try {
      const res = await fetch(endpoint + '/' + encodeURIComponent(account.id) + '/retry', {
        method: 'POST',
      });
      const body = await res.json().catch(() => ({}));
      setMessage(
        res.ok
          ? '업데이트를 다시 시작했습니다.'
          : typeof body.error === 'string'
            ? body.error
            : '다시 시도하지 못했습니다. OS 로그인 상태를 확인하고 다시 누르세요.',
      );
    } catch {
      setMessage('다시 시도하지 못했습니다. 네트워크 연결을 확인하고 다시 누르세요.');
    } finally {
      await refresh();
      setBusy('');
    }
  }
  async function disconnect() {
    if (!account || busy) return;
    // Sheet publishers of other members are not visible here; warn about this account's share.
    const soleSheetAccount =
      !!account.publishedAt &&
      !status?.accounts.some((a) => a.id !== account.id && a.publishedAt);
    const question = soleSheetAccount
      ? account.email +
        ' 계정은 시트 반영 계정입니다. 해제하면 이 계정으로 하던 AX팀 관리장 시트 갱신이 멈추고, 이 계정에서 업무 기록을 더 가져오지 않습니다. 연결을 해제할까요?'
      : account.email + ' 연결을 해제할까요? 해제하면 이 계정에서 업무 기록을 더 가져오지 않습니다.';
    if (!window.confirm(question)) return;
    const path = endpoint + '/' + encodeURIComponent(account.id);
    setMessage('');
    setBusy('disconnect');
    try {
      const res = await fetch(path, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body.error === 'string' ? body.error : '');
      }
      onRefreshMembership?.();
      setMessage(
        account.email + (res.status === 404 ? ' 연결은 이미 해제되어 있습니다.' : ' 연결을 해제했습니다.'),
      );
    } catch (error) {
      setMessage(
        '연결을 해제하지 못했습니다. ' +
          (error instanceof Error && error.message ? error.message : '잠시 뒤 다시 눌러 주세요.'),
      );
    } finally {
      await refresh();
      setBusy('');
    }
  }

  const collection =
    teamSpace && account?.collection
      ? collectionNotice(account.collection, {
          provider: 'Google',
          lastSuccess: account.collectedAt,
        })
      : undefined;
  const sheet = teamSpace && account ? sheetNotice(account.publication, account.publishedAt) : null;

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
            <span className={styles.connected} data-tone={collection?.tone}>
              {collection?.connection ?? '연결됨'}
            </span>
          </div>
          {collection && (
            <SyncNotice
              notice={collection}
              busy={!!busy}
              onReconnect={() => void startGoogle(true)}
              onRetry={() => void retry()}
            />
          )}
          {sheet && (
            <SyncNotice
              notice={sheet}
              busy={!!busy}
              onReconnect={() => void startGoogle(true)}
              onRetry={() => void retry()}
            />
          )}
          {teamSpace && account.collection && (
            <ChatSpacePicker
              key={account.id}
              accountId={account.id}
              openOnMount={account.id === returnedAccount}
            />
          )}
          <details className={styles.accountOptions}>
            <summary>계정 관리</summary>
            {teamSpace && account.canConfigureSheet === true && account.provider === 'google' && (
              <div className={styles.accountOption}>
                <a href={'/ax-manager/sheet-access?account=' + encodeURIComponent(account.id)}>
                  시트 반영 계정으로 지정 (관리자)
                </a>
                <p>{sheetAccountHelp}</p>
              </div>
            )}
            <div className={styles.accountOption}>
              <button disabled={!!busy} onClick={disconnect}>
                Google 연결 해제
              </button>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
