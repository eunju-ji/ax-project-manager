import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { vi } from 'vitest';
import { POST } from '@/app/api/ax-manager/judgment-worker/route';
import { workerOnline } from '../judgmentRelay';

export async function startLocalJudgmentWorker() {
  const token = randomBytes(32).toString('hex');
  vi.stubEnv('AX_MANAGER_AI_PROVIDER', 'codex-worker');
  vi.stubEnv('AX_MANAGER_WORKER_TOKEN', token);
  const server = createServer(async (req, res) => {
    if (req.url !== '/api/ax-manager/judgment-worker' || req.method !== 'POST') {
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const response = await POST(
        new Request('http://localhost' + req.url, {
          method: 'POST',
          headers: {
            authorization: req.headers.authorization || '',
            'content-length': req.headers['content-length'] || '',
          },
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
      res
        .writeHead(response.status, Object.fromEntries(response.headers.entries()))
        .end(await response.text());
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test listener failed');
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'scripts/ax-manager-judgment-worker.ts'],
    {
      env: {
        ...process.env,
        AX_MANAGER_OS_URL: 'http://127.0.0.1:' + address.port,
        AX_MANAGER_WORKER_TOKEN: token,
      },
      windowsHide: true,
      stdio: 'ignore',
    },
  );
  const stop = () => {
    child.kill();
    server.closeAllConnections();
    server.close();
  };
  for (let i = 0; i < 120; i++) {
    if (workerOnline()) return stop;
    if (child.exitCode !== null) break;
    await sleep(250);
  }
  stop();
  throw new Error('Test PC did not pair with the OS');
}
