"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("../../app/node_modules/@playwright/test");
const { createPreview } = require("../../scripts/manager-preview.cjs");

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { correct } = require("../local/source/src/lib/ax-manager/upstream/server/core/correction.cjs");
const taskId = "T-drive-guide";
function fixture() {
  const data = structuredClone(require("../../scripts/fixtures/manager-weekly-sample.json"));
  const task = data.tasks.find(row => row.task_id === taskId);
  Object.assign(task, { status: "planned", assignee_id: "", assigned_person_ids: [], explicit_assignee_ids: [] });
  data.worklogs = data.worklogs.filter(log => log.task_id !== taskId);
  return data;
}

test("배정 검토 정정은 연결 회원, 공개된 미배정 태스크와 현재 버전을 검증한다", () => {
  const data = fixture();
  const task = data.tasks.find(row => row.task_id === taskId);
  const request = { entity: "task", op: "assign-missing", id: taskId, version: task.version || 1, fields: { owner: "p-kim" } };
  const submit = (input, role = "member", connected = true) =>
    correct(data, input, "synthetic-actor", "synthetic-change", "2026-12-23", false, role, connected);
  for (const [role, connected] of [["viewer", true], ["member", false], ["admin", false]])
    assert.throws(() => submit(request, role, connected), { status: 403 });
  assert.throws(() => submit({ ...request, connectedReview: true }, "member", false), { status: 400 });
  assert.throws(() => submit({ ...request, fields: { ...request.fields, title: "추가 필드" } }), { status: 400 });
  assert.throws(() => submit({ ...request, version: request.version + 1 }), { status: 409 });
  assert.throws(() => submit({ ...request, id: "hidden-synthetic" }), { status: 409 });
  assert.throws(() => submit({ ...request, fields: { owner: "unknown" } }), { status: 404 });
  const result = submit(request);
  assert.equal(result.dataset.tasks.find(row => row.task_id === taskId).assignee_id, "p-kim");
  for (const status of ["completed", "cancelled"]) {
    task.status = status;
    assert.throws(() => submit(request), { status: 409 });
  }
  task.status = "planned";
  assert.throws(() => submit({ ...request, fields: { owners: [] } }), { status: 400 });
  const multi = submit({ ...request, fields: { owners: ["p-kim", "p-park", "p-kim"] } });
  assert.deepEqual(multi.dataset.tasks.find(row => row.task_id === taskId).explicit_assignee_ids, ["p-kim", "p-park"]);
  data.worklogs.push({ worklog_id: "unassigned", task_id: taskId, run_id: data.runs.find(row => row.state === "complete").run_id, performer_id: "unknown" });
  assert.throws(() => submit(request), { status: 409 });
  data.worklogs.pop();
  task.explicit_assignee_ids = ["p-park"];
  assert.throws(() => submit(request), { status: 409 });
});

test("담당자 없는 예정 태스크를 검토하고 배정하면 검토 건수가 줄어든다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ax-assignee-test-"));
  const ledgerPath = path.join(dir, "synthetic.json");
  fs.writeFileSync(ledgerPath, JSON.stringify(fixture()));
  const server = createPreview("local", { editable: true, ledgerPath });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: "msedge", headless: true });
    const page = await browser.newPage();

    let role = "member";
    let connected = true;
    await page.route("**/api/ax-manager/work*", async route => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        assert.equal(body.id, taskId);
        assert.equal(body.entity, "task");
        assert.equal(body.op, "assign-missing");
        assert.deepEqual(body.fields.owners.sort(), ["p-kim", "p-park"]);
        const response = await route.fetch();
        assert.equal(response.ok(), true);
        return route.fulfill({ response });
      }
      const response = await route.fetch();
      if (response.status() === 304) return route.fulfill({ response });
      const view = await response.json();
      view.role = role;
      view.viewerConnected = connected;
      const project = view.projects.find(row => row.id === "P-drive");
      const task = project.tasks.find(row => row.id === taskId);
      view.taskStates = view.taskStates.filter(row => row.id !== taskId);
      for (const [id, values] of [
        ["completed-task", { status: "completed" }],
        ["cancelled-task", { status: "cancelled" }],
        ["assigned-task", { assignedPersonIds: ["p-kim"] }],
        ["projection-only", {}],
      ]) {
        project.tasks.push({ ...task, id, ...values });
        if (id !== "projection-only") view.correctionData.tasks.push({ id, version: 1 });
      }
      await route.fulfill({ response, json: view });
    });
    const url = "http://127.0.0.1:" + server.address().port;
    const trigger = page.locator(".review-trigger").first();
    const record = page.locator('[data-assignee-review="T-drive-guide"]');
    for ([role, connected] of [["viewer", true], ["member", false], ["member", true]]) {
      await page.goto(url);
      await trigger.click();
      await record.waitFor();
      assert.equal(await record.locator(".review-scope").innerText(), "담당자 확인 필요");
      assert.equal(await record.locator("form").count(), Number(role === "member" && connected));
      for (const id of ["completed-task", "cancelled-task", "assigned-task", "projection-only"])
        assert.equal(await page.locator(`[data-assignee-review="${id}"]`).count(), 0);
    }
    const counts = () => page.evaluate(() => [reviewCount(), reviewCount("P-drive")]);
    const before = await counts();
    assert.equal(Number(await trigger.locator("b").innerText()), before[0]);
    for (const id of ["p-kim", "p-park"]) await record.locator(`input[name="owners"][value="${id}"]`).check();
    await record.getByRole("button", { name: "담당자 저장" }).click();
    await record.waitFor({ state: "detached" });
    assert.deepEqual(await counts(), before.map(value => value - 1));
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.unlinkSync(ledgerPath);
    fs.rmdirSync(dir);
  }
});
