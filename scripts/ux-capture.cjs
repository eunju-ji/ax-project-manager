"use strict";
// Captures the main manager screens from the synthetic preview for wording and layout review.
// Each screen produces a PNG and the visible text (shell and embedded manager) as .txt.
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("./ontology-require.cjs").ontologyRequire("@playwright/test");
const { createPreview } = require("./manager-preview.cjs");

const screens = [
  { name: "work", query: "" },
  { name: "accounts", query: "?view=accounts" },
  { name: "sheet", query: "?view=sheet" },
  { name: "admin", query: "?view=admin" },
];
const viewports = [
  { name: "desktop", width: 1440, height: 960 },
  { name: "mobile", width: 390, height: 844 },
];

async function visibleText(page) {
  const parts = [];
  for (const frame of page.frames()) {
    const text = await frame
      .evaluate(() => document.body?.innerText || "")
      .catch(() => "");
    if (text.trim()) parts.push("## " + (frame === page.mainFrame() ? "shell" : frame.url()) + "\n" + text);
  }
  return parts.join("\n\n");
}

async function captureRole(browser, role, output) {
  const server = createPreview("local", { editable: true, role, connected: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const rows = [];
  try {
    for (const viewport of viewports) {
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error" && !message.text().startsWith("Failed to load resource"))
          errors.push("console: " + message.text());
      });
      page.on("response", (r) => r.status() >= 400 && errors.push("HTTP " + r.status() + " " + new URL(r.url()).pathname));
      // Navigating to the next screen aborts the previous screen's polling; that is not an error.
      page.on("requestfailed", (request) => {
        if (!/ERR_ABORTED/.test(request.failure()?.errorText || "")) errors.push("request: " + request.url());
      });
      try {
        for (const screen of screens) {
          if (screen.name === "admin" && role !== "admin") continue;
          const response = await page.goto(origin + "/ax-manager" + screen.query);
          if (!response || !response.ok()) errors.push("HTTP " + (response ? response.status() : "응답 없음"));
          await page.waitForLoadState("networkidle");
          await page.waitForTimeout(500);
          const embedded = page.frames().find((frame) => frame.url().includes("/ax-manager/index.html"));
          const managerText = embedded ? await embedded.evaluate(() => document.body?.innerText || "") : "";
          if (screen.name === "work" && !managerText.trim()) errors.push("관리장 화면이 비어 있음");
          const base = [role, viewport.name, screen.name].join("-");
          await page.screenshot({ path: path.join(output, base + ".png"), fullPage: true });
          fs.writeFileSync(path.join(output, base + ".txt"), await visibleText(page));
          rows.push({ role, viewport: viewport.name, screen: screen.name, file: base, errors: [...errors] });
          errors.length = 0;
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  return rows;
}

async function main() {
  const root = path.resolve(__dirname, "../.cache/ux-captures");
  const output = path.join(root, new Date().toISOString().replace(/[:.]/g, "-"));
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const rows = [
      ...(await captureRole(browser, "admin", output)),
      ...(await captureRole(browser, "member", output)),
    ];
    fs.writeFileSync(path.join(output, "index.json"), JSON.stringify(rows, null, 2) + "\n");
    fs.writeFileSync(path.join(root, "latest.txt"), output + "\n");
    const failed = rows.filter((row) => row.errors.length);
    console.log("화면 캡처", rows.length, "장", output);
    if (failed.length) {
      console.error("스크립트 오류가 난 화면", failed.map((row) => row.file).join(", "));
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
