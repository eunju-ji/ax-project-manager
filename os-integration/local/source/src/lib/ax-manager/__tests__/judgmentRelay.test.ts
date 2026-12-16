// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/ax-manager/judgment-worker/route';
import { requestWorkerJudgment } from '../judgmentRelay';
import { requestModel } from '../autoJudgmentModel';
import { consolidation } from '../consolidate';
import { promptFor } from '../workerPrompts';
import { rules } from '../judgmentRules';
import { consolidateRules } from '../consolidateRules';

const token = 'a'.repeat(64);
async function post(body: object, key = token) {
  const raw = JSON.stringify(body);
  return POST(
    new Request('http://localhost/api/ax-manager/judgment-worker', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-length': String(Buffer.byteLength(raw)) },
      body: raw,
    }),
  );
}
afterEach(() => vi.unstubAllEnvs());
it('accepts the next batch immediately after a long successful judgment', async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv('AX_MANAGER_AI_PROVIDER', 'codex-worker');
    vi.stubEnv('AX_MANAGER_WORKER_TOKEN', token);
    await post({ action: 'claim' });
    const first = requestWorkerJudgment('{}');
    const ticket = await (await post({ action: 'claim' })).json();
    await vi.advanceTimersByTimeAsync(45_000);
    await post({ action: 'complete', id: ticket.id, output: '{}' });
    await first;
    const second = requestWorkerJudgment('{}');
    const next = await (await post({ action: 'claim' })).json();
    await post({ action: 'complete', id: next.id, output: '{}' });
    await expect(second).resolves.toBe('{}');
  } finally {
    vi.useRealTimers();
  }
});
it('releases an interrupted request and lets the OS retry with a new ticket', async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv('AX_MANAGER_AI_PROVIDER', 'codex-worker');
    vi.stubEnv('AX_MANAGER_WORKER_TOKEN', token);
    await post({ action: 'claim' });
    const expired = expect(requestWorkerJudgment('{"records":[]}')).rejects.toMatchObject({
      status: 503,
    });
    const first = await (await post({ action: 'claim' })).json();
    await vi.advanceTimersByTimeAsync(211_000);
    await expired;
    expect((await post({ action: 'complete', id: first.id, output: '{}' })).status).toBe(409);
    expect(() => requestWorkerJudgment('{}')).toThrow();
    await post({ action: 'claim' });
    const retry = requestWorkerJudgment('{}');
    const second = await (await post({ action: 'claim' })).json();
    expect(second.id).not.toBe(first.id);
    await post({ action: 'complete', id: second.id, output: '{}' });
    await expect(retry).resolves.toBe('{}');
  } finally {
    vi.useRealTimers();
  }
});
it('delivers only to the paired PC and accepts a claimed result once', async () => {
  vi.stubEnv('AX_MANAGER_AI_PROVIDER', 'codex-worker');
  vi.stubEnv('AX_MANAGER_WORKER_TOKEN', token);
  expect((await post({ action: 'claim' }, 'wrong')).status).toBe(401);
  expect((await post({ action: 'claim' })).status).toBe(204);
  const pending = requestWorkerJudgment('{"records":[]}', 'test-model');
  const job = await (await post({ action: 'claim' })).json();
  expect(job).toMatchObject({ records: '{"records":[]}', model: 'test-model' });
  expect((await post({ action: 'claim' })).status).toBe(204);
  const complete = { action: 'complete', id: job.id, output: '{}' };
  expect((await post(complete)).status).toBe(204);
  await expect(pending).resolves.toBe('{}');
  expect((await post(complete)).status).toBe(409);
  vi.stubEnv('AX_MANAGER_AI_PROVIDER', 'codex');
  expect((await post({ action: 'claim' })).status).toBe(401);
});
it('carries the ticket kind both ways and rejects a reply for another kind', async () => {
  vi.stubEnv('AX_MANAGER_AI_PROVIDER', 'codex-worker');
  vi.stubEnv('AX_MANAGER_WORKER_TOKEN', token);
  await post({ action: 'claim' });
  const pending = requestWorkerJudgment('{}', undefined, 'consolidate');
  const job = await (await post({ action: 'claim' })).json();
  expect(job).toMatchObject({ kind: 'consolidate', records: '{}' });
  expect(job).not.toHaveProperty('rules');
  expect(
    (await post({ action: 'complete', id: job.id, output: '{}', kind: 'consolidate' })).status,
  ).toBe(204);
  await expect(pending).resolves.toBe('{}');
  const legacy = requestWorkerJudgment('{}');
  const old = await (await post({ action: 'claim' })).json();
  expect(old.kind).toBe('judgment');
  await post({ action: 'complete', id: old.id, output: '{}' });
  await expect(legacy).resolves.toBe('{}');
  expect((await post({ action: 'complete', id: 'x', output: '{}', kind: 'other' })).status).toBe(
    400,
  );
});
it('treats consolidation as unavailable when an old worker replies without the kind', async () => {
  vi.stubEnv('AX_MANAGER_AI_PROVIDER', 'codex-worker');
  vi.stubEnv('AX_MANAGER_WORKER_TOKEN', token);
  await post({ action: 'claim' });
  const pending = requestModel('consolidate', {}, consolidation);
  const job = await (await post({ action: 'claim' })).json();
  expect(job.kind).toBe('consolidate');
  // An old worker runs its judgment prompt and does not echo the kind.
  await post({ action: 'complete', id: job.id, output: '{"actions":[]}' });
  await expect(pending).rejects.toMatchObject({ status: 503 });
});
it('the worker runs only bundled prompts and refuses an unknown kind', () => {
  expect(promptFor(undefined)).toBe(rules);
  expect(promptFor('judgment')).toBe(rules);
  expect(promptFor('consolidate')).toBe(consolidateRules);
  expect(promptFor('other')).toBeNull();
  expect(promptFor('toString')).toBeNull();
});
