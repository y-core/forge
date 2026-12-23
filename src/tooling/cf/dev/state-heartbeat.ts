import { utimesSync } from "node:fs";
import { isMainThread, Worker, workerData } from "node:worker_threads";

/** How often a held tests state lock is refreshed, well inside `STATE_LOCK_STALE_MS`. @internal */
export const STATE_HEARTBEAT_MS = 5_000;

const HEARTBEAT_KEY = "forgeStateHeartbeat";

interface HeartbeatData {
  readonly path: string;
  readonly intervalMs: number;
}

/** Refreshes `path`'s mtime every `intervalMs` on a worker thread, returning the call that stops it. @internal */
export function startStateHeartbeat(path: string, intervalMs: number = STATE_HEARTBEAT_MS): () => void {
  const worker = new Worker(new URL(import.meta.url), { workerData: { [HEARTBEAT_KEY]: { path, intervalMs } satisfies HeartbeatData } });
  worker.unref();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    void worker.terminate();
  };
}

// Any worker thread may import this module, through the `tooling/cf` barrel too, so only the one started above runs the loop.
const started = (workerData as Readonly<Record<string, HeartbeatData>> | null | undefined)?.[HEARTBEAT_KEY];
if (!isMainThread && started !== undefined) {
  const { path, intervalMs } = started;
  setInterval(() => {
    const at = new Date();
    try {
      utimesSync(path, at, at);
    } catch {
      // A vanished or briefly unreachable lock is retried next tick; only release ends this loop.
    }
  }, intervalMs);
}
