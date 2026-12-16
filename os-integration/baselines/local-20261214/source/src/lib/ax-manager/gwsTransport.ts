import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const defaultEndpoint = 'https://gws-work-mcp-qqd4xpqkpa-du.a.run.app/mcp';

/** Only the server operator chooses the OAuth resource and token destination. */
export function gwsResource(): string {
  const url = new URL(process.env.AX_MANAGER_GWS_MCP_URL || defaultEndpoint);
  const loopback =
    process.env.NODE_ENV !== 'production' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    url.protocol === 'http:';
  if (
    (url.protocol !== 'https:' && !loopback) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('GWS MCP 서버 주소가 올바르지 않습니다.');
  return url.href;
}

export class GwsError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly payload?: unknown,
  ) {
    super(`GWS MCP 요청을 처리하지 못했습니다 (${code}).`);
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>;
}

export async function callGwsTool(
  access: string,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (!access) throw new GwsError('AUTH_REQUIRED', 401);
  const endpoint = gwsResource();
  const deadline = AbortSignal.timeout(30_000);
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: {
      headers: { Authorization: 'Bearer ' + access },
      redirect: 'error',
      cache: 'no-store',
    },
    reconnectionOptions: {
      maxRetries: 0,
      maxReconnectionDelay: 0,
      initialReconnectionDelay: 0,
      reconnectionDelayGrowFactor: 1,
    },
    fetch: async (url, init) => {
      if (String(url) !== endpoint) throw new GwsError('UNEXPECTED_ENDPOINT');
      const res = await fetch(url, {
        ...init,
        redirect: 'error',
        cache: 'no-store',
        signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
      });
      if (!res.ok) throw new GwsError('HTTP_' + res.status, res.status);
      return res;
    },
  });
  const client = new Client({ name: 'ax-project-manager', version: '1' });
  try {
    await client.connect(transport, { signal: deadline });
    const result = await client.callTool({ name, arguments: args }, undefined, {
      signal: deadline,
    });
    const content = result.content;
    const first = Array.isArray(content) && content[0];
    let payload: unknown = result.structuredContent;
    if (payload === undefined && first?.type === 'text') {
      try {
        payload = JSON.parse(first.text);
      } catch {
        throw new GwsError('INVALID_RESPONSE');
      }
    }
    const dto = record(payload);
    if (
      result.isError ||
      dto?.ok === false ||
      dto?.status === 'ERROR' ||
      dto?.status === 'REJECTED'
    ) {
      const code =
        typeof dto?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(dto.code)
          ? dto.code
          : 'TOOL_ERROR';
      throw new GwsError(code, undefined, payload);
    }
    if (payload === undefined) throw new GwsError('INVALID_RESPONSE');
    return payload;
  } catch (error) {
    if (error instanceof GwsError) throw error;
    throw new GwsError(deadline.aborted ? 'TIMEOUT' : 'CONNECTION_FAILED');
  } finally {
    if (transport.sessionId) await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}
