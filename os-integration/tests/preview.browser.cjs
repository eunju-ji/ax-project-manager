"use strict";
const { chromium } = require("../../app/node_modules/@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const { createPreview } = require("../../scripts/manager-preview.cjs");

// Expected groups for scripts/fixtures/manager-weekly-sample.json as of 2026-12-14 (ADR 2026-12-14 §4).
const expectedGroups = {
  "지난주 완료": ["T-drive-13", "T-search-index"],
  "지난주 진행": ["T-drive-2", "T-mgr-weekly", "T-search-eval"],
  "이번 주 계속": ["T-drive-2", "T-drive-guide", "T-mgr-weekly", "T-search-eval"],
  "이번 주 시작": ["T-mgr-sheet", "T-search-report"],
  멈춤: ["T-mgr-ai"],
};

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function reportGroups(section) {
  return section.evaluate((root) => {
    const groups = {};
    let current = "";
    for (const row of root.querySelectorAll("tbody tr")) {
      if (row.classList.contains("report-group")) current = row.dataset.group;
      else if (row.dataset.task) (groups[current] ||= []).push(row.dataset.task);
    }
    for (const list of Object.values(groups)) list.sort();
    return groups;
  });
}

async function drawerProperties(page) {
  return page.locator(".task-drawer .task-properties").evaluate((dl) =>
    Object.fromEntries(
      [...dl.querySelectorAll(":scope > div")].map((d) => [
        d.querySelector("dt").textContent,
        d.querySelector("dd").textContent,
      ]),
    ),
  );
}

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
        await page.goto("http://127.0.0.1:" + server.address().port);
        await page.locator("#main").waitFor({ state: "visible" });
        await page.getByText("프로젝트 관리장", { exact: true }).first().waitFor();
        if (variant === "local") {
          const report = page.locator(".weekly-report-section");
          await report.waitFor();
          check(
            (await page.locator("#main > section").first().getAttribute("class")).includes("weekly-report-section"),
            "주간 보고가 첫 구역이 아닙니다",
          );
          const groups = await reportGroups(report);
          check(
            JSON.stringify(groups) === JSON.stringify(expectedGroups),
            "주간 보고 묶음이 다릅니다: " + JSON.stringify(groups),
          );
          check(await report.locator("#report-stalled").isHidden(), "멈춤이 펼쳐져 있습니다");
          const text = await page.evaluate(() => weeklyReportPlainText());
          check(
            text.includes("- 2팀 이관 완료 (박도윤, 김하늘) · 12/9~12/14 · 종료 예정 12/22 · 투입 4일"),
            "텍스트 복사 내용이 다릅니다",
          );
          await report.getByRole("button", { name: /텍스트 복사/ }).click();
          await report.getByRole("button", { name: /복사됨/ }).waitFor();
          await report.locator("[data-action='report-week'][data-step='-1']").click();
          await report.locator("#reportWeekSelect").selectOption("0");
          const weekly = page.locator(".weekly-section");
          await weekly.locator("#weekSelect").selectOption("0");
          await weekly.locator(".summary-unit").getByText("개의 태스크").waitFor();
          const list = weekly.getByRole("region", { name: "기간 태스크 목록" });
          check(
            (await list.getByRole("button", { name: /주간 보고 화면/ }).count()) === 1,
            "기간에 작업 기록이 있는 태스크가 한 번 표시되어야 합니다",
          );
          await weekly.locator(".weekly-participants summary").click();
          await weekly.locator(".weekly-participants li").getByText("이서준").waitFor();
          await weekly.getByRole("button", { name: "태스크 상세", exact: true }).first().click();
          const table = weekly.locator(".summary-tasks table");
          await table.getByRole("columnheader", { name: "계획 기간" }).waitFor();
          await table.getByRole("columnheader", { name: "실제 기간" }).waitFor();
          check(
            !(await table.getByRole("columnheader", { name: "기한 준수" }).count()),
            "기한 준수 컬럼이 표시되었습니다",
          );
          const row = table.locator('.summary-task-row[data-task="T-mgr-weekly"]');
          check((await row.locator("td").nth(4).innerText()) === "12/7 ~ 12/16", "계획 기간이 계획 날짜가 아닙니다");
          check((await row.locator("td").nth(5).innerText()) === "12/8~12/14", "실제 기간이 작업 기간이 아닙니다");
        }
        await page.screenshot({
          path: path.join(output, variant + ".png"),
          fullPage: true,
        });
        await page.locator('[data-action="project"][data-id="P-manager"]').first().click();
        if (variant === "local")
          await page.locator(".gantt-resources").getByText(/AI 대화/).first().waitFor();
        await page.locator('[data-action="task"][data-task="T-mgr-weekly"]').first().click();
        await page.locator(".task-drawer").waitFor({ state: "visible" });
        if (variant === "local") {
          const props = await drawerProperties(page);
          const want = {
            "계획 기간": "12/7 ~ 12/16",
            "실제 기간": "12/8~12/14",
            "종료 예정": "12/16",
            "투입 일수": "5일",
            "계획 투입": "6일",
          };
          for (const [k, v] of Object.entries(want))
            check(props[k] === v, `태스크 상세 ${k}: ${props[k]}`);
        }
        await page.screenshot({
          path: path.join(output, variant + "-task.png"),
          fullPage: true,
        });
        if (errors.length) throw new Error(errors.join("\n"));
        console.log(variant, "주간 보고·프로젝트 화면·태스크 상세 브라우저 검증 통과");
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
