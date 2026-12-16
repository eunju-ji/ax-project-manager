// Route bundles and the scheduler share a Node process. PostgreSQL remains the durable queue.
const host = process as NodeJS.Process & { axManagerWake?: () => void };

export function wakeManagerSync() {
  host.axManagerWake?.();
}

export function registerManagerWake(wake: () => void) {
  if (host.axManagerWake) return false;
  host.axManagerWake = wake;
  return true;
}
