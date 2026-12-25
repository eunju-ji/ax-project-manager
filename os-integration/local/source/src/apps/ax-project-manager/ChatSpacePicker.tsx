'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './manager.module.css';

type Settings = {
  spaces: { name: string; displayName: string }[];
  selected: string[];
  revision: string;
  error?: string;
};

type PickerProps = { accountId: string; openOnMount?: boolean };

function Picker({ accountId, openOnMount }: PickerProps) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<Settings>();
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const endpoint = '/api/ax-manager/accounts/' + encodeURIComponent(accountId) + '/chat-spaces';
  const openedAfterConnect = useRef(false);

  const load = useCallback(async () => {
    setBusy(true);
    setMessage('');
    setSettings(undefined);
    try {
      const res = await fetch(endpoint, { cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || '공간 목록을 불러오지 못했습니다.');
      const data: Settings = body;
      setSettings(data);
      setSelected(data.selected.filter((name) => data.spaces.some((s) => s.name === name)));
      setMessage(data.error || '');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '공간 목록을 다시 불러오세요.');
    } finally {
      setBusy(false);
    }
  }, [endpoint]);
  useEffect(() => {
    if (openedAfterConnect.current || !openOnMount) return;
    openedAfterConnect.current = true;
    setExpanded(true);
    void load();
  }, [openOnMount, load]);
  async function save(names: string[]) {
    if (!settings) return;
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selected: names, revision: settings.revision }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || '공간 선택을 저장하지 못했습니다.');
      setSettings({ ...settings, selected: body.selected, revision: body.revision });
      setSelected(body.selected);
      setMessage(
        body.selected.length ? '선택한 Chat 공간을 저장했습니다.' : 'Chat 수집을 껐습니다.',
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '공간 선택을 다시 저장하세요.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className={styles.controls}>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded);
            if (!expanded && !settings && !busy) void load();
          }}
        >
          Chat 수집 공간 선택
        </button>
      </div>
      {expanded && (
        <div>
          <p>
            이 계정에서 선택한 공간의 업무만 팀 관리장에 반영합니다. 처음에는 모든 공간의 수집이
            꺼져 있습니다.
          </p>
          {settings && (
            <>
              <p>저장된 공간 {settings.selected.length}개</p>
              {!settings.error &&
                (settings.spaces.length ? (
                  <fieldset disabled={busy}>
                    <legend>수집할 Chat 공간</legend>
                    {settings.spaces.map((s) => (
                      <div key={s.name}>
                        <label>
                          <input
                            type="checkbox"
                            checked={selected.includes(s.name)}
                            onChange={(event) =>
                              setSelected(
                                event.target.checked
                                  ? [...selected, s.name]
                                  : selected.filter((n) => n !== s.name),
                              )
                            }
                          />{' '}
                          {s.displayName}
                        </label>
                      </div>
                    ))}
                  </fieldset>
                ) : (
                  <p>이 계정에서 선택할 수 있는 Chat 공간이 없습니다.</p>
                ))}
              <div className={styles.controls}>
                {!settings.error && (
                  <button type="button" disabled={busy} onClick={() => void save(selected)}>
                    선택 저장
                  </button>
                )}
                {!!settings.selected.length && (
                  <button type="button" disabled={busy} onClick={() => void save([])}>
                    모든 공간 수집 끄기
                  </button>
                )}
              </div>
            </>
          )}
          <div className={styles.controls}>
            <button type="button" disabled={busy} onClick={() => void load()}>
              공간 목록 새로고침
            </button>
          </div>
          {(busy || message) && <p role="status">{busy ? '처리 중…' : message}</p>}
        </div>
      )}
    </div>
  );
}

/** `openOnMount`: the account just came back from Google sign-in, so open its space list. */
export default function ChatSpacePicker({ accountId, openOnMount }: PickerProps) {
  return <Picker key={accountId} accountId={accountId} openOnMount={openOnMount} />;
}
