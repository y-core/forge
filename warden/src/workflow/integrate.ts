import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { env as processEnv } from "node:process";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import {
  blobs,
  changedFiles,
  commitOf,
  git,
  gitWithEnv,
  gitWithInput,
  isAncestor,
  mainWorktree,
  nulSplit,
  runCheck,
  treeOf,
  type WorkflowEnv,
} from "./git";
import { withMainLock } from "./lock";
import { commitMessageFault, refuseMessage } from "./message";
import type { CleanItem, CleanReport } from "./push";
import { integratedRef, type RecordedScope, reviewedScope, reviewRef, type ReviewedTask, scopeFiles, taskId } from "./scope";
import { checkedOutAt, removeReviewWorktree, removeTaskBranch, removeTaskWorktree } from "./tidy";

/** A reviewed task to land on `dev`, and the subject of the one commit that lands it. @public */
export interface IntegrateOptions {
  readonly task: ReviewedTask;
  /** The task's ledger summary. */
  readonly subject: string;
  /** How many times the merge is rebuilt when `dev` moves under it; defaults to 3. */
  readonly attempts?: number;
  /** How long the landing waits for another holder of the main lock before it refuses. */
  readonly lockWaitMs?: number;
}

/** What one integration did to `dev`, and the clean that followed. @public */
export interface IntegrateReport {
  readonly id: string;
  /** `dev` before the integration. */
  readonly previous: string;
  /** Where the integration left `dev`: the landing commit, or its unchanged tip when it already held the change. */
  readonly dev: string;
  /** The commit that landed the task; absent when `dev` already held its change. */
  readonly commit?: string;
  readonly tree: string;
  /** The task's files that `dev` also changed since the scope's base, so the merge combined both. */
  readonly overlap: readonly string[];
  readonly clean: CleanReport;
}

/** A task landed on `dev`: the commit its integrated ref names, that commit's subject, and its reviewed tip. @public */
export interface IntegratedTask {
  readonly id: string;
  readonly commit: string;
  readonly subject: string;
  readonly tip: string;
}

const DEV = "refs/heads/dev";
const ATTEMPTS = 3;

interface Merged {
  readonly tree: string;
  readonly overlap: readonly string[];
  /** The scope's files, at the paths the review read them. */
  readonly files: readonly string[];
}

// Renames stay undetected, so a task's edit to a file dev moved conflicts at the reviewed path instead of landing at a path nobody reviewed.
/** The three-way merge of `tip` onto `dev` from `base`: the merged tree and the conflicted paths. @internal */
export function mergeTree(cwd: string, base: string, dev: string, tip: string): Result<{ tree: string; conflicts: string[] }, string> {
  const args = ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", "-X", "no-renames", `--merge-base=${base}`, dev, tip];
  const run = spawnSync("git", args, { cwd, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 });
  if (run.error !== undefined) return err(`git ${args.join(" ")} did not start: ${run.error.message}`);
  if (run.status !== 0 && run.status !== 1) return err(`git ${args.join(" ")} failed (exit ${String(run.status)}): ${(run.stderr ?? "").trim()}`);
  const [tree = "", ...conflicts] = nulSplit(run.stdout ?? "");
  return ok({ tree, conflicts: run.status === 1 ? conflicts : [] });
}

// Only the scope's files are taken from the merged tree, so every other file stays at dev's blob whatever the branch holds.
function pathTree(cwd: string, dev: string, merged: string, files: readonly string[]): Result<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "forge-workflow-integrate-"));
  const index = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    const read = gitWithEnv(cwd, index, "read-tree", dev);
    if (!read.ok) return read;
    const listed = git(cwd, "--literal-pathspecs", "ls-tree", "-r", "-z", "--full-tree", merged, "--", ...files);
    if (!listed.ok) return listed;
    const entries = nulSplit(listed.data);
    const kept = new Set(entries.map((entry) => entry.slice(entry.indexOf("\t") + 1)));
    const gone = files.filter((path) => !kept.has(path));
    if (gone.length > 0) {
      const removed = gitWithEnv(cwd, index, "--literal-pathspecs", "update-index", "--force-remove", "--", ...gone);
      if (!removed.ok) return removed;
    }
    if (entries.length > 0) {
      const run = spawnSync("git", ["update-index", "-z", "--index-info"], {
        cwd,
        env: { ...processEnv, ...index },
        encoding: "utf-8",
        input: entries.map((entry) => `${entry}\0`).join(""),
      });
      if (run.status !== 0) return err(`git update-index --index-info failed: ${(run.stderr ?? "").trim()}`);
    }
    return gitWithEnv(cwd, index, "write-tree");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function merge(cwd: string, scope: RecordedScope, dev: string): Result<Merged, string> {
  const files = scopeFiles(cwd, scope);
  if (!files.ok) return files;
  const merged = mergeTree(cwd, scope.base, dev, scope.tip);
  if (!merged.ok) return merged;
  const inScope = new Set(files.data);
  const conflicts = merged.data.conflicts.filter((path) => scope.paths.length === 0 || inScope.has(path));
  if (conflicts.length > 0) return err(`${scope.id} conflicts with dev on ${conflicts.join(", ")}`);
  const onDev = changedFiles(cwd, scope.base, dev);
  if (!onDev.ok) return onDev;
  const overlap = onDev.data.filter((path) => inScope.has(path));
  if (scope.paths.length === 0) return ok({ tree: merged.data.tree, overlap, files: files.data });
  const tree = pathTree(cwd, dev, merged.data.tree, files.data);
  return tree.ok ? ok({ tree: tree.data, overlap, files: files.data }) : tree;
}

/** The scope's files whose blob on `dev` is not the one the review read at `tip`, a file dev lacks included. */
function unheld(cwd: string, tip: string, dev: string, files: readonly string[]): Result<string[], string> {
  const reviewed = blobs(cwd, tip, files);
  if (!reviewed.ok) return reviewed;
  const held = blobs(cwd, dev, files);
  if (!held.ok) return held;
  return ok(files.filter((path) => reviewed.data.get(path) !== held.data.get(path)));
}

function cleanIntegrated(cwd: string, id: string): CleanReport {
  const main = mainWorktree(cwd);
  const at = main.ok ? main.data : resolve(cwd);
  const top = git(cwd, "rev-parse", "--show-toplevel");
  const here = top.ok ? top.data : cwd;
  const items: CleanItem[] = [removeReviewWorktree(at, id), ...removeTaskWorktree(at, here, id, DEV), removeTaskBranch(at, id, DEV)];
  return { items, green: items.every((entry) => entry.state !== "attention") };
}

type Landing = { readonly landed: true; readonly commit?: string; readonly dev: string } | { readonly landed: false; readonly why: string };

function land(env: WorkflowEnv, options: IntegrateOptions, scope: RecordedScope, previous: string, merged: Merged): Result<Landing, string> {
  const { cwd } = env;
  const id = scope.id;
  const devTree = treeOf(cwd, previous);
  if (!devTree.ok) return devTree;
  if (merged.tree === devTree.data) {
    const missing = unheld(cwd, scope.tip, previous, merged.files);
    if (!missing.ok) return missing;
    if (missing.data.length > 0)
      return err(`${id} would leave dev unchanged, yet dev does not hold the reviewed ${missing.data.join(", ")}; rebase task/${id} onto dev`);
    const marked = git(cwd, "update-ref", "-m", `integrate: ${id} already on dev`, integratedRef(id), previous);
    return marked.ok ? ok({ landed: true, dev: previous }) : marked;
  }
  const commit = gitWithInput(cwd, `${options.subject}\n`, "commit-tree", merged.tree, "-p", previous, "-F", "-");
  if (!commit.ok) return commit;
  const checked = runCheck(env, commit.data);
  if (!checked.ok) return err(`the merged tree is red — ${checked.error}`);
  return withMainLock(
    cwd,
    (): Result<Landing, string> => {
      const moved = git(cwd, "update-ref", "-m", `integrate: ${id}`, DEV, commit.data, previous);
      if (!moved.ok) return ok({ landed: false, why: moved.error });
      const marked = git(cwd, "update-ref", "-m", `integrate: ${id}`, integratedRef(id), commit.data);
      return marked.ok
        ? ok({ landed: true, commit: commit.data, dev: commit.data })
        : err(`dev took ${commit.data.slice(0, 8)}, but ${marked.error}`);
    },
    { ...(options.lockWaitMs === undefined ? {} : { waitMs: options.lockWaitMs }), ...(env.log === undefined ? {} : { log: env.log }) },
  );
}

/** Lands a reviewed task on `dev` as one commit of its merged tree, with the given subject, once the task check is green on it; a refusal moves nothing. @public */
export function integrate(env: WorkflowEnv, options: IntegrateOptions): Result<IntegrateReport, string> {
  const { cwd } = env;
  const say = env.log ?? ((line: string) => console.log(line));
  const id = taskId(options.task.id);
  if (!id.ok) return id;
  const fault = commitMessageFault(cwd, options.subject);
  if (fault !== undefined) return err(`not integrated — ${refuseMessage(fault)}`);
  const scope = reviewedScope(cwd, options.task);
  if (!scope.ok) return err(`not integrated — ${scope.error}`);
  const holder = checkedOutAt(cwd, DEV)[0];
  if (holder !== undefined)
    return err(`not integrated — dev is checked out at ${holder}, so moving it would change that worktree's files; switch it off dev first`);
  const attempts = options.attempts ?? ATTEMPTS;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const previous = commitOf(cwd, DEV);
    if (!previous.ok) return err("not integrated — there is no dev; run the workspace command to make it");
    const merged = merge(cwd, scope.data, previous.data);
    if (!merged.ok) return err(`not integrated — ${merged.error}`);
    const landed = land(env, options, scope.data, previous.data, merged.data);
    if (!landed.ok) return err(`not integrated — ${landed.error}`);
    if (!landed.data.landed) {
      say(`${id.data}: dev moved while the merge was checked (${landed.data.why}) — attempt ${attempt} of ${attempts}`);
      continue;
    }
    return ok({
      id: id.data,
      previous: previous.data,
      dev: landed.data.dev,
      ...(landed.data.commit === undefined ? {} : { commit: landed.data.commit }),
      tree: merged.data.tree,
      overlap: merged.data.overlap,
      clean: cleanIntegrated(cwd, id.data),
    });
  }
  return err(`not integrated — dev moved during each of ${attempts} attempt(s); run integrate again`);
}

/** Every task whose integrated ref names a commit in `upstream..x`, with that commit's subject and the task's reviewed tip. @internal */
export function integratedTasks(cwd: string, upstream: string, x: string): Result<IntegratedTask[], string> {
  const listed = git(cwd, "for-each-ref", "--format=%(refname) %(objectname)", "refs/integrated/");
  if (!listed.ok) return listed;
  const tasks: IntegratedTask[] = [];
  for (const line of listed.data.split("\n").filter((entry) => entry !== "")) {
    const [ref = "", commit = ""] = line.split(" ");
    if (!isAncestor(cwd, commit, x) || isAncestor(cwd, commit, upstream)) continue;
    const id = ref.slice("refs/integrated/".length);
    const tip = git(cwd, "rev-parse", "--verify", "--quiet", reviewRef(id));
    if (!tip.ok) return err(`${id} is integrated at ${commit.slice(0, 8)} but ${reviewRef(id)} names nothing`);
    const subject = git(cwd, "log", "-1", "--format=%s", commit);
    if (!subject.ok) return subject;
    tasks.push({ id, commit, subject: subject.data, tip: tip.data });
  }
  return ok(tasks);
}
