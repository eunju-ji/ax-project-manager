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
          const order = await page.evaluate(() =>
            [...document.querySelectorAll("#main > section")].map((s) => s.className),
          );
          check(
            order.findIndex((c) => c.includes("weekly-section")) <
              order.findIndex((c) => c.includes("weekly-report-section")),
            "주간 보고가 한 주의 업무 아래에 있지 않습니다: " + order.join(" | "),
          );
          check(
            (await report.locator("#report-last").isHidden()) &&
              (await report.locator("#report-this").isHidden()),
            "지난주·이번 주가 처음부터 펼쳐져 있습니다",
          );
          await report.locator('[data-action="report-toggle"][data-value="last"]').click();
          await report.locator("#report-last").waitFor({ state: "visible" });
          await report.locator('[data-action="report-toggle"][data-value="this"]').click();
          await report.locator("#report-this").waitFor({ state: "visible" });
          check(
            !(await report.getByRole("columnheader", { name: "투입" }).count()),
            "투입 칸이 남아 있습니다",
          );
          check(
            (await report.locator('#report-last .summary-task-row[data-task="T-search-eval"] td').nth(4).innerText()) ===
              "12/10~12/11",
            "지난주 줄의 실제 기간이 지난주 마지막 날에서 끝나지 않습니다",
          );
          check(
            (await report.locator('[data-action="report-toggle"][data-value="this"]').innerText()).includes("확인 필요 3"),
            "이번 주 확인 필요 건수가 다릅니다",
          );
          const tags = async (id) =>
            report
              .locator(`#report-this .summary-task-row[data-task="${id}"] .check-tag`)
              .allInnerTexts();
          check(
            JSON.stringify(await tags("T-drive-guide")) === JSON.stringify(["담당자", "작업 날짜 1", "작업자 1"]),
            "담당·작업 내역 확인 태그가 다릅니다: " + (await tags("T-drive-guide")),
          );
          check(
            (await tags("T-drive-2")).includes("완료 확인"),
            "완료 확인 태그가 없습니다",
          );
          const groups = await reportGroups(report);
          check(
            JSON.stringify(groups) === JSON.stringify(expectedGroups),
            "주간 보고 묶음이 다릅니다: " + JSON.stringify(groups),
          );
          check(await report.locator("#report-stalled").isHidden(), "멈춤이 펼쳐져 있습니다");
          const text = await page.evaluate(() => weeklyReportPlainText());
          check(
            text.includes("- 2팀 이관 완료 (박도윤, 김하늘) · 12/9~12/11 · 종료 예정 12/22") &&
              !text.includes("투입"),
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
          };
          for (const [k, v] of Object.entries(want))
            check(props[k] === v, `태스크 상세 ${k}: ${props[k]}`);
          check(!("투입 일수" in props) && !("계획 투입" in props), "태스크 상세에 투입이 남아 있습니다");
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
    await editInPlace(browser, output);
  } finally {
    await browser.close();
  }
}

// --edit preview: plan dates and the expected end are written in the weekly report row.
async function editInPlace(browser, output) {
  const server = createPreview("local", { editable: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto("http://127.0.0.1:" + server.address().port);
    const report = page.locator(".weekly-report-section");
    await report.locator('[data-action="report-toggle"][data-value="this"]').click();
    const row = () => report.locator('#report-this .summary-task-row[data-task="T-mgr-sheet"]');
    const eta = () => row().locator('[data-inline="eta"]');
    check(await eta().evaluate((e) => e.classList.contains("needs-none")), "종료 예정 미정 표시가 없습니다");
    await eta().click();
    check(!(await page.locator(".task-drawer").count()), "입력칸을 누르면 상세가 열립니다");
    await eta().fill("2026-12-19");
    await eta().dispatchEvent("change");
    await page.waitForFunction(() =>
      document.querySelector('#report-this .summary-task-row[data-task="T-mgr-sheet"] [data-inline="eta"]')?.defaultValue === "2026-12-19",
    );
    await row().locator('[data-inline="start_date"]').fill("2026-12-15");
    await row().locator('[data-inline="start_date"]').dispatchEvent("change");
    await page.waitForFunction(() =>
      document.querySelector('#report-this .summary-task-row[data-task="T-mgr-sheet"] [data-inline="start_date"]')?.defaultValue === "2026-12-15",
    );
    check(
      (await report.locator('[data-action="report-toggle"][data-value="this"]').innerText()).includes("확인 필요 2"),
      "입력 후 확인 필요 건수가 줄지 않았습니다",
    );
    // The drawer lists what to confirm and resolves it in place; the page keeps scrolling.
    await report.locator('#report-this .summary-task-row[data-task="T-drive-guide"] .summary-task-name').click();
    const drawer = page.locator(".task-drawer");
    await drawer.waitFor({ state: "visible" });
    check(!(await drawer.locator('[data-action="drawer-step"]').count()), "상세 창에 위·아래 이동 화살표가 남아 있습니다");
    check(!(await page.evaluate(() => document.body.classList.contains("overlay-open"))), "상세 창이 본문 스크롤을 막습니다");
    const before = await page.evaluate(() => window.scrollY);
    await page.mouse.move(300, 500);
    await page.mouse.wheel(0, 600);
    await page.waitForFunction((y) => window.scrollY > y, before);
    check(
      JSON.stringify(await drawer.locator(".drawer-checks li .check-tag").allInnerTexts()) ===
        JSON.stringify(["담당자", "작업 날짜 1", "작업자 1"]),
      "상세 창 확인 필요 항목이 다릅니다",
    );
    await drawer.locator('.drawer-checks [data-inline-owner]').selectOption("p-kim");
    await drawer.locator('.drawer-checks li .check-tag', { hasText: "담당자" }).waitFor({ state: "detached" });
    await drawer.locator('.entry-checks [data-inline-worklog="performed_at"]').fill("2026-12-12");
    await drawer.locator('.entry-checks [data-inline-worklog="performed_at"]').dispatchEvent("change");
    await drawer.locator('.entry-checks [data-inline-worklog="performed_at"]').waitFor({ state: "detached" });
    await drawer.locator('.entry-checks [data-inline-worklog="owner"]').selectOption("p-kim");
    await drawer.locator(".drawer-checks").waitFor({ state: "detached" });
    await drawer.screenshot({ path: path.join(output, "local-drawer-checks.png") });
    await drawer.locator('[data-action="drawer-close"]').first().click();
    await drawer.waitFor({ state: "detached" });
    await report.locator('#report-this .summary-task-row[data-task="T-drive-2"] .summary-task-name').click();
    await drawer.locator('.drawer-checks [data-action="review-answer"][data-value="진행 중"]').click();
    await drawer.locator(".drawer-checks").waitFor({ state: "detached" });
    await drawer.locator('[data-action="drawer-close"]').first().click();
    check(
      !(await report.locator('[data-action="report-toggle"][data-value="this"]').innerText()).includes("확인 필요"),
      "모두 확인한 뒤에도 확인 필요 표시가 남아 있습니다",
    );
    // A start after the due date is refused before anything is sent.
    const search = report.locator('#report-this .summary-task-row[data-task="T-search-eval"] [data-inline="start_date"]');
    await search.fill("2026-12-30");
    await search.dispatchEvent("change");
    await page.locator(".demo-mark", { hasText: "계획 시작일이 마감일보다 늦습니다." }).waitFor();
    await report.screenshot({ path: path.join(output, "local-edit.png") });
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("local 주간 보고 바로 입력 검증 통과");
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
