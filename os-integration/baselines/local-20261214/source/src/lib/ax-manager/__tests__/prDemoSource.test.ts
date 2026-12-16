// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { prepareDemo } from '../prDemoSource';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it.each([
  ['+const otherScreen = true', false],
  ['+.fcard.on { outline: solid; }', true],
])('records only a supported changed interaction (%s)', async (patch, expected) => {
  const repo = 'eunju-ji/data_lab';
  const head = 'a'.repeat(40);
  const updated = '2026-12-10T01:00:00Z';
  const endpoint = 'http://demo-recorder:8080/render';
  vi.stubEnv('AX_MANAGER_DEMO_RENDER_URL', endpoint);
  const renderer = vi.fn(() => new Response(new Uint8Array(Buffer.from('1a45dfa300007765626d0000000000','hex'))));
  vi.stubGlobal('fetch', async (request: string, init: RequestInit) => {
    const url = new URL(request);
    if (request === endpoint) {
      expect(new Headers(init.headers).has('Authorization')).toBe(false);
      expect(JSON.parse(String(init.body))).toEqual({ scenario: 'document-selection', files: { 'index.html':'<main></main>' } });
      return renderer();
    }
    expect(url.hostname).toBe('api.github.com');
    if (url.pathname.endsWith('/pulls/2')) return Response.json({ head:{sha:head,repo:{full_name:repo}}, updated_at:updated });
    if (url.pathname.endsWith('/files')) return Response.json([{filename:'ui2/public/style.css',patch,status:'modified'}]);
    if (url.pathname.includes('/contents/')) return Response.json([{name:'index.html',type:'file',sha:head,size:13}]);
    if (url.pathname.includes('/git/blobs/')) return new Response('<main></main>');
    throw new Error('unexpected request');
  });
  const result = await prepareDemo(repo,'pull/2',head+'/'+updated,'fake');
  expect(Boolean(result)).toBe(expected);
  expect(renderer).toHaveBeenCalledTimes(expected?1:0);
});
