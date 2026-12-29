import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { isProcessRunning, readPidNamespace } from "../../cf/dev/state-lock";

const PREFIX = "forge-red-proof-";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

function ownPrefix(): string {
  // A pid names a process only within its namespace, and containers may share a temp folder.
  return `${PREFIX}${readPidNamespace()?.replace(/\D/g, "") ?? ""}-`;
}

function mentions(pid: string, dir: string): boolean {
  try {
    return readFileSync(`/proc/${pid}/environ`, "utf-8").includes(dir);
  } catch {
    // It ended first, or belongs to another user.
    return false;
  }
}

/** Kills each process whose environment names `dir`, as a test's own detached child outlives the test's process group; it finds none where there is no `/proc`. @internal */
export function killStrays(dir: string): void {
  if (!existsSync("/proc")) return;
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid || !mentions(pid, dir)) continue;
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {
      // It ended first.
    }
  }
}

function removeScratch(dir: string): void {
  killStrays(dir);
  rmSync(dir, { recursive: true, force: true });
}

/** Removes each scratch folder whose owning process is gone, with what still runs in it, as a killed run leaves one. @internal */
export function sweepScratch(): void {
  const prefix = ownPrefix();
  for (const entry of readdirSync(tmpdir())) {
    if (!entry.startsWith(prefix)) continue;
    const [pid] = entry.slice(prefix.length).split("-");
    if (isProcessRunning(Number(pid))) continue;
    try {
      removeScratch(join(tmpdir(), entry));
    } catch {
      // It belongs to another user.
    }
  }
}

/** Runs `body` with a temp folder removed however it ends; an interrupt aborts the signal, and ends the process once the folder is gone. @internal */
export async function withScratch<T>(body: (dir: string, signal: AbortSignal) => Promise<T>): Promise<T> {
  sweepScratch();
  const interrupt = new AbortController();
  let received: (typeof SIGNALS)[number] | undefined;
  const handlers = SIGNALS.map((name) => {
    const handler = (): void => {
      received = name;
      interrupt.abort();
    };
    return { name, handler };
  });
  for (const { name, handler } of handlers) process.on(name, handler);
  const dir = mkdtempSync(join(tmpdir(), `${ownPrefix()}${process.pid}-`));
  try {
    return await body(dir, interrupt.signal);
  } finally {
    removeScratch(dir);
    for (const { name, handler } of handlers) process.off(name, handler);
    if (received !== undefined) process.kill(process.pid, received);
  }
}
