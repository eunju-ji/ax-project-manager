import { expect, it, vi } from 'vitest';
import { redirect } from 'next/navigation';
import AxManagerPage from './page';

vi.mock('@/lib/auth/session', () => ({ getSession: async () => null }));
vi.mock('@/apps/ax-project-manager', () => ({ default: () => null }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(() => { throw new Error('redirect'); }),
}));

it.each([
  ['admin', '/ax-manager?view=admin'],
  ['accounts', '/ax-manager?view=accounts'],
  ['sheet', '/ax-manager?view=sheet'],
  [undefined, '/ax-manager'],
  ['unknown', '/ax-manager'],
] as const)('returns signed-out visitors to the requested manager view %s', async (view, target) => {
  await expect(AxManagerPage({ searchParams: { view } })).rejects.toThrow('redirect');
  expect(redirect).toHaveBeenLastCalledWith('/signin?from=' + encodeURIComponent(target));
});

it('preserves the selected admin project across sign-in', async () => {
  await expect(AxManagerPage({ searchParams: { view: 'admin', project: 'P-123' } })).rejects.toThrow('redirect');
  expect(redirect).toHaveBeenLastCalledWith('/signin?from=' + encodeURIComponent('/ax-manager?view=admin&project=P-123'));
});
