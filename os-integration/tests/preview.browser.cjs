"use strict";
const { chromium } = require("../../app/node_modules/@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const { createPreview, sampleView } = require("../../scripts/manager-preview.cjs");

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const output = path.resolve(__dirname, "../../.cache/manager-preview");
  fs.mkdirSync(output, { recursive: true });
  try {
    for (const variant of ["local", "production"]) {
      const server = createPreview(variant);
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        if (variant === "local") {
          const sample = sampleView();
          const [task] = sample.projects[0].tasks;
          Object.assign(task, {status: "completed", startDate: "2026-12-01", dueDate: "2026-12-18", completedAt: "2026-12-16"});
          task.subtasks.push({...task.subtasks[0], id: "preview-work-2", performedAt: "2026-12-15T01:00:00Z"});
          await page.route("**/api/ax-manager/work?*", route => route.fulfill({json:sample}));
        }
        await page.goto("http://127.0.0.1:" + server.address().port);
        await page.locator("#main").waitFor({ state: "visible" });
        await page
          .getByText("예시 프로젝트", { exact: true })
          .first()
          .waitFor();
        if (variant === "local") {
          const weekly = page.locator(".weekly-section");
          await weekly.locator("#weekSelect").selectOption("0");
          await weekly.locator(".summary-unit").getByText("개의 태스크").waitFor();
          const report = weekly.getByRole("region", { name: "기간 태스크 목록" });
          if (await report.getByRole("button", { name: /화면 구성 검증/ }).count() !== 1) {
            throw new Error("기간에 작업 기록이 있는 태스크가 한 번 표시되어야 합니다");
          }
          await weekly.locator(".weekly-participants summary").click();
          await weekly.locator(".weekly-participants li").getByText(/예시 팀원|preview-member/).waitFor();
          await weekly.getByRole("button", { name: "태스크 상세", exact: true }).first().click();
          const table = weekly.locator(".summary-tasks table");
          await table.getByRole("columnheader", { name: "업무 유형" }).waitFor();
          await table.getByRole("columnheader", { name: "시작일" }).waitFor();
          if (await table.getByRole("columnheader", { name: "기한 준수" }).count()) {
            throw new Error("기한 준수 컬럼이 표시되었습니다");
          }
          const row = table.locator(".summary-task-row");
          if ((await row.locator("td").nth(4).innerText()) !== "12/14 ~ 12/15") {
            throw new Error("완료 태스크의 계획 기간에 실제 작업 기간이 표시되지 않았습니다");
          }
        }
        await page.screenshot({
          path: path.join(output, variant + ".png"),
          fullPage: true,
        });
        const project = page
          .locator('[data-action="project"][data-id="preview-project"]')
          .first();
        await project.click();
        await page
          .locator('[data-action="task"][data-task="preview-task"]')
          .first()
          .click();
        await page.locator(".task-drawer").waitFor({ state: "visible" });
        await page.screenshot({
          path: path.join(output, variant + "-task.png"),
          fullPage: true,
        });
        if (errors.length) throw new Error(errors.join("\n"));
        console.log(variant, "프로젝트 화면·태스크 상세 브라우저 검증 통과");
      } finally {
        await page.close();
        await new Promise((resolve) => server.close(resolve));
      }
    }
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
