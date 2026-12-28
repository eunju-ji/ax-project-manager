"use strict";
const path = require("node:path");
const { createRequire } = require("node:module");

function loadPreviewShell() {
  const source = path.resolve(__dirname, "../os-integration/local/source/src");
  const host = process.env.ONTOLOGY_CHECKOUT || path.resolve(__dirname, "../../Ontology");
  const hostRequire = createRequire(path.join(host, "package.json"));
  const esbuild = hostRequire("esbuild");
  const build = esbuild.buildSync({
    absWorkingDir: host,
    stdin: {
      contents:
        "import {createRoot} from 'react-dom/client'; import Manager from '@/apps/ax-project-manager/index'; createRoot(document.getElementById('app')).render(<Manager/>);",
      resolveDir: host,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    outdir: "out",
    entryNames: "shell",
    jsx: "automatic",
    nodePaths: [path.join(host, "node_modules")],
    alias: {
      "@/core/store/osStore": path.join(__dirname, "preview-desktop.mjs"),
      "@": source,
    },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const assets = new Map(
    build.outputFiles.map((file) => [
      "/" + path.basename(file.path),
      file.contents,
    ]),
  );
  function loadSource(name) {
    const file = path.join(source, "lib/ax-manager", name);
    const compiled = esbuild.transformSync(
      require("node:fs").readFileSync(file, "utf8"),
      { loader: "ts", format: "cjs" },
    );
    const target = { exports: {} };
    new Function("module", "exports", "require", compiled.code)(
      target,
      target.exports,
      createRequire(file),
    );
    return target.exports;
  }
  const { projectSheet, nativeTabs, tabNames } = loadSource(
    "autoSheetProjection.ts",
  );
  const { collectionReport, reportTitle, reportHeaders } = loadSource(
    "collectionReport.ts",
  );
  const columns = (labels) => labels.map((label, index) => ({ index, label }));
  function sheet(ledger, through) {
    const projected = projectSheet(ledger);
    return tabNames
      .map((name) => ({
        name,
        columns: columns(nativeTabs[name]),
        rows: projected[name].map((row) =>
          row.cells.map((value) => String(value ?? "")),
        ),
      }))
      .concat({
        name: reportTitle,
        columns: columns(reportHeaders),
        rows: collectionReport(ledger, through).map((row) => row.map(String)),
      });
  }
  return { assets, sheet };
}

function previewHtml(notice, editable, persistent) {
  const origin = String(notice).replace(
    /[&<>]/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char],
  );
  const storage = !editable
    ? "읽기 전용"
    : persistent
      ? "변경 사항은 이 컴퓨터에 저장됩니다."
      : "변경 사항은 서버를 재시작하면 초기화됩니다.";
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AX 프로젝트 관리장 · 로컬</title>
<style>*{box-sizing:border-box}body{height:100dvh;display:flex;flex-direction:column;margin:0;font:14px system-ui}#app{min-height:0;flex:1}.preview-notice{flex:none;margin:0;padding:4px 12px;background:#f1f4f7;color:#374151;font:12px/1.4 system-ui;overflow-wrap:anywhere}</style>
<link rel="stylesheet" href="/shell.css"></head><body><p class="preview-notice"><strong>로컬 미리보기</strong> · ${origin} · ${storage}</p><div id="app"></div><script src="/preview-links.js"></script><script src="/shell.js"></script></body></html>`;
}
// Read the board's current projection so a removed source or changed task cannot reuse an older permission.
function permittedPlanLink(a, projects) {
  const drawer = a.closest('.drawer-plan-evidence')?.closest('#task-drawer[data-task]');
  if (!drawer) return false;
  const url = new URL(a.href);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const sharedDocument = (url.hostname === 'docs.google.com' && /^\/(document|spreadsheets|presentation)\/d\//.test(url.pathname)) ||
    (url.hostname === 'drive.google.com' && (/^\/file\/d\//.test(url.pathname) || (url.pathname === '/open' && url.searchParams.has('id'))));
  if (!sharedDocument && url.hostname !== 'github.com') return false;
  return projects.some(p => {
    const t = p.tasks.find(t => t.id === drawer.dataset.task);
    return t?.plannedReasonSourceId && t.planReferenceIds?.includes(t.plannedReasonSourceId) &&
      p.files.some(f => f.id === t.plannedReasonSourceId && f.availability === 'available' && f.url === url.href);
  });
}
function linkGuard(openPlanSources = false) {
  return `const permitPreviewPlanLink = ${openPlanSources ? permittedPlanLink.toString() : '() => false'};
function disableExternalLinks() {
  for (const a of document.querySelectorAll('a[href]')) {
    if (a.getAttribute('href') === '/' && a.getAttribute('aria-label') === 'OS 바탕화면') {
      a.setAttribute('href', '/preview-desktop');
      continue;
    }
    if (new URL(a.href, location.href).origin === location.origin) continue;
    if (a.closest('.drawer-plan-evidence') && typeof AX_DATA !== 'undefined' &&
        permitPreviewPlanLink(a, AX_DATA.projects)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      continue;
    }
    a.removeAttribute('href');
    a.setAttribute('aria-disabled', 'true');
    a.title = '로컬 미리보기에서는 외부 링크를 열 수 없습니다.';
  }
}
new MutationObserver(disableExternalLinks).observe(document.documentElement, {childList:true,subtree:true,attributes:true,attributeFilter:['href']});
disableExternalLinks();`;
}
module.exports = { loadPreviewShell, previewHtml, linkGuard };
