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
          check(!(await report.locator("#report-last tbody tr, #report-this tbody tr").count()),
            "Collapsed report tables must render their rows on demand");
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
          const stalled = report.locator('[data-action="layout-stalled"][data-value="report"]');
          check(await report.locator("#report-stalled").isHidden(), "Collapsed stalled report must be hidden");
          check(!(await report.locator("#report-stalled tbody tr").count()), "Collapsed rows were rendered");
          await stalled.click();
          const groups = await reportGroups(report);
          await stalled.click();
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
    await connectedBoard(browser);
  } finally {
    await browser.close();
  }
}

async function connectedBoard(browser) {
  const server = createPreview("local", { editable: true, connected: true });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage();
  const origin = "http://127.0.0.1:" + server.address().port;
  try {
    await page.route("**/api/ax-manager/work?workspaceId=preview", async route => {
      const response = await route.fetch();
      if (response.status() !== 200) return route.fulfill({ response });
      const view = await response.json();
      const project = view.projects.find(p => p.id === "P-manager");
      project.tasks.forEach(task => { task.topic = project.name; });
      return route.fulfill({ response, json: view });
    });
    await page.goto(origin + "/ax-manager/index.html?workspaceId=preview&view=admin");
    check(page.url() === origin + "/ax-manager?view=admin", "기존 링크가 관리자 메뉴로 연결되지 않았습니다");
    const frame = page.frameLocator('iframe[title*="관리자"]');
    const card = frame.locator('.admin-project-title[data-id="P-manager"]');
    await card.click();
    await page.waitForURL("**/ax-manager?view=admin&project=P-manager");
    const back = frame.locator('[data-action="admin-board"]');
    await back.waitFor();
    await frame.getByText("주간 보고 자료를 원장에서 만든다", { exact: true }).first().waitFor();
    const scope = frame.getByRole("heading", { name: "태스크 3개", exact: true }).locator("..");
    check(await scope.getByRole("button").count() === 3, "표시된 행 수와 원장의 태스크 수가 다릅니다");
    for (const name of ["시트 주간 탭 정리", "주간 보고 화면", "AI 대화 연결 검토"])
      await scope.getByRole("button", { name: new RegExp(name) }).waitFor();
    const latest = frame.locator(".admin-log-row").first();
    check(await latest.locator("strong").innerText() === "텍스트 복사 구현", "최근 작업의 시간 순서가 다릅니다");
    check(!await latest.locator("span").count(), "작업 제목과 같은 요약이 중복 표시됐습니다");
    await page.reload();
    await back.waitFor();
    await page.goBack();
    await card.waitFor();
    await page.goForward();
    await back.click();
    await card.waitFor();
    await page.getByRole("button", { name: "관리장 시트" }).click();
    await page.getByRole("navigation", { name: "시트 목록" }).getByRole("button", { name: "태스크", exact: true }).click();
    await page.getByRole("table").first().waitFor();
    await page.getByRole("button", { name: "업무 계정 연결" }).click();
    await page.getByRole("heading", { name: "내 업무 계정" }).waitFor();
    await page.getByRole("button", { name: "업무 현황", exact: true }).click();
    await page.frameLocator('iframe[title*="업무 화면"]').locator(".weekly-report-section").waitFor();
    console.log("local 관리자 상세 주소·새로고침·뒤로가기·OS 메뉴 연결 검증 통과");
  } finally {
    await page.close();
    await new Promise(resolve => server.close(resolve));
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
  await inlineEditing(browser).catch((error) => failures.push("제자리 수정: " + error.message));
  await syncEverywhere(browser).catch((error) => failures.push("화면 연동: " + error.message));
  if (failures.length) throw new Error(failures.join("\n"));
}
async function adminPage(page) {
  await page.locator('[data-action="admin"].admin-trigger').click();
  const admin = page.locator(".admin-view");
  await admin.waitFor();
  const group = (kind) => admin.locator(`.admin-group[data-kind="${kind}"]`);
  const card = (kind) => group(kind).locator('[data-project="P-manager"]');
  const move = () => admin.locator('[data-admin-move="P-manager"]');
  check(JSON.stringify(await admin.locator('.admin-group').evaluateAll(nodes => nodes.map(n => n.dataset.kind))) ===
    JSON.stringify(['core', 'hq', 'ops']), '프로젝트 구분과 순서');
  check(await admin.locator('[data-admin-merge], [data-admin-person-merge], #admin-add').count() === 0,
    '이동 보드에 합치기 또는 생성 입력이 있습니다');
  const sourceUrl = new URL(page.url());
  const saved = async () => (await (await page.request.get(new URL('/api/ax-manager/work', sourceUrl).href)).json())
    .projects.find(p => p.id === 'P-manager');
  const before = await saved();
  await card('core').dragTo(group('hq'));
  await card('hq').waitFor();
  const after = await saved();
  check(after.kind === 'hq' && after.name === before.name && JSON.stringify(after.tasks) === JSON.stringify(before.tasks),
    '이동 시 프로젝트 이름이나 태스크가 달라졌습니다');
  await page.screenshot({path:path.join(evidence,'admin-project-board.png'),fullPage:true});
  await page.reload();
  await card('hq').waitFor();
  await page.setViewportSize({width:390,height:844});
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '좁은 화면에서 보드가 잘립니다');
  await page.screenshot({path:path.join(evidence,'admin-project-board-mobile.png'),fullPage:true});
  const workUrl = new URL('/api/ax-manager/work', sourceUrl).href;
  const concurrentMove = await page.request.post(workUrl, {data: {
    entity: 'project', op: 'update', id: 'P-manager', version: after.version, fields: {kind:'core'},
  }});
  check(concurrentMove.ok(), '다른 관리자 분류 변경 저장 실패');
  await move().selectOption('ops');
  await admin.locator('[data-action="admin-refresh"]').waitFor();
  check((await saved()).kind === 'core', '오래된 화면이 최근 변경을 덮어썼습니다');
  await admin.locator('[data-action="admin-refresh"]').click();
  await card('core').waitFor();
  await move().focus();
  await move().press('Home');
  await move().press('End');
  await move().press('Enter');
  await card('ops').waitFor();
  await move().selectOption('core');
  await card('core').waitFor();
  await page.setViewportSize({width:1440,height:960});
  await admin.locator('[data-action="admin-close"]').click();
  await page.locator(".weekly-report-section").waitFor();
  console.log("local 관리자 보드 드래그·이동·새로고침·모바일 검증 통과");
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
    const direct = new URL(page.url());
    direct.searchParams.set('view', 'admin');
    await page.goto(direct.href);
    await page.locator('.weekly-report-section').waitFor();
    check(await page.locator('.admin-view').count() === 0, '일반 팀원이 관리자 보드로 진입했습니다');
    const denied = await page.request.post(new URL('/api/ax-manager/work', direct).href,
      {data:{entity:'project',op:'update',id:'P-manager',version:1,fields:{kind:'hq'}}});
    check(denied.status() === 403, '일반 팀원의 분류 변경을 서버가 허용했습니다');
    console.log("local 멤버 접근 제한 및 서버 권한 검증 통과");
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
// One date control in the report and the drawer (text at rest), every task field edited in
// place (title, status, dates of a completed task), worklog icon actions, gantt continuation.
async function inlineEditing(browser) {
  const server = createPreview("local", { editable: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (d) => d.dismiss());
  const task = (id) => page.evaluate((id) => {
    const t = projects.flatMap((p) => p.tasks).find((x) => x.id === id);
    return t && { title: t.title, status: t.status, completedAt: M.day(t.completedAt || ""), logs: t.subtasks.map((s) => ({ id: s.id, title: s.title })) };
  }, id);
  try {
    await page.goto("http://127.0.0.1:" + server.address().port);
    const report = page.locator(".weekly-report-section");
    await report.locator('[data-action="report-toggle"][data-value="last"]').click();
    const done = report.locator('#report-last .summary-task-row[data-task="T-search-index"]');
    const cell = done.locator("td").last();
    check((await cell.innerText()).replace(/\s+/g, " ").trim() === "12/12 완료", "완료 줄 종료 칸: " + (await cell.innerText()));
    const rest = await cell.locator(".date-ctl").evaluate((e) => {
      const s = getComputedStyle(e), i = getComputedStyle(e.querySelector(".date-pick"));
      return { bg: s.backgroundColor, border: s.borderTopStyle, input: i.opacity };
    });
    check(rest.bg === "rgba(0, 0, 0, 0)" && rest.border === "none" && rest.input === "0", "날짜 칸이 평소에 입력칸처럼 보입니다: " + JSON.stringify(rest));
    const plan = await done.locator("td").nth(3).locator(".date-ctl .date-text").allInnerTexts();
    check(JSON.stringify(plan) === JSON.stringify(["12/1", "12/12"]), "계획 기간 날짜 칸: " + plan);
    // Drawer of a completed task: plan and completion day edit in place.
    await done.locator(".summary-task-name").click();
    const drawer = page.locator(".task-drawer");
    await drawer.waitFor({ state: "visible" });
    const picks = await drawer.locator(".task-properties .date-pick").evaluateAll((i) => i.map((x) => x.dataset.inline));
    check(JSON.stringify(picks) === JSON.stringify(["start_date", "due_date", "completed_at"]), "완료 태스크 상세 날짜 입력: " + picks);
    check(!(await drawer.locator(".task-drawer-body > .edit-action").count()), "상세에 수정·삭제 버튼 묶음이 남아 있습니다");
    check((await drawer.locator('.task-drawer-toolbar .quiet-icon[data-op="remove"][aria-label="태스크 삭제"]').count()) === 1, "머리글 삭제 아이콘이 없습니다");
    const completed = drawer.locator('.task-properties .date-pick[data-inline="completed_at"]');
    await completed.fill("2026-12-11");
    await completed.dispatchEvent("change");
    await page.waitForFunction(() => document.querySelector('.task-drawer .date-pick[data-inline="completed_at"]')?.defaultValue === "2026-12-11");
    check((await drawerProperties(page))["완료일"] === "12/11", "상세에서 고친 완료일이 보이지 않습니다");
    // Title: Enter saves, Escape restores.
    const title = drawer.locator(".title-input");
    await title.fill("검색 색인 구축 마감");
    await title.press("Enter");
    await page.waitForFunction(() => projects.flatMap((p) => p.tasks).find((t) => t.id === "T-search-index")?.title === "검색 색인 구축 마감");
    await drawer.locator(".title-input").fill("취소할 제목");
    await drawer.locator(".title-input").press("Escape");
    check((await drawer.locator(".title-input").inputValue()) === "검색 색인 구축 마감", "Esc가 제목을 되돌리지 않습니다");
    check((await task("T-search-index")).title === "검색 색인 구축 마감", "Esc 뒤에 제목이 저장되었습니다");
    // Status: back to 진행 중, then 완료 again (completion day = 기준일).
    await drawer.locator("[data-inline-status]").selectOption("진행 중");
    await page.waitForFunction(() => projects.flatMap((p) => p.tasks).find((t) => t.id === "T-search-index")?.status !== "completed");
    check(JSON.stringify(await drawer.locator(".task-properties .date-pick").evaluateAll((i) => i.map((x) => x.dataset.inline))) === JSON.stringify(["start_date", "due_date", "eta"]), "진행 중으로 바꾼 뒤 종료 예정 칸이 없습니다");
    await drawer.locator("[data-inline-status]").selectOption("완료");
    await page.waitForFunction(() => projects.flatMap((p) => p.tasks).find((t) => t.id === "T-search-index")?.status === "completed");
    const asOf = await page.evaluate(() => M.day(AX_DATA.demoAsOf));
    check((await task("T-search-index")).completedAt === asOf, "완료로 바꾼 날이 기준일이 아닙니다");
    // Worklog actions: three quiet icon buttons per entry; edit in place.
    const entries = drawer.locator(".drawer-entry");
    const n = await entries.count();
    check(n > 0, "작업 내역이 없습니다");
    for (let i = 0; i < n; i++) {
      const labels = await entries.nth(i).locator(".entry-tools .quiet-icon").evaluateAll((b) => b.map((x) => x.getAttribute("aria-label")));
      check(JSON.stringify(labels) === JSON.stringify(["작업 수정", "다른 태스크로 옮기기", "작업 삭제"]), "작업 내역 아이콘 버튼: " + labels);
    }
    check(!(await drawer.locator(".drawer-entry .edit-action").count()), "작업 내역에 글자 버튼이 남아 있습니다");
    const first = (await task("T-search-index")).logs.find(Boolean);
    await entries.first().locator('.quiet-icon[aria-label="작업 수정"]').click();
    const form = drawer.locator("#correction-form.inline-form");
    await form.waitFor();
    check(await form.locator('[name="title"]').evaluate((e) => e === document.activeElement), "수정 칸에 포커스가 없습니다");
    const logId = await page.evaluate(() => correctionEditor.id);
    await form.locator('[name="title"]').fill("색인 수정 확인");
    await form.getByRole("button", { name: "저장" }).click();
    await page.waitForFunction((id) => projects.flatMap((p) => p.tasks).flatMap((t) => t.subtasks).find((s) => s.id === id)?.title === "색인 수정 확인", logId);
    check(!(await drawer.locator("#correction-form").count()), "저장 뒤 수정 칸이 남아 있습니다");
    check(first, "작업 내역 데이터가 없습니다");
    check((await drawer.locator(".drawer-history > .ghost-add").innerText()).includes("작업 추가"), "작업 추가 버튼이 없습니다");
    await drawer.locator('[data-action="drawer-close"]').first().click();
    await drawer.waitFor({ state: "detached" });
    // Gantt: open task keeps running to today, completed ends with a check.
    const openProject = async (id) => {
      const toggle = page.locator(`.unified-toggle[data-id="${id}"]`);
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      await page.locator(`#project-${id}`).waitFor();
    };
    const row = (id) => page.locator(`[data-gantt-task="${id}"]`);
    await openProject("P-manager");
    check((await row("T-mgr-ai").locator(".gantt-continue").count()) === 1, "진행 중 태스크가 오늘까지 이어지지 않습니다");
    check((await row("T-mgr-ai").locator(".gantt-done").count()) === 0, "진행 중 태스크에 완료 표시가 있습니다");
    await openProject("P-search");
    check((await row("T-search-index").locator(".gantt-continue").count()) === 0, "완료 태스크가 오늘까지 이어집니다");
    check((await row("T-search-index").locator(".gantt-done").count()) === 1, "완료 태스크에 완료 표시가 없습니다");
    const legend = await page.locator(".gantt-legend").first().innerText();
    check(["실제 작업", "진행 중", "계획", "작업일"].every((w) => legend.includes(w)), "간트 범례: " + legend);
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("local 제자리 수정·작업 내역 아이콘·간트 진행 표시 검증 통과");
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
// One edit in the drawer updates every view of the task without a reload: weekly report group
// and 종료 column, project row counts, status chips, gantt end, drawer; and back again.
async function syncEverywhere(browser) {
  const server = createPreview("local", { editable: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto("http://127.0.0.1:" + server.address().port);
    const report = page.locator(".weekly-report-section");
    await report.locator('[data-action="report-toggle"][data-value="this"]').click();
    await report.locator('[data-action="layout-stalled"][data-value="report"]').click();
    const toggle = page.locator('.unified-toggle[data-id="P-manager"]');
    await toggle.click();
    await page.locator("#project-P-manager").waitFor();
    const id = "T-mgr-ai";
    const snapshot = () =>
      page.evaluate((id) => {
        const groupOf = () => {
          let current = "";
          for (const row of document.querySelectorAll(".weekly-report-section tbody tr")) {
            if (row.classList.contains("report-group")) current = row.dataset.group;
            else if (row.dataset.task === id) return current;
          }
          return "";
        };
        const reportRow = document.querySelector(`.weekly-report-section .summary-task-row[data-task="${id}"]`);
        const gantt = document.querySelector(`[data-gantt-task="${id}"]`);
        const chip = (k) => Number(document.querySelector(`[data-action="project-status"][data-value="${k}"] span`)?.textContent);
        return {
          group: groupOf(),
          end: reportRow?.querySelector("td:last-child")?.textContent.replace(/\s+/g, " ").trim(),
          progress: document.querySelector('.unified-toggle[data-id="P-manager"] .wbs-progress')?.textContent || "",
          done: chip("completed"),
          late: chip("late") + chip("active") + chip("needs_check"),
          cap: gantt?.querySelectorAll(".gantt-done").length,
          cont: gantt?.querySelectorAll(".gantt-continue").length,
          status: gantt?.querySelector(".plan-status")?.textContent.trim(),
          drawer: document.querySelector(".task-drawer .task-properties")?.textContent || "",
        };
      }, id);
    const before = await snapshot();
    check(before.group === "멈춤" && before.cont === 1 && before.cap === 0, "시작 상태가 다릅니다: " + JSON.stringify(before));
    await page.locator(`.gantt-task-toggle[data-task="${id}"]`).click();
    const drawer = page.locator(".task-drawer");
    await drawer.waitFor({ state: "visible" });
    await drawer.locator("[data-inline-status]").selectOption("완료");
    await page.waitForFunction((id) => projects.flatMap((p) => p.tasks).find((t) => t.id === id)?.status === "completed", id);
    const asOf = await page.evaluate(() => M.day(AX_DATA.demoAsOf));
    const md = Number(asOf.slice(5, 7)) + "/" + Number(asOf.slice(8, 10));
    const after = await snapshot();
    const n = (s, k) => Number(new RegExp(k + " (\\d+)").exec(s)?.[1]);
    check(after.group === "이번 주 완료", "보고 묶음이 완료로 옮겨지지 않았습니다: " + after.group);
    check(after.end === md + " 완료", "보고 종료 칸: " + after.end);
    check(n(after.progress, "완료") === n(before.progress, "완료") + 1, "프로젝트 줄 완료 수: " + before.progress + " → " + after.progress);
    check(after.done === before.done + 1 && after.late === before.late - 1, "상태 필터 수: " + JSON.stringify([before, after].map((x) => [x.done, x.late])));
    check(after.cap === 1 && after.cont === 0, "간트 끝 표시: " + JSON.stringify(after));
    check(after.status === "완료", "간트 상태: " + after.status);
    check(after.drawer.includes("완료일" + md), "상세 완료일: " + after.drawer);
    await drawer.locator("[data-inline-status]").selectOption("진행 중");
    await page.waitForFunction((id) => projects.flatMap((p) => p.tasks).find((t) => t.id === id)?.status !== "completed", id);
    const back = await snapshot();
    for (const k of ["group", "progress", "done", "late", "cap", "cont", "status"])
      check(back[k] === before[k], `되돌린 뒤 ${k}: ${before[k]} → ${back[k]}`);
    // Date edit: plan due moves the report plan cell and the gantt plan outline.
    const planStyle = () => page.evaluate((id) => document.querySelector(`[data-gantt-task="${id}"] .gantt-plan`)?.getAttribute("style") || "", id);
    const styleBefore = await planStyle();
    const due = drawer.locator('.task-properties .date-pick[data-inline="due_date"]');
    await due.fill("2026-12-04");
    await due.dispatchEvent("change");
    await page.waitForFunction((id) => projects.flatMap((p) => p.tasks).find((t) => t.id === id)?.dueDate === "2026-12-04", id);
    check((await planStyle()) !== styleBefore, "간트 계획 표시가 바뀌지 않았습니다");
    const plan = await report.locator(`.summary-task-row[data-task="${id}"] td`).nth(3).locator(".date-text").allInnerTexts();
    check(plan[1] === "12/4", "보고 계획 마감이 바뀌지 않았습니다: " + plan);
    // Title edit: report, gantt and drawer show the new title.
    await drawer.locator(".title-input").fill("AI 대화 연결 재검토");
    await drawer.locator(".title-input").press("Enter");
    await page.waitForFunction((id) => projects.flatMap((p) => p.tasks).find((t) => t.id === id)?.title === "AI 대화 연결 재검토", id);
    check((await report.locator(`.summary-task-row[data-task="${id}"] .summary-task-name`).innerText()) === "AI 대화 연결 재검토", "보고 제목이 바뀌지 않았습니다");
    check((await page.locator(`.gantt-task-toggle[data-task="${id}"] strong`).innerText()) === "AI 대화 연결 재검토", "간트 제목이 바뀌지 않았습니다");
    // Owner edit: the report 담당 column follows.
    const person = await page.evaluate(() => correctionData.persons.find((p) => p.name === "박도윤")?.id);
    await drawer.locator('[data-inline-field="owner"]').selectOption(person);
    await page.waitForFunction(([id, person]) => projects.flatMap((p) => p.tasks).find((t) => t.id === id)?.owner === person, [id, person]);
    check((await report.locator(`.summary-task-row[data-task="${id}"] td`).nth(1).innerText()).includes("박도윤"), "보고 담당이 바뀌지 않았습니다");
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("local 상태·날짜·제목·담당 변경이 모든 화면에 반영됨 확인");
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
