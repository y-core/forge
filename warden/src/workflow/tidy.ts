import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { git, isAncestor, mainWorktree, mergeTree, treeOf, worktreeEntries } from "./git";
import type { CleanItem } from "./push";
import { taskId } from "./scope";

const short = (ref: string): string => ref.replace(/^refs\/(?:heads|remotes)\//, "");

/** `git status --porcelain` in `cwd`, or `unreadable` when git cannot say, so a caller reads anything but empty as changed. @internal */
export function porcelain(cwd: string): string {
  const listed = git(cwd, "status", "--porcelain");
  return listed.ok ? listed.data : "unreadable";
}

/** Whether `upstream`, or the `carried` candidate, holds `branch`'s work: it contains the branch, or merging the branch's own change into it from their fork leaves it as it is. @internal */
export function branchHeld(cwd: string, branch: string, upstream: string, carried?: string): boolean {
  if (isAncestor(cwd, branch, upstream)) return true;
  if (carried !== undefined && isAncestor(cwd, branch, carried)) return true;
  const fork = git(cwd, "merge-base", branch, upstream);
  if (!fork.ok) return false;
  const merged = mergeTree(cwd, fork.data, upstream, branch);
  const held = treeOf(cwd, upstream);
  return merged.ok && held.ok && merged.data.conflicts.length === 0 && merged.data.tree === held.data;
}

/** The worktrees that have `ref` checked out. @internal */
export function checkedOutAt(cwd: string, ref: string): string[] {
  const entries = worktreeEntries(cwd);
  return entries.ok ? entries.data.filter((entry) => entry.branch === ref).map((entry) => entry.path) : [];
}

/** The review worktree of task `id`: `<main worktree>-review-<id>` beside the clone's main worktree. @internal */
export function reviewWorktreePath(cwd: string, id: string): Result<string, string> {
  const checked = taskId(id);
  if (!checked.ok) return checked;
  const main = mainWorktree(cwd);
  return main.ok ? ok(join(dirname(main.data), `${basename(main.data)}-review-${id}`)) : main;
}

/** Removes task `id`'s review worktree when it is a clean worktree of this clone. @internal */
export function removeReviewWorktree(cwd: string, id: string): CleanItem {
  const path = reviewWorktreePath(cwd, id);
  if (!path.ok) return { item: `review worktree ${id}`, state: "attention", detail: path.error };
  const item = `review worktree ${path.data}`;
  if (!existsSync(path.data)) return { item, state: "ok", detail: "absent" };
  const registered = worktreeEntries(cwd);
  if (!registered.ok) return { item, state: "attention", detail: registered.error };
  if (!registered.data.some((listed) => resolve(listed.path) === resolve(path.data)))
    return { item, state: "attention", detail: "not a worktree of this clone, left as it is" };
  if (porcelain(path.data) !== "") return { item, state: "attention", detail: "has changes, so it is left as it is" };
  const removed = git(cwd, "worktree", "remove", path.data);
  return removed.ok ? { item, state: "repaired", detail: "removed" } : { item, state: "attention", detail: removed.error };
}

/** Removes each clean worktree of `task/<id>` other than the main one `at`, once `upstream` or `carried` holds the branch; `here` is the worktree the script runs in. @internal */
export function removeTaskWorktree(at: string, here: string, id: string, upstream: string, carried?: string): CleanItem[] {
  const checked = taskId(id);
  if (!checked.ok) return [{ item: `task worktree ${id}`, state: "attention", detail: checked.error }];
  const branch = `task/${id}`;
  return checkedOutAt(at, `refs/heads/${branch}`)
    .filter((path) => resolve(path) !== resolve(at))
    .map((path): CleanItem => {
      const item = `task worktree ${path}`;
      if (porcelain(path) !== "") return { item, state: "attention", detail: "has changes, so it is kept" };
      if (!branchHeld(at, branch, upstream, carried))
        return { item, state: "attention", detail: `its branch holds work ${short(upstream)} does not, so it is kept` };
      const removed = git(at, "worktree", "remove", path);
      if (!removed.ok) return { item, state: "attention", detail: removed.error };
      const moved = resolve(path) === resolve(here) ? `; work continues in ${at}` : "";
      return { item, state: "repaired", detail: `removed${moved}` };
    });
}

/** Deletes `task/<id>` once `upstream` or `carried` holds it and no worktree has it checked out. @internal */
export function removeTaskBranch(at: string, id: string, upstream: string, carried?: string): CleanItem {
  const branch = `task/${id}`;
  const checked = taskId(id);
  if (!checked.ok) return { item: branch, state: "attention", detail: checked.error };
  if (!git(at, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).ok) return { item: branch, state: "ok", detail: "no branch" };
  if (!branchHeld(at, branch, upstream, carried))
    return { item: branch, state: "attention", detail: `holds work ${short(upstream)} does not, so it is kept` };
  if (checkedOutAt(at, `refs/heads/${branch}`).length > 0)
    return { item: branch, state: "attention", detail: "checked out in a worktree, so it is kept" };
  const deleted = git(at, "branch", "--quiet", "-D", branch);
  return deleted.ok
    ? { item: branch, state: "repaired", detail: `deleted, its work is on ${short(upstream)}` }
    : { item: branch, state: "attention", detail: deleted.error };
}
