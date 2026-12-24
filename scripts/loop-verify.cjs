"use strict";
// One command for every verification the UX loop needs. Writes .cache/loop-verify/latest.json.
//   node scripts/loop-verify.cjs            source checks (no Ontology files change)
//   node scripts/loop-verify.cjs --ontology also runs the OS tests in ../Ontology after an apply
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const project = path.resolve(__dirname, "..");
const ontology = path.resolve(process.env.ONTOLOGY_CHECKOUT || path.join(project, "../Ontology"));
const node = process.execPath;

const steps = [
  { name: "보존본·원본 확인", cwd: project, cmd: node, args: ["scripts/ontology-handoff.cjs", "verify"] },
  { name: "통합 테스트", cwd: project, cmd: node, args: ["--test", ...testFiles()] },
  { name: "타입 검사", cwd: project, cmd: node, args: ["scripts/manager-typecheck.cjs"] },
  { name: "문구 검사", cwd: project, cmd: node, args: ["scripts/ux-lint.cjs"] },
  { name: "브라우저 회귀", cwd: project, cmd: node, args: ["os-integration/tests/preview.browser.cjs"] },
  { name: "Ontology 반영 상태", cwd: project, cmd: node, args: ["scripts/ontology-handoff.cjs", "status"], check: noConflict },
];
const osSteps = [
  {
    name: "OS 관리장 테스트",
    cwd: ontology,
    cmd: path.join(ontology, "node_modules/.bin/vitest" + (process.platform === "win32" ? ".cmd" : "")),
    args: ["run", "src/lib/ax-manager", "src/apps/ax-project-manager", "src/app/ax-manager", "src/app/api/ax-manager"],
    shell: process.platform === "win32",
  },
];

function testFiles() {
  const folder = path.join(project, "os-integration/tests");
  return fs
    .readdirSync(folder)
    .filter((name) => name.endsWith(".test.cjs"))
    .map((name) => "os-integration/tests/" + name);
}

function noConflict(output) {
  const start = output.indexOf("{");
  const status = JSON.parse(output.slice(start));
  return status.conflict.length === 0 ? "" : "충돌 " + status.conflict.length + "개: " + status.conflict.join(", ");
}

function run(step) {
  const started = Date.now();
  try {
    return runStep(step, started);
  } catch (error) {
    return { name: step.name, ok: false, problem: "실행 오류 · " + error.message, seconds: Math.round((Date.now() - started) / 1000), tail: "" };
  }
}

function runStep(step, started) {
  const result = spawnSync(step.cmd, step.args, {
    cwd: step.cwd,
    encoding: "utf8",
    shell: step.shell || false,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 15 * 60 * 1000,
  });
  const output = (result.stdout || "") + (result.stderr || "");
  let problem = result.status === 0 ? "" : "종료 코드 " + result.status;
  if (!problem && step.check) problem = step.check(result.stdout || "");
  return {
    name: step.name,
    ok: !problem,
    problem,
    seconds: Math.round((Date.now() - started) / 1000),
    tail: output.trim().split("\n").slice(-12).join("\n"),
  };
}

function main() {
  const selected = process.argv.includes("--ontology") ? [...steps, ...osSteps] : steps;
  const results = [];
  const folder = path.join(project, ".cache/loop-verify");
  const latest = path.join(folder, "latest.json");
  fs.mkdirSync(folder, { recursive: true });
  // A run that dies midway must not leave an earlier pass behind.
  fs.writeFileSync(latest, JSON.stringify({ startedAt: new Date().toISOString(), ok: false, running: true }) + "\n");
  for (const step of selected) {
    const result = run(step);
    results.push(result);
    console.log((result.ok ? "통과" : "실패") + " · " + result.name + " (" + result.seconds + "초)" + (result.ok ? "" : " · " + result.problem));
    if (!result.ok) console.log(result.tail);
  }
  const report = { finishedAt: new Date().toISOString(), ok: results.every((r) => r.ok), results };
  fs.writeFileSync(latest, JSON.stringify(report, null, 2) + "\n");
  console.log(report.ok ? "전체 통과" : "실패 항목 있음", "·", latest);
  if (!report.ok) process.exitCode = 1;
}

main();
