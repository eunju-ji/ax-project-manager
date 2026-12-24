"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { lintText } = require("../../scripts/ux-lint.cjs");
const rules = [{ id: "typo", pattern: "시현" }];

test("finds a rule only inside Korean string literals and JSX text", () => {
  const text = [
    "const a = '시현 영상';",
    "// 시현 in a comment",
    "<summary>시현 영상</summary>",
    "const id = 'sihyeon';",
  ].join("\n");
  assert.deepEqual(
    lintText(text, rules).map((f) => f.line),
    [1, 3],
  );
});
test("ignores strings without Korean text", () => {
  assert.equal(lintText("const s = 'HTTP 403';", [{ id: "http", pattern: "HTTP" }]).length, 0);
});
test("reads JSX text that wraps across lines or follows an expression", () => {
  const text = ["<p>", "  시현 영상", "</p>", "<p>{n}건 시현</p>", "/* 시현 */", "<!-- 시현 -->"].join("\n");
  assert.deepEqual(
    lintText(text, rules).map((f) => f.line),
    [1, 4],
  );
});
test("keeps quotes inside templates from breaking later strings", () => {
  const text = "const t = `it's ${x}`;\nconst s = '시현';";
  assert.deepEqual(lintText(text, rules).map((f) => f.line), [2]);
});
