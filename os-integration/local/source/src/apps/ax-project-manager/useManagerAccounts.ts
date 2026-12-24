'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

export type ManagerAccount = {
  id: string;
  email: string;
  canConfigureSheet?: boolean;
  provider: 'google';
  lastReadAt: string | null;
  rowCount: number | null;
  lastReadResult: string | null;
  /** `[code] detail` outcomes, read with collectionStatus.ts. */
  collection: string | null;
  publication: string | null;
  /** Last successful collection and last successful sheet write of this account. */
  collectedAt?: string | null;
  publishedAt?: string | null;
  warnings: string[] | null;
};

export type AccountStatus = {
  configured: boolean;
  osEmail: string;
  accounts: ManagerAccount[];
};

export const accountsEndpoint = '/api/ax-manager/accounts';

export function useManagerAccounts(
  active: boolean,
  setSelectedId: Dispatch<SetStateAction<string>>,
) {
  const [status, setStatus] = useState<AccountStatus>();
  const [error, setError] = useState('');
  const pending = useRef<AbortController>();
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const res = await fetch(accountsEndpoint, { cache: 'no-store', signal: controller.signal });
      if (!res.ok) throw new Error();
      const data: AccountStatus = await res.json();
      if (controller.signal.aborted) return;
      setStatus(data);
      setError('');
      setSelectedId((id) =>
        data.accounts.some((a) => a.id === id)
          ? id
          : data.accounts.find((a) => a.collection)?.id || data.accounts[0]?.id || '',
      );
    } catch {
      if (!controller.signal.aborted) {
        setStatus(undefined);
        setError('업무 계정 상태를 불러오지 못했습니다. 다시 조회해 주세요.');
      }
    }
  }, [setSelectedId]);
  useEffect(() => {
    if (!active) return;
    void refresh();
    window.addEventListener('focus', refresh);
    const interval = window.setInterval(refresh, 15000);
    return () => {
      pending.current?.abort();
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
    };
  }, [active, refresh]);
  return { status, refresh, error };
}
