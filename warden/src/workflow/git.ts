import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";

/** Where a workflow script runs, and the task check it runs on a commit. @public */
export interface WorkflowEnv {
  /** The repository's work tree. */
  readonly cwd: string;
  /** The task check, run on the tree of the commit a step names. Defaults to `bun run verify:unit`. */
  readonly check?: readonly string[];
  /** Receives each progress line; defaults to stdout. */
  readonly log?: (line: string) => void;
  /** Where the check cache is kept; defaults to `<git-dir>/forge-checks`. */
  readonly logDir?: string;
}

/** The task check every script runs unless told otherwise. @public */
export const TASK_CHECK: readonly string[] = ["bun", "run", "verify:unit"];

/** One run of the task check, or the green log a run on the same tree left. @internal */
export interface CheckRun {
  readonly tree: string;
  readonly log: string;
  /** Whether a green log for this tree was reused, so nothing ran. */
  readonly cached: boolean;
}

const BATCH = 500;

/** Runs git in `cwd`, answering its trimmed stdout or a message naming the command and what git said. @internal */
export function git(cwd: string, ...args: string[]): Result<string, string> {
  const run = spawnSync("git", args, { cwd, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 });
  if (run.error !== undefined) return err(`git ${args.join(" ")} did not start: ${run.error.message}`);
  if (run.status !== 0) {
    const said = `${run.stderr ?? ""}${run.stdout ?? ""}`.trim();
    return err(`git ${args.join(" ")} failed (exit ${String(run.status)})${said === "" ? "" : `: ${said}`}`);
  }
  return ok((run.stdout ?? "").trim());
}

/** Feeds `input` to git on stdin, as `git interpret-trailers` takes a message. @internal */
export function gitWithInput(cwd: string, input: string, ...args: string[]): Result<string, string> {
  const run = spawnSync("git", args, { cwd, encoding: "utf-8", input, maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) return err(`git ${args.join(" ")} failed (exit ${String(run.status)}): ${(run.stderr ?? "").trim()}`);
  return ok((run.stdout ?? "").trim());
}

/** Splits git's `-z` output into its entries. @internal */
export function nulSplit(output: string): string[] {
  return output.split("\0").filter((entry) => entry !== "");
}

/** The full sha of the commit `rev` names. @internal */
export function commitOf(cwd: string, rev: string): Result<string, string> {
  return git(cwd, "rev-parse", "--verify", "--quiet", `${rev}^{commit}`);
}

/** The sha of the tree `rev` records. @internal */
export function treeOf(cwd: string, rev: string): Result<string, string> {
  return git(cwd, "rev-parse", "--verify", "--quiet", `${rev}^{tree}`);
}

/** Whether `ancestor` is `descendant` or reachable from it. @internal */
export function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  return git(cwd, "merge-base", "--is-ancestor", ancestor, descendant).ok;
}

/** The paths that differ between two commits, a deletion included, with renames read as a deletion and an addition. @internal */
export function changedFiles(cwd: string, from: string, to: string, paths: readonly string[] = []): Result<string[], string> {
  const listed = git(cwd, "diff", "--name-only", "--no-renames", "-z", from, to, "--", ...paths);
  return listed.ok ? ok(nulSplit(listed.data)) : listed;
}

/** Each of `paths` that `rev` holds, mapped to its blob sha; a path `rev` lacks is absent from the map. @internal */
export function blobs(cwd: string, rev: string, paths: readonly string[]): Result<Map<string, string>, string> {
  const found = new Map<string, string>();
  for (let start = 0; start < paths.length; start += BATCH) {
    const listed = git(cwd, "--literal-pathspecs", "ls-tree", "-r", "-z", "--full-tree", rev, "--", ...paths.slice(start, start + BATCH));
    if (!listed.ok) return listed;
    for (const entry of nulSplit(listed.data)) {
      const tab = entry.indexOf("\t");
      const sha = entry.slice(0, tab).split(" ")[2];
      if (tab !== -1 && sha !== undefined) found.set(entry.slice(tab + 1), sha);
    }
  }
  return ok(found);
}

/** The untracked files git does not ignore, which a check run in this work tree would read as part of the tree. @internal */
export function untrackedFiles(cwd: string): string[] {
  const listed = git(cwd, "ls-files", "--others", "--exclude-standard");
  return listed.ok ? listed.data.split("\n").filter((line) => line !== "") : [];
}

/** Whether the work tree and the index match `HEAD`, ignoring untracked files. @internal */
export function isClean(cwd: string): boolean {
  return git(cwd, "diff", "--quiet").ok && git(cwd, "diff", "--cached", "--quiet").ok;
}

function cacheDir(env: WorkflowEnv): Result<string, string> {
  if (env.logDir !== undefined) return ok(env.logDir);
  const dir = git(env.cwd, "rev-parse", "--absolute-git-dir");
  return dir.ok ? ok(join(dir.data, "forge-checks")) : dir;
}

function cacheEntry(env: WorkflowEnv, tree: string): Result<{ log: string; green: string; command: readonly string[] }, string> {
  const command = env.check ?? TASK_CHECK;
  const dir = cacheDir(env);
  if (!dir.ok) return dir;
  const key = `${tree}-${createHash("sha256").update(command.join("\0")).digest("hex").slice(0, 12)}`;
  return ok({ log: join(dir.data, `${key}.log`), green: join(dir.data, `${key}.ok`), command });
}

/** Whether the task check already ran green on `tree`. @internal */
export function checkedGreen(env: WorkflowEnv, tree: string): boolean {
  const entry = cacheEntry(env, tree);
  return entry.ok && existsSync(entry.data.green);
}

function startingPoint(cwd: string): Result<string[], string> {
  const branch = git(cwd, "symbolic-ref", "--quiet", "--short", "HEAD");
  if (branch.ok) return ok([branch.data]);
  const head = git(cwd, "rev-parse", "HEAD");
  return head.ok ? ok(["--detach", head.data]) : head;
}

function runOnTree(cwd: string, command: readonly string[]): { status: number | null; output: string; failed?: string } {
  const [bin, ...args] = command;
  if (bin === undefined) return { status: null, output: "", failed: "the task check names no command" };
  const run = spawnSync(bin, args, { cwd, encoding: "utf-8", maxBuffer: 256 * 1024 * 1024 });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  return run.error === undefined
    ? { status: run.status, output }
    : { status: null, output, failed: `\`${command.join(" ")}\` did not start: ${run.error.message}` };
}

/** Runs the task check on `rev`'s tree, checking it out detached when `HEAD` holds another, unless a green log for that tree already exists. @internal */
export function runCheck(env: WorkflowEnv, rev: string): Result<CheckRun, string> {
  const { cwd } = env;
  const tree = treeOf(cwd, rev);
  if (!tree.ok) return err(`${rev} names no commit to check`);
  const entry = cacheEntry(env, tree.data);
  if (!entry.ok) return entry;
  const { log, green, command } = entry.data;
  if (existsSync(green)) return ok({ tree: tree.data, log, cached: true });
  if (!isClean(cwd))
    return err(`the work tree has uncommitted changes, so \`${command.join(" ")}\` cannot run on ${rev}'s tree — commit them first`);
  // A run sees every untracked file, but the green log certifies the tree alone; a file nobody added would make that a false green.
  const stray = untrackedFiles(cwd);
  if (stray.length > 0)
    return err(
      `the work tree has untracked files, so \`${command.join(" ")}\` would not run on ${rev}'s tree alone — add or remove ${stray.slice(0, 5).join(", ")}${stray.length > 5 ? ", …" : ""} first`,
    );

  const here = treeOf(cwd, "HEAD");
  const start = here.ok && here.data === tree.data ? undefined : startingPoint(cwd);
  if (start !== undefined && !start.ok) return start;
  if (start !== undefined) {
    const detached = git(cwd, "switch", "--quiet", "--detach", rev);
    if (!detached.ok) return err(`checking ${rev} out to run the check failed — ${detached.error}`);
  }
  let ran: ReturnType<typeof runOnTree>;
  try {
    ran = runOnTree(cwd, command);
  } finally {
    if (start !== undefined) git(cwd, "switch", "--quiet", ...start.data);
  }
  mkdirSync(join(log, ".."), { recursive: true });
  writeFileSync(log, ran.output, "utf-8");
  if (ran.failed !== undefined) return err(ran.failed);
  if (ran.status !== 0) {
    rmSync(green, { force: true });
    const tail = ran.output.trimEnd().split("\n").slice(-15).join("\n");
    return err(`\`${command.join(" ")}\` is red (exit ${String(ran.status)}) — full log at ${log}\n${tail}`);
  }
  writeFileSync(green, `${rev}\n`, "utf-8");
  return ok({ tree: tree.data, log, cached: false });
}
