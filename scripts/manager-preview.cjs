"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { safePath } = require("./ontology-handoff.cjs");

const fixturePath = path.join(__dirname, "fixtures", "manager-weekly-sample.json");
const { randomUUID } = require("node:crypto");
const { makeView } = require(
  "../os-integration/local/source/src/lib/ax-manager/upstream/server/core/view.cjs",
);
const { correct } = require(
  "../os-integration/local/source/src/lib/ax-manager/upstream/server/core/correction.cjs",
);

// Synthetic ledger -> the same makeView the OS API uses (ADR 2026-12-14).
// --ledger <file> shows a judged ledger (for example a local measurement) instead of the fixture.
const readFixture = (file = fixturePath) => JSON.parse(fs.readFileSync(file, "utf8"));
// --edit views as a workspace admin by default (project management); --role member tests a member.
function sampleView(ledger = readFixture(), editable = false, role = "admin") {
  // Like the OS API: classification questions are listed separately, never echoed in reviews.
  const view = makeView({
    ...ledger,
    reviews: (ledger.reviews || []).filter((r) => r.kind !== "classification"),
  });
  const questions = ledger.previewReviews || {};
  return {
    ...view,
    role: editable ? role : "viewer",
    isExample: false,
    viewerConnected: editable,
    correctionReady: editable,
    version: "synthetic-preview",
    demoAsOf: ledger.demoAsOf || "2026-12-14",
    demoNotice: ledger.demoNotice || "합성 데이터",
    connectedPersonIds: ledger.workspacePersons?.length
      ? ledger.workspacePersons.map((m) => m.person_id)
      : ledger.persons.filter((p) => !p.merged_into).map((p) => p.person_id),
    classificationReviews: questions.classificationReviews || [],
    worklogReviewIds: questions.worklogReviewIds || {},
  };
}

// --edit keeps a copy of the synthetic ledger in memory and applies the same correction.cjs
// the OS API uses. Nothing is written to disk; a restart returns to the fixture.
function createPreview(variant, { editable = false, ledgerPath, role = "admin" } = {}) {
  if (!["admin", "member"].includes(role)) throw new Error("--role은 admin 또는 member입니다");
  let ledger = readFixture(ledgerPath);
  if (!["local", "production"].includes(variant))
    throw new Error("local 또는 production을 선택하세요");
  const root = path.resolve(
    __dirname,
    "../os-integration",
    variant === "local"
      ? "local/source/public/ax-manager"
      : "baselines/production-20261214/source/public/ax-manager",
  );
  if (!fs.existsSync(path.join(root, "index.html")))
    throw new Error("선택한 화면 보존본이 없습니다");
  function applyCorrection(request, response) {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 65536) request.destroy();
    });
    request.on("end", () => {
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      try {
        const out = correct(
          ledger,
          JSON.parse(body),
          ledger.workspacePersons?.[0]?.person_id || ledger.persons[0].person_id,
          randomUUID(),
          new Date().toISOString(),
          false,
          role,
        );
        ledger = out.dataset;
        // --ledger file acts as the database: an edit survives a restart.
        if (ledgerPath) fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
        response.end(JSON.stringify(out.result));
      } catch (error) {
        response.statusCode = error.status || 400;
        response.end(JSON.stringify({ error: error.code || "invalid_correction" }));
      }
    });
  }
  return http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (
      editable &&
      request.method === "POST" &&
      url.pathname === "/api/ax-manager/work"
    )
      return applyCorrection(request, response);
    if (request.method !== "GET") return response.writeHead(405).end();
    if (url.pathname === "/")
      return response
        .writeHead(302, {
          Location: "/ax-manager/index.html?workspaceId=preview",
        })
        .end();
    if (url.pathname === "/api/ax-manager/work") {
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      return response.end(JSON.stringify(sampleView(ledger, editable, role)));
    }
    if (url.pathname === "/api/ax-manager/demos") {
      response.setHeader("Content-Type", "application/json");
      return response.end("[]");
    }
    if (!url.pathname.startsWith("/ax-manager/"))
      return response.writeHead(404).end();
    try {
      const file = safePath(
        root,
        decodeURIComponent(url.pathname.slice("/ax-manager/".length)),
      );
      const mime = {
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".png": "image/png",
      }[path.extname(file)];
      if (!mime || !fs.existsSync(file) || !fs.statSync(file).isFile())
        return response.writeHead(404).end();
      response.setHeader(
        "Content-Type",
        mime + (mime.startsWith("text/") ? "; charset=utf-8" : ""),
      );
      response.end(fs.readFileSync(file));
    } catch {
      response.writeHead(404).end();
    }
  });
}

module.exports = { createPreview, sampleView };
if (require.main === module) {
  const variant = process.argv[2] || "local";
  const editable = process.argv.includes("--edit");
  const at = process.argv.indexOf("--ledger");
  const ledgerPath = at > 0 ? path.resolve(process.argv[at + 1]) : undefined;
  const roleAt = process.argv.indexOf("--role");
  const role = roleAt > 0 ? process.argv[roleAt + 1] : "admin";
  const port = Number(process.env.PORT || (variant === "local" ? 8771 : 8772));
  const server = createPreview(variant, { editable, ledgerPath, role });
  server.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () =>
    console.log(variant + " 화면 미리보기 http://127.0.0.1:" + port),
  );
}
