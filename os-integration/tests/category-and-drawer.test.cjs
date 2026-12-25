"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("../../scripts/ontology-require.cjs").ontologyRequire("@playwright/test");
const { createPreview } = require("../../scripts/manager-preview.cjs");
const model = require("../local/source/public/ax-manager/model.js");

test("업무 유형은 명시된 분류를 우선하고 이전 자료의 표준 유형만 인정한다", () => {
  assert.equal(model.taskCategory({ category: "검증", topic: "합성 프로젝트" }), "검증");
  assert.equal(model.taskCategory({ category: "합성 프로젝트", topic: "검증" }), "미분류");
  assert.equal(model.taskCategory({ topic: "조사·분석" }), "조사·분석");
  assert.equal(model.taskCategory({}), "미분류");
});

test("작업자 확인과 작업 수정에서 스크롤 및 키보드 포커스를 보존한다", async () => {
  const server = createPreview("local", { editable: true });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: "msedge", headless: true });
    const page = await browser.newPage({ viewport: { width: 1200, height: 640 } });
    await page.route("**/api/ax-manager/work*", async route => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const view = await response.json();
      for (const project of view.projects) {
        for (const task of project.tasks) {
          task.topic = project.name;
          task.category = task.id === "T-mgr-weekly" ? "검증" : project.name;
        }
      }
      await route.fulfill({ response, json: view });
    });
    await page.goto("http://127.0.0.1:" + server.address().port);
    const weekly = page.locator(".weekly-section");
    await weekly.locator("#weekSelect").selectOption("0");
    const toggle = weekly.locator('[data-action="summary-toggle"][data-source="heading"]');
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    const workerLabels = await page.evaluate(() => {
      const assigned = { assignmentIds: ['synthetic-a', 'synthetic-b', 'synthetic-a'] };
      correctionData.worklogs.push({ id: 'synthetic-log', ...assigned });
      const labels = [
        workerLabel(assigned),
        workerLabel({ ...assigned, ownerIds: ['synthetic-c'] }),
        workerLabel({ ownerIds: [] }),
        worklogForm({ mode: 'edit' }, { id: 'synthetic-task' }, { id: 'synthetic-log', ...assigned }),
      ];
      correctionData.worklogs.pop();
      return labels;
    });
    assert.equal(workerLabels[0], 'synthetic-a, synthetic-b');
    assert.equal(workerLabels[1], 'synthetic-c');
    assert.match(workerLabels[2], /작업자 미상/);
    assert.doesNotMatch(workerLabels[3], /태스크 배정/);
    const detailCategories = await weekly.locator(".summary-task-row td:nth-child(3)").allTextContents();
    const legend = await weekly.locator(".distribution-legend > span").evaluateAll(items =>
      Object.fromEntries(items.map(item => [item.childNodes[1].textContent, Number(item.querySelector("b").textContent)])));
    assert.ok(detailCategories.includes("검증"));
    assert.ok(detailCategories.includes("미분류"));
    assert.deepEqual(legend, Object.fromEntries([...new Set(detailCategories)].map(category =>
      [category, detailCategories.filter(value => value === category).length])));
    assert.equal(Number(await weekly.locator(".summary-number strong").textContent()), detailCategories.length);
    const project = page.locator('.unified-toggle[data-id="P-drive"]');
    if (await project.getAttribute("aria-expanded") !== "true") await project.click();
    await page.locator('#project-P-drive .gantt-task-toggle[data-task="T-drive-guide"]').click();
    const drawer = page.locator(".task-drawer");
    const body = drawer.locator(".task-drawer-body");
    const workers = drawer.locator(".entry-checks [data-mode=edit]");
    const pencil = drawer.locator('.quiet-icon[aria-label="작업 수정"]').first();
    const form = drawer.locator("#correction-form");
    const scroll = () => body.evaluate(el => el.scrollTop);
    const focused = locator => locator.evaluate(el => el === document.activeElement);
    for (const [trigger, action] of [[workers, "escape"], [pencil, "cancel"], [workers, "save"]]) {
      await trigger.focus();
      const before = await scroll();
      assert.ok(before > 0);
      await trigger.press("Enter");
      assert.ok(await focused(form.locator('[name="title"]')));
      assert.equal(await scroll(), before);
      if (action === "escape") await page.keyboard.press("Escape");
      else {
        if (action === "save") await form.locator('[name="owners"][value="p-kim"]').check();
        const submit = form.locator('[data-action="correction-' + action + '"]');
        await submit.focus();
        await submit.press("Enter");
      }
      await form.waitFor({ state: "detached" });
      assert.ok(await scroll() > 0);
      assert.ok(await focused(action === "save" ? pencil : trigger));
    }
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});