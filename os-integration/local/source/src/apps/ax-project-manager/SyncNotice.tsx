'use client';

import type { CollectionNotice } from '@/lib/ax-manager/collectionStatus';
import styles from './manager.module.css';

type Notice = Omit<CollectionNotice, 'connection'>;

/** One sync status: what happened, who does what, and the one button that fixes it. */
export default function SyncNotice({
  notice,
  busy,
  onReconnect,
  onRetry,
}: {
  notice: Notice;
  busy?: boolean;
  onReconnect?: () => void;
  onRetry?: () => void;
}) {
  return (
    <div className={styles.syncNotice} data-tone={notice.tone} role="status">
      <p className={styles.syncStatus}>{notice.title}</p>
      {notice.detail && <p>{notice.detail}</p>}
      {notice.action && <p>{notice.action}</p>}
      {notice.fix === 'reconnect' && onReconnect && (
        <button type="button" disabled={busy} onClick={onReconnect}>
          다시 연결
        </button>
      )}
      {notice.fix === 'retry' && onRetry && (
        <button type="button" disabled={busy} onClick={onRetry}>
          다시 시도
        </button>
      )}
    </div>
  );
}
