"use strict";
const { chromium } = require("../../scripts/ontology-require.cjs").ontologyRequire("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const { createPreview } = require("../../scripts/manager-preview.cjs");

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function openDetail(page, offset = "0") {
  const weekly = page.locator(".weekly-section");
  await weekly.locator("#weekSelect").selectOption(offset);
  const heading = weekly.locator('[data-action="summary-toggle"][data-source="heading"]');
  if (await heading.getAttribute("aria-expanded") !== "true") await heading.click();
  return weekly.locator(".summary-tasks");
}

async function openProjectTask(page, projectId, taskId) {
  const toggle = page.locator(`.unified-toggle[data-id="${projectId}"]`);
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  await page.locator(`#project-${projectId} .gantt-task-toggle[data-task="${taskId}"]`).click();
  return page.locator(".task-drawer");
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

async function checkOverviewColumns(page) {
  const project = page.locator('.unified-toggle[data-id="P-drive"]');
  const initiallyOpen = await project.getAttribute("aria-expanded") === "true";
  if (!initiallyOpen) await project.click();
  const viewport = page.viewportSize();
  for (const width of [1536, 1024, 834, 601, 600, 390]) {
    await page.setViewportSize({ width, height: viewport.height });
    const cells = await project.evaluate((toggle) => {
      const grid = toggle.closest(".timeline-grid");
      const task = grid.querySelector('#project-P-drive .gantt-task-toggle');
      return [grid.querySelector(".wbs-column-head"), toggle, task].map(row =>
        [...row.children].map(cell => {
          const rect = cell.getBoundingClientRect();
          return rect.width ? [rect.left, rect.width] : null;
        })
      );
    });
    check(cells.every(row => JSON.stringify(row) === JSON.stringify(cells[0])),
      `WBS ${width}px 헤더·프로젝트·태스크 열 불일치: ${JSON.stringify(cells)}`);
    const expected = width <= 600 ? [173, null, null, 94] : [343, 84, 92, 128];
    check(JSON.stringify(cells[0].map(rect => rect?.[1] ?? null)) === JSON.stringify(expected),
      `WBS ${width}px 열 너비 또는 숨김 열이 다릅니다`);
    check(await project.locator(".wbs-progress").evaluate(cell => cell.scrollWidth <= cell.clientWidth + 1),
      `WBS ${width}px 진척 표시가 타임라인을 침범합니다`);
    for (const zoom of [1, 1.25]) {
      const violations = await project.evaluate((toggle, zoom) => {
        const grid = toggle.closest(".timeline-grid");
        const task = grid.querySelector('#project-P-drive .gantt-task-toggle');
        const saved = new Map();
        const set = (element, value) => {
          saved.set(element, element.innerHTML);
          element.innerHTML = value;
        };
        const previousZoom = document.body.style.zoom;
        try {
          document.body.style.zoom = zoom;
          set(toggle.querySelector(".wbs-title-toggle strong"), "긴프로젝트".repeat(12));
          set(task.querySelector(".gantt-task-copy strong"), "UnbrokenTaskName".repeat(8));
          set(task.querySelector(".wbs-owner > span:last-child"), "합성담당자".repeat(6));
          set(toggle.querySelector(".wbs-progress"), progressMetric({ done: 121, active: 234, planned: 345, total: 700 }));
          const dated = { ...projects.find(p => p.id === "P-drive") };
          const day = new Date(Date.parse(AX_DATA.demoAsOf) - 15 * 86400000).toISOString().slice(0, 10);
          dated.tasks = dated.tasks.slice(0, 1).map(t => ({ ...t, status: 'in_progress', subtasks: [{ ...t.subtasks[0], performedAt: day }] }));
          set(toggle.querySelector(".wbs-period"), periodCell(dated));
          const issues = [];
          if (!toggle.querySelector(".activity-age")?.textContent.includes("15일 전")) issues.push("활동 경과 기간 누락");
          for (const row of [grid.querySelector(".wbs-column-head"), toggle, task]) {
            for (const cell of row.children) {
              const box = cell.getBoundingClientRect();
              if (!box.width) continue;
              const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
              while (walker.nextNode()) {
                const node = walker.currentNode;
                if (!node.textContent.trim() || node.parentElement.closest(".sr-only")) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                for (const r of range.getClientRects()) {
                  if (r.width && (r.left < box.left - 1 || r.right > box.right + 1 ||
                      r.top < box.top - 1 || r.bottom > box.bottom + 1)) issues.push(node.textContent);
                }
              }
            }
          }
          const axis = grid.querySelector(".month-axis");
          const textBounds = el => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.getBoundingClientRect();
          };
          const today = textBounds(axis.querySelector(".today-label"));
          for (const tick of axis.querySelectorAll("span")) {
            const day = textBounds(tick);
            if (day.left < today.right && today.left < day.right && day.bottom > today.top) issues.push("오늘·날짜 겹침");
          }
          return issues;
        } finally {
          for (const [element, html] of saved) element.innerHTML = html;
          document.body.style.zoom = previousZoom;
        }
      }, zoom);
      check(!violations.length, `WBS ${width}px × ${zoom} 텍스트가 셀을 벗어났습니다: ${violations.join(", ")}`);
    }
  }
  await page.setViewportSize(viewport);
  if (!initiallyOpen) await project.click();
}

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const output = path.resolve(__dirname, "../../.cache/manager-preview");
  fs.mkdirSync(output, { recursive: true });
  try {
    {
      const variant = "local";
      const server = createPreview(variant);
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        {
          await page.route("**/api/ax-manager/work*", async route => {
            const response = await route.fetch();
            if (response.status() === 304) return route.fulfill({ response });
            const view = await response.json();
            const project = view.projects.find(p => p.id === "P-drive");
            const guide = project.tasks.find(t => t.id === "T-drive-guide");
            project.tasks.push({
              ...guide, id: "T-undated", title: "작업자와 날짜 확인용", startDate: "", dueDate: "", expectedEnd: "",
              subtasks: [{ ...guide.subtasks[0], id: "W-undated" }],
            });
            await route.fulfill({ response, json: view });
          });
        }
        await page.goto("http://127.0.0.1:" + server.address().port);
        await page.locator("#main").waitFor({ state: "visible" });
        await page.getByText("프로젝트 관리장", { exact: true }).first().waitFor();
        {
          await checkOverviewColumns(page);
          check(!(await page.locator(".weekly-report-section, [data-action='layout-stalled']").count()),
            "홈에 별도 주간 보고나 멈춤 버튼이 남았습니다");
          const scheduleTags = await page.locator(".check-tag").evaluateAll((tags) =>
            tags.map((t) => t.textContent.trim()).filter((t) => /계획 기간|종료 예정|진행 확인/.test(t)),
          );
          check(!scheduleTags.length, "일정이 확인 항목으로 남아 있습니다: " + scheduleTags.join(", "));
          check(!(await page.getByText("일정 미정").count()), "일정 미정이 남아 있습니다");
          const kinds = await page.locator(".project-kind").evaluateAll((s) => s.map((x) => x.dataset.kind));
          check(JSON.stringify(kinds) === JSON.stringify(["core", "ops"]), "보기 전용 화면의 프로젝트 묶음이 다릅니다: " + kinds);
          check(!(await page.locator('[data-action="admin"]').count()), "보기 전용 화면에 관리 버튼이 있습니다");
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
          for (const id of ["T-drive-2", "T-search-eval", "T-mgr-weekly"])
            check(await table.locator(`.summary-task-row[data-task="${id}"]`).count() === 1, "기간 작업 태스크 누락 또는 중복: " + id);
          check(await table.locator(".summary-task-row").count() === 3, "선택 기간 작업 기록이 없는 태스크가 포함됐습니다");
          check((await row.locator("td").nth(4).innerText()) === "12/7 ~ 12/16", "계획 기간이 계획 날짜가 아닙니다");
          check((await row.locator("td").nth(5).innerText()) === "12/8~12/14", "실제 기간이 작업 기간이 아닙니다");
          check(!await table.locator('[data-task="T-undated"]').count(), "날짜 미상 작업이 기간 작업으로 집계됐습니다");
          check(!await weekly.locator('.summary-undated').count(), "기간 밖 확인 목록이 표시됐습니다");
          const valueCells = await page
            .locator("#main td, #main dd, #main time, #main .wbs-period, #main .wbs-owner > span:last-child")
            .evaluateAll((c) => c.map((x) => x.textContent.trim()));
          check(valueCells.length > 0, "빈 값 검사 대상 칸을 찾지 못했습니다");
          check(!valueCells.some((t) => t.includes("—")), "빈 값에 '—'가 남아 있습니다('–'로 씁니다)");
          check(!valueCells.some((t) => /^(담당자 )?미정$/.test(t)), "표·정의 목록 칸에 '미정'이 남아 있습니다('–'로 씁니다)");
        }
        await page.screenshot({
          path: path.join(output, variant + ".png"),
          fullPage: true,
        });
        await page.locator('[data-action="project"][data-id="P-manager"]').first().click();
          await page.locator(".gantt-resources").getByText(/AI 대화/).first().waitFor();
        await page.locator('[data-action="task"][data-task="T-mgr-weekly"]').first().click();
        await page.locator(".task-drawer").waitFor({ state: "visible" });
        {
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
          check(["기간", "계획", "작업일"].every((w) => legend.includes(w)), "간트 범례가 없습니다: " + legend);
        }
        await page.screenshot({
          path: path.join(output, variant + "-task.png"),
          fullPage: true,
        });
        if (errors.length) throw new Error(errors.join("\n"));
        console.log(variant, "기간 태스크·프로젝트 화면·태스크 상세 브라우저 검증 통과");
      } finally {
        await page.close();
        await new Promise((resolve) => server.close(resolve));
      }
    }
    await workerReviewInbox(browser, output);
    await editInPlace(browser, output);
    await connectedBoard(browser);
  } finally {
    await browser.close();
  }
}

async function workerReviewInbox(browser, output) {
  for (const [editable, connected] of [[false, false], [true, false], [true, true]]) {
    const server = createPreview("local", { editable, role: "member" });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const page = await browser.newPage();
    try {
      if (editable && !connected) {
        await page.route("**/api/ax-manager/work*", async route => {
          const response = await route.fetch();
          const view = await response.json();
          view.viewerConnected = false;
          const project = view.projects.find(p => p.id === "P-drive");
          const task = project.tasks.find(t => t.id === "T-drive-guide");
          const logs = ["2026-12-09", "2026-12-11"].map((day, i) => ({
            ...task.subtasks[0], id: "history-log-" + i, performedAtPrecision: "datetime", performedAt: day + "T12:00:00+09:00",
          }));
          view.projects.push({ ...project, id: "history-project", state: "closed", closedAt: "2026-12-10",
            tasks: [{ ...task, id: "history-task", subtasks: logs }] });
          view.correctionData.worklogs.push(...logs.map(log => ({ id: log.id, owners: [], version: 1 })));
          await route.fulfill({ response, json: view });
        });
      }
      await page.goto("http://127.0.0.1:" + server.address().port);
      if (editable && !connected) {
        const priorWeek = await openDetail(page, "-1");
        await priorWeek.locator('[data-task="history-task"]').waitFor();
      }
      const trigger = page.locator(".review-trigger").first();
      await trigger.click();
      const drawer = page.locator(".review-drawer");
      const total = Number(await trigger.locator("b").innerText());
      const record = drawer.locator("[data-worker-review]").first();
      await record.waitFor();
      check(total === Number(await drawer.locator("h2 span").innerText()), "검토함과 헤더 집계 불일치");
      const id = await record.getAttribute("data-worker-review");
      check(await record.locator("form").count() === Number(editable && connected), "작업자 확인 편집 권한 불일치");
      if (editable && !connected) {
        check(await drawer.locator('[data-worker-review="history-log-0"]').count() === 1, "마감 전 작업 검토 누락");
        check(!await drawer.locator('[data-worker-review="history-log-1"]').count(), "마감 후 작업 검토 노출");
      }
      if (!editable || !connected) continue;
      for (const person of ["p-kim", "p-park"]) await record.locator(`input[value="${person}"]`).check();
      await page.screenshot({ path: path.join(output, "worker-review-inbox.png") });
      await record.getByRole("button", { name: "작업자 저장" }).click();
      await drawer.locator(`[data-worker-review="${id}"]`).waitFor({ state: "detached" });
      check(Number(await trigger.locator("b").innerText()) === total - 1, "작업자 확인 후 집계 불일치");
      await page.reload();
      await trigger.click();
      check(Number(await trigger.locator("b").innerText()) === total - 1, "재조회 후 집계 불일치");
      const view = await (await page.request.get(new URL("/api/ax-manager/work", page.url()).href)).json();
      const saved = view.correctionData.worklogs.find(log => log.id === id);
      check(saved.owners.length === 2 && ["p-kim", "p-park"].every(id => saved.owners.includes(id)), "복수 작업자 저장 불일치");
    } finally {
      await page.close();
      await new Promise(resolve => server.close(resolve));
    }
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
      project.state = "active";
      project.reopenedAt = "2026-12-08T00:00:00Z";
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
    // The back button must not repeat the board title it returns to (A22).
    check((await back.innerText()).trim() === "프로젝트 목록으로", "상세의 뒤로 가기 버튼 이름이 목록 제목과 같습니다");
    await frame.locator(".admin-detail-intro dl div").filter({ has: frame.getByText("상태", { exact: true }) })
      .getByText("진행 중", { exact: true }).waitFor();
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
    await page.frameLocator('iframe[title*="업무 화면"]').locator(".weekly-section").waitFor();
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
    const detail = await openDetail(page);
    const row = id => detail.locator(`.summary-task-row[data-task="${id}"]`);
    await row("T-mgr-weekly").click();
    const drawer = page.locator(".task-drawer");
    const eta = drawer.locator('[data-inline="eta"]');
    check(!(await eta.evaluate(e => /needs-/.test(e.className))), "종료 예정에 확인 표시가 남아 있습니다");
    await eta.fill("2026-12-19");
    await eta.dispatchEvent("change");
    await page.waitForFunction(() => document.querySelector('.task-drawer [data-inline="eta"]')?.defaultValue === "2026-12-19");
    await drawer.locator('[data-action="drawer-close"]').first().click();
    check((await row("T-mgr-weekly").innerText()).includes("12/19"), "태스크 상세에 바뀐 종료 예정이 표시되지 않았습니다");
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
    await openProjectTask(page, "P-drive", "T-drive-guide");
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
    check(!(await drawer.getByText(/(시각|날짜) 미상/).count()), "상세 작업 내역에 '미상' 표기가 남아 있습니다");
    check((await drawer.getByText(/^(시각|날짜) 없음$/).count()) > 0, "날짜 없는 작업 내역에 '날짜 없음'·'시각 없음' 표기가 없습니다");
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
    await drawer.locator('.entry-checks [data-inline-worklog="performed_at"]').fill("2026-12-14");
    await drawer.locator('.entry-checks [data-inline-worklog="performed_at"]').dispatchEvent("change");
    await drawer.locator('.entry-checks [data-inline-worklog="performed_at"]').waitFor({ state: "detached" });
    check(!(await row("T-drive-guide").innerText()).includes("작업자 미상"), "단일 작업의 명시 배정 후에도 작업자 미상이 표시됩니다");
    const editWorkers = drawer.locator('.drawer-entry [aria-label="작업 수정"]');
    await editWorkers.click();
    const workerForm = drawer.locator("#correction-form");
    for (const id of ["p-kim", "p-park"]) await workerForm.locator(`input[name="owners"][value="${id}"]`).check();
    await workerForm.locator('[data-action="correction-save"]').click();
    await drawer.locator(".drawer-checks").waitFor({ state: "detached" });
    await page.reload();
    await openDetail(page);
    await row("T-drive-guide").click();
    await drawer.locator('.drawer-entry [aria-label="작업 수정"]').click();
    const selected = await workerForm.locator('input[name="owners"]:checked').evaluateAll(inputs => inputs.map(input => input.value).sort());
    check(JSON.stringify(selected) === JSON.stringify(["p-kim", "p-park"]), "다시 연 작업 기록의 작업자가 다릅니다: " + selected);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(output, "local-drawer-checks.png") });
    await drawer.locator('[data-action="drawer-close"]').first().click();
    await drawer.waitFor({ state: "detached" });
    await row("T-drive-2").click();
    await drawer.locator('.drawer-checks [data-action="review-answer"][data-value="진행 중"]').click();
    await drawer.locator(".drawer-checks").waitFor({ state: "detached" });
    await drawer.locator('[data-action="drawer-close"]').first().click();
    await drawer.waitFor({ state: "detached" });
    await row("T-search-eval").click();
    const search = drawer.locator('[data-task="T-search-eval"][data-inline="start_date"]');
    await search.fill("2026-12-30");
    await search.dispatchEvent("change");
    await page.locator(".demo-mark", { hasText: "계획 시작일이 마감일보다 늦습니다." }).waitFor();
    await drawer.locator('[data-action="drawer-close"]').first().click();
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
          days = [...new Set(t.subtasks.filter((s) => (s.ownerIds || []).includes(owner) && s.performedAtPrecision !== "unknown" && s.performedAt).map((s) => M.day(s.performedAt)))],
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
    console.log("local 기간 태스크·상세 날짜·간트 검증 통과");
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
  const assertHeadingGap = async () => {
    const gap = await admin.locator(".admin-heading").evaluate(header => {
      const bounds = selector => {
        const range = document.createRange();
        range.selectNodeContents(header.querySelector(selector));
        return range.getBoundingClientRect();
      };
      return bounds("p").top - bounds("h1").bottom;
    });
    check(gap >= 4, `프로젝트 이동 제목과 설명 간격 부족: ${gap}px`);
  };
  await assertHeadingGap();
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
  await assertHeadingGap();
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
  await page.locator(".weekly-section").waitFor();
  console.log("local 관리자 보드 드래그·이동·새로고침·모바일 검증 통과");
}
async function memberHasNoAdmin(browser) {
  const server = createPreview("local", { editable: true, role: "member" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  try {
    await page.goto("http://127.0.0.1:" + server.address().port);
    await page.locator(".weekly-section").waitFor();
    check(!(await page.locator('[data-action="admin"]').count()), "멤버 화면에 관리 버튼이 있습니다");
    const kinds = await page.locator(".project-kind").evaluateAll((s) => s.map((x) => x.dataset.kind));
    check(JSON.stringify(kinds) === JSON.stringify(["core", "ops"]), "멤버 화면에 빈 본부 묶음이 보입니다: " + kinds);
    const direct = new URL(page.url());
    direct.searchParams.set('view', 'admin');
    await page.goto(direct.href);
    await page.locator('.weekly-section').waitFor();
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
// One date control in the drawer (text at rest), every task field edited in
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
    const detail = await openDetail(page, "-1");
    await detail.locator('.summary-task-row[data-task="T-search-index"]').click();
    const drawer = page.locator(".task-drawer");
    const rest = await drawer.locator('.date-ctl').first().evaluate(e => {
      const s = getComputedStyle(e), i = getComputedStyle(e.querySelector(".date-pick"));
      return { bg: s.backgroundColor, border: s.borderTopStyle, input: i.opacity };
    });
    check(rest.bg === "rgba(0, 0, 0, 0)" && rest.border === "none" && rest.input === "0", "날짜 입력의 평소 표시: " + JSON.stringify(rest));
    check((await drawerProperties(page))["완료일"] === "12/12", "기존 완료일이 다릅니다");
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
    // Gantt: open task keeps running to today, completed ends on its last day.
    const openProject = async (id) => {
      const toggle = page.locator(`.unified-toggle[data-id="${id}"]`);
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      await page.locator(`#project-${id}`).waitFor();
    };
    const row = (id) => page.locator(`[data-gantt-task="${id}"]`);
    await openProject("P-manager");
    // One bar (기간): an open task's bar runs from its first work day to the today line.
    const reach = (id) => row(id).evaluate((r) => {
      const bars = r.querySelectorAll(".gantt-period"), line = r.querySelector(".today-line");
      if (bars.length !== 1 || !line) return { bars: bars.length };
      const b = bars[0].getBoundingClientRect(), l = line.getBoundingClientRect();
      return { bars: 1, open: bars[0].dataset.open, gap: Math.round(b.right - (l.left + l.width / 2)), stripes: r.querySelectorAll(".gantt-continue").length };
    });
    const openReach = await reach("T-mgr-ai");
    check(openReach.bars === 1 && openReach.open === "true" && Math.abs(openReach.gap) <= 2 && openReach.stripes === 0, "진행 중 태스크가 한 막대로 오늘까지 이어지지 않습니다: " + JSON.stringify(openReach));
    check((await row("T-mgr-ai").locator(".gantt-done").count()) === 0, "진행 중 태스크에 완료 표시가 있습니다");
    await openProject("P-search");
    const doneReach = await reach("T-search-index");
    // Completed today (기준일) above: the bar ends on its completion day, never past the today line.
    check(doneReach.bars === 1 && doneReach.open === "false" && doneReach.gap <= 2, "완료 태스크가 오늘 너머로 이어집니다: " + JSON.stringify(doneReach));
    check((await row("T-search-index").locator(".gantt-done, .plan-status.completed svg").count()) === 0, "완료 태스크에 중복 체크가 있습니다");
    const legend = page.locator(".gantt-legend").first();
    const labels = await legend.locator("span").allInnerTexts();
    check(labels.join("|") === "기간|완료|계획|작업일", "간트 범례: " + labels);
    const fill = (element) => {
      const style = getComputedStyle(element);
      return [style.backgroundColor, style.backgroundImage];
    };
    const swatch = legend.locator(".lg-completed");
    check(await swatch.isVisible(), "완료 범례 색상이 보이지 않습니다");
    const [swatchColor, swatchImage] = await swatch.evaluate(fill);
    const [barColor, barImage] = await row("T-search-index").locator(".gantt-actual.completed").evaluate(fill);
    check(swatchColor === barColor && barColor === "rgb(125, 156, 200)" && swatchImage === "none" && barImage === "none",
      "완료 범례와 막대의 단색 채우기: " + [swatchColor, swatchImage, barColor, barImage]);
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("local 제자리 수정·작업 내역 아이콘·간트 진행 표시 검증 통과");
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
// One edit in the drawer updates project and gantt views without a reload.
// Project row counts, status chips and gantt reflect reopening a completed task.
async function syncEverywhere(browser) {
  const server = createPreview("local", { editable: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto("http://127.0.0.1:" + server.address().port);
    const detail = await openDetail(page);
    const toggle = page.locator('.unified-toggle[data-id="P-manager"]');
    await toggle.click();
    await page.locator("#project-P-manager").waitFor();
    const id = "T-mgr-ai";
    const snapshot = () =>
      page.evaluate((id) => {
        const gantt = document.querySelector(`[data-gantt-task="${id}"]`);
        const chip = (k) => Number(document.querySelector(`[data-action="project-status"][data-value="${k}"] span`)?.textContent);
        return {
          progress: document.querySelector('.unified-toggle[data-id="P-manager"] .wbs-progress')?.textContent || "",
          closed: chip("closed"),
          active: chip("active"),
          cap: gantt?.querySelectorAll(".gantt-done").length,
          // An open bar runs to today; completing it stops the bar (no second, striped bar).
          cont: gantt?.querySelectorAll('.gantt-period[data-open="true"]').length + gantt?.querySelectorAll(".gantt-continue").length,
          barEnd: Math.round(gantt?.querySelector(".gantt-period")?.getBoundingClientRect().right || 0),
          status: gantt?.querySelector(".plan-status")?.textContent.trim(),
          drawer: document.querySelector(".task-drawer .task-properties")?.textContent || "",
        };
      }, id);
    const before = await snapshot();
    check(before.cont === 1 && before.cap === 0, "시작 상태가 다릅니다: " + JSON.stringify(before));
    await page.locator(`.gantt-task-toggle[data-task="${id}"]`).click();
    const drawer = page.locator(".task-drawer");
    await drawer.waitFor({ state: "visible" });
    await drawer.locator("[data-inline-status]").selectOption("완료");
    await page.waitForFunction((id) => projects.flatMap((p) => p.tasks).find((t) => t.id === id)?.status === "completed", id);
    const asOf = await page.evaluate(() => M.day(AX_DATA.demoAsOf));
    const md = Number(asOf.slice(5, 7)) + "/" + Number(asOf.slice(8, 10));
    const after = await snapshot();
    const n = (s, k) => Number(new RegExp(k + " (\\d+)").exec(s)?.[1]);
    check(n(after.progress, "완료") === n(before.progress, "완료") + 1, "프로젝트 완료 집계가 바뀌지 않았습니다");
    check(after.closed === before.closed && after.active === before.active, "태스크 완료가 프로젝트 개수를 바꿨습니다");
    check(after.cap === 0 && after.cont === 0, "간트 끝 표시: " + JSON.stringify(after));
    check(after.barEnd > 0 && after.barEnd <= before.barEnd, "완료로 바꾼 뒤 막대가 늘어났습니다: " + before.barEnd + " → " + after.barEnd);
    check(after.status === "완료", "간트 상태: " + after.status);
    check(after.drawer.includes("완료일" + md), "상세 완료일: " + after.drawer);
    await drawer.locator("[data-inline-status]").selectOption("진행 중");
    await page.waitForFunction((id) => projects.flatMap((p) => p.tasks).find((t) => t.id === id)?.status !== "completed", id);
    const back = await snapshot();
    for (const k of ["progress", "closed", "active", "cap", "cont", "status"])
      check(back[k] === before[k], `되돌린 뒤 ${k}: ${before[k]} → ${back[k]}`);
    // Date edit: plan due moves the gantt plan outline.
    const planStyle = () => page.evaluate((id) => document.querySelector(`[data-gantt-task="${id}"] .gantt-plan`)?.getAttribute("style") || "", id);
    const styleBefore = await planStyle();
    const due = drawer.locator('.task-properties .date-pick[data-inline="due_date"]');
    await due.fill("2026-12-04");
    await due.dispatchEvent("change");
    await page.waitForFunction((id) => projects.flatMap((p) => p.tasks).find((t) => t.id === id)?.dueDate === "2026-12-04", id);
    check((await planStyle()) !== styleBefore, "간트 계획 표시가 바뀌지 않았습니다");
    // Title edit: gantt and drawer show the new title.
    await drawer.locator(".title-input").fill("AI 대화 연결 재검토");
    await drawer.locator(".title-input").press("Enter");
    await page.waitForFunction((id) => projects.flatMap((p) => p.tasks).find((t) => t.id === id)?.title === "AI 대화 연결 재검토", id);
    check((await page.locator(`.gantt-task-toggle[data-task="${id}"] strong`).innerText()) === "AI 대화 연결 재검토", "간트 제목이 바뀌지 않았습니다");
    // Owner edit: the gantt 담당 column follows.
    const person = await page.evaluate(() => correctionData.persons.find((p) => p.name === "박도윤")?.id);
    await drawer.locator('[data-inline-field="owner"]').selectOption(person);
    await page.waitForFunction(([id, person]) => projects.flatMap((p) => p.tasks).find((t) => t.id === id)?.owner === person, [id, person]);
    check((await page.locator(`.gantt-task-toggle[data-task="${id}"] .wbs-owner`).innerText()).includes("박도윤"), "간트 담당이 바뀌지 않았습니다");
    // The old task moves into this week's roster when work resumes.
    const rosterRow = detail.locator(`.summary-task-row[data-task="${id}"]`);
    check(await rosterRow.count() === 0, "기간 밖 태스크가 작업 등록 전에 표시됐습니다");
    const addWork = async (title, date) => {
      await drawer.locator(".drawer-history > .ghost-add").click();
      const form = drawer.locator("#correction-form");
      await form.locator('[name="title"]').fill(title);
      await form.locator('[name="performed_at"]').fill(date);
      await form.locator('input[name="owners"][value="p-park"]').check();
      await form.getByRole("button", { name: "저장" }).click();
      await drawer.getByText(title, { exact: true }).first().waitFor();
    };
    await addWork("지난주 형식 확인", "2026-12-10");
    check(await rosterRow.count() === 0, "지난주에만 작업한 태스크가 이번 주에 표시됐습니다");
    await addWork("연결 검토 재개", "2026-12-14");
    check((await rosterRow.locator("td").last().innerText()) === "1", "재개한 작업이 기간 작업에 포함되지 않았습니다");
    check(await rosterRow.count() === 1, "재개한 태스크가 두 번 표시됐습니다");
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("local 상태·날짜·제목·담당 변경이 모든 화면에 반영됨 확인");
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
