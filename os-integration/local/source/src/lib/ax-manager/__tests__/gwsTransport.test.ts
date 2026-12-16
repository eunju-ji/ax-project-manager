// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { callGwsTool, gwsResource } from '../gwsTransport';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('limits token destinations to a configured secure server', () => {
  vi.stubEnv('AX_MANAGER_GWS_MCP_URL', 'http://remote.invalid/mcp');
  expect(gwsResource).toThrow();
  vi.stubEnv('AX_MANAGER_GWS_MCP_URL', 'https://user:pass@remote.invalid/mcp');
  expect(gwsResource).toThrow();
});

function server(payload: unknown, useEvents: boolean) {
  const methods: string[] = [];
  vi.stubEnv('AX_MANAGER_GWS_MCP_URL', 'https://gws.invalid/mcp');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL, init: RequestInit) => {
      expect(String(url)).toBe('https://gws.invalid/mcp');
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer sample');
      expect(init.redirect).toBe('error');
      if (init.method !== 'POST') return new Response(null, { status: 405 });
      const req = JSON.parse(String(init.body));
      methods.push(req.method);
      if (req.method === 'notifications/initialized') return new Response(null, { status: 202 });
      const initResult = {
        protocolVersion: req.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'gws', version: '1' },
      };
      if (req.method === 'tools/call')
        expect(req.params).toEqual({ name: 'artiws_whoami', arguments: {} });
      const rpc = {
        jsonrpc: '2.0',
        id: req.id,
        result:
          req.method === 'initialize'
            ? initResult
            : { content: [{ type: 'text', text: JSON.stringify(payload) }] },
      };
      return useEvents
        ? new Response('event: message\ndata: ' + JSON.stringify(rpc) + '\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          })
        : Response.json(rpc);
    }),
  );
  return methods;
}

it.each([true, false])(
  'negotiates MCP and reads provider JSON (event stream %s)',
  async (events) => {
    const data = { email: 'user@example.invalid', sub: '123' };
    const methods = server(data, events);
    await expect(callGwsTool('sample', 'artiws_whoami', {})).resolves.toEqual(data);
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
  },
);

it('keeps server diagnostics out of errors and preserves the domain error code', async () => {
  server({ ok: false, code: 'AUTH_REQUIRED', message: 'private body' }, false);
  await expect(callGwsTool('sample', 'artiws_whoami', {})).rejects.toMatchObject({
    code: 'AUTH_REQUIRED',
    message: expect.not.stringContaining('private body'),
  });
});

it('surfaces the authentication status without exposing an HTTP response body', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('private details', { status: 401 })),
  );
  await expect(callGwsTool('sample', 'artiws_whoami', {})).rejects.toMatchObject({
    status: 401,
    code: 'HTTP_401',
    message: expect.not.stringContaining('private'),
  });
});
