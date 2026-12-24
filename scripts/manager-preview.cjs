"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { safePath } = require("./ontology-handoff.cjs");

const fixturePath = path.join(
  __dirname,
  "fixtures",
  "manager-weekly-sample.json",
);
// Plan check and waiting (대기) cases: --fixture plan-check. Edits stay in memory.
const fixtures = {
  "plan-check": path.join(__dirname, "fixtures", "manager-plan-check-sample.json"),
};
const {
  loadPreviewShell,
  previewHtml,
  linkGuard,
} = require("./preview-shell.cjs");
const { createHash, randomUUID } = require("node:crypto");
const {
  makeView,
} = require("../os-integration/local/source/src/lib/ax-manager/upstream/server/core/view.cjs");
const {
  correct,
} = require("../os-integration/local/source/src/lib/ax-manager/upstream/server/core/correction.cjs");

// Synthetic ledger -> the same makeView the OS API uses (ADR 2026-12-14).
// --ledger <file> shows a judged ledger (for example a local measurement) instead of the fixture.
const readFixture = (file = fixturePath) =>
  JSON.parse(fs.readFileSync(file, "utf8"));
// --edit views as a workspace admin by default (project management); --role member tests a member.
function sampleView(
  ledger = readFixture(),
  editable = false,
  role = "admin",
  synthetic = true,
) {
  // Like the OS API: classification questions are listed separately, never echoed in reviews.
  const view = makeView({
    ...ledger,
    reviews: (ledger.reviews || []).filter((r) => r.kind !== "classification"),
  });
  const questions = ledger.previewReviews || {};
  const settledClosures = new Set((ledger.reviews || [])
    .filter(r => ["close-project", "plan-check"].includes(r.question_kind) && r.status === "decided")
    .map(r => r.review_id));
  return {
    ...view,
    role: editable ? role : "viewer",
    isExample: false,
    viewerConnected: editable,
    correctionReady: editable,
    version: "synthetic-preview",
    demoAsOf: ledger.demoAsOf || view.demoAsOf,
    demoNotice: ledger.demoNotice || "합성 데이터",
    connectedPersonIds: Array.isArray(ledger.workspacePersons)
      ? ledger.workspacePersons.map((m) => m.person_id)
      : view.correctionData.persons
          .filter((person) => synthetic || person.connected)
          .map((person) => person.id),
    classificationReviews: (questions.classificationReviews || [])
      .filter(r => !settledClosures.has(r.id)),
    worklogReviewIds: questions.worklogReviewIds || {},
  };
}

// Edits use the OS correction rules. Only an explicit --ledger file persists them.
function createPreview(
  variant,
  { editable = false, ledgerPath, fixture, role = "admin", connected = false, openPlanSources = false } = {},
) {
  if (!["admin", "member"].includes(role))
    throw new Error("--role은 admin 또는 member입니다");
  if (fixture && !fixtures[fixture])
    throw new Error("--fixture는 " + Object.keys(fixtures).join(", ") + " 중 하나입니다");
  let ledger = readFixture(ledgerPath || (fixture && fixtures[fixture]));
  if (ledgerPath && connected) {
    ledger.demoNotice ||= "로컬 원장";
  }
  if (variant !== "local") throw new Error("미리보기는 local 화면만 지원합니다");
  const root = path.resolve(__dirname, "../os-integration/local/source/public/ax-manager");
  const shell = connected ? loadPreviewShell() : null;
  function json(request, response, data) {
    const body = JSON.stringify(data);
    const etag =
      '"' + createHash("sha256").update(body).digest("base64url") + '"';
    response.setHeader("ETag", etag);
    if (request.headers["if-none-match"] === etag)
      return response.writeHead(304).end();
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(body);
  }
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
          ledger.workspacePersons?.[0]?.person_id ||
            ledger.persons[0].person_id,
          randomUUID(),
          new Date().toISOString(),
          false,
          role,
          editable,
        );
        // --ledger file acts as the database: an edit survives a restart.
        if (ledgerPath) {
          const tmp = ledgerPath + "." + randomUUID() + ".tmp";
          try {
            fs.writeFileSync(tmp, JSON.stringify(out.dataset), {
              flag: "wx",
              mode: 0o600,
            });
            fs.renameSync(tmp, ledgerPath);
          } finally {
            fs.rmSync(tmp, { force: true });
          }
        }
        ledger = out.dataset;
        response.end(JSON.stringify(out.result));
      } catch (error) {
        response.statusCode = error.status || 400;
        response.end(
          JSON.stringify({ error: error.code || "invalid_correction" }),
        );
      }
    });
  }
  return http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (shell) {
      const host = request.headers.host || "";
      if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host))
        return response.writeHead(403).end();
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; frame-ancestors 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; object-src 'none'; base-uri 'none'",
      );
      if (
        request.method !== "GET" &&
        request.headers.origin !== "http://" + host
      )
        return response.writeHead(403).end();
      const workspaceId = url.searchParams.get("workspaceId");
      if (
        url.pathname === "/api/ax-manager/work" &&
        workspaceId !== null &&
        workspaceId !== "preview"
      )
        return response.writeHead(404).end();
      if (request.method === "GET") {
        if (url.pathname === "/preview-desktop")
          return response.writeHead(302, { Location: "http://127.0.0.1:3000/" }).end();
        const destination = request.headers["sec-fetch-dest"];
        const embedded =
          destination === "iframe" ||
          (!destination && url.searchParams.has("ui"));
        if (
          url.pathname === "/" ||
          (url.pathname === "/ax-manager/index.html" && !embedded)
        ) {
          const view = url.searchParams.get("view");
          const target = new URL("/ax-manager", url);
          if (["accounts", "admin", "sheet"].includes(view))
            target.searchParams.set("view", view);
          const project = url.searchParams.get("project");
          if (
            view === "admin" &&
            project &&
            ledger.projects.some((p) => p.project_id === project)
          )
            target.searchParams.set("project", project);
          return response
            .writeHead(302, { Location: target.pathname + target.search })
            .end();
        }
        if (url.pathname === "/ax-manager")
          return response
            .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
            .end(
              previewHtml(
                ledger.demoNotice || "합성 데이터",
                editable,
                Boolean(ledgerPath),
              ),
            );
        if (url.pathname === "/preview-links.js")
          return response
            .writeHead(200, {
              "Content-Type": "text/javascript; charset=utf-8",
            })
            .end(linkGuard(variant === "local" && Boolean(ledgerPath) && openPlanSources));
        if (shell.assets.has(url.pathname))
          return response
            .writeHead(200, {
              "Content-Type": url.pathname.endsWith(".css")
                ? "text/css"
                : "text/javascript",
            })
            .end(shell.assets.get(url.pathname));
        if (url.pathname === "/api/ax-manager/work" && !workspaceId)
          return json(request, response, {
            workspaces: [
              {
                id: "preview",
                name: "AX팀",
                role: editable ? role : "viewer",
                hasTeamAccount: true,
                isExample: false,
              },
            ],
          });
        if (
          url.pathname === "/api/ax-manager/work" &&
          url.searchParams.get("view") === "sheet"
        ) {
          const through = url.searchParams.get("through");
          if (through !== null && !/^[1-9]\d{0,8}$/.test(through))
            return response.writeHead(400).end();
          try {
            return json(
              request,
              response,
              shell.sheet(ledger, through ? Number(through) : undefined),
            );
          } catch {
            return response.writeHead(500).end();
          }
        }
        if (
          ["/api/ax-manager/accounts", "/api/ax-manager/github"].includes(
            url.pathname,
          )
        )
          return json(request, response, {
            configured: false,
            osEmail: "",
            accounts: [],
          });
      }
    }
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
      return json(
        request,
        response,
        sampleView(ledger, editable, role, !ledgerPath),
      );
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
      if (shell && url.pathname === "/ax-manager/index.html")
        return response.end(
          fs
            .readFileSync(file, "utf8")
            .replace(
              "</head>",
              '<script src="/preview-links.js"></script></head>',
            ),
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
  const fixtureAt = process.argv.indexOf("--fixture");
  const fixture = fixtureAt > 0 ? process.argv[fixtureAt + 1] : undefined;
  const port = Number(process.env.PORT || 8771);
  const server = createPreview(variant, {
    editable,
    ledgerPath,
    fixture,
    role,
    connected: true,
    openPlanSources: process.argv.includes("--open-plan-sources"),
  });
  server.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () =>
    console.log(variant + " 화면 미리보기 http://127.0.0.1:" + port),
  );
}
