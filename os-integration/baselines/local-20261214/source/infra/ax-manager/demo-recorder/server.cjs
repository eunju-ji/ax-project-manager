'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const origin = 'https://preview.invalid';
const fixture = {
  id: 'demo-pdf',
  name: '시연용 비교 문서',
  fileName: '시연용 비교 문서.pdf',
  source: '시연 자료',
  track: 'pdf',
  send: 'ok',
  size: 1024,
  units: [],
  summary: [],
  tags: [],
};
const sample = {
  '/lab/catalog.json': { files: [fixture] },
  '/lab/questions.json': [],
  '/api/models': { models: [] },
  '/api/runs': [],
  '/api/me': { canRun: false },
};
async function record({ scenario, files }) {
  if (
    !['storage-schema', 'document-selection'].includes(scenario) ||
    !files ||
    typeof files !== 'object'
  )
    throw Error('invalid scenario');
  const schema = scenario === 'storage-schema';
  const entry = schema ? 'storage-schema.html' : 'index.html';
  if (typeof files[entry] !== 'string') throw Error('missing entry');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ax-pr-demo-'));
  let browser;
  try {
    browser = await chromium.launch({
      chromiumSandbox: true,
      channel: process.env.AX_DEMO_BROWSER_CHANNEL || undefined,
    });
    const size = { width: 1280, height: 800 };
    const context = await browser.newContext({
      viewport: size,
      recordVideo: { dir, size },
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      locale: 'ko-KR',
    });
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== origin || req.method() !== 'GET') return route.abort();
      if (Object.hasOwn(sample, url.pathname)) return route.fulfill({ json: sample[url.pathname] });
      const name = url.pathname.slice(1);
      if (!/^[\w-]+\.(?:html|css|js|mjs)$/.test(name) || !Object.hasOwn(files, name))
        return route.fulfill({ status: 404, body: '' });
      const mime = name.endsWith('.html')
        ? 'text/html'
        : name.endsWith('.css')
          ? 'text/css'
          : 'text/javascript';
      const policy =
        "default-src 'none'; script-src " +
        (schema ? "'none'" : "'self'") +
        "; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'";
      return route.fulfill({
        body: files[name],
        contentType: mime + ';charset=utf-8',
        headers: { 'Content-Security-Policy': policy },
      });
    });
    const page = await context.newPage();
    context.on('page', (other) => {
      if (other !== page) void other.close();
    });
    page.setDefaultTimeout(8000);
    await page.goto(origin + '/' + entry + (schema ? '' : '#/data'), {
      waitUntil: 'domcontentloaded',
    });
    if (schema) {
      await page.locator('main h1').waitFor();
      const section = page.locator('main section').nth(1);
      await section.waitFor({ state: 'attached' });
      await page.waitForTimeout(1800);
      await section.scrollIntoViewIfNeeded();
      if (!(await section.locator('h2').isVisible())) throw Error('section missing');
    } else {
      const pick = page
        .locator(
          '[data-id="demo-pdf"][data-act="pick"],[data-id="demo-pdf"][data-act="library-pick"]',
        )
        .first();
      await pick.waitFor();
      await page.waitForTimeout(1800);
      await pick.click();
      await page.locator('.fcard.on').filter({ hasText: fixture.fileName }).waitFor();
    }
    await page.waitForTimeout(2200);
    const recording = page.video();
    await context.close();
    const filename = await recording.path();
    const stat = await fs.stat(filename);
    if (!stat.size || stat.size > 16 * 1024 * 1024) throw Error('recording size');
    return await fs.readFile(filename);
  } finally {
    if (browser) await browser.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
module.exports = { record };
if (require.main === module) {
  let busy = false;
  http
    .createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/render') {
        res.writeHead(404).end();
        return;
      }
      if (busy) {
        res.writeHead(503).end();
        return;
      }
      busy = true;
      try {
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 6 * 1024 * 1024) throw Error('size');
          chunks.push(chunk);
        }
        const bytes = await record(JSON.parse(Buffer.concat(chunks).toString()));
        res
          .writeHead(200, { 'Content-Type': 'video/webm', 'Content-Length': bytes.length })
          .end(bytes);
      } catch {
        res.writeHead(422).end('capture failed');
      } finally {
        busy = false;
      }
    })
    .listen(8080);
}
