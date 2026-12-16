import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from './route';

const { admin, choices, provision } = vi.hoisted(() => ({
  admin: vi.fn(),
  choices: vi.fn(),
  provision: vi.fn(),
}));
vi.mock('@/lib/auth/admin', () => ({ getServerAdminContext: admin }));
vi.mock('@/lib/ax-manager/workspaceSetup', () => ({
  listSetupChoices: choices,
  provisionWorkspace: provision,
}));
const id = 'a66b059f-68ae-42d1-a01c-c6fbdcf35cfa';
const origin = 'http://127.0.0.1:3000';
function request(method: string, body?: unknown, requestOrigin = origin) {
  return new NextRequest(origin + '/api/ax-manager/workspace-setup', {
    method,
    headers: { origin: requestOrigin },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
describe('AX team workspace setup', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('NEXTAUTH_URL', origin);
  });
  it('grants workspace setup only to a real OS administrator', async () => {
    admin.mockResolvedValue(null);
    expect((await GET(request('GET'))).status).toBe(403);
    expect((await POST(request('POST', { workspaceId: id }))).status).toBe(403);
    expect(choices).not.toHaveBeenCalled();
    expect(provision).not.toHaveBeenCalled();
  });
  it('rejects cross-site mutations and invalid workspace IDs', async () => {
    admin.mockResolvedValue({ userId: 'user', session: { role: 'admin' } });
    expect(
      (await POST(request('POST', { workspaceId: id }, 'https://elsewhere.invalid'))).status,
    ).toBe(403);
    expect((await POST(request('POST', { workspaceId: 'unknown' }))).status).toBe(400);
    expect(provision).not.toHaveBeenCalled();
  });
  it('uses the current administrator identity and preserves single-workspace conflicts', async () => {
    admin.mockResolvedValue({ userId: 'user', session: { role: 'admin' } });
    choices.mockResolvedValue([{ id, name: 'AX팀' }]);
    expect(await (await GET(request('GET'))).json()).toEqual({
      workspaces: [{ id, name: 'AX팀' }],
    });
    provision.mockResolvedValue({ status: 409, error: 'already bound' });
    expect((await POST(request('POST', { workspaceId: id, userId: 'someone-else' }))).status).toBe(
      409,
    );
    expect(provision).toHaveBeenCalledWith('user', id);
  });
});
