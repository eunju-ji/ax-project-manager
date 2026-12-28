"use strict";
// 계획 확인 카드와 대기 프로젝트(project-timeline-and-review.md §3·§4) in the synthetic preview.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("../../scripts/ontology-require.cjs").ontologyRequire("@playwright/test");
const { createPreview, sampleView } = require("../../scripts/manager-preview.cjs");
const { correct } = require("../local/source/src/lib/ax-manager/upstream/server/core/correction.cjs");

const fixture = () => structuredClone(require("../../scripts/fixtures/manager-plan-check-sample.json"));

test("대기 프로젝트는 진행 목록과 집계에서 빠지고 관리자 정정으로 다시 진행된다", () => {
  const data = fixture();
  const view = sampleView(data, true);
  assert.equal(view.projects.find(p => p.id === "P-survey").state, "waiting");
  const project = data.projects.find(p => p.project_id === "P-survey");
  const back = correct(data, { entity: "project", op: "update", id: "P-survey", version: project.version, fields: { state: "active" } },
    "p-kim", "synthetic-change", "2026-12-14T03:00:00Z", false, "admin").dataset;
  assert.equal(sampleView(back, true).projects.find(p => p.id === "P-survey").state, "active");
  // A decided plan check stays out of the preview review box.
  const ids = sampleView(data, true).classificationReviews.map(r => r.id);
  assert.deepEqual(ids, ["RV-plan-hq", "RV-plan-ad"]);
  const waited = correct(data, { entity: "project", op: "update", id: "P-ad-report", version: 1, fields: { state: "waiting" } },
    "p-kim", "synthetic-change-2", "2026-12-14T03:00:00Z", false, "admin").dataset;
  assert.equal(waited.reviews.find(r => r.review_id === "RV-plan-ad").status, "decided");
  assert.deepEqual(sampleView(waited, true).classificationReviews.map(r => r.id), ["RV-plan-hq"]);
});

for (const role of ["admin", "member"]) {
  test(`대기 묶음은 목록 맨 아래에 있고 계획 확인 카드가 보인다 (${role})`, async () => {
    const server = createPreview("local", { editable: true, fixture: "plan-check", role });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    let browser;
    try {
      browser = await chromium.launch({ channel: "msedge", headless: true });
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await page.goto("http://127.0.0.1:" + server.address().port);
      const chip = page.locator('[data-action="project-status"][data-value="waiting"]');
      await chip.waitFor();
      assert.equal((await chip.innerText()).replace(/\s+/g, " ").trim(), "대기 1");
      const all = page.locator('[data-action="project-status"][data-value="all"]');
      assert.equal((await all.innerText()).replace(/\s+/g, " ").trim(), "전체 6");
      // Not in the open list or its counts.
      const openGroups = ".project-kind:not(.waiting-projects)";
      assert.equal(await page.locator(openGroups + ' .unified-toggle[data-id="P-survey"]').count(), 0);
      assert.equal(await page.locator(openGroups + ' .unified-toggle[data-id="P-ad-report"]').count(), 1);
      const order = await page.evaluate(() => {
        const waiting = document.querySelector(".waiting-projects");
        const lists = [...document.querySelectorAll(".project-kind:not(.waiting-projects), .closed-projects")];
        return {
          last: lists.every(el => el.compareDocumentPosition(waiting) & Node.DOCUMENT_POSITION_FOLLOWING),
          next: waiting.nextElementSibling?.matches(".project-kind, .closed-projects") ?? false,
        };
      });
      assert.deepEqual(order, { last: true, next: false });
      // The waiting group is the same project table: a row with the reason, expandable like any project.
      const row = page.locator('#waiting-projects .unified-toggle[data-id="P-survey"]');
      await row.waitFor();
      assert.match(await row.innerText(), /고객 설문 대시보드[\s\S]*진행 안 함\(12\/10 답변\)/);
      assert.equal(await page.locator("#waiting-projects .wbs-column-head").count(), 1);
      await row.locator(".wbs-title-toggle").click();
      const expanded = page.locator("#waiting-projects #project-P-survey");
      await expanded.waitFor();
      assert.match(await expanded.innerText(), /대기로 둔 날 이후 작업 내역이 생기면 다시 진행됩니다/);
      assert.equal(await expanded.locator('[data-action="project-lifecycle"][data-value="active"]').count(), Number(role === "admin"));
      // The open waiting row survives a reload (#project/<id>).
      await page.reload();
      await expanded.waitFor();
      // A waiting project has nothing to check: no '확인 필요' on its row or tasks.
      assert.doesNotMatch(await page.locator("#waiting-projects").innerText(), /확인 필요/);
      // Each group's fold button acts on its own rows only.
      await page.locator('#waiting-projects').locator("xpath=..").locator('[data-action="projects-all"]').click();
      assert.equal(await page.locator("#waiting-projects .wbs-expanded").count(), 0);
      assert.equal(await page.locator(openGroups + " .wbs-expanded").count(), 0);
      // The chip shows the waiting group alone.
      await chip.click();
      assert.equal(await page.locator(openGroups).count(), 0);
      assert.equal(await page.locator("#waiting-projects .unified-toggle").count(), 1);

      await page.locator(".review-trigger").first().click();
      const ad = page.locator('form[data-review="RV-plan-ad"]');
      await ad.waitFor();
      const card = ad.locator("xpath=ancestor::article");
      assert.equal(await card.locator(".review-scope").innerText(), "계획 확인");
      assert.match(await card.innerText(), /광고 리포트 자동화/);
      const labels = await ad.locator('button[name="choice"]').allInnerTexts();
      assert.deepEqual(labels, ["계속 예정", "진행 중", "진행 안 함"]);
      assert.equal(await ad.locator('button[name="choice"]:disabled').count(), 0);
      const hq = page.locator('form[data-review="RV-plan-hq"]');
      const stop = hq.locator('button[name="choice"][value="진행 안 함"]');
      assert.equal(await stop.isDisabled(), role !== "admin");
      assert.equal(await hq.locator('button[name="choice"][value="계속 예정"]').isDisabled(), false);
      assert.equal(await hq.getByText("관리자만 할 수 있습니다").count(), Number(role !== "admin"));
    } finally {
      if (browser) await browser.close();
      await new Promise(resolve => server.close(resolve));
    }
  });
}
