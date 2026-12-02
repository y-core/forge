import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { commonDir, git } from "./git";

/** The lock file, in the clone's shared git directory, that lets one process at a time move local `main` or `dev`. @internal */
export const MAIN_LOCK = "forge-main.lock";

/** How long a taker waits for the holder of the main lock to let go before it refuses. @internal */
export const MAIN_LOCK_WAIT_MS = 30_000;

/** How long a main lock is believed before it is treated as left behind. @internal */
export const MAIN_LOCK_TTL_MS = 10 * 60 * 1000;

/** What the main lock file holds: who took it, from which worktree, and when. @internal */
export interface MainLockOwner {
  readonly pid: number;
  readonly host: string;
  readonly worktree: string;
  readonly startedAt: number;
}

/** How long {@link withMainLock} waits, how often it looks, and where it reports a stale lock it broke. @internal */
export interface LockOptions {
  readonly waitMs?: number;
  readonly pollMs?: number;
  readonly log?: (line: string) => void;
}

const POLL_MS = 200;

/** Where the main lock lives: `forge-main.lock` in the git directory every worktree of the clone shares. @internal */
export function mainLockPath(cwd: string): Result<string, string> {
  const dir = commonDir(cwd);
  return dir.ok ? ok(join(dir.data, MAIN_LOCK)) : dir;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
}

function parseOwner(text: string | undefined): MainLockOwner | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = JSON.parse(text) as Partial<MainLockOwner>;
    if (typeof parsed.pid !== "number" || typeof parsed.startedAt !== "number" || !Number.isFinite(parsed.startedAt)) return undefined;
    return {
      pid: parsed.pid,
      host: typeof parsed.host === "string" ? parsed.host : "",
      worktree: typeof parsed.worktree === "string" ? parsed.worktree : "",
      startedAt: parsed.startedAt,
    };
  } catch {
    return undefined;
  }
}

function modifiedAt(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) !== "ESRCH";
  }
}

function isStale(path: string, owner: MainLockOwner | undefined, now: number): boolean {
  if (owner === undefined) {
    const modified = modifiedAt(path);
    return modified !== undefined && now - modified > MAIN_LOCK_TTL_MS;
  }
  return (owner.host === hostname() && !alive(owner.pid)) || now - owner.startedAt > MAIN_LOCK_TTL_MS;
}

function create(path: string, body: string): Result<boolean, string> {
  try {
    writeFileSync(path, body, { encoding: "utf-8", flag: "wx", mode: 0o600 });
    return ok(true);
  } catch (error) {
    if (errorCode(error) === "EEXIST") return ok(false);
    return err(`could not take the lock ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function breakStale(path: string, judged: MainLockOwner | undefined, log: (line: string) => void): void {
  const aside = `${path}.${process.pid}.stale`;
  try {
    renameSync(path, aside);
  } catch {
    return;
  }
  const text = readText(aside);
  const taken = parseOwner(text);
  if (taken !== undefined && taken.startedAt !== judged?.startedAt) {
    if (text !== undefined) create(path, text);
    rmSync(aside, { force: true });
    return;
  }
  rmSync(aside, { force: true });
  log(`broke the stale lock ${path} (${judged === undefined ? "an unreadable lock" : `pid ${judged.pid}`}, gone)`);
}

function attempt(path: string, body: string, log: (line: string) => void): Result<boolean, string> {
  const first = create(path, body);
  if (!first.ok || first.data) return first;
  const held = parseOwner(readText(path));
  if (!isStale(path, held, Date.now())) return ok(false);
  breakStale(path, held, log);
  return create(path, body);
}

function heldBy(path: string): string {
  const owner = parseOwner(readText(path));
  if (owner !== undefined) return `pid ${owner.pid} in ${owner.worktree} since ${new Date(owner.startedAt).toISOString()}`;
  const modified = modifiedAt(path);
  return modified === undefined ? "a lock released just now" : `an unreadable lock, modified ${new Date(modified).toISOString()}`;
}

function release(path: string, owner: MainLockOwner): void {
  const held = parseOwner(readText(path));
  if (held !== undefined && held.pid === owner.pid && held.startedAt === owner.startedAt) rmSync(path, { force: true });
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Runs `run` holding the main lock, waiting up to `waitMs` for another holder and breaking a stale one; the lock is released however `run` ends. @internal */
export function withMainLock<T>(cwd: string, run: () => Result<T, string>, options: LockOptions = {}): Result<T, string> {
  const path = mainLockPath(cwd);
  if (!path.ok) return path;
  const top = git(cwd, "rev-parse", "--show-toplevel");
  const worktree = top.ok ? top.data : cwd;
  const log = options.log ?? ((line: string) => console.log(line));
  const waitMs = options.waitMs ?? MAIN_LOCK_WAIT_MS;
  const pollMs = options.pollMs ?? POLL_MS;
  const start = Date.now();
  for (;;) {
    const owner: MainLockOwner = { pid: process.pid, host: hostname(), worktree, startedAt: Date.now() };
    const taken = attempt(path.data, `${JSON.stringify(owner)}\n`, log);
    if (!taken.ok) return taken;
    if (taken.data) {
      try {
        return run();
      } finally {
        release(path.data, owner);
      }
    }
    const elapsed = Date.now() - start;
    if (elapsed >= waitMs)
      return err(
        `another push or integration holds ${path.data} (${heldBy(path.data)}) — main, dev and origin/main are unchanged; run it again once it finishes`,
      );
    sleep(Math.min(pollMs, waitMs - elapsed));
  }
}
