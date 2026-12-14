// One-time import into the empty, loopback-only team preview; never replace team edits.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import postgres from 'postgres';
import { projectSheet } from '../src/lib/ax-manager/autoSheetProjection';

async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.deepEqual(
    [url.hostname, url.port, url.pathname, url.username],
    ['127.0.0.1', '35434', '/ontology_preview', 'app_rls'],
  );
  assert.equal(process.env.AUTH_MOCK, '1');
  assert.equal(process.env.AUTH_MOCK_DEFAULT_EMAIL, 'preview@example.test');
  const dir = path.resolve('../ax-project-manager/app/server/.real');
  const source = JSON.parse(await readFile(path.join(dir, 'real-dataset.json'), 'utf8'));
  const settings = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
  const dataset: Record<string, unknown> = {};
  for (const key of [
    'projects',
    'tasks',
    'persons',
    'worklogs',
    'sources',
    'sourceEvents',
    'links',
    'reviews',
    'history',
    'suppressions',
  ]) {
    assert.ok(Array.isArray(source[key]), 'Missing source collection: ' + key);
    dataset[key] = source[key];
  }
  // Collection manifests and provider identities belong to the original collector.
  // Enrollment in the OS is always explicit for each account.
  dataset.persons = source.persons.map((p: { person_id: string; display_name: string }) => ({
    person_id: p.person_id,
    display_name: p.display_name,
  }));
  dataset.runs = (source.runs || []).map((run: { run_id: string; state: string }) => ({
    run_id: run.run_id,
    state: run.state,
  }));
  dataset.workspacePersons = [];
  dataset.excluded = settings.excluded || {};
  const tabs = projectSheet(dataset);
  assert.ok(tabs['프로젝트 현황'].length && tabs['태스크'].length);
  const db = postgres(url.href, { max: 1 });
  try {
    await db.begin(async (tx) => {
      const [user] =
        await tx`SELECT id FROM users WHERE email=${process.env.AUTH_MOCK_DEFAULT_EMAIL!}`;
      await tx`SELECT set_config('app.current_user_id',${user.id},true)`;
      const [team] =
        await tx`SELECT d.workspace_id,d.dataset FROM ax_manager_workspaces d JOIN workspace_members m
        ON m.workspace_id=d.workspace_id AND m.user_id=${user.id} WHERE NOT d.is_example AND m.role='admin' FOR UPDATE OF d`;
      assert.ok(team);
      assert.ok(
        ['projects', 'tasks', 'worklogs', 'sources', 'reviews', 'history'].every(
          (key) => !team.dataset[key]?.length,
        ),
        'Existing team records preserved; import requires an empty team.',
      );
      assert.equal(
        (await tx`SELECT id FROM ax_manager_sync_jobs LIMIT 1`).length,
        0,
        'Active synchronization; import cancelled.',
      );
      await tx`UPDATE ax_manager_workspaces SET dataset=${tx.json(dataset as postgres.JSONValue)},updated_at=clock_timestamp() WHERE workspace_id=${team.workspace_id}`;
    });
    console.log(
      'Local ledger imported:',
      source.projects.length,
      'projects,',
      source.tasks.length,
      'tasks,',
      source.worklogs.length,
      'work logs.',
    );
  } finally {
    await db.end();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
