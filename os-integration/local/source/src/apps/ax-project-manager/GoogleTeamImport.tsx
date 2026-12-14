'use client';

import { useState } from 'react';
import styles from './manager.module.css';
import { managerSheetLink } from './managerSheetLink';

type Selection = {
  selection: string;
  title: string;
  project: string;
  owner: string;
  description: string;
  stage?: string;
  start?: string;
  due?: string;
  completed: boolean;
  completion?: string;
  url: string;
};
type Props = {
  workspaceId: string;
  accountId: string;
  onImported: () => void;
  workspaceName?: string;
};

export default function GoogleTeamImport(props: Props) {
  return <ImportPanel key={props.workspaceId + ':' + props.accountId} {...props} />;
}

function ImportPanel({ workspaceId, accountId, onImported, workspaceName }: Props) {
  const [items, setItems] = useState<Selection[]>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [omitted, setOmitted] = useState(0);
  async function request(action: 'preview' | 'share') {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(
        '/api/ax-manager/accounts/' + encodeURIComponent(accountId) + '/tasks',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ workspaceId, action, selected: chosen }),
        },
      );
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '태스크 요청에 실패했습니다.');
      if (action === 'preview') {
        setItems(body.items);
        setOmitted(body.omitted);
      } else {
        setMessage('추가 ' + body.added + '건 · 이미 처리한 태스크 ' + body.skipped + '건');
        onImported();
      }
      setChosen([]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '연결 상태를 확인해 주세요.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Google 태스크 공유">
      <h3>Google 시트에서 태스크 가져오기</h3>
      <p>
        선택한 태스크와 원본 링크를 {workspaceName || '현재 작업공간'}의 팀원이 볼 수 있습니다. 이미
        공유한 태스크는 현재 관리장의 내용을 유지합니다.
      </p>
      <div className={styles.controls}>
        <button
          type="button"
          disabled={busy || !workspaceId || !accountId}
          onClick={() => void request('preview')}
        >
          {busy ? '처리 중…' : '공유할 태스크 불러오기'}
        </button>
      </div>
      {items && (
        <fieldset disabled={busy}>
          <legend>공유할 태스크 선택</legend>
          {!items.length && <p>가져올 태스크가 없습니다.</p>}
          {omitted > 0 && (
            <p>{omitted}개 행은 프로젝트·할 일·고유한 태스크 ID를 확인해야 합니다.</p>
          )}
          {items.map((item) => (
            <div key={item.selection}>
              <label>
                <input
                  type="checkbox"
                  checked={chosen.includes(item.selection)}
                  onChange={(event) => {
                    setChosen(
                      event.target.checked
                        ? [...chosen, item.selection]
                        : chosen.filter((id) => id !== item.selection),
                    );
                  }}
                />{' '}
                {item.project} · {item.title}
              </label>
              <small>
                {[
                  item.owner,
                  item.stage,
                  item.start,
                  item.due,
                  item.completed ? '완료' : '진행 중',
                  item.completion,
                  item.description,
                ]
                  .filter(Boolean)
                  .join(' · ')}{' '}
                {managerSheetLink(item.url) && (
                  <a href={managerSheetLink(item.url)} target="_blank" rel="noopener noreferrer">
                    시트 행 열기
                  </a>
                )}
              </small>
            </div>
          ))}
          {items.length > 0 && (
            <div className={styles.controls}>
              <button
                type="button"
                disabled={!chosen.length || chosen.length > 200}
                onClick={() => void request('share')}
              >
                선택한 {chosen.length}건 팀 관리장에 추가
              </button>
            </div>
          )}
        </fieldset>
      )}
      <p role="status">{message}</p>
    </section>
  );
}
