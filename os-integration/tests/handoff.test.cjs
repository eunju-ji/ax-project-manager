"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
// Tests never record into this PC's real application ledger.
process.env.AX_HANDOFF_LEDGER = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), "ax-ledger-")),
  "applied.json",
);
const {
  planChanges,
  prepare,
  applyPackage,
  adopt,
  safePath,
  sourceEntries,
} = require("../../scripts/ontology-handoff.cjs");
const { createPreview } = require("../../scripts/manager-preview.cjs");
const relative = "public/ax-manager/manager.js";
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ax-handoff-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source"),
    target = path.join(root, "target");
  for (const folder of [source, target])
    fs.mkdirSync(path.dirname(path.join(folder, relative)), {
      recursive: true,
    });
  fs.writeFileSync(path.join(source, relative), "new");
  fs.writeFileSync(path.join(target, relative), "old");
  return {
    root,
    source,
    target,
    entries: [{ path: relative, sha256: hash("old") }],
  };
}

test("preparation leaves Ontology intact and explicit application copies the reviewed version", (t) => {
  const f = setup(t),
    output = path.join(f.root, "bundle");
  prepare(f.entries, f.source, f.target, output);
  assert.equal(fs.readFileSync(path.join(f.target, relative), "utf8"), "old");
  fs.writeFileSync(path.join(f.source, relative), "unreviewed change");
  assert.equal(applyPackage(output, f.target), 1);
  assert.equal(fs.readFileSync(path.join(f.target, relative), "utf8"), "new");
  assert.equal(
    fs.readFileSync(path.join(output, "before-apply", relative), "utf8"),
    "old",
  );
});
test("a separate Ontology edit prevents preparation", (t) => {
  const f = setup(t);
  fs.writeFileSync(path.join(f.target, relative), "coworker edit");
  assert.throws(
    () => prepare(f.entries, f.source, f.target, path.join(f.root, "bundle")),
    /별도로 수정/,
  );
  assert.equal(
    fs.readFileSync(path.join(f.target, relative), "utf8"),
    "coworker edit",
  );
});
test("failure before a new file is created restores earlier overwritten files", (t) => {
  const f = setup(t),
    output = path.join(f.root, "bundle");
  const extra = "public/ax-manager/new.js";
  fs.writeFileSync(path.join(f.source, extra), "new file");
  prepare(sourceEntries(f.source, f.entries), f.source, f.target, output);
  const original = fs.copyFileSync;
  const failingSource = path.join(output, "source", extra);
  t.mock.method(fs, "copyFileSync", (from, to, ...args) => {
    if (from === failingSource) throw new Error("simulated disk failure");
    return original(from, to, ...args);
  });
  assert.throws(() => applyPackage(output, f.target), /simulated disk failure/);
  assert.equal(fs.readFileSync(path.join(f.target, relative), "utf8"), "old");
  assert.equal(fs.existsSync(path.join(f.target, extra)), false);
});
test("drift after preparation prevents all writes", (t) => {
  const f = setup(t),
    output = path.join(f.root, "bundle");
  prepare(f.entries, f.source, f.target, output);
  fs.writeFileSync(path.join(f.target, relative), "later edit");
  assert.throws(() => applyPackage(output, f.target), /준비 후/);
  assert.equal(
    fs.readFileSync(path.join(f.target, relative), "utf8"),
    "later edit",
  );
});
test("tampered packages and repeated applications are rejected", (t) => {
  const f = setup(t),
    output = path.join(f.root, "bundle");
  prepare(f.entries, f.source, f.target, output);
  fs.writeFileSync(path.join(output, "source", relative), "tampered");
  assert.throws(() => applyPackage(output, f.target), /패키지 변경/);
  fs.writeFileSync(path.join(output, "source", relative), "new");
  applyPackage(output, f.target);
  assert.throws(() => applyPackage(output, f.target));
});
test("new managed files are included and missing files cannot implicitly delete Ontology files", (t) => {
  const f = setup(t);
  const extra = "public/ax-manager/new.js";
  fs.writeFileSync(path.join(f.source, extra), "new file");
  const entries = sourceEntries(f.source, f.entries);
  assert.equal(
    planChanges(entries, f.source, f.target).find((row) => row.path === extra)
      .action,
    "copy",
  );
  fs.rmSync(path.join(f.source, relative));
  assert.throws(() => planChanges(entries, f.source, f.target), /누락/);
});
test("secret paths, traversal and unrelated OS paths are rejected", (t) => {
  const f = setup(t);
  for (const name of ["../auth.json", ".env", "auth.json", "key.pem"])
    assert.throws(() => safePath(f.source, name));
  assert.throws(
    () =>
      planChanges(
        [{ path: "src/apps/ai-news/index.tsx", sha256: null }],
        f.source,
        f.target,
      ),
    /범위 밖/,
  );
});
test("adopting the current Ontology copies lets later source changes through", (t) => {
  const f = setup(t),
    ledger = path.join(f.root, "applied.json");
  fs.writeFileSync(path.join(f.target, relative), "new");
  const entries = [{ path: relative, sha256: null }];
  assert.equal(adopt(entries, f.source, f.target, ledger), 1);
  fs.writeFileSync(path.join(f.source, relative), "newer");
  assert.equal(planChanges(entries, f.source, f.target, appliedVersions(ledger))[0].action, "copy");
  assert.equal(planChanges(entries, f.source, f.target, () => new Set())[0].action, "conflict");
});
test("the preview serves synthetic data and rejects writes", async (t) => {
  {
    const server = createPreview("local");
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const origin = "http://127.0.0.1:" + server.address().port;
      assert.equal(
        (await fetch(origin + "/ax-manager/index.html")).status,
        200,
      );
      const data = await (await fetch(origin + "/api/ax-manager/work")).json();
      assert.equal(data.projects[0].name, "공유 드라이브 이관");
      assert.equal(data.demoAsOf, "2026-12-14");
      assert.equal(
        (await fetch(origin + "/api/ax-manager/work", { method: "POST" }))
          .status,
        405,
      );
      assert.equal(
        (await fetch(origin + "/api/ax-manager/accounts/connect")).status,
        404,
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
});

const { appliedVersions, normalizedHash } = require("../../scripts/ontology-handoff.cjs");
const none = () => new Set();
test("a target that differs only in line endings is unchanged", (t) => {
  const f = setup(t);
  fs.writeFileSync(path.join(f.source, relative), "a\nb\n");
  fs.writeFileSync(path.join(f.target, relative), "a\r\nb\r\n");
  assert.equal(planChanges(f.entries, f.source, f.target, none)[0].action, "same");
});
test("a target holding an earlier handed-off version can be updated", (t) => {
  const f = setup(t);
  fs.writeFileSync(path.join(f.target, relative), "earlier\r\n");
  const known = () => new Set([normalizedHash(Buffer.from("earlier\n"))]);
  assert.equal(planChanges(f.entries, f.source, f.target, known)[0].action, "copy");
  assert.equal(planChanges(f.entries, f.source, f.target, none)[0].action, "conflict");
});
test("an applied package lets the next source change through but not a foreign edit", (t) => {
  const f = setup(t),
    ledger = path.join(f.root, "applied.json");
  prepare(f.entries, f.source, f.target, path.join(f.root, "b1"));
  applyPackage(path.join(f.root, "b1"), f.target, ledger);
  fs.writeFileSync(path.join(f.source, relative), "newer");
  const known = appliedVersions(ledger);
  assert.equal(planChanges(f.entries, f.source, f.target, known)[0].action, "copy");
  fs.writeFileSync(path.join(f.target, relative), "coworker edit");
  assert.equal(planChanges(f.entries, f.source, f.target, known)[0].action, "conflict");
});
test("an older handed-off version restored in Ontology counts as a separate edit", (t) => {
  const f = setup(t),
    ledger = path.join(f.root, "applied.json");
  prepare(f.entries, f.source, f.target, path.join(f.root, "b1"));
  applyPackage(path.join(f.root, "b1"), f.target, ledger);
  fs.writeFileSync(path.join(f.source, relative), "v2");
  const known = appliedVersions(ledger);
  assert.equal(planChanges(f.entries, f.source, f.target, known)[0].action, "copy");
  prepare(f.entries, f.source, f.target, path.join(f.root, "b2"), appliedVersions(ledger));
  applyPackage(path.join(f.root, "b2"), f.target, ledger);
  // Ontology goes back to the first applied version ("new") after v2 was applied.
  fs.writeFileSync(path.join(f.target, relative), "new");
  fs.writeFileSync(path.join(f.source, relative), "v3");
  assert.equal(planChanges(f.entries, f.source, f.target, appliedVersions(ledger))[0].action, "conflict");
});
test("binary files are compared byte for byte", () => {
  const a = Buffer.from([0, 13, 10, 1]);
  const b = Buffer.from([0, 10, 1]);
  assert.notEqual(normalizedHash(a), normalizedHash(b));
  assert.equal(normalizedHash(Buffer.from("x\r\ny")), normalizedHash(Buffer.from("x\ny")));
});
