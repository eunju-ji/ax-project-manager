"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const project = path.resolve(__dirname, "..");
const integration = path.join(project, "os-integration");
const source = path.join(integration, "local/source");
const baseline = path.join(integration, "baselines/local-20261214");
const manifest = path.join(baseline, "manifest.json");
const digest = (bytes) =>
  crypto.createHash("sha256").update(bytes).digest("hex");
const readJSON = (filename) => JSON.parse(fs.readFileSync(filename, "utf8"));
const hashFile = (filename) =>
  fs.existsSync(filename) ? digest(fs.readFileSync(filename)) : null;
// Git on Windows rewrites LF as CRLF in Ontology, so text is compared without line endings.
function normalizedHash(bytes) {
  if (bytes.includes(0)) return digest(bytes);
  const out = Buffer.alloc(bytes.length);
  let n = 0;
  for (let i = 0; i < bytes.length; i++)
    if (!(bytes[i] === 0x0d && bytes[i + 1] === 0x0a)) out[n++] = bytes[i];
  return digest(out.subarray(0, n));
}
const normalizedFile = (filename) =>
  fs.existsSync(filename) ? normalizedHash(fs.readFileSync(filename)) : null;
// The last version applied from this PC, per file. Only that version (or the committed
// source at HEAD) counts as ours: an older version restored in Ontology is a separate edit.
const ledgerFile =
  process.env.AX_HANDOFF_LEDGER ||
  path.join(project, ".cache/ontology-handoff/applied.json");
function readLedger(ledger) {
  if (!fs.existsSync(ledger)) return {};
  const recorded = readJSON(ledger);
  return Object.fromEntries(
    Object.entries(recorded).filter(([, hash]) => typeof hash === "string"),
  );
}
function appliedVersions(ledger = ledgerFile) {
  const recorded = readLedger(ledger);
  return (relative) => new Set(recorded[relative] ? [recorded[relative]] : []);
}
function committedVersion(relative) {
  const { execFileSync } = require("node:child_process");
  try {
    const bytes = execFileSync(
      "git",
      ["-C", project, "show", "HEAD:os-integration/local/source/" + relative],
      { maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
    );
    return new Set([normalizedHash(bytes)]);
  } catch {
    return new Set();
  }
}
function knownVersions(relative) {
  return new Set([...appliedVersions()(relative), ...committedVersion(relative)]);
}

function managedPath(relative) {
  const folders = [
    "public/ax-manager/",
    "src/apps/ax-project-manager/",
    "src/app/ax-manager/",
    "src/app/api/ax-manager/",
    "src/lib/ax-manager/",
    "infra/ax-manager/demo-recorder/",
  ];
  const scripts = [
    "ax-manager-ai-chats.mjs",
    "ax-manager-judgment-worker.ts",
    "check-ax-manager-codex.ts",
    "import-ax-manager-local-ledger.ts",
    "install-ax-manager-worker.ps1",
    "seed-ax-manager-preview.mjs",
    "test-ax-manager-auto.cjs",
  ];
  return (
    folders.some((folder) => relative.startsWith(folder)) ||
    scripts.some((file) => relative === "scripts/" + file) ||
    /^src\/lib\/db\/migrations\/\d+_ax_manager[\w.]*\.sql$/.test(relative)
  );
}

function sourceEntries(location, captured) {
  const entries = new Map(captured.map((entry) => [entry.path, entry]));
  function visit(directory) {
    for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
      // The local test link to Ontology's dependencies is git-ignored and never handed off.
      if (directory === location && file.name === "node_modules") continue;
      const full = path.join(directory, file.name);
      const relative = path.relative(location, full).split(path.sep).join("/");
      safePath(location, relative);
      if (file.isDirectory()) visit(full);
      else {
        if (!managedPath(relative))
          throw new Error("관리장 반영 범위 밖의 파일 " + relative);
        if (!entries.has(relative))
          entries.set(relative, { path: relative, sha256: null });
      }
    }
  }
  visit(location);
  return [...entries.values()];
}

function safePath(root, relative) {
  if (
    typeof relative !== "string" ||
    !relative ||
    relative.includes("\\") ||
    relative.split("/").some((part) => part.startsWith(".") || !part)
  ) {
    throw new Error("허용되지 않은 파일 경로");
  }
  const result = path.resolve(root, relative);
  if (
    !result.startsWith(path.resolve(root) + path.sep) ||
    /(?:^|\/)(?:node_modules|auth\.json|[^/]*credentials[^/]*)(?:\/|$)/i.test(
      relative,
    ) ||
    /\.(?:pem|key|local)$/i.test(relative)
  ) {
    throw new Error("허용되지 않은 파일 경로");
  }
  let current = result;
  while (current !== path.resolve(root)) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink())
      throw new Error("연결 파일은 반영할 수 없습니다");
    current = path.dirname(current);
  }
  return result;
}

function planChanges(entries, sourceRoot, targetRoot, known = knownVersions) {
  return entries.map((entry) => {
    if (!managedPath(entry.path))
      throw new Error("관리장 반영 범위 밖의 파일 " + entry.path);
    const from = safePath(sourceRoot, entry.path);
    const to = safePath(targetRoot, entry.path);
    const sourceHash = hashFile(from);
    const targetHash = hashFile(to);
    if (!sourceHash) throw new Error("개발 원본 누락 " + entry.path);
    const targetText = normalizedFile(to);
    const action =
      normalizedFile(from) === targetText
        ? "same"
        : targetHash === entry.sha256 || known(entry.path).has(targetText)
          ? "copy"
          : "conflict";
    return { path: entry.path, action, sourceHash, targetHash };
  });
}

function verifyBaseline(location) {
  const captured = readJSON(path.join(location, "manifest.json"));
  for (const entry of captured.files) {
    if (
      hashFile(safePath(path.join(location, "source"), entry.path)) !==
      entry.sha256
    ) {
      throw new Error("보존본 해시 불일치 " + entry.path);
    }
  }
  for (const entry of captured.hostFiles || []) {
    if (
      hashFile(safePath(path.join(location, "host-context"), entry.path)) !==
      entry.sha256
    ) {
      throw new Error("OS 공통 빌드 문맥 보존본 해시 불일치 " + entry.path);
    }
  }
  return captured.files.length;
}

function prepare(entries, sourceRoot, targetRoot, output, known = knownVersions) {
  const changes = planChanges(entries, sourceRoot, targetRoot, known);
  const conflicts = changes.filter((change) => change.action === "conflict");
  if (conflicts.length)
    throw new Error(
      "Ontology에서 별도로 수정된 파일을 먼저 검토하세요\n" +
        conflicts.map((change) => change.path).join("\n"),
    );
  if (fs.existsSync(output)) throw new Error("이미 존재하는 패키지 경로입니다");
  fs.mkdirSync(output, { recursive: true });
  for (const change of changes.filter((change) => change.action === "copy")) {
    const destination = safePath(path.join(output, "source"), change.path);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(safePath(sourceRoot, change.path), destination);
  }
  fs.writeFileSync(
    path.join(output, "handoff.json"),
    JSON.stringify(
      {
        preparedAt: new Date().toISOString(),
        target: targetRoot,
        changes,
        migrations:
          "SQL 파일 반영 후 OS 마이그레이션 저널을 검토하고 승인된 배포에서 적용한다.",
      },
      null,
      2,
    ) + "\n",
  );
  return changes;
}

function recordApplied(ledger, bundle, changes) {
  const next = { ...readLedger(ledger) };
  for (const change of changes)
    next[change.path] = normalizedFile(safePath(path.join(bundle, "source"), change.path));
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  fs.writeFileSync(ledger, JSON.stringify(next, null, 2) + "\n");
}

function applyPackage(bundle, targetRoot, ledger = ledgerFile) {
  const receipt = readJSON(path.join(bundle, "handoff.json"));
  if (path.resolve(receipt.target) !== path.resolve(targetRoot))
    throw new Error("반영 대상이 준비한 경로와 다릅니다");
  const changes = receipt.changes.filter((change) => change.action === "copy");
  for (const change of changes) {
    if (!managedPath(change.path))
      throw new Error("관리장 반영 범위 밖의 파일 " + change.path);
    if (hashFile(safePath(targetRoot, change.path)) !== change.targetHash)
      throw new Error("준비 후 Ontology 변경 감지 " + change.path);
    if (
      hashFile(safePath(path.join(bundle, "source"), change.path)) !==
      change.sourceHash
    )
      throw new Error("패키지 변경 감지 " + change.path);
  }
  const backup = path.join(bundle, "before-apply");
  if (fs.existsSync(backup)) throw new Error("이미 반영을 시도한 패키지입니다");
  fs.mkdirSync(backup, { recursive: true });
  const applied = [];
  try {
    for (const change of changes) {
      const target = safePath(targetRoot, change.path);
      const saved = safePath(backup, change.path);
      if (fs.existsSync(target)) {
        fs.mkdirSync(path.dirname(saved), { recursive: true });
        fs.copyFileSync(target, saved);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      applied.push(change);
      fs.copyFileSync(
        safePath(path.join(bundle, "source"), change.path),
        target,
      );
    }
  } catch (error) {
    const restorationErrors = [];
    for (const change of applied.reverse()) {
      const target = safePath(targetRoot, change.path);
      const saved = safePath(backup, change.path);
      try {
        if (fs.existsSync(saved)) fs.copyFileSync(saved, target);
        else fs.rmSync(target, { force: true });
      } catch (restoreError) {
        restorationErrors.push(restoreError);
      }
    }
    if (restorationErrors.length)
      throw new AggregateError(
        [error, ...restorationErrors],
        "반영 실패 후 일부 파일의 수동 복구가 필요합니다. before-apply를 확인하세요.",
      );
    throw error;
  }
  recordApplied(ledger, bundle, changes);
  return changes.length;
}

function main() {
  const [command, argument] = process.argv.slice(2);
  const target = path.resolve(
    process.env.ONTOLOGY_CHECKOUT || path.join(project, "../Ontology"),
  );
  const captured = readJSON(manifest);
  if (command === "verify") {
    console.log("로컬 보존본", verifyBaseline(baseline), "파일 검증");
    const production = path.join(integration, "baselines/production-20261214");
    if (fs.existsSync(path.join(production, "manifest.json")))
      console.log("운영 화면 보존본", verifyBaseline(production), "파일 검증");
    const entries = sourceEntries(source, captured.files);
    for (const entry of entries)
      if (!hashFile(safePath(source, entry.path)))
        throw new Error("개발 파일 누락 " + entry.path);
    console.log("개발 원본", entries.length, "파일 확인");
    return;
  }
  if (command === "apply") {
    if (!argument) throw new Error("검증한 반영 패키지 경로가 필요합니다");
    console.log(
      "로컬 Ontology 반영",
      applyPackage(path.resolve(argument), target),
      "파일",
    );
    return;
  }
  const entries = sourceEntries(source, captured.files);
  const output = path.join(
    project,
    ".cache/ontology-handoff",
    new Date().toISOString().replace(/[:.]/g, "-"),
  );
  const changes =
    command === "prepare"
      ? prepare(entries, source, target, output)
      : planChanges(entries, source, target);
  if (!["prepare", "status"].includes(command))
    throw new Error("status | verify | prepare | apply <패키지>");
  console.log(
    JSON.stringify(
      {
        target,
        same: changes.filter((c) => c.action === "same").length,
        copy: changes.filter((c) => c.action === "copy").map((c) => c.path),
        conflict: changes
          .filter((c) => c.action === "conflict")
          .map((c) => c.path),
      },
      null,
      2,
    ),
  );
  if (command === "prepare") console.log("검토용 패키지", output);
}
module.exports = {
  appliedVersions,
  normalizedHash,
  planChanges,
  prepare,
  applyPackage,
  verifyBaseline,
  safePath,
  sourceEntries,
};
if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
