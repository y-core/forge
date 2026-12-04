import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { env as processEnv } from "node:process";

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
  /** Where the check cache is kept; defaults to `<git-common-dir>/forge-checks`. */
  readonly logDir?: string;
  /** The install run in the check worktree when its tree holds `bun.lock`. Defaults to `bun install --frozen-lockfile`. */
  readonly install?: readonly string[];
  /** Where the throwaway check worktree is made; defaults to the system temp directory. */
  readonly checkTmp?: string;
  /** Where the workspace command makes the clone and its worktrees; defaults to `~/work`. */
  readonly workRoot?: string;
}

/** The task check every script runs unless told otherwise. @public */
export const TASK_CHECK: readonly string[] = ["bun", "run", "verify:unit"];

/** The install a check worktree runs before the check when its tree holds `bun.lock`. @internal */
export const TASK_INSTALL: readonly string[] = ["bun", "install", "--frozen-lockfile"];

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

/** Runs git in `cwd` with `extra` laid over the process environment, as `GIT_INDEX_FILE` points git at a throwaway index. @internal */
export function gitWithEnv(cwd: string, extra: Readonly<Record<string, string>>, ...args: string[]): Result<string, string> {
  const run = spawnSync("git", args, { cwd, env: { ...processEnv, ...extra }, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 });
  if (run.error !== undefined) return err(`git ${args.join(" ")} did not start: ${run.error.message}`);
  if (run.status !== 0) return err(`git ${args.join(" ")} failed (exit ${String(run.status)}): ${(run.stderr ?? "").trim()}`);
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

/** Whether the work tree and the index match `HEAD`, ignoring untracked files. @internal */
export function isClean(cwd: string): boolean {
  return git(cwd, "diff", "--quiet").ok && git(cwd, "diff", "--cached", "--quiet").ok;
}

/** The clone's main worktree, the first entry `git worktree list` prints, from any of its worktrees. @internal */
export function mainWorktree(cwd: string): Result<string, string> {
  const listed = git(cwd, "worktree", "list", "--porcelain");
  if (!listed.ok) return listed;
  const first = listed.data.split("\n").find((line) => line.startsWith("worktree "));
  return first === undefined ? err("git worktree list named no worktree") : ok(first.slice("worktree ".length));
}

/** One worktree `git worktree list` names, and the branch ref it has checked out, if any. @internal */
export interface WorktreeEntry {
  readonly path: string;
  readonly branch?: string;
}

/** Every worktree of the clone, the main one first. @internal */
export function worktreeEntries(cwd: string): Result<WorktreeEntry[], string> {
  const listed = git(cwd, "worktree", "list", "--porcelain");
  if (!listed.ok) return listed;
  return ok(
    listed.data.split(/\n\n+/).flatMap((block): WorktreeEntry[] => {
      const lines = block.split("\n");
      const path = lines.find((entry) => entry.startsWith("worktree "))?.slice("worktree ".length);
      const branch = lines.find((entry) => entry.startsWith("branch "))?.slice("branch ".length);
      return path === undefined ? [] : [{ path, ...(branch === undefined ? {} : { branch }) }];
    }),
  );
}

/** The absolute git directory every worktree of the clone shares. @internal */
export function commonDir(cwd: string): Result<string, string> {
  return git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
}

function cacheDir(env: WorkflowEnv): Result<string, string> {
  if (env.logDir !== undefined) return ok(env.logDir);
  const dir = commonDir(env.cwd);
  return dir.ok ? ok(join(dir.data, "forge-checks")) : dir;
}

function cacheEntry(env: WorkflowEnv, tree: string): Result<{ log: string; redLog: string; green: string; command: readonly string[] }, string> {
  const command = env.check ?? TASK_CHECK;
  const dir = cacheDir(env);
  if (!dir.ok) return dir;
  const key = `${tree}-${createHash("sha256").update(command.join("\0")).digest("hex").slice(0, 12)}`;
  return ok({ log: join(dir.data, `${key}.log`), redLog: join(dir.data, `${key}.red.log`), green: join(dir.data, `${key}.ok`), command });
}

/** Whether the task check already ran green on `tree`. @internal */
export function checkedGreen(env: WorkflowEnv, tree: string): boolean {
  const entry = cacheEntry(env, tree);
  return entry.ok && existsSync(entry.data.green);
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

/** Runs the task check on `rev`'s tree in a throwaway detached worktree, unless a green log for that tree already exists. @internal */
export function runCheck(env: WorkflowEnv, rev: string): Result<CheckRun, string> {
  const { cwd } = env;
  const tree = treeOf(cwd, rev);
  if (!tree.ok) return err(`${rev} names no commit to check`);
  const entry = cacheEntry(env, tree.data);
  if (!entry.ok) return entry;
  const { log, redLog, green, command } = entry.data;
  if (existsSync(green)) return ok({ tree: tree.data, log, cached: true });
  const commit = commitOf(cwd, rev);
  if (!commit.ok) return err(`${rev} names no commit to check`);

  const dir = mkdtempSync(join(env.checkTmp ?? tmpdir(), `forge-check-${tree.data.slice(0, 12)}-`));
  let ran: ReturnType<typeof runOnTree>;
  try {
    const added = git(cwd, "worktree", "add", "--quiet", "--detach", dir, commit.data);
    if (!added.ok) return err(`making a worktree at ${dir} to check ${rev} failed — ${added.error}`);
    const install = env.install ?? TASK_INSTALL;
    const installed = git(cwd, "cat-file", "-e", `${commit.data}:bun.lock`).ok ? runOnTree(dir, install) : undefined;
    if (installed !== undefined && (installed.failed !== undefined || installed.status !== 0)) {
      writeLog(redLog, installed.output);
      return err(
        installed.failed ?? `\`${install.join(" ")}\` failed in the check worktree (exit ${String(installed.status)}) — full log at ${redLog}`,
      );
    }
    const checked = runOnTree(dir, command);
    ran = { ...checked, output: `${installed?.output ?? ""}${checked.output}` };
  } finally {
    git(cwd, "worktree", "remove", "--force", dir);
    rmSync(dir, { recursive: true, force: true });
    git(cwd, "worktree", "prune");
  }
  if (ran.failed !== undefined || ran.status !== 0) {
    writeLog(redLog, ran.output);
    if (ran.failed !== undefined) return err(ran.failed);
    const tail = ran.output.trimEnd().split("\n").slice(-15).join("\n");
    return err(`\`${command.join(" ")}\` is red (exit ${String(ran.status)}) — full log at ${redLog}\n${tail}`);
  }
  writeLog(log, ran.output);
  writeFileSync(green, `${rev}\n`, "utf-8");
  return ok({ tree: tree.data, log, cached: false });
}

function writeLog(log: string, output: string): void {
  mkdirSync(join(log, ".."), { recursive: true });
  writeFileSync(log, output, "utf-8");
}
