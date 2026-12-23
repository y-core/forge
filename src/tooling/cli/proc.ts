import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import type { CaptureResult, RunOutcome, SpawnOutcome, SpawnSync, StreamCapture, ToolHints } from "./types";

const defaultSpawn: SpawnSync = (command, args, options) => spawnSync(command, args, { ...options, encoding: "utf-8" });

function spawnDeadline(timeoutMs: number | undefined): { timeout: number; killSignal: "SIGKILL" } | Record<string, never> {
  return timeoutMs === undefined ? {} : { timeout: timeoutMs, killSignal: "SIGKILL" };
}

/** Quotes a value for a POSIX shell. @internal */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Idempotently inserts `dir` at the front of `process.env.PATH`. */
export function insertPath(dir: string): void {
  if (!dir || !existsSync(dir)) return;
  if ((process.env.PATH ?? "").split(delimiter).includes(dir)) return;
  process.env.PATH = `${dir}${delimiter}${process.env.PATH ?? ""}`;
}

/** True when `cmd args` exits 0, with its output discarded. */
export function isCommandRunnable(cmd: string, args: readonly string[], spawn: SpawnSync = defaultSpawn): boolean {
  return spawn(cmd, [...args], { stdio: "ignore", env: process.env }).status === 0;
}

/** True when `cmd --version` exits 0 — i.e. the tool is present and runnable. */
export function hasTool(cmd: string, spawn: SpawnSync = defaultSpawn): boolean {
  return isCommandRunnable(cmd, ["--version"], spawn);
}

/** Asserts every tool is present, throwing `<cmd> not found — <hint>` on the first missing one. */
export function requireTools(tools: ToolHints, spawn: SpawnSync = defaultSpawn): void {
  for (const [cmd, hint] of Object.entries(tools)) {
    if (!hasTool(cmd, spawn)) throw new Error(`${cmd} not found — ${hint}`);
  }
}

/** Spawns `cmd args` with inherited stdio, returning how it exited without throwing. */
export function runUnchecked(
  cmd: string,
  args: string[],
  opts?: { cwd?: string; env?: typeof process.env; timeoutMs?: number },
  spawn: SpawnSync = defaultSpawn,
): RunOutcome {
  const r = spawn(cmd, args, {
    stdio: "inherit",
    env: opts?.env ?? process.env,
    ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    ...spawnDeadline(opts?.timeoutMs),
  });
  return { code: r.status ?? 1, exited: typeof r.status === "number" && !r.error, spawnError: r.error?.message };
}

/** Spawns `cmd args` with inherited stdio, returning 0 or throwing naming the command and exit code. */
export function run(cmd: string, args: string[], opts?: { cwd?: string; timeoutMs?: number }, spawn: SpawnSync = defaultSpawn): number {
  const outcome = runUnchecked(cmd, args, opts, spawn);
  if (outcome.code !== 0) {
    const reason = outcome.spawnError === undefined ? "" : `: ${outcome.spawnError}`;
    throw new Error(`\`${cmd} ${args.join(" ")}\` failed (exit ${outcome.code})${reason}`);
  }
  return outcome.code;
}

/** Spawns `cmd args`, buffering its combined output and returning the exit code without throwing. */
export function capture(
  cmd: string,
  args: string[],
  opts?: { cwd?: string; env?: typeof process.env; timeoutMs?: number },
  spawn: SpawnSync = defaultSpawn,
): CaptureResult {
  // One temp-file fd for both streams keeps them interleaved; `stdio: "pipe"` yields two independent buffers and loses the order.
  const dir = mkdtempSync(join(tmpdir(), "forge-capture-"));
  const file = join(dir, "output");
  const fd = openSync(file, "w");
  const started = Date.now();
  try {
    let r: SpawnOutcome;
    try {
      r = spawn(cmd, args, {
        stdio: ["ignore", fd, fd],
        env: opts?.env ?? process.env,
        ...(opts?.cwd ? { cwd: opts.cwd } : {}),
        ...spawnDeadline(opts?.timeoutMs),
      });
    } finally {
      closeSync(fd);
    }
    const reason = r.error ? `${r.error.message}\n` : "";
    return { code: r.status ?? 1, output: readFileSync(file, "utf-8") + reason, ms: Date.now() - started };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Spawns `cmd args` and returns its exit code and stdout as raw bytes, for output whose byte offsets matter, without throwing. */
export function captureBytes(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: typeof process.env; maxBuffer?: number; input?: string | Uint8Array },
): { code: number; stdout: Uint8Array } {
  const r = spawnSync(cmd, args, {
    stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    env: opts.env ?? process.env,
    ...(opts.input === undefined ? {} : { input: opts.input }),
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    ...(opts.maxBuffer === undefined ? {} : { maxBuffer: opts.maxBuffer }),
  });
  const stdout = typeof r.stdout === "string" ? new TextEncoder().encode(r.stdout) : r.stdout;
  return { code: r.error ? 1 : (r.status ?? 1), stdout: stdout ?? new Uint8Array() };
}

/** Spawns `cmd args` with stdout and stderr captured apart, returning the exit code without throwing. */
export function captureStreams(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: typeof process.env; timeoutMs?: number; maxBuffer?: number; input?: string },
  spawn: SpawnSync = defaultSpawn,
): StreamCapture {
  const r = spawn(cmd, args, {
    ...(opts.input === undefined ? { stdio: ["ignore", "pipe", "pipe"] } : { stdio: ["pipe", "pipe", "pipe"], input: opts.input }),
    encoding: "utf-8",
    env: opts.env ?? process.env,
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    ...(opts.maxBuffer === undefined ? {} : { maxBuffer: opts.maxBuffer }),
    ...spawnDeadline(opts.timeoutMs),
  });
  const reason = r.error ? `${r.error.message}\n` : "";
  return { code: r.status ?? 1, exited: typeof r.status === "number" && !r.error, stdout: r.stdout ?? "", stderr: `${r.stderr ?? ""}${reason}` };
}
