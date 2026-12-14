// Seed only the existing loopback preview DB. The fixture is the manager's checked-in synthetic dataset.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import postgres from 'postgres';

const url = new URL(process.env.DATABASE_URL ?? '');
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.pathname, '/ontology_preview');
assert.equal(process.env.AUTH_MOCK, '1');
const workspaceId = 'ac000000-0000-4000-8000-000000000001';
const email = process.env.AUTH_MOCK_DEFAULT_EMAIL;
assert.equal(email, 'preview@example.test');
const fixture = new URL(
  '../../ax-project-manager/app/poc/dataset/synthetic-large.json',
  import.meta.url,
);
const dataset = JSON.parse(await fs.readFile(fixture, 'utf8'));
const client = postgres(url.href, { max: 1 });
try {
  await client.begin(async (tx) => {
    const [user] = await tx`SELECT id FROM users WHERE email = ${email}`;
    assert.ok(user, 'The local preview user must exist');
    await tx`SELECT set_config('app.current_user_id', ${user.id}, true)`;
    await tx`INSERT INTO workspaces(id, name, description, owner_id)
      VALUES (${workspaceId}, 'AX팀 프로젝트 관리장 · 예시', '공유 방식과 업무 편집을 시험하는 합성 데이터입니다.', ${user.id})
      ON CONFLICT(id) DO NOTHING`;
    const [workspace] =
      await tx`SELECT owner_id FROM workspaces WHERE id = ${workspaceId} FOR UPDATE`;
    assert.equal(workspace?.owner_id, user.id);
    const [member] =
      await tx`SELECT id FROM workspace_members WHERE workspace_id = ${workspaceId} AND user_id = ${user.id}`;
    if (!member)
      await tx`INSERT INTO workspace_members(workspace_id, user_id, role) VALUES (${workspaceId}, ${user.id}, 'admin')`;

    const personId = 'P-local-preview';
    dataset.persons.push({ person_id: personId, display_name: '로컬 체험 사용자' });
    dataset.workspacePersons = [{ user_id: user.id, person_id: personId }];
    dataset.demoNotice = '예시 데이터 · 로컬 팀 작업공간';
    // Older synthetic fixtures have no planned dates. Give the preview a few explicitly
    // synthetic scheduled tasks so both the current-week and next-week views are usable.
    const tasks = dataset.tasks.filter(
      (t) => t.status !== 'completed' && !t.merged_into && t.plan_source !== 'reference',
    );
    const schedules = [
      ['2026-11-16', '2026-11-19', '기획'],
      ['2026-11-17', '2026-11-20', '리서치'],
      ['2026-11-23', '2026-11-25', '개발·테스트'],
    ];
    for (const [i, [start, due, stage]] of schedules.entries()) {
      Object.assign(tasks[i], { start_date: start, due_date: due, stage, assignee_id: personId });
    }
    const result = await tx`INSERT INTO ax_manager_workspaces(workspace_id,dataset,is_example)
      VALUES (${workspaceId},${tx.json(dataset)},true) ON CONFLICT(workspace_id) DO NOTHING`;
    console.log(
      result.count
        ? 'Example workspace seeded'
        : 'Example workspace already present; existing edits preserved',
    );
  });
} finally {
  await client.end();
}
