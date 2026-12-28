"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const {
  planChanges,
  prepare,
  applyPackage,
  verifyBaseline,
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
test("captured local and production variants retain their original bytes", () => {
  const root = path.resolve(__dirname, "../baselines");
  assert.ok(verifyBaseline(path.join(root, "local-20261214")) > 100);
  assert.equal(verifyBaseline(path.join(root, "production-20261214")), 5);
});
test("both preview variants serve synthetic data and reject writes", async (t) => {
  for (const variant of ["local", "production"]) {
    const server = createPreview(variant);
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

test("retire only an explicitly listed file whose old bytes still match", (t) => {
  const f = setup(t);
  const retired = require("../local/retired.json");
  const [file, sha256] = Object.entries(retired)[0];
  const entry = {path: file, sha256, retired: true};
  const target = path.join(f.target, file);
  assert.equal(planChanges([entry], f.source, f.target)[0].action, "same");
  fs.mkdirSync(path.dirname(target), {recursive:true});
  fs.writeFileSync(target, "independent edit");
  assert.equal(planChanges([entry], f.source, f.target)[0].action, "conflict");
  const bundle = path.join(f.root, "forged");
  fs.mkdirSync(bundle);
  fs.writeFileSync(path.join(bundle, "handoff.json"), JSON.stringify({
    target:f.target, changes:[{path:file,action:"retire",targetHash:hash("independent edit")}]
  }));
  assert.throws(() => applyPackage(bundle, f.target), /제거 대상 불일치/);
  assert.equal(fs.readFileSync(target,"utf8"), "independent edit");
});
