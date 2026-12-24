import { join } from "node:path";
import process from "node:process";

import { claimTakeoverMutex } from "../../cf/takeover-mutex";
import type { TakeoverMutexFiles } from "../../cf/types";
import { CliError } from "../../cli/errors";
import type { DbIo, Home } from "../types";

/** How long a lock file is believed before it is treated as left behind by a dead process. @internal */
export const APPLY_LOCK_TTL_MS = 60 * 60 * 1000;

/** @internal */
export function applyLockPath(home: Pick<Home, "dir">): string {
  return join(home.dir, ".forge", "db-apply.lock");
}

interface ApplyLock {
  pid: number;
  startedAt: number;
  verb: string;
}

const UNNAMED_HOLDER = "forge db command";

/** How long a takeover mutex may stand before it is cleared as left by a taker that crashed. @internal */
export const APPLY_TAKEOVER_STALE_MS = 10_000;

function parseLock(text: string): ApplyLock | null {
  try {
    const parsed = JSON.parse(text) as Partial<ApplyLock>;
    // A Date holds fewer instants than a number does, and the refusal prints this one.
    if (typeof parsed.startedAt !== "number" || Number.isNaN(new Date(parsed.startedAt).getTime())) return null;
    // The verb is printed to a terminal, so a file holding anything but plain words names no holder.
    const verb = typeof parsed.verb === "string" && /^[a-z][a-z ]*$/.test(parsed.verb) ? parsed.verb : UNNAMED_HOLDER;
    return { pid: typeof parsed.pid === "number" ? parsed.pid : 0, startedAt: parsed.startedAt, verb };
  } catch {
    return null;
  }
}

function readLock(io: DbIo, path: string): ApplyLock | null {
  try {
    return parseLock(io.readText(path));
  } catch {
    return null;
  }
}

function readTextOrNull(io: DbIo, path: string): string | null {
  try {
    return io.readText(path);
  } catch (error) {
    if (io.exists(path)) throw error;
    return null;
  }
}

const iso = (ms: number): string => new Date(ms).toISOString();

function heldError(path: string, holder: ApplyLock | null, modified: number): CliError {
  const at = holder === null ? `unreadable lock, modified ${iso(modified)}` : `pid ${holder.pid}, since ${iso(holder.startedAt)}`;
  return new CliError(
    "invalid-args",
    `Another ${holder?.verb ?? UNNAMED_HOLDER} holds ${path} (${at}). Wait for it to finish, or delete that file if the process is gone.`,
  );
}

function heldNow(io: DbIo, path: string, fallback: number): CliError {
  return heldError(path, readLock(io, path), io.mtime(path) ?? fallback);
}

function judgeStale(io: DbIo, path: string, now: number): string | null {
  const text = readTextOrNull(io, path);
  if (text === null) return null;
  const held = parseLock(text);
  if (held !== null && now - held.startedAt < APPLY_LOCK_TTL_MS) throw heldError(path, held, now);
  if (held === null) {
    // A lock that says nothing about itself is dated by the file; an absent one vanished between the read and this stat.
    const modified = io.mtime(path);
    if (modified !== null && now - modified < APPLY_LOCK_TTL_MS) throw heldError(path, null, modified);
  }
  return text;
}

function mutexFiles(io: DbIo): TakeoverMutexFiles {
  return {
    readText: (path) => readTextOrNull(io, path),
    mtime: (path) => io.mtime(path),
    createExclusive: (path, text) => io.createExclusive(path, text),
    rename: (from, to) => io.rename(from, to),
    remove: (path) => io.remove(path),
  };
}

function takeOver(io: DbIo, path: string, body: string, now: number): void {
  const mutex = `${path}.takeover`;
  // While the mutex stands, only its holder judges and replaces a stale lock, so of two takers at most one removes it;
  // a taker whose body is no longer the mutex's lost it to another and goes no further.
  if (!claimTakeoverMutex(mutexFiles(io), { mutex, body, at: now, staleMs: APPLY_TAKEOVER_STALE_MS })) throw heldNow(io, path, now);
  try {
    const judged = judgeStale(io, path, now);
    if (readTextOrNull(io, mutex) !== body) throw heldNow(io, path, now);
    if (judged !== null && readTextOrNull(io, path) === judged) io.remove(path);
    if (!io.createExclusive(path, body)) throw heldNow(io, path, now);
  } finally {
    if (readTextOrNull(io, mutex) === body) io.remove(mutex);
  }
}

/** Claims the right to apply migrations against a home, as the `verb` a refused run is told of, returning the call that gives it back. @internal */
export function acquireApplyLock(io: DbIo, home: Pick<Home, "dir">, verb = "apply"): () => void {
  const path = applyLockPath(home);
  const now = io.now().getTime();
  const body = `${JSON.stringify({ pid: process.pid, startedAt: now, verb })}\n`;
  // Conditional, because a run outliving the TTL has its lock taken over as stale: an unconditional
  // remove would then delete the successor's.
  const release = () => {
    const holder = readLock(io, path);
    if (holder !== null && holder.pid === process.pid && holder.startedAt === now) io.remove(path);
  };

  io.mkdir(join(home.dir, ".forge"));
  if (!io.createExclusive(path, body)) takeOver(io, path, body, now);
  return release;
}
