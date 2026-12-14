"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { safePath } = require("./ontology-handoff.cjs");

function sampleView() {
  const day = "2026-12-14";
  const person = { id: "preview-member", name: "예시 팀원" };
  const task = {
    id: "preview-task",
    title: "화면 구성 검증",
    topic: "기획·설계",
    status: "in_progress",
    owner: person.id,
    ownerId: person.id,
    assignedPersonIds: [person.id],
    planSource: "activity",
    start: day,
    end: "2026-12-18",
    detail: "예시 프로젝트의 화면을 확인합니다.",
    subtasks: [
      {
        id: "preview-work",
        title: "화면 확인",
        owner: person.id,
        ownerId: person.id,
        performedAt: day + "T01:00:00Z",
        summary: "프로젝트와 태스크 화면을 확인했습니다.",
      },
    ],
  };
  return {
    role: "viewer",
    isExample: true,
    viewerConnected: false,
    correctionReady: false,
    version: "synthetic-preview",
    demoAsOf: day,
    demoNotice: "예시 데이터",
    connectedPersonIds: [person.id],
    projects: [
      {
        id: "preview-project",
        name: "예시 프로젝트",
        kind: "core",
        desc: "관리장 화면 검증",
        owner: person.id,
        ownerId: person.id,
        tasks: [task],
        files: [],
        topics: ["기획·설계"],
      },
    ],
    reviews: [],
    classificationReviews: [],
    folders: {},
    worklogReviewIds: {},
    correctionData: { persons: [person], tasks: [], worklogs: [], reviews: [] },
    decisions: [],
    taskStates: [],
  };
}

function createPreview(variant) {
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
  return http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (request.method !== "GET") return response.writeHead(405).end();
    if (url.pathname === "/")
      return response
        .writeHead(302, {
          Location: "/ax-manager/index.html?workspaceId=preview",
        })
        .end();
    if (url.pathname === "/api/ax-manager/work") {
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      return response.end(JSON.stringify(sampleView()));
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
  const port = Number(process.env.PORT || (variant === "local" ? 8771 : 8772));
  const server = createPreview(variant);
  server.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () =>
    console.log(variant + " 화면 미리보기 http://127.0.0.1:" + port),
  );
}
