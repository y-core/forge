import { chmodSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";

import type { AtomicWriteMode } from "./types";

const OWNER_ONLY_FILE = 0o600;

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as { code?: string }).code === "ESRCH";
  }
}

function sweepStaleTemps(path: string): void {
  const dir = dirname(path);
  const prefix = `.${basename(path)}.forge-`;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix) || !entry.endsWith(".tmp")) continue;
    const pid = entry.slice(prefix.length, -".tmp".length);
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid || !processGone(Number(pid))) continue;
    rmSync(join(dir, entry), { force: true });
  }
}

function keepMode(temp: string, path: string): void {
  try {
    chmodSync(temp, statSync(path).mode);
  } catch {
    // Not every filesystem permits chmod, and a new file has no mode to keep; the content matters more than the mode.
  }
}

/** Writes `content` to `path` atomically, through a same-directory temp file renamed into place, under the mode policy `mode` names. @internal */
export function writeFileAtomic(path: string, content: string, mode: AtomicWriteMode): void {
  if (mode === "owner-only") sweepStaleTemps(path);
  const temp = join(dirname(path), `.${basename(path)}.forge-${process.pid}.tmp`);
  try {
    rmSync(temp, { force: true });
    if (mode === "owner-only") writeFileSync(temp, content, { encoding: "utf-8", mode: OWNER_ONLY_FILE });
    else {
      writeFileSync(temp, content, "utf-8");
      keepMode(temp, path);
    }
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
