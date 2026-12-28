"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("../../app/node_modules/@playwright/test");
const { createPreview, sampleView } = require("../../scripts/manager-preview.cjs");

test("검토함은 각 유형의 결정을 노출하고 설명과 근거를 접는다", async () => {
  const server = createPreview("local", { editable: true });
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const view = sampleView(undefined, true);
    const project = view.projects.find(p => p.id === "P-drive");
    const task = project.tasks.find(t => t.status !== "completed" && t.subtasks.length > 0);
    task.owner = "";
    task.assignedPersonIds = [];
    const log = task.subtasks[0];
    Object.assign(log, { owner: "", ownerId: "", owners: [], ownerIds: [], assignmentIds: [] });
    const common = { projectName: project.name, subjectType: "task", subjectId: task.id,
      proposal: "합성 판단 사유", evidence: [{ title: "합성 근거" }] };
    view.classificationReviews = [
      { ...common, id: "Q1", title: "진행 확인: 합성 진행", questionKind: "progress", choices: ["진행 중"] },
      { ...common, id: "Q2", title: "합성 연결" },
      { ...common, id: "Q3", title: "합성 기록", missingWork: true, canConfirmPlan: true },
    ];
    await page.route("**/api/ax-manager/work*", route => route.fulfill({ json: view }));
    await page.goto("http://127.0.0.1:" + server.address().port);
    await page.locator(".review-trigger").click();
    const drawer = page.locator(".review-drawer");
    for (const [label, action] of [
      ["진행 확인", 'button[value="진행 중"]'], ["업무 연결 확인", 'button[value="연결"]'],
      ["작업 내역 확인", 'button[value="예정 확인"]'],
      ["담당자 확인 필요", 'input[name="owners"]'], ["완료 여부 확인", '[data-action="review-answer"]'],
    ]) {
      const row = drawer.locator(".review-record").filter({ has: page.getByText(label, { exact: true }) }).first();
      assert(await row.locator("h3").isVisible(), label);
      assert(await row.locator(action).first().isVisible(), label);
    }
    assert.equal(await drawer.locator(`[data-assignee-review="${task.id}"]`).count(), 0);
    assert.equal(await drawer.locator(`[data-worker-review="${log.id}"]`).count(), 1);
    assert.doesNotMatch(await drawer.innerText(), /작업자|책임자/);
    const choice = drawer.locator(".review-record").filter({ hasText: "합성 진행" });
    assert.equal(await choice.locator("h3").innerText(), "합성 진행");
    const details = choice.locator(".review-details");
    assert.equal(await details.locator("p").first().isVisible(), false);
    await details.locator("summary").focus();
    await page.keyboard.press("Enter");
    assert(await details.getByText("합성 근거").isVisible());
    await page.keyboard.press("Enter");
    assert.equal(await details.getByText("합성 근거").isVisible(), false);
    assert(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth));
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
