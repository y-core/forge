import { mkdirSync, readdirSync } from "node:fs";
import { dirname } from "node:path";

import { worktreeCommonGitPath } from "../cli/worktree";
import { removeQuietly, writeRecord } from "./receipt";
import type { VerifiedCommit } from "./types";

// `hooks/pre-push.sh` reads this directory by the same name.
const VERIFIED_DIR = "forge-verified";

function recordPath(cwd: string, commit: string): string | undefined {
  return worktreeCommonGitPath(cwd, `${VERIFIED_DIR}/${commit}`);
}

/** Records that the whole `push` gate passed on `commit`, in the git directory every work tree shares; `false` when nothing was written. */
export function recordVerifiedCommit(cwd: string, commit: string, record: VerifiedCommit): boolean {
  const path = recordPath(cwd, commit);
  if (path === undefined) return false;
  try {
    mkdirSync(dirname(path), { recursive: true });
  } catch {
    return false;
  }
  return writeRecord(path, record);
}

/** The commits that hold a record of {@link recordVerifiedCommit}. @internal */
export function readVerifiedCommits(cwd: string): ReadonlySet<string> {
  try {
    return new Set(readdirSync(worktreeCommonGitPath(cwd, VERIFIED_DIR) ?? ""));
  } catch {
    // No push gate has passed here yet, or `cwd` is in no work tree.
    return new Set();
  }
}

/** Withdraws the record of `commit`, leaving every other commit's; `false` when it may still stand. */
export function withdrawVerifiedCommit(cwd: string, commit: string): boolean {
  const path = recordPath(cwd, commit);
  return path === undefined || removeQuietly(path);
}
