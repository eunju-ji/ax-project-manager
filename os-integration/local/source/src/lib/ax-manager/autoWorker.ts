import { startDemoWorker } from './prDemo';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { workspaceData } from './work';
import { googleConnection } from './googleWorkImport';
import { accountProvider } from './accountsRepo';
import { GwsConnectionError, gwsWorkConnection } from './gwsWorkAuth';
import { publishGwsTeamSheet } from './gwsSheet';
import { publishTeamSheet, TeamSheetConflict } from './autoSheet';
import { outputSheet } from './outputSheet';
import { registerManagerWake } from './syncWake';

interface Job {
  id: string;
  lease: string;
  user_id: string;
  workspace_id: string;
  google_id: string | null;
  github_id: string | null;
  kind: 'collect' | 'publish';
}

class SyncStageError extends Error {}
async function atStage<T>(label: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof TeamSheetConflict) throw error;
    const status =
      error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
    throw new SyncStageError(
      (error instanceof GwsConnectionError
        ? error.message
        : label) +
        (Number.isInteger(status) && status >= 400 && status <= 599
          ? ' (HTTP ' + status + ')'
          : ''),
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
    if (provider === 'gws-work')
      return { kind: provider, ...(await gwsWorkConnection(job.user_id, job.google_id)) };
    if (provider !== 'google') throw new Error('account_disconnected');
    return { kind: 'google' as const, ...(await googleConnection(job.user_id, job.google_id)) };
  }
  throw new SyncStageError('시트 반영에는 Google 업무 계정이 필요합니다.');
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
        ? '다른 팀원의 계정에서 시트 반영 진행 중'
        : '시트 상태 확인 완료';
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
  const account = await atStage('시트 반영용 계정 확인 실패', () => credentials(job));
  const published = await withUserScope(user, async (tx) => {
    // Member and account locks protect consent; only the publication job is locked
    // exclusively while the external workbook is read or changed.
    const [member] =
      await tx.execute(sql`SELECT 1 FROM workspace_members WHERE workspace_id=${workspace}
      AND user_id=${user} AND role IN ('member','admin') FOR SHARE`);
    if (!member) throw new Error('workspace_not_found');
    await account.verify(tx);
    await assertLease(tx, job);
    let outcome = '시트 반영 확인 완료';
    let complete = true;
    if (account.kind === 'gws-work') {
      const [saved] = await tx.execute<{
        state: unknown;
      }>(sql`SELECT gws_sheet_state AS state FROM ax_manager_sync_jobs
        WHERE id=${job.id} AND user_id=${user}`);
      const result = await publishGwsTeamSheet(
        snapshot.dataset,
        account.access,
        target,
        account.connectionId,
        saved.state,
        { epoch: account.epoch, googleSubject: account.googleSubject },
      );
      complete = result.published;
      outcome = result.outcome;
      await tx.execute(
        sql`UPDATE ax_manager_sync_jobs SET gws_sheet_state=${JSON.stringify(result.state)}::jsonb WHERE id=${job.id}`,
      );
    } else if (account.kind === 'google') {
      if (!account.fileScoped)
        throw new SyncStageError('Google 계정을 파일별 편집 권한으로 다시 연결하세요.');
      await publishTeamSheet(snapshot.dataset, account.access, target);
    } else {
      throw new SyncStageError('시트 반영에는 Google 업무 계정이 필요합니다.');
    }
    await tx.execute(sql`UPDATE ax_manager_sync_jobs SET outcome=${outcome}, lease_until=now()+interval '10 minutes',
      last_success=CASE WHEN ${complete} THEN now() ELSE last_success END WHERE id=${job.id}`);
    return complete;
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
    // Legacy collection rows authorize membership. Never consume or reset their cursors.
    if (job.kind === 'collect') {
      await withUserScope(job.user_id, async (tx) => {
        await assertLease(tx, job);
        await tx.execute(sql`UPDATE ax_manager_sync_jobs SET ready_at='infinity', lease=NULL,
          lease_until=NULL, outcome='자동 수집 중지' WHERE id=${job.id} AND lease=${job.lease}`);
      });
      return true;
    }
    await publish(job);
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
    const status = error instanceof TeamSheetConflict || error instanceof SyncStageError
      ? message : message === 'test_sheet_required' ? '시트 자동 게시 꺼짐' : '시트 갱신 실패';
    await withUserScope(job.user_id, async (tx) => {
      if (job.kind === 'publish') {
        // An account that cannot open the workbook must not prevent another
        // authorized editor from publishing. Keep the owner of an outstanding proposal.
        await tx.execute(sql`UPDATE ax_manager_workspaces SET sheet_publisher_job=NULL
          WHERE workspace_id=${job.workspace_id} AND sheet_publisher_job=${job.id}
          AND EXISTS (SELECT 1 FROM ax_manager_sync_jobs WHERE id=${job.id} AND lease=${job.lease}
            AND user_id=${job.user_id} AND gws_sheet_state->>'pending' IS NULL)`);
      }
      await tx.execute(sql`UPDATE ax_manager_sync_jobs
      SET ready_at=now()+interval '60 seconds',lease=NULL,lease_until=NULL,outcome=${status}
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
      if (await runNextSync()) wait = 100;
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
