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
          const scheduleTags = await page.locator(".check-tag").evaluateAll((tags) =>
            tags.map((t) => t.textContent.trim()).filter((t) => /계획 기간|종료 예정|진행 확인/.test(t)),
          );
          check(!scheduleTags.length, "일정이 확인 항목으로 남아 있습니다: " + scheduleTags.join(", "));
          check(!(await page.getByText("일정 미정").count()), "일정 미정이 남아 있습니다");
          const kinds = await page.locator(".project-kind").evaluateAll((s) => s.map((x) => x.dataset.kind));
          check(JSON.stringify(kinds) === JSON.stringify(["core", "ops"]), "보기 전용 화면의 프로젝트 묶음이 다릅니다: " + kinds);
          check(!(await page.locator('[data-action="admin"]').count()), "보기 전용 화면에 관리 버튼이 있습니다");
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
          check(!(await page.locator(".task-drawer .date-pick").count()), "보기 전용 상세에 날짜 입력이 있습니다");
          const legend = await page.locator(".gantt-legend").first().innerText();
          check(["실제 작업", "계획", "작업일"].every((w) => legend.includes(w)), "간트 범례가 없습니다: " + legend);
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

// --edit preview (admin): drawer dates are edited in place, schedule is never a review item,
// the admin page manages projects, and the gantt follows one person.
const evidence = path.resolve(__dirname, "../../.cache/evidence");
const scheduleTagCount = (page) =>
  page.locator(".check-tag").evaluateAll(
    (tags) => tags.filter((t) => /계획 기간|종료 예정|진행 확인/.test(t.textContent)).length,
  );
async function editInPlace(browser, output) {
  fs.mkdirSync(evidence, { recursive: true });
  const server = createPreview("local", { editable: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  const failures = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto("http://127.0.0.1:" + server.address().port);
    const report = page.locator(".weekly-report-section");
    await report.locator('[data-action="report-toggle"][data-value="this"]').click();
    const toggle = report.locator('[data-action="report-toggle"][data-value="this"]');
    const needBefore = await toggle.innerText();
    const row = () => report.locator('#report-this .summary-task-row[data-task="T-mgr-sheet"]');
    const eta = () => row().locator('[data-inline="eta"]');
    check(!(await eta().evaluate((e) => /needs-/.test(e.className))), "종료 예정에 확인 표시가 남아 있습니다");
    await eta().click();
    check(!(await page.locator(".task-drawer").count()), "입력칸을 누르면 상세가 열립니다");
    await eta().fill("2026-12-19");
    await eta().dispatchEvent("change");
    await page.waitForFunction(() =>
      document.querySelector('#report-this .summary-task-row[data-task="T-mgr-sheet"] [data-inline="eta"]')?.defaultValue === "2026-12-19",
    );
    check((await toggle.innerText()) === needBefore, "일정 입력이 확인 필요 건수를 바꿨습니다");
    check(!(await scheduleTagCount(page)), "일정이 확인 태그로 남아 있습니다");
    // Three sections; the empty 본부 group is shown to an admin.
    const kinds = await page.locator(".project-kind").evaluateAll((s) => s.map((x) => x.dataset.kind));
    check(JSON.stringify(kinds) === JSON.stringify(["hq", "core", "ops"]), "프로젝트 묶음 순서가 다릅니다: " + kinds);
    check(
      JSON.stringify(await page.locator(".project-kind > h2").evaluateAll((h) => h.map((x) => x.firstChild.textContent.trim()))) ===
        JSON.stringify(["본부 프로젝트", "프로젝트", "AX운영"]),
      "프로젝트 묶음 이름이 다릅니다",
    );
    await page.locator('[data-action="admin"].admin-trigger').waitFor();
    await page.screenshot({ path: path.join(evidence, "main.png"), fullPage: true });
    // Drawer: plan, actual and expected always shown; plan and expected edit in place.
    await report.locator('#report-this .summary-task-row[data-task="T-drive-guide"] .summary-task-name').click();
    const drawer = page.locator(".task-drawer");
    await drawer.waitFor({ state: "visible" });
    check(!(await drawer.locator('[data-action="drawer-step"]').count()), "상세 창에 위·아래 이동 화살표가 남아 있습니다");
    check(!(await page.evaluate(() => document.body.classList.contains("overlay-open"))), "상세 창이 본문 스크롤을 막습니다");
    const before = await page.evaluate(() => window.scrollY);
    await page.mouse.move(300, 500);
    await page.mouse.wheel(0, 600);
    await page.waitForFunction((y) => window.scrollY > y, before);
    const props = Object.keys(await drawerProperties(page));
    check(["계획 기간", "실제 기간", "종료 예정"].every((k) => props.includes(k)), "상세 일정 항목이 빠졌습니다: " + props);
    check(!(await drawer.getByText("일정 미정").count()), "상세에 일정 미정이 남아 있습니다");
    const picks = await drawer.locator(".task-properties .date-pick").evaluateAll((i) => i.map((x) => x.dataset.inline));
    check(JSON.stringify(picks) === JSON.stringify(["start_date", "due_date", "eta"]), "상세 날짜 입력이 다릅니다: " + picks);
    check(
      JSON.stringify(await drawer.locator(".drawer-checks li .check-tag").allInnerTexts()) ===
        JSON.stringify(["담당자", "작업 날짜 1", "작업자 1"]),
      "상세 창 확인 필요 항목이 다릅니다",
    );
    await drawer.locator('.task-properties .date-pick[data-inline="eta"]').fill("2026-12-24");
    await drawer.locator('.task-properties .date-pick[data-inline="eta"]').dispatchEvent("change");
    await page.waitForFunction(() =>
      document.querySelector('.task-drawer .date-pick[data-inline="eta"]')?.defaultValue === "2026-12-24",
    );
    check((await drawerProperties(page))["종료 예정"].startsWith("12/24"), "상세에서 고친 종료 예정이 보이지 않습니다");
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(evidence, "drawer.png") });
    await drawer.locator('.drawer-checks [data-inline-owner]').selectOption("p-kim");
    await drawer.locator('.drawer-checks li .check-tag', { hasText: "담당자" }).waitFor({ state: "detached" });
    await drawer.locator('.entry-checks [data-inline-worklog="performed_at"]').fill("2026-12-12");
    await drawer.locator('.entry-checks [data-inline-worklog="performed_at"]').dispatchEvent("change");
    await drawer.locator('.entry-checks [data-inline-worklog="performed_at"]').waitFor({ state: "detached" });
    await drawer.locator('.entry-checks [data-inline-worklog="owner"]').selectOption("p-kim");
    await drawer.locator(".drawer-checks").waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(output, "local-drawer-checks.png") });
    await drawer.locator('[data-action="drawer-close"]').first().click();
    await drawer.waitFor({ state: "detached" });
    await report.locator('#report-this .summary-task-row[data-task="T-drive-2"] .summary-task-name').click();
    await drawer.locator('.drawer-checks [data-action="review-answer"][data-value="진행 중"]').click();
    await drawer.locator(".drawer-checks").waitFor({ state: "detached" });
    await drawer.locator('[data-action="drawer-close"]').first().click();
    check(!(await toggle.innerText()).includes("확인 필요"), "모두 확인한 뒤에도 확인 필요 표시가 남아 있습니다");
    // A start after the due date is refused before anything is sent.
    const search = report.locator('#report-this .summary-task-row[data-task="T-search-eval"] [data-inline="start_date"]');
    await search.fill("2026-12-30");
    await search.dispatchEvent("change");
    await page.locator(".demo-mark", { hasText: "계획 시작일이 마감일보다 늦습니다." }).waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(output, "local-edit.png") });
    // Gantt by person: only that person's tasks, days and span.
    await page.locator("#ownerFilter").selectOption("p-park");
    await page.locator('[data-action="project"][data-id="P-manager"]').first().click();
    const gantt = await page.evaluate(() => {
      const owner = "p-park",
        month = M.monthRange(AX_DATA.demoAsOf, 0),
        p = projects.find((x) => x.id === "P-manager");
      return [...document.querySelectorAll("#project-P-manager [data-gantt-task]")].map((r) => {
        const t = p.tasks.find((x) => x.id === r.dataset.ganttTask),
          days = [...new Set(t.subtasks.filter((s) => s.owner === owner && s.performedAtPrecision !== "unknown" && s.performedAt).map((s) => M.day(s.performedAt)))],
          inMonth = days.filter((d) => d >= month.start && d <= month.end);
        return {
          id: t.id,
          involved: [t.owner, ...(t.assignedPersonIds || [])].includes(owner) || days.length > 0,
          dots: r.querySelectorAll(".gantt-day").length,
          want: inMonth.length,
          today: !!r.querySelector(".today-line"),
        };
      });
    });
    check(gantt.length > 0, "담당자 필터 뒤 간트 줄이 없습니다");
    for (const g of gantt) {
      check(g.involved, "다른 사람 태스크가 간트에 있습니다: " + g.id);
      check(g.dots === g.want, `간트 작업일 점이 그 사람 기록과 다릅니다: ${g.id} ${g.dots}/${g.want}`);
      check(g.today, "간트에 오늘 선이 없습니다: " + g.id);
    }
    await page.locator("#project-P-manager").scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(evidence, "gantt-person.png") });
    await page.locator("#ownerFilter").selectOption("전체");
    console.log("local 주간 보고·상세 날짜·간트 검증 통과");
    // Admin page (depends on the server's project corrections).
    try {
      await adminPage(page);
    } catch (error) {
      failures.push("관리 화면: " + error.message);
    }
    if (errors.length) throw new Error(errors.join("\n"));
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
  }
  await memberHasNoAdmin(browser).catch((error) => failures.push("member: " + error.message));
  if (failures.length) throw new Error(failures.join("\n"));
}
async function adminPage(page) {
  await page.locator('[data-action="admin"].admin-trigger').click();
  const admin = page.locator(".admin-view");
  await admin.waitFor();
  const groups = () => admin.locator(".admin-group").evaluateAll((s) => s.map((x) => x.dataset.kind));
  check(JSON.stringify(await groups()) === JSON.stringify(["hq", "core", "ops"]), "관리 화면 묶음이 다릅니다");
  const form = admin.locator("#admin-add");
  await form.locator('[name="name"]').fill("합성 본부 과제");
  await form.locator('[name="goal"]').fill("합성 목표");
  await form.getByRole("button", { name: "추가" }).click();
  const hq = admin.locator('.admin-group[data-kind="hq"] .admin-project');
  await hq.first().waitFor({ timeout: 5000 });
  const added = hq.filter({ has: page.locator('input[value="합성 본부 과제"]') });
  check((await added.count()) === 1, "추가한 본부 프로젝트가 없습니다");
  check((await added.locator('[data-admin-field="goal"]').inputValue()) === "합성 목표", "목표가 저장되지 않았습니다");
  const id = await added.getAttribute("data-project");
  await page.screenshot({ path: path.join(evidence, "admin.png"), fullPage: true });
  const name = admin.locator(`[data-admin-field="name"][data-id="${id}"]`);
  await name.fill("합성 본부 과제 2");
  await name.dispatchEvent("change");
  await page.waitForFunction((pid) => projects.find((p) => p.id === pid)?.name === "합성 본부 과제 2", id);
  await admin.locator(`[data-admin-field="kind"][data-id="${id}"]`).selectOption("core");
  await page.waitForFunction((pid) => projects.find((p) => p.id === pid)?.kind === "core", id);
  check(
    (await admin.locator(`.admin-group[data-kind="core"] [data-project="${id}"]`).count()) === 1,
    "구분을 바꾼 프로젝트가 프로젝트 묶음으로 옮겨지지 않았습니다",
  );
  page.once("dialog", (d) => d.accept());
  await admin.locator(`[data-admin-merge="${id}"]`).selectOption("P-manager");
  await page.waitForFunction((pid) => !projects.some((p) => p.id === pid), id);
  await admin.locator('[data-action="admin-close"]').click();
  await page.locator(".weekly-report-section").waitFor();
  console.log("local 관리 화면 검증 통과");
}
async function memberHasNoAdmin(browser) {
  const server = createPreview("local", { editable: true, role: "member" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  try {
    await page.goto("http://127.0.0.1:" + server.address().port);
    await page.locator(".weekly-report-section").waitFor();
    check(!(await page.locator('[data-action="admin"]').count()), "멤버 화면에 관리 버튼이 있습니다");
    const kinds = await page.locator(".project-kind").evaluateAll((s) => s.map((x) => x.dataset.kind));
    check(JSON.stringify(kinds) === JSON.stringify(["core", "ops"]), "멤버 화면에 빈 본부 묶음이 보입니다: " + kinds);
    console.log("local 멤버 화면 관리 버튼 없음 확인");
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
