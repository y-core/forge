import { existsSync, renameSync } from "node:fs";

import type { TakeoverMutexClaim, TakeoverMutexFiles } from "./types";

/** Renames a file on disk, replacing whatever is at `to`, and returns false when nothing is at `from`. @internal */
export function renameIfPresent(from: string, to: string): boolean {
  try {
    renameSync(from, to);
    return true;
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "ENOENT" && !existsSync(from)) return false;
    throw error;
  }
}

function removeIfStillJudged(files: TakeoverMutexFiles, mutex: string, judged: string): boolean {
  const aside = `${mutex}.stale-${crypto.randomUUID()}`;
  if (!files.rename(mutex, aside)) return true;
  const moved = files.readText(aside);
  // A taker owns the mutex by its body, as its release does, so a different body is a successor's and goes back.
  // One that cannot go back stays set aside: the successor then finds its body gone from the mutex and refuses.
  if (moved === judged || moved === null || files.createExclusive(mutex, moved)) files.remove(aside);
  return moved === judged;
}

/** Takes the takeover mutex, clearing one older than the crash bound only while it is still the file judged stale, and returns whether it is now held. @internal */
export function claimTakeoverMutex(files: TakeoverMutexFiles, claim: TakeoverMutexClaim): boolean {
  if (files.createExclusive(claim.mutex, claim.body)) return true;
  const text = files.readText(claim.mutex);
  const modified = files.mtime(claim.mutex);
  if (text === null || modified === null) return files.createExclusive(claim.mutex, claim.body);
  if (claim.at - modified < claim.staleMs) return false;
  return removeIfStillJudged(files, claim.mutex, text) && files.createExclusive(claim.mutex, claim.body);
}
