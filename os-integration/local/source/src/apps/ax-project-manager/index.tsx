'use client';

import { useEffect, useRef, useState } from 'react';
import { House, ChevronRight, Settings, Shield, Sheet, LayoutDashboard } from 'lucide-react';
import Accounts from './Accounts';
import AiChatImport from './AiChatImport';
import { useOsStore } from '@/core/store/osStore';
import ManagerSheetControls from './ManagerSheetControls';
import { useManagerAccounts } from './useManagerAccounts';
import GitHubAccounts from './GitHubAccounts';
import SheetReader from './SheetReader';
import StatusOverview from './StatusOverview';
import WorkspaceSetup from './WorkspaceSetup';
import styles from './manager.module.css';

type Workspace = {
  id: string;
  name: string;
  role: string;
  isExample: boolean;
  hasTeamAccount: boolean;
};
type Panel = 'work' | 'accounts' | 'sheet' | 'admin';

export default function AxProjectManagerApp() {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [selected, setSelected] = useState('');
  const [requestedPanel, setPanel] = useState<Panel>('work');
  const [adminProject, setAdminProject] = useState('');
  const [accountId, setAccountId] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [showSetup, setShowSetup] = useState(false);
  const [canSetUpTeam, setCanSetUpTeam] = useState(false);
  const hadTeam = useRef(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const workspace = workspaces?.find((item) => item.id === selected);
  const teamSpace = !!workspace && !workspace.isExample;
  const canOpen = workspace?.hasTeamAccount === true;
  const canAdmin = teamSpace && canOpen && workspace?.role === 'admin';
  const panel = requestedPanel;
  const {
    status,
    error: accountError,
    refresh,
  } = useManagerAccounts(!!workspaces && panel === 'accounts', setAccountId);
  const account = status?.accounts.find((a) => a.id === accountId);

  useEffect(() => {
    if (window.location.pathname !== '/ax-manager') return;
    function readPanel() {
      const params = new URLSearchParams(window.location.search);
      const view = params.get('view');
      setAdminProject(view === 'admin' ? (params.get('project') || '').slice(0, 256) : '');
      if (view === 'accounts' && params.get('account')) setAccountId(params.get('account')!);
      setPanel(view === 'accounts' || view === 'sheet' || view === 'admin' ? view : 'work');
    }
    readPanel();
    window.addEventListener('popstate', readPanel);
    return () => window.removeEventListener('popstate', readPanel);
  }, []);

  function returnToDesktop(event: React.MouseEvent<HTMLAnchorElement>) {
    if (window.location.pathname !== '/' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const os = useOsStore.getState();
    const appWindow = os.windows.find(w => w.appId === 'ax-project-manager');
    if (appWindow) {
      event.preventDefault();
      os.minimizeWindow(appWindow.windowId);
    }
  }

  function showPanel(next: Panel) {
    if (window.location.pathname === '/ax-manager') {
      const url = new URL(window.location.href);
      url.searchParams.delete('account');
      url.searchParams.delete('connected');
      url.searchParams.delete('githubAccount');
      url.searchParams.delete('tab');
      url.searchParams.delete('through');
      url.searchParams.delete('project');
      if (next === 'work') url.searchParams.delete('view');
      else url.searchParams.set('view', next);
      if (url.href !== window.location.href) window.history.pushState(null, '', url);
    }
    setAdminProject('');
    setPanel(next);
  }

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setError('');
      try {
        const res = await fetch('/api/ax-manager/work', {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) throw new Error();
        const { workspaces: items, canSetUpTeam: admin } = (await res.json()) as {
          workspaces: Workspace[];
          canSetUpTeam?: boolean;
        };
        if (controller.signal.aborted) return;
        setWorkspaces(items);
        setCanSetUpTeam(admin === true);
        const team = items.find((w) => !w.isExample);
        const joinedTeam = !!team && !hadTeam.current;
        hadTeam.current = !!team;
        setSelected((current) =>
          joinedTeam ? team.id : items.some((w) => w.id === current) ? current : items[0]?.id || '',
        );
      } catch {
        if (!controller.signal.aborted) setError('워크스페이스를 불러오지 못했습니다.');
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => {
    const refreshMembership = () => setAttempt((a) => a + 1);
    window.addEventListener('focus', refreshMembership);
    window.addEventListener('pageshow', refreshMembership);
    return () => {
      window.removeEventListener('focus', refreshMembership);
      window.removeEventListener('pageshow', refreshMembership);
    };
  }, []);
  useEffect(() => {
    if (panel === 'admin' && canAdmin) {
      frame.current?.contentWindow?.postMessage({ type: 'ax-manager:admin-route', projectId: adminProject }, window.location.origin);
    }
  }, [panel, canAdmin, selected, adminProject]);
  useEffect(() => {
    function navigateFromBoard(event: MessageEvent) {
      if (!frame.current || event.origin !== window.location.origin || event.source !== frame.current.contentWindow) return;
      switch (event.data?.type) {
        case 'ax-manager:admin-project': {
          const id = event.data.projectId;
          if (!canAdmin || panel !== 'admin' || typeof id !== 'string' || id.length > 256 || id === adminProject) return;
          if (window.location.pathname === '/ax-manager') {
            const url = new URL(window.location.href);
            if (id) {
              url.searchParams.set('project', id);
              window.history.pushState({ axAdminDetail: selected }, '', url);
            } else if (window.history.state?.axAdminDetail === selected) {
              window.history.back();
              return;
            } else {
              url.searchParams.delete('project');
              window.history.replaceState(null, '', url);
            }
          }
          setAdminProject(id);
          break;
        }
        case 'ax-manager:admin':
          if (canAdmin) showPanel('admin');
          break;
        case 'ax-manager:accounts':
          showPanel('accounts');
          break;
        case 'ax-manager:work':
          showPanel('work');
          break;
      }
    }
    window.addEventListener('message', navigateFromBoard);
    return () => window.removeEventListener('message', navigateFromBoard);
  }, [canAdmin, panel, selected, adminProject]);

  return (
    <div className={styles.app}>
      <div className={styles.toolbar}>
        <nav className={styles.homePath} aria-label="홈 탐색">
          <a href="/" aria-label="OS 바탕화면" title="Ontology OS 바탕화면" onClick={returnToDesktop}>
            <House size={16} aria-hidden="true" /> Ontology OS
          </a>
          <ChevronRight size={14} aria-hidden="true" />
          <a className={styles.managerHome} href="/ax-manager" aria-label="프로젝트 관리장"
            aria-current={panel === 'work' ? 'page' : undefined}
            onClick={(event) => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              showPanel('work');
            }}>
            <span>{workspace?.name || 'AX팀'}</span> 프로젝트 관리장
          </a>
        </nav>
        {workspaces && workspaces.length > 1 ? (
          <label>
            워크스페이스
            <select value={selected} onChange={(e) => { showPanel(panel); setSelected(e.target.value); }}>
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          null
        )}
        <nav className={styles.workTools} aria-label="관리장 메뉴">
          <button onClick={() => showPanel('work')} aria-current={panel === 'work' ? 'page' : undefined}>
            <LayoutDashboard size={16} aria-hidden="true" /> 업무 현황
          </button>
          {canAdmin && (
            <button onClick={() => showPanel('admin')} aria-current={panel === 'admin' ? 'page' : undefined}>
              <Shield size={16} aria-hidden="true" /> 관리자
            </button>
          )}
          <button onClick={() => showPanel('sheet')} aria-current={panel === 'sheet' ? 'page' : undefined}>
            <Sheet size={16} aria-hidden="true" /> 관리장 시트
          </button>
          <button onClick={() => showPanel('accounts')} aria-label="업무 계정 연결" title="업무 계정 연결"
            aria-current={panel === 'accounts' ? 'page' : undefined}>
            <Settings size={17} aria-hidden="true" /><span>업무 계정 연결</span>
          </button>
        </nav>
      </div>
      {panel === 'accounts' && workspaces && (
        <div className={styles.connectionPanel}>
          <div className={styles.panelInner}>
            <h1>내 업무 계정</h1>
            <div className={styles.providerGrid}>
              <Accounts
                teamSpace={teamSpace}
                status={status}
                account={account}
                onSelect={setAccountId}
                refresh={refresh}
                onRefreshMembership={() => setAttempt((a) => a + 1)}
              />
              <GitHubAccounts
                teamSpace={teamSpace}
                key={selected}
                onRefreshMembership={() => setAttempt((a) => a + 1)}
              />
            </div>
            {teamSpace && canOpen && <AiChatImport key={'ai-' + selected} workspaceId={selected} />}
            {accountError && <p role="alert">{accountError}</p>}
            {canSetUpTeam && !workspaces.some((w) => !w.isExample) && (
              <section className={styles.accounts}>
                <button aria-expanded={showSetup} onClick={() => setShowSetup(!showSetup)}>
                  팀 공유 공간 설정
                </button>
                {showSetup && (
                  <WorkspaceSetup
                    onReady={() => {
                      setShowSetup(false);
                      showPanel('work');
                      setAttempt((a) => a + 1);
                    }}
                  />
                )}
              </section>
            )}
          </div>
        </div>
      )}
      {!canOpen && workspaces && panel === 'work' && <StatusOverview />}
      {!canOpen && workspaces && panel === 'sheet' && (
        <section className={styles.notice}><h2>관리장 시트</h2><p>팀 업무 공유를 시작하면 이 화면에서 팀 기록을 볼 수 있습니다.</p><button onClick={() => showPanel('accounts')}>내 업무 계정으로 시작</button></section>
      )}
      {panel === 'sheet' && canOpen && (
        <SheetReader key={'sheet-' + selected} workspaceId={selected}>
          <ManagerSheetControls />
        </SheetReader>
      )}
      {error && (
        <p className={styles.notice} role="alert">
          {error} <button onClick={() => setAttempt((a) => a + 1)}>다시 시도</button>
        </p>
      )}
      {panel !== 'sheet' && !error && !workspaces && (
        <p role="status">워크스페이스를 확인하고 있습니다.</p>
      )}
      {panel === 'admin' && workspaces && !canAdmin && (
        <section className={styles.notice}>
          <h2>관리자</h2>
          <p>업무 계정을 연결한 팀 워크스페이스 관리자만 열 수 있습니다.</p>
          <button onClick={() => showPanel('work')}>프로젝트 관리장으로 돌아가기</button>
        </section>
      )}
      {canOpen && selected && (panel !== 'admin' || canAdmin) && (
        <iframe
          key={selected + (panel === 'admin' ? '-admin' : '-work')}
          ref={frame}
          onLoad={() => {
            if (panel === 'admin' && canAdmin) frame.current?.contentWindow?.postMessage(
              { type: 'ax-manager:admin-route', projectId: adminProject }, window.location.origin,
            );
          }}
          hidden={panel !== 'work' && panel !== 'admin'}
          className={styles.frame}
          title={panel === 'admin' ? 'AX팀 프로젝트 관리장 관리자 화면' : 'AX팀 프로젝트 관리장 업무 화면'}
          src={'/ax-manager/index.html?ui=20261223-14&workspaceId=' + encodeURIComponent(selected) + (panel === 'admin' ? '&view=admin' : '')}
          referrerPolicy="same-origin"
        />
      )}
    </div>
  );
}
