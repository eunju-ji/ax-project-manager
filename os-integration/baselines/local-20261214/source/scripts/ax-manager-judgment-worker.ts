import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { classifyWithCodex } from '../src/lib/ax-manager/codexJudgment';
import { promptFor } from '../src/lib/ax-manager/workerPrompts';

async function main() {
  const origin = new URL(process.env.AX_MANAGER_OS_URL || '');
  if (
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    !(
      origin.protocol === 'https:' ||
      (origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))
    )
  ) {
    throw new Error(
      '회사 OS의 HTTPS 주소를 설정하세요. 로컬 시험은 루프백 주소를 사용할 수 있습니다.',
    );
  }
  const token = process.env.AX_MANAGER_WORKER_TOKEN ?? '';
  if (!/^[a-f0-9]{64}$/i.test(token)) throw new Error('판별 서비스 연결 키를 설정하세요.');
  const url = new URL('/api/ax-manager/judgment-worker', origin);
  const cli = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const login = spawnSync(cli, ['login', 'status'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  if (login.status !== 0 || !/logged in using ChatGPT/i.test(login.stdout + ' ' + login.stderr))
    throw new Error('Codex에서 ChatGPT 구독으로 로그인하세요.');
  async function post(body: object) {
    return fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  let backoff = 2000;
  for (;;) {
    try {
      const response = await post({ action: 'claim' });
      if (response.status === 401) throw new Error('pairing');
      if (response.status === 204) {
        backoff = 2000;
        await sleep(4500);
        continue;
      }
      if (!response.ok) throw new Error('unavailable');
      const job = await response.json();
      if (
        typeof job.id !== 'string' ||
        typeof job.records !== 'string' ||
        job.records.length > 160_000 ||
        (job.model !== undefined &&
          (typeof job.model !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/.test(job.model)))
      )
        throw new Error('invalid job');
      // Only bundled prompts run. A kind this worker does not know is reported as failed.
      const prompt = promptFor(job.kind);
      let result: object;
      try {
        if (prompt === null) throw new Error('unknown kind');
        const output = await classifyWithCodex(prompt, job.records, job.model);
        result = { action: 'complete', id: job.id, output, kind: job.kind ?? 'judgment' };
      } catch {
        result = { action: 'failed', id: job.id };
      }
      // Retry a lost response with the same ticket; a stale ticket can never update the ledger.
      for (let attempt = 0; attempt < 3; attempt++) {
        const ack = await post(result).catch(() => null);
        if (ack?.ok || ack?.status === 409) break;
        await sleep(1500);
      }
      backoff = 2000;
    } catch (error) {
      if (error instanceof Error && error.message === 'pairing')
        console.error('OS에서 판별 서비스 연결 키를 승인하지 않았습니다.');
      await sleep(backoff);
      backoff = Math.min(30_000, backoff * 2);
    }
  }
}
main().catch((error: unknown) => {
  console.error(
    error instanceof Error && /^(Codex에서|회사 OS의|판별 서비스 연결 키)/.test(error.message)
      ? error.message
      : '판별 서비스를 시작하지 못했습니다. OS 주소, 연결 키와 Codex 로그인을 확인하세요.',
  );
  process.exitCode = 1;
});
