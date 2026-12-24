"use strict";
// Checks user-visible Korean strings against docs/ux/wording-rules.json.
// Existing findings are recorded in os-integration/ux-lint-baseline.json; a run fails when any
// rule finds more strings in a file than the baseline. `--update` lowers the baseline after fixes
// and refuses to raise it. `--list` prints every finding.
const fs = require("node:fs");
const path = require("node:path");

const project = path.resolve(__dirname, "..");
const config = JSON.parse(fs.readFileSync(path.join(project, "docs/ux/wording-rules.json"), "utf8"));
const baselineFile = path.join(project, "os-integration/ux-lint-baseline.json");
const hangul = /[가-힣]/;
// Comments and string literals in source order, so quotes inside comments or templates stay put.
const token =
  /\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|\/\/[^\n]*|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
// JSX or HTML text between tags or expressions, including text that wraps across lines.
const markup = /[>}][^<>{}'"`]*[<{]/g;

function files(root) {
  const out = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      const relative = path.relative(project, full).split(path.sep).join("/");
      if (config.ignore.some((part) => relative.includes(part))) continue;
      if (entry.isDirectory()) visit(full);
      else if (config.extensions.includes(path.extname(entry.name))) out.push(relative);
    }
  };
  if (fs.existsSync(path.join(project, root))) visit(path.join(project, root));
  return out;
}

function lintText(text, rules) {
  const findings = [];
  const lineAt = (offset) => text.slice(0, offset).split("\n").length;
  const check = (value, offset) => {
    if (!hangul.test(value)) return;
    for (const rule of rules)
      if (new RegExp(rule.pattern).test(value))
        findings.push({ rule: rule.id, line: lineAt(offset), text: value.replace(/\s+/g, " ").slice(0, 120) });
  };
  // Blank out comments and literals (keeping offsets) before reading markup text.
  const rest = text.replace(token, (value, offset) => {
    if (!/^(\/\/|\/\*|<!--)/.test(value)) check(value, offset);
    return value.replace(/[^\n]/g, " ");
  });
  for (const match of rest.matchAll(markup)) check(match[0], match.index);
  return findings.sort((a, b) => a.line - b.line);
}

function collect() {
  const all = [];
  for (const root of config.roots)
    for (const file of files(root))
      for (const finding of lintText(fs.readFileSync(path.join(project, file), "utf8"), config.rules))
        all.push({ file, ...finding });
  return all;
}

function counts(findings) {
  const result = {};
  for (const f of findings) {
    const key = f.rule + " " + f.file;
    result[key] = (result[key] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(result).sort());
}

function main() {
  const findings = collect();
  const current = counts(findings);
  const baseline = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, "utf8")) : {};
  const rising = Object.entries(current).filter(([key, n]) => n > (baseline[key] || 0));
  const falling = Object.entries(baseline).filter(([key, n]) => (current[key] || 0) < n);
  if (process.argv.includes("--list"))
    for (const f of findings) console.log(`${f.file}:${f.line} [${f.rule}] ${f.text}`);
  if (process.argv.includes("--update")) {
    // Only the very first run may create the baseline; afterwards it can only go down.
    if (rising.length && fs.existsSync(baselineFile)) {
      console.error("기준을 올릴 수 없습니다. 늘어난 항목을 고치세요:\n" + rising.map(([k, n]) => `  ${k}: ${baseline[k] || 0} → ${n}`).join("\n"));
      process.exitCode = 1;
      return;
    }
    fs.writeFileSync(baselineFile, JSON.stringify(current, null, 2) + "\n");
    console.log("문구 검사 기준 갱신", findings.length, "건");
    return;
  }
  const byRule = {};
  for (const f of findings) byRule[f.rule] = (byRule[f.rule] || 0) + 1;
  console.log("문구 검사", findings.length, "건 (기준", Object.values(baseline).reduce((a, b) => a + b, 0) + "건)", JSON.stringify(byRule));
  if (falling.length) console.log("줄어든 항목", falling.length, "개 · `node scripts/ux-lint.cjs --update`로 기준을 낮추세요");
  if (rising.length) {
    console.error("새로 생긴 문구 문제:\n" + rising.map(([k, n]) => `  ${k}: ${baseline[k] || 0} → ${n}`).join("\n"));
    process.exitCode = 1;
  }
}

module.exports = { lintText };
if (require.main === module) main();
