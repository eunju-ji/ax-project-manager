import { isDeepStrictEqual } from 'node:util';
import { enqueueDemo, startDemoWorker } from './prDemo';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { workspaceData } from './work';
import { googleConnection } from './googleWorkImport';
import { accountProvider } from './accountsRepo';
import { activeGithubAccount } from './githubRepo';
import { judgeSourcePage, sourceProgress } from './judgeSourcePage';
import { collectSourcePage } from './autoSources';
import { publishTeamSheet, TeamSheetConflict } from './autoSheet';
import { outputSheet } from './outputSheet';
import { registerManagerWake } from './syncWake';
import { workerOnline } from './judgmentRelay';
import { historyStart } from './historyWindow';
import { consolidate, roundProjects } from './consolidate';
import { drainAiChatInbox } from './aiChats';
import type { Snapshot } from './autoJudgment';
import { outcomeText, readOutcome, type CollectionCode } from './collectionStatus';

interface Job {
  id: string;
  lease: string;
  user_id: string;
  workspace_id: string;
  google_id: string | null;
  github_id: string | null;
  kind: 'collect' | 'publish';
  outcome: string | null;
  cursor: string | null;
  since: string | null;
  cycle_start: Date | string | null;
  warnings: string[];
  known_collections: string[];
  new_collections: string[];
}

class SyncStageError extends Error {
  constructor(
    message: string,
    readonly code: CollectionCode = 'failed',
  ) {
    super(message);
  }
}
// Which account action a failed stage needs, decided from the provider's HTTP status. A
// failure without a status (network, timeout) is retried; only a connection that is gone
// asks the member to reconnect.
type Stage = 'account' | 'source' | 'ai';
const DISCONNECTED = new Set(['account_disconnected']);
export function stageCode(stage: Stage, status: number, message = ''): CollectionCode {
  if (stage === 'ai') return status === 502 ? 'waiting' : 'ai_unavailable';
  if (status >= 500) return 'failed';
  if (stage === 'account')
    return status >= 400 || DISCONNECTED.has(message) ? 'needs_reconnect' : 'failed';
  return status === 401 ? 'needs_reconnect' : status === 403 ? 'needs_permission' : 'failed';
}
/** Stored outcome after one collection page. */
export function collectOutcome(judged: string, next: string | null, warnings: number) {
  if (judged) return outcomeText('running', judged);
  if (next !== null) return outcomeText('running', '수집 중');
  return warnings ? outcomeText('partial', '일부 자료 재확인 예정') : outcomeText('done', '조회 완료');
}
/** Stored outcome after a failed job. Only codes and fixed wording reach the screen. */
export function failureOutcome(error: unknown, kind: Job['kind']) {
  const message = error instanceof Error ? error.message : '';
  if (error instanceof TeamSheetConflict) return outcomeText(error.code, message);
  if (error instanceof SyncStageError) return outcomeText(error.code, message);
  if (message === 'test_sheet_required') return outcomeText('publish_off', '시트 자동 게시 꺼짐');
  if (message === 'team_changed')
    return outcomeText('running', '팀 변경사항을 포함해 다시 판단 중');
  return kind === 'publish'
    ? outcomeText('failed', '시트 갱신 실패 · 대상 시트 편집 권한과 탭 구성을 확인하세요')
    : outcomeText('failed', '수집·판단 재시도 대기 · 연결 권한과 AI 설정을 확인하세요');
}
async function atStage<T>(stage: Stage, label: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof TeamSheetConflict) throw error;
    const status =
      error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
    throw new SyncStageError(
      (stage === 'ai' && status === 502 ? 'AI 결과 검증 · 재시도 대기' : label) +
        (Number.isInteger(status) && status >= 400 && status <= 599
          ? ' (HTTP ' + status + ')'
          : ''),
      stageCode(
        stage,
        Number.isInteger(status) ? status : 0,
        error instanceof Error ? error.message : '',
      ),
    );
  }
}

async function assertLease(tx: UserScopedTx, job: Job) {
  const rows = await tx.execute(sql`SELECT id FROM ax_manager_sync_jobs
    WHERE id=${job.id} AND lease=${job.lease} AND user_id=${job.user_id} FOR UPDATE`);
  if (!rows.length) throw new Error('sync_lease_lost');
}

async function credentials(job: Job) {
  if (job.google_id) {
    const provider = await accountProvider(job.user_id, job.google_id);
    if (provider !== 'google') throw new Error('account_disconnected');
    return { kind: 'google' as const, ...(await googleConnection(job.user_id, job.google_id)) };
  }
  const github = await activeGithubAccount(job.user_id, job.github_id!);
  return {
    kind: 'github' as const,
    access: github.access,
    principal: github.githubId,
    verify: github.verifyConnection,
  };
}

async function collect(job: Job) {
  if (process.env.AX_MANAGER_AI_PROVIDER === 'codex-worker' && !workerOnline())
    throw new SyncStageError(
      '팀 업무 판별 서비스 연결 대기 · 연결되면 수집을 이어갑니다',
      'ai_unavailable',
    );
  const user = job.user_id,
    workspace = job.workspace_id;
  const initial = await withUserScope(user, async (tx) => {
    const team = await workspaceData(tx, user, workspace, false);
    if (team.isExample)
      throw new SyncStageError('예시 작업공간에서는 팀 자료를 수집할 수 없습니다.');
    const actor = team.members.find((member) => member.id === user);
    if (!actor) throw new Error('workspace_not_found');
    const [identity] = await tx.execute<{ email: string }>(
      sql`SELECT email FROM users WHERE id=${user}`,
    );
    return { ...team, actorName: actor.name, earliest: historyStart(identity.email) };
  });
  const account = await atStage('account', '계정 인증 갱신 실패 · 연결 상태를 확인하세요', () =>
    credentials(job),
  );
  const since = new Date(
    Math.max(Date.parse(initial.earliest), job.since ? Date.parse(job.since) : 0),
  ).toISOString();
  const collections = new Set(job.known_collections);
  const allowedSpaces = account.kind === 'github' ? undefined : new Set(account.chatSpaces);
  const progress = sourceProgress(job.cursor);
  const source = progress ? progress.source : job.cursor;
  const page = await atStage('source', '자료 조회 실패 · 연결한 서비스의 읽기 권한을 확인하세요', () =>
    collectSourcePage(
      account.kind,
      account.access,
      source,
      since,
      outputSheet(),
      collections,
      allowedSpaces,
      initial.earliest,
    ),
  );
  const records = page.records
    .filter((r) => Date.parse(r.date) >= Date.parse(initial.earliest))
    .map(({ actorPrincipal, assigneePrincipals, ...record }) => {
      const isPrincipal = (id?: string) => !!id && id === account.principal;
      const author =
        (!!job.google_id && actorPrincipal === 'self') ||
        (!!actorPrincipal && isPrincipal(actorPrincipal));
      const assignee =
        !!job.github_id && !!record.assignees?.some((_, i) => isPrincipal(assigneePrincipals?.[i]));
      return {
        ...record,
        creator:
          record.creator && (record.creator.self || isPrincipal(record.creator.principal))
            ? { ...record.creator, name: initial.actorName, userId: user }
            : record.creator,
        actorPrincipal,
        assigneePrincipals,
        actor: author ? initial.actorName : record.actor,
        assignees: assignee
          ? record.assignees?.map((name, i) =>
              isPrincipal(assigneePrincipals?.[i]) ? initial.actorName : name,
            )
          : record.assignees,
        member:
          author || assignee
            ? {
                userId: user,
                name: initial.actorName,
                author,
                assignee,
                ...(author && record.actor && record.actor !== initial.actorName
                  ? { alias: record.actor }
                  : {}),
              }
            : undefined,
      };
    });
  const previous = readOutcome(job.outcome).detail;
  const legacyRetry = previous.startsWith('AI 결과 검증') || previous.startsWith('AI 판단 실패');
  const result = await atStage('ai', 'AI 업무 분류', () =>
    judgeSourcePage(
      initial.dataset,
      records,
      { name: initial.name, description: initial.description, historyStart: initial.earliest },
      source,
      page.next,
      progress ?? (legacyRetry ? { source, checked: [] } : null),
    ),
  );
  const { data, next } = result;
  const warnings = [
    ...new Set([
      ...(job.cursor ? job.warnings : []),
      ...(page.warnings ?? []),
      ...(result.warning ? [result.warning] : []),
    ]),
  ];
  const inventory = [...new Set([...job.new_collections, ...(page.collections ?? [])])];
  const completed = next === null && !warnings.length;
  await withUserScope(user, async (tx) => {
    const current = await workspaceData(tx, user, workspace, true);
    await account.verify(tx);
    await assertLease(tx, job);
    if (account.kind === 'github') {
      for (const record of records) if (record.demoSource)
        await enqueueDemo(tx, workspace, job.id, record.demoSource);
    }
    // Never replace an intervening correction, another account's merge or a manual import.
    if (page.records.length && !isDeepStrictEqual(current.dataset, initial.dataset))
      throw new Error('team_changed');
    if (!isDeepStrictEqual(data, initial.dataset)) {
      await tx.execute(sql`UPDATE ax_manager_workspaces SET dataset=${JSON.stringify(data)}::jsonb,
        updated_at=clock_timestamp() WHERE workspace_id=${workspace}`);
    }
    await tx.execute(sql`UPDATE ax_manager_sync_jobs SET cursor=${next},
      since=CASE WHEN ${completed} THEN cycle_start ELSE since END,
      known_collections=CASE WHEN ${completed} THEN ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(inventory)}::jsonb)) ELSE known_collections END,
      new_collections=ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(next ? inventory : [])}::jsonb)),
      cycle_start=CASE WHEN ${next === null} THEN NULL ELSE cycle_start END,
      ready_at=CASE WHEN ${next === null} THEN public.ax_manager_next_collection(cycle_start) ELSE now() END,
      last_success=CASE WHEN ${result.madeProgress} THEN now() ELSE last_success END,
      outcome=${collectOutcome(result.outcome, next, warnings.length)},
      warnings=ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(warnings)}::jsonb)),
      lease=NULL,lease_until=NULL WHERE id=${job.id}`);
  });
  if (next === null) await consolidateRound(job);
}

// The account closed its round: consolidate the projects this round's runs changed.
// Saved under the same team_changed rule as other writes. Never fails the round.
async function consolidateRound(job: Job) {
  const user = job.user_id,
    workspace = job.workspace_id;
  const since = job.cycle_start ? new Date(job.cycle_start).toISOString() : null;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const start = await withUserScope(user, async (tx) => {
        const team = await workspaceData(tx, user, workspace, false);
        const [row] = await tx.execute<{ done: boolean }>(
          sql`SELECT public.ax_manager_backfill_done(${workspace}::uuid) AS done`,
        );
        return { dataset: team.dataset as Snapshot, backfillDone: row?.done === true };
      });
      const projects = roundProjects(start.dataset, since);
      const now = new Date().toISOString();
      const data = await consolidate(start.dataset, projects, now, start.backfillDone);
      if (data === start.dataset) return;
      const saved = await withUserScope(user, async (tx) => {
        const current = await workspaceData(tx, user, workspace, true);
        if (!isDeepStrictEqual(current.dataset, start.dataset)) return false;
        await tx.execute(sql`UPDATE ax_manager_workspaces SET dataset=${JSON.stringify(data)}::jsonb,
          updated_at=clock_timestamp() WHERE workspace_id=${workspace}`);
        return true;
      });
      if (saved) return;
    }
    console.warn('[ax-manager] 회차 끝 정리 저장 보류 · team_changed');
  } catch (error) {
    console.warn('[ax-manager] 회차 끝 정리 실패', error instanceof Error ? error.message : '');
  }
}

async function publish(job: Job) {
  const target = outputSheet();
  if (!target) throw new Error('test_sheet_required');
  const workspace = job.workspace_id,
    user = job.user_id;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
  const prefix = target + ':' + day + ':';
  // Reserve the workbook without holding the editable team dataset during remote calls.
  const snapshot = await withUserScope(user, async (tx) => {
    const examples = await tx.execute(sql`SELECT workspace_id FROM ax_manager_workspaces
      WHERE workspace_id=${workspace} AND is_example`);
    if (examples.length)
      throw new SyncStageError('예시 작업공간은 팀 관리장에 게시할 수 없습니다.');
    const team = await workspaceData(tx, user, workspace, true);
    await assertLease(tx, job);
    const [row] = await tx.execute<{ published: string | null; publisher: string | null }>(
      sql`SELECT sheet_version AS published, sheet_publisher_job AS publisher FROM ax_manager_workspaces WHERE workspace_id=${workspace}`,
    );
    const version = prefix + team.revision;
    if (row.publisher ? row.publisher !== job.id : row.published === version) {
      const outcome = row.publisher
        ? outcomeText('running', '다른 팀원의 계정에서 시트 반영 진행 중')
        : outcomeText('done', '시트 상태 확인 완료');
      await tx.execute(sql`UPDATE ax_manager_sync_jobs SET ready_at=CASE WHEN ${!!row.publisher}
        THEN now()+interval '30 seconds' ELSE public.ax_manager_next_collection(now()) END,
        lease=NULL,lease_until=NULL,cycle_start=NULL,outcome=${outcome} WHERE id=${job.id}`);
      return null;
    }
    await tx.execute(
      sql`UPDATE ax_manager_workspaces SET sheet_publisher_job=${job.id} WHERE workspace_id=${workspace}`,
    );
    return { dataset: team.dataset, version };
  });
  if (!snapshot) return;
  const account = await atStage('account', '시트 반영용 계정 확인 실패', () => credentials(job));
  const published = await withUserScope(user, async (tx) => {
    // Member and account locks protect consent; only the publication job is locked
    // exclusively while the external workbook is read or changed.
    const [member] =
      await tx.execute(sql`SELECT 1 FROM workspace_members WHERE workspace_id=${workspace}
      AND user_id=${user} AND role IN ('member','admin') FOR SHARE`);
    if (!member) throw new Error('workspace_not_found');
    await account.verify(tx);
    await assertLease(tx, job);
    if (account.kind !== 'google')
      throw new SyncStageError('시트 반영에는 Google 업무 계정이 필요합니다.');
    if (!account.fileScoped)
      throw new SyncStageError(
        'Google 계정을 파일별 편집 권한으로 다시 연결하세요.',
        'needs_reconnect',
      );
    await publishTeamSheet(snapshot.dataset, account.access, target);
    await tx.execute(sql`UPDATE ax_manager_sync_jobs SET outcome=${outcomeText('done', '시트 반영 확인 완료')}, lease_until=now()+interval '10 minutes',
      last_success=now() WHERE id=${job.id}`);
    return true;
  });
  await withUserScope(user, async (tx) => {
    const current = await workspaceData(tx, user, workspace, true);
    await assertLease(tx, job);
    if (published)
      await tx.execute(sql`UPDATE ax_manager_workspaces SET sheet_version=${snapshot.version},
      sheet_publisher_job=NULL WHERE workspace_id=${workspace} AND sheet_publisher_job=${job.id}`);
    const retryNow = published && snapshot.version !== prefix + current.revision;
    await tx.execute(sql`UPDATE ax_manager_sync_jobs SET ready_at=CASE
      WHEN ${retryNow} THEN now() WHEN ${published} THEN public.ax_manager_next_collection(now())
      ELSE now()+interval '30 seconds' END,
      lease=NULL,lease_until=NULL,cycle_start=NULL WHERE id=${job.id}`);
  });
}

export async function runNextSync() {
  const [job] = (await db.execute(
    sql`SELECT * FROM public.ax_manager_claim_sync()`,
  )) as unknown as Job[];
  if (!job) return false;
  try {
    if (job.kind === 'collect') await collect(job);
    else await publish(job);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'workspace_not_found') {
      // Jobs belong to the member that authorized them. Dropping an obsolete job
      // also releases its workspace publisher slot through the foreign key.
      const removed = await withUserScope(job.user_id, (tx) =>
        tx.execute(sql`DELETE FROM ax_manager_sync_jobs
          WHERE id=${job.id} AND lease=${job.lease} AND user_id=${job.user_id}
          AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id=${job.workspace_id}
            AND user_id=${job.user_id} AND role IN ('admin','member')) RETURNING id`),
      );
      if (removed.length) return true;
    }
    const conflict = message === 'team_changed';
    const status = failureOutcome(error, job.kind);
    await withUserScope(job.user_id, async (tx) => {
      if (job.kind === 'publish') {
        // An account that cannot open the workbook must not prevent another
        // authorized editor from publishing.
        await tx.execute(sql`UPDATE ax_manager_workspaces SET sheet_publisher_job=NULL
          WHERE workspace_id=${job.workspace_id} AND sheet_publisher_job=${job.id}
          AND EXISTS (SELECT 1 FROM ax_manager_sync_jobs WHERE id=${job.id} AND lease=${job.lease}
            AND user_id=${job.user_id})`);
      }
      await tx.execute(sql`UPDATE ax_manager_sync_jobs
      SET ready_at=now()+${conflict ? 1 : 60}*interval '1 second',lease=NULL,lease_until=NULL,outcome=${status}
      WHERE id=${job.id} AND lease=${job.lease}`);
    });
  }
  return true;
}

export function startManagerWorker() {
  if (process.env.NODE_ENV === 'development' && process.env.AX_MANAGER_PREVIEW_PAUSED === '1')
    return;
  if (process.env.NEXT_PHASE === 'phase-production-build' || !process.env.DATABASE_URL) return;
  let timer: NodeJS.Timeout;
  let running = false;
  let requested = false;
  function schedule(delay: number) {
    clearTimeout(timer);
    timer = setTimeout(tick, delay);
    timer.unref();
  }
  async function tick() {
    running = true;
    requested = false;
    let wait = 5000;
    try {
      // Uploaded AI chats wait in their own inbox; one batch per tick, failures stay queued.
      const drained = await drainAiChatInbox().catch(() => false);
      if ((await runNextSync()) || drained) wait = 100;
    } catch {
      wait = 60000;
    } finally {
      running = false;
      schedule(requested ? 0 : wait);
    }
  }
  if (
    registerManagerWake(() => {
      requested = true;
      if (!running) schedule(0);
    })
  ) {
    startDemoWorker();
    schedule(1000);
  }
}
