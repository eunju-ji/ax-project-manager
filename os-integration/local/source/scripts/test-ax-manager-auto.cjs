const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const os = require('node:os');
const repo = path.resolve(__dirname, '..');
const postgres = require(path.join(repo, 'node_modules/postgres'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-sync-pg-'));
const bin =
  process.env.AX_TEST_PG_BIN ||
  (process.platform === 'win32'
    ? path.join(repo, '../.ontology-local-preview/package/native/bin')
    : '');
const executable = (name) => path.join(bin, name + (process.platform === 'win32' ? '.exe' : ''));
const cluster = path.join(scratch, 'data');
const password = randomBytes(24).toString('hex');
const pwfile = path.join(scratch, 'password');
fs.writeFileSync(pwfile, password);
function run(file, args, env = process.env) {
  const p = spawnSync(file, args, { cwd: repo, env, stdio: 'inherit', windowsHide: true });
  if (p.status !== 0) throw Error('실행 실패: ' + path.basename(file));
}
async function main() {
  run(executable('initdb'), [
    '-D',
    cluster,
    '-U',
    'postgres',
    '-A',
    'scram-sha-256',
    '--pwfile',
    pwfile,
    '--locale=C',
    '--encoding=UTF8',
    '--no-sync',
  ]);
  fs.unlinkSync(pwfile);
  run(executable('pg_ctl'), [
    'start',
    '-D',
    cluster,
    '-l',
    path.join(scratch, 'postgres.log'),
    '-o',
    '-h 127.0.0.1 -p 35439',
    '-w',
  ]);
  const url = 'postgres://postgres:' + password + '@127.0.0.1:35439/postgres';
  const admin = postgres(url, { max: 1 });
  try {
    await admin.unsafe('CREATE DATABASE ax_manager_auto_test');
    const target = url.replace(/postgres$/, 'ax_manager_auto_test');
    const owner = postgres(target, { max: 1 });
    try {
      await owner.unsafe("CREATE ROLE app_rls LOGIN PASSWORD '" + password + "'");
      await owner.unsafe(`CREATE TABLE users(id uuid primary key,email text,name text,display_name text);
        CREATE TABLE workspaces(id uuid primary key,name text,description text,owner_id uuid REFERENCES users);
        CREATE TABLE workspace_members(workspace_id uuid REFERENCES workspaces,user_id uuid REFERENCES users,role text, UNIQUE(workspace_id,user_id));
        CREATE FUNCTION app_current_user_workspaces() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
          SELECT workspace_id FROM workspace_members WHERE user_id=nullif(current_setting('app.current_user_id',true),'')::uuid $$;
        ALTER TABLE workspace_members ENABLE ROW LEVEL SECURITY;
        CREATE POLICY workspace_members_workspace_scope ON workspace_members
          USING (workspace_id IN (SELECT app_current_user_workspaces()))
          WITH CHECK (user_id=nullif(current_setting('app.current_user_id',true),'')::uuid
                      OR workspace_id IN (SELECT app_current_user_workspaces()));
        GRANT SELECT ON users,workspaces,workspace_members TO app_rls;
        GRANT UPDATE ON workspace_members TO app_rls`);
      for (const file of [
        '0140_ax_manager',
        '0141_ax_manager_grants',
        '0142_ax_manager_github_accounts',
        '0143_ax_manager_team_workspace',
        '0144_ax_manager_auto',
        '0145_ax_manager_gws_work',
        '0146_ax_manager_chat_spaces',
        '0147_ax_manager_collection_schedule',
        '0148_ax_manager_connected_members',
        '0149_ax_manager_verified_join',
        '0152_ax_manager_status_overview',
        '0153_ax_manager_team_schedule',
        '0155_ax_manager_backfill_done',
        '0157_ax_manager_pr_demos',
      ]) {
        await owner.unsafe(
          fs.readFileSync(path.join(repo, 'src/lib/db/migrations', file + '.sql'), 'utf8'),
        );
      }
      run(
        process.execPath,
        [
          path.join(repo, 'node_modules/vitest/vitest.mjs'),
          'run',
          'src/lib/ax-manager/__tests__/autoWorker.local.test.ts',
        ],
        {
          ...process.env,
          AX_AUTO_TEST_DB: target,
          DATABASE_URL: target.replace('://postgres:', '://app_rls:'),
        },
      );
    } finally {
      await owner.end();
    }
  } finally {
    await admin.end();
    run(executable('pg_ctl'), ['stop', '-D', cluster, '-m', 'fast', '-w']);
    if (path.dirname(scratch) === os.tmpdir() && path.basename(scratch).startsWith('ax-sync-pg-'))
      fs.rmSync(scratch, { recursive: true });
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
