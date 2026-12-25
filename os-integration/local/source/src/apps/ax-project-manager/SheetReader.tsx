'use client';

import { useEffect, useState, type ReactNode } from 'react';
import styles from './manager.module.css';
import { managerSheetLink } from './managerSheetLink';
import { sheetUrl } from '@/lib/ax-manager/sheetLocation';

type SheetTab = {
  name: string;
  columns: { index: number; label: string }[];
  rows: string[][];
};
const pageSize = 50;
const failureMessages: Record<number, string> = {
  401: '로그인이 만료되어 팀 기록을 불러오지 못했습니다. 다시 로그인한 뒤 이 화면을 새로 고치세요.',
  403: '이 워크스페이스의 팀 기록을 볼 권한이 없습니다. 관리장 운영자에게 문의하세요.',
  404: '이 워크스페이스를 찾지 못했습니다. 관리장 운영자에게 문의하세요.',
};
const retryMessage = '팀 기록을 불러오지 못했습니다. 잠시 후 다시 확인합니다.';
const dateLabels = new Set(['시작일', '마감일', '최근 작업일', '완료일', '작업일', '발생일']);

function readableValue(label: string, value: string) {
  if (dateLabels.has(label) && /^\d{4,5}$/.test(value))
    return new Date(Date.UTC(1899, 11, 30) + Number(value) * 86400000).toISOString().slice(0, 10);
  return value;
}

export default function SheetReader({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: ReactNode;
}) {
  const [teamTabs, setTeamTabs] = useState<SheetTab[]>([]);
  const [teamMessage, setTeamMessage] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState(0);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('');
  const [through, setThrough] = useState('');
  const [reviewScope, setReviewScope] = useState<{
    project: string;
    task: string;
    taskId: string;
  } | null>(null);
  const [showIds, setShowIds] = useState(false);
  const tab = teamTabs[selected];
  const reviewIndex = teamTabs.findIndex((item) => item.name === '확인·정정');
  const isReview = tab?.name === '확인·정정';
  const canInspect = reviewIndex >= 0 && (tab?.name === '태스크' || tab?.name === '프로젝트 현황');
  const columns = (tab?.columns || [])
    .map((column, position) => ({ ...column, position }))
    .filter(({ label }) => showIds || !/(?: ID|버전)$/.test(label));
  const rows = (tab?.rows || []).filter((row) => {
    if (isReview && reviewScope && tab) {
      const field = (label: string) => row[tab.columns.findIndex((c) => c.label === label)] || '';
      if (field('프로젝트') !== reviewScope.project) return false;
      if (
        reviewScope.task &&
        (reviewScope.taskId && field('대상 ID')
          ? field('대상 ID') !== reviewScope.taskId
          : field('대상 태스크') !== reviewScope.task)
      )
        return false;
    }
    const term = filter.trim().toLowerCase();
    return (
      !term ||
      columns.some(({ label, position }) =>
        readableValue(label, row[position] || '')
          .toLowerCase()
          .includes(term),
      )
    );
  });
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);

  function selectTab(index: number) {
    setSelected(index);
    setFilter('');
    setReviewScope(null);
    setPage(0);
  }

  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let version = '';
    let initial = true;
    const requestedLimit = new URLSearchParams(window.location.search).get('through') ?? '';
    const reportLimit = /^[1-9]\d{0,8}$/.test(requestedLimit) ? requestedLimit : '';
    setThrough(reportLimit);
    async function refresh() {
      try {
        const res = await fetch(
          '/api/ax-manager/work?view=sheet&workspaceId=' +
            encodeURIComponent(workspaceId!) +
            (reportLimit ? '&through=' + reportLimit : ''),
          {
            headers: version ? { 'If-None-Match': version } : {},
            signal: controller.signal,
            cache: 'no-store',
          },
        );
        if (res.status !== 304) {
          if (failureMessages[res.status]) {
            if (controller.signal.aborted) return;
            version = '';
            setTeamTabs([]);
            setLoaded(false);
            setTeamMessage(failureMessages[res.status]);
            return;
          }
          if (!res.ok) throw new Error();
          const data: SheetTab[] = await res.json();
          if (controller.signal.aborted) return;
          if (initial && new URLSearchParams(window.location.search).get('tab') === 'updates') {
            const report = data.findIndex((item) => item.name === '업데이트 결과');
            if (report >= 0) setSelected(report);
          }
          initial = false;
          version = res.headers.get('ETag') || '';
          setTeamTabs(data);
          setLoaded(true);
        }
        setTeamMessage('');
      } catch {
        if (!controller.signal.aborted) setTeamMessage(retryMessage);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 15000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [workspaceId]);

  return (
    <section className={styles.sheetPanel} aria-label="관리장 시트 보기">
      <div className={styles.panelInner}>
        <h1>관리장 시트</h1>
        {children}
        <a
          className={styles.sheetExport}
          href={sheetUrl + '/export?format=xlsx'}
          target="_blank"
          rel="noopener noreferrer"
        >
          엑셀 내려받기 ↗
        </a>
        <h2>OS 팀 기록</h2>
        <p role="status" className={styles.feedback}>
          {teamMessage ||
            (!loaded
              ? 'OS 팀 기록을 읽고 있습니다.'
              : !teamTabs.length
                ? '아직 표시할 팀 기록이 없습니다.'
                : '')}
        </p>
        {tab && (
          <>
            <nav aria-label="시트 목록" className={styles.sheetNav}>
              {teamTabs.map((item, i) => (
                <button
                  key={item.name}
                  aria-current={selected === i ? 'true' : undefined}
                  onClick={() => selectTab(i)}
                >
                  {item.name}
                </button>
              ))}
            </nav>
            <div className={styles.sheetHeading}>
              <h2>{tab.name}</h2>
              <span>{rows.length}건</span>
            </div>
            {tab.name === '업데이트 결과' && (
              <form action="/ax-manager" className={styles.controls}>
                <input type="hidden" name="view" value="sheet" />
                <input type="hidden" name="tab" value="updates" />
                <label>
                  처음{' '}
                  <input
                    type="number"
                    name="through"
                    aria-label="처음 몇 건까지 집계"
                    min="1"
                    max="999999999"
                    defaultValue={through}
                    placeholder="전체"
                  />
                  건
                </label>
                <button type="submit">집계 보기</button>
                {through && <a href="/ax-manager?view=sheet&tab=updates">전체 보기</a>}
              </form>
            )}
            {isReview && (
              <p>
                프로젝트와 태스크의 확인 요청을 모아 봅니다. 태스크의 담당자나 상태를 바로잡으려면
                프로젝트 관리장에서 해당 태스크를 열고 ‘수정’을 선택하세요.
              </p>
            )}
            {isReview && reviewScope && (
              <div className={styles.controls}>
                <strong>
                  {[reviewScope.project, reviewScope.task].filter(Boolean).join(' / ')}
                </strong>
                <button
                  onClick={() => {
                    setReviewScope(null);
                    setPage(0);
                  }}
                >
                  전체 요청 보기
                </button>
              </div>
            )}
            <div className={styles.tableTools}>
              <input
                type="search"
                aria-label="현재 시트에서 검색"
                placeholder="현재 시트에서 검색"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setPage(0);
                }}
              />
              <label>
                <input
                  type="checkbox"
                  checked={showIds}
                  onChange={(e) => {
                    setShowIds(e.target.checked);
                    setPage(0);
                  }}
                />{' '}
                ID·버전 표시
              </label>
            </div>
            <div className={styles.sheetTable}>
              <table aria-label={tab.name}>
                <thead>
                  <tr>
                    {columns.map((col) => (
                      <th key={col.index} scope="col">
                        {col.label}
                      </th>
                    ))}
                    {canInspect && <th scope="col">확인·정정</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows
                    .slice(currentPage * pageSize, (currentPage + 1) * pageSize)
                    .map((row, i) => (
                      <tr key={i}>
                        {columns.map(({ index, label, position }) => {
                          const value = row[position] || '';
                          const link = managerSheetLink(value);
                          return (
                            <td key={index}>
                              {link ? (
                                <a href={link} target="_blank" rel="noopener noreferrer">
                                  공유 시트 열기 ↗
                                </a>
                              ) : (
                                readableValue(label, value)
                              )}
                            </td>
                          );
                        })}
                        {canInspect && (
                          <td>
                            <button
                              className={styles.rowLink}
                              onClick={() => {
                                const field = (label: string) =>
                                  row[tab.columns.findIndex((c) => c.label === label)] || '';
                                selectTab(reviewIndex);
                                setReviewScope({
                                  project: field('프로젝트'),
                                  task: field('할 일'),
                                  taskId: field('태스크 ID'),
                                });
                              }}
                            >
                              관련 요청 보기
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            {!rows.length && (
              <p>
                {filter
                  ? '검색어에 맞는 행이 없습니다.'
                  : reviewScope
                    ? '이 항목에 연결된 확인·정정 요청이 없습니다.'
                    : '이 탭에 입력된 데이터가 없습니다.'}
              </p>
            )}
            {lastPage > 0 && (
              <div className={styles.controls}>
                <button disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>
                  이전
                </button>
                <span>
                  {currentPage + 1} / {lastPage + 1}
                </span>
                <button
                  disabled={currentPage === lastPage}
                  onClick={() => setPage(currentPage + 1)}
                >
                  다음
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
