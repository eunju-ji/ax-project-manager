import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { activeGithubAccount } from './githubRepo';
import { workspaceData } from './work';
import { prepareDemo } from './prDemoSource';

export interface DemoSource {
  repo: string;
  ref: string;
  head: string;
  updated: string;
}
export function enabledRepository(repo: string) {
  return (process.env.AX_MANAGER_DEMO_REPOSITORIES || '')
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .includes(repo.toLowerCase());
}
export async function enqueueDemo(
  tx: UserScopedTx,
  workspace: string,
  job: string,
  pull: DemoSource,
) {
  if (
    !enabledRepository(pull.repo) ||
    !/^[a-f0-9]{40}$/.test(pull.head) ||
    !Number.isFinite(Date.parse(pull.updated))
  )
    return;
  // A body edit can replace an attachment while keeping the same head commit.
  const revision = pull.head + '/' + pull.updated;
  await tx.execute(sql`INSERT INTO ax_manager_pr_demos(workspace_id,job_id,repo,source_ref,revision,observed_at)
    VALUES (${workspace},${job},${pull.repo.toLowerCase()},${pull.ref},${revision},${pull.updated}::timestamptz)
    ON CONFLICT(workspace_id,repo,source_ref) DO UPDATE SET job_id=EXCLUDED.job_id,
    revision=EXCLUDED.revision,observed_at=EXCLUDED.observed_at,state='queued',lease=NULL,
    ready_at=now(),attempts=0,video=NULL,mime=NULL,reason=NULL
    WHERE (ax_manager_pr_demos.revision<>EXCLUDED.revision AND ax_manager_pr_demos.observed_at<=EXCLUDED.observed_at)
      OR (ax_manager_pr_demos.revision=EXCLUDED.revision AND ax_manager_pr_demos.job_id IS NULL AND ax_manager_pr_demos.state='queued')`);
}
type Claim = {
  id: string;
  workspace_id: string;
  user_id: string;
  github_id: string;
  repo: string;
  source_ref: string;
  revision: string;
  lease: string;
  attempts: number;
};
export async function runDemo() {
  const [job] = (await db.execute(
    sql`SELECT * FROM public.ax_manager_claim_demo()`,
  )) as unknown as Claim[];
  if (!job) return false;
  try {
    await withUserScope(job.user_id, (tx) =>
      workspaceData(tx, job.user_id, job.workspace_id, false),
    );
    const account = await activeGithubAccount(job.user_id, job.github_id);
    const result = enabledRepository(job.repo)
      ? await prepareDemo(job.repo, job.source_ref, job.revision, account.access)
      : null;
    await withUserScope(job.user_id, async (tx) => {
      await workspaceData(tx, job.user_id, job.workspace_id, false);
      await account.verifyConnection(tx);
      await tx.execute(sql`UPDATE ax_manager_pr_demos SET state=${result ? 'ready' : 'skipped'},lease=NULL,
        mime=${result?.mime ?? null},video=decode(${result?.bytes.toString('base64') ?? null},'base64')
        WHERE id=${job.id} AND lease=${job.lease} AND revision=${job.revision}`);
    });
  } catch (error) {
    const reason =
      error instanceof Error && /^demo_[a-z_0-9]+$/.test(error.message)
        ? error.message
        : 'demo_collection_failed';
    await withUserScope(job.user_id, (tx) =>
      tx.execute(sql`UPDATE ax_manager_pr_demos SET
      state=${job.attempts >= 4 ? 'failed' : 'queued'}, reason=${reason},lease=NULL,
      ready_at=now()+${job.attempts * 5}*interval '1 minute' WHERE id=${job.id} AND lease=${job.lease}`),
    );
  }
  return true;
}
// Separate loop so browser capture never occupies the collection worker.
export function startDemoWorker() {
  if (!process.env.AX_MANAGER_DEMO_REPOSITORIES) return;
  async function tick() {
    let more = false;
    try {
      more = await runDemo();
    } catch {
      /* database may still be starting */
    }
    setTimeout(tick, more ? 100 : 15000).unref();
  }
  setTimeout(tick, 1000).unref();
}
