import { mkdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import process from "node:process";

import { v } from "../../../validation/validation";
import { CliError } from "../../cli/errors";
import { claimTakeoverMutex, renameIfPresent } from "../takeover-mutex";
import type { TakeoverMutexFiles } from "../types";
import { startStateHeartbeat } from "./state-heartbeat";
import type { StateLockDeps, StateLockHolder } from "./types";

/** How long a tests state lock may go without a refresh before it is taken over as left behind. @internal */
export const STATE_LOCK_STALE_MS = 20_000;

/** How long a takeover mutex may stand before it is cleared as left by a taker that crashed. @internal */
export const STATE_TAKEOVER_STALE_MS = 10_000;

const StateLockRecordSchema = v.strictObject({
  host: v.string(),
  pidNamespace: v.nullable(v.string()),
  pid: v.pipe(v.number(), v.integer(), v.minValue(1)),
  port: v.pipe(v.number(), v.integer()),
  origin: v.string(),
  startedAt: v.pipe(v.number(), v.finite()),
});

type StateLockRecord = v.InferOutput<typeof StateLockRecordSchema>;

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

function parseRecord(text: string | null): StateLockRecord | null {
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const result = v.safeParse(StateLockRecordSchema, parsed);
  return result.success ? result.output : null;
}

function modifiedAt(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

function createExclusive(path: string, text: string): boolean {
  try {
    writeFileSync(path, text, { encoding: "utf-8", flag: "wx" });
    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  }
}

/** The pid namespace this process runs in, `null` where there is no `/proc`. @internal */
export function readPidNamespace(): string | null {
  try {
    return readlinkSync("/proc/self/ns/pid");
  } catch {
    return null;
  }
}

/** This process as a tests state lock holder: its host, pid namespace and pid. @internal */
export function currentStateLockHolder(): StateLockHolder {
  return { host: hostname(), pidNamespace: readPidNamespace(), pid: process.pid };
}

/** Whether a process with `pid` exists on this machine, counting one this process may not signal. @internal */
export function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) !== "ESRCH";
  }
}

const iso = (ms: number): string => new Date(ms).toISOString();

function heldError(label: string, record: StateLockRecord | null, modified: number): CliError {
  const holder =
    record === null
      ? `unreadable lock, modified ${iso(modified)}`
      : `port ${record.port}, origin ${record.origin}, pid ${record.pid} on host ${record.host}, started ${iso(record.startedAt)}`;
  return new CliError(
    "invalid-args",
    `\`${label}\` is held by another \`forge cf dev --tests\` (${holder}): stop that server or wait for it to exit, then run again. Its lock, \`${label}.lock\`, is taken over once its process is gone or it goes ${STATE_LOCK_STALE_MS / 1000} s without a refresh`,
  );
}

function judgeHeld(path: string, label: string, now: number, holder: StateLockHolder, isRunning: (pid: number) => boolean): string | null {
  const text = readText(path);
  const modified = modifiedAt(path);
  if (text === null || modified === null) return null;
  const record = parseRecord(text);
  const sameMachine = record !== null && record.host === holder.host && record.pidNamespace === holder.pidNamespace;
  const stale = now - modified >= STATE_LOCK_STALE_MS || (sameMachine && !isRunning(record.pid));
  if (!stale) throw heldError(label, record, modified);
  return text;
}

function refuseHeld(path: string, label: string, at: number): never {
  throw heldError(label, parseRecord(readText(path)), modifiedAt(path) ?? at);
}

const mutexFiles: TakeoverMutexFiles = {
  readText,
  mtime: modifiedAt,
  createExclusive,
  rename: renameIfPresent,
  remove: (path) => rmSync(path, { force: true }),
};

function takeOver(path: string, label: string, body: string, at: number, holder: StateLockHolder, isRunning: (pid: number) => boolean): void {
  const mutex = `${path}.takeover`;
  if (!claimTakeoverMutex(mutexFiles, { mutex, body, at, staleMs: STATE_TAKEOVER_STALE_MS })) refuseHeld(path, label, at);
  try {
    const judged = judgeHeld(path, label, at, holder, isRunning);
    if (readText(mutex) !== body) refuseHeld(path, label, at);
    if (judged !== null && readText(path) === judged) rmSync(path, { force: true });
    if (!createExclusive(path, body)) refuseHeld(path, label, at);
  } finally {
    if (readText(mutex) === body) rmSync(mutex, { force: true });
  }
}

const TRAPPED_SIGNALS = ["SIGINT", "SIGTERM"] as const;

/** Holds SIGINT and SIGTERM off this process until the returned call, so a blocking spawn returns and its `finally` runs instead of the process dying. @internal */
export function trapStopSignals(): () => void {
  const hold = (): void => {};
  for (const signal of TRAPPED_SIGNALS) process.on(signal, hold);
  return () => {
    for (const signal of TRAPPED_SIGNALS) process.off(signal, hold);
  };
}

/** Holds `stateDir` for one `forge cf dev --tests` run through `<stateDir>.lock`, refusing while a live run holds it, and returns the release. @internal */
export function acquireStateLock(
  stateDir: string,
  label: string,
  served: { readonly port: number; readonly origin: string },
  deps: StateLockDeps = {},
): () => void {
  const now = deps.now ?? Date.now;
  const holder = (deps.holder ?? currentStateLockHolder)();
  const isRunning = deps.isRunning ?? isProcessRunning;
  const heartbeat = deps.heartbeat ?? startStateHeartbeat;
  const trapSignals = deps.trapSignals ?? trapStopSignals;
  const path = `${stateDir}.lock`;
  const at = now();
  const body = `${JSON.stringify({
    host: holder.host,
    pidNamespace: holder.pidNamespace,
    pid: holder.pid,
    port: served.port,
    origin: served.origin,
    startedAt: at,
  })}\n`;
  mkdirSync(dirname(path), { recursive: true });
  if (!createExclusive(path, body)) takeOver(path, label, body, at, holder, isRunning);
  const stop = heartbeat(path);
  const untrap = trapSignals();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    stop();
    if (readText(path) === body) rmSync(path, { force: true });
    untrap();
  };
}
