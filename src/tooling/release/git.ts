import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";

import { captureStreams } from "../cli/proc";
import type { SpawnSync, StreamCapture } from "../cli/types";
import { GIT_OUTPUT_MAX_BYTES, worktreeGitEnv } from "../cli/worktree";
import { parseSemVer } from "../gate/semver";
import { ReleaseError, StaleIndexError } from "./types";

function failureDetail(r: StreamCapture): string {
  return r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`;
}

/** Runs a git command in `cwd`, never under an inherited `GIT_DIR` or `GIT_INDEX_FILE`, and returns its trimmed stdout, throwing a {@link ReleaseError} on failure. */
export function gitExec(cwd: string, args: string[], spawn?: SpawnSync, env: typeof process.env = worktreeGitEnv()): string {
  const r = captureStreams("git", args, { cwd, env }, spawn);
  if (r.code !== 0) throw new ReleaseError("git-error", `git ${args[0]} failed: ${failureDetail(r)}`);
  return r.stdout.trim();
}

/** The branch HEAD is on, or `null` in a detached HEAD. */
export function currentBranch(cwd: string, spawn?: SpawnSync): string | null {
  const name = gitExec(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], spawn);
  return name === "HEAD" ? null : name;
}

/** The branch the remote publishes from, or `null` when the remote names none. */
export function defaultBranch(cwd: string, remote = "origin", spawn?: SpawnSync): string | null {
  // `git clone` writes this ref; `git init` + `git remote add` + `git push -u` does not, and no
  // fetch adds it — so its absence is an unanswered question rather than an answer of `main`.
  try {
    const ref = gitExec(cwd, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`], spawn);
    if (ref === "") return null;
    return ref.startsWith(`${remote}/`) ? ref.slice(remote.length + 1) : ref;
  } catch {
    return null;
  }
}

/** Returns the most recent release tag matching `prefix`, or `null` when there are none. */
export function getLatestTag(cwd: string, prefix: string, spawn?: SpawnSync): string | null {
  const output = gitExec(cwd, ["tag", "--list", `${prefix}*`, "--sort=-v:refname"], spawn);
  if (!output) return null;
  // Without `-c versionsort.suffix=-`, git sorts `v1.0.0-rc.1` above `v1.0.0`; a prerelease is not
  // a release to compute the next version from, so the first tag the release scheme accepts wins.
  for (const tag of output.split("\n").filter(Boolean)) {
    if (parseSemVer(tag.startsWith(prefix) ? tag.slice(prefix.length) : tag) !== null) return tag;
  }
  return null;
}

function isAncestor(cwd: string, ancestor: string, ref: string, spawn?: SpawnSync): boolean {
  const r = captureStreams("git", ["merge-base", "--is-ancestor", ancestor, ref], { cwd, env: worktreeGitEnv() }, spawn);
  if (r.code === 0) return true;
  // Exit 1 is the answer "no"; anything else is git failing to answer, which must not read as a rewrite.
  if (r.exited && r.code === 1) return false;
  throw new ReleaseError("git-error", `git merge-base failed: ${failureDetail(r)}`);
}

/** True when `tag` is an ancestor of HEAD — false when published history below it was rewritten. */
export function tagIsAncestorOfHead(cwd: string, tag: string, spawn?: SpawnSync): boolean {
  return isAncestor(cwd, tag, "HEAD", spawn);
}

/** How long `remoteTags` waits on the remote before reading it as unreachable. @internal */
export const REMOTE_TAGS_TIMEOUT_MS = 30_000;

/** Tag names `remote` carries, or `null` when the remote could not be reached within {@link REMOTE_TAGS_TIMEOUT_MS}, a credential prompt included. */
export function remoteTags(cwd: string, remote = "origin", spawn?: SpawnSync): string[] | null {
  const env = { ...worktreeGitEnv(), GIT_TERMINAL_PROMPT: "0" };
  const r = captureStreams("git", ["ls-remote", "--tags", remote], { cwd, env, timeoutMs: REMOTE_TAGS_TIMEOUT_MS }, spawn);
  if (!r.exited || r.code !== 0) return null;
  return (
    r.stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t")[1] ?? "")
      // An annotated tag also lists a `^{}` dereference line for the commit it points at.
      .map((ref) => ref.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, ""))
      .filter(Boolean)
  );
}

/** Returns each `--oneline` commit entry made since `tag`, undecorated and uncolored whatever the git config says. */
export function getCommitsSinceTag(cwd: string, tag: string, spawn?: SpawnSync): string[] {
  const output = gitExec(cwd, ["log", `${tag}..HEAD`, "--oneline", "--no-decorate", "--no-color"], spawn);
  if (!output) return [];
  return output.split("\n").filter(Boolean);
}

function assertRefResolvable(cwd: string, ref: string, cause: unknown, spawn?: SpawnSync): void {
  try {
    gitExec(cwd, ["rev-parse", "--verify", `${ref}^{object}`], spawn);
  } catch {
    throw new ReleaseError("git-error", `git could not resolve ${ref}: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/** The file's exact contents at `ref`, or `null` when `ref` holds no such path; throws when git cannot resolve `ref` or cannot read the file whole. */
export function readFileAtRef(cwd: string, ref: string, path: string, spawn?: SpawnSync): string | null {
  const object = `${ref}:${path}`;
  const options = { cwd, env: worktreeGitEnv(), maxBuffer: GIT_OUTPUT_MAX_BYTES };
  const shown = captureStreams("git", ["show", object], options, spawn);
  if (shown.exited && shown.code === 0) return shown.stdout;
  const failure = new ReleaseError("git-error", `git show ${object} failed: ${failureDetail(shown)}`);
  if (!shown.exited) throw failure;
  // A path absent at a resolvable ref is data; a ref git cannot answer for must not read as "nothing was published".
  assertRefResolvable(cwd, ref, failure, spawn);
  const named = captureStreams("git", ["rev-parse", "--verify", "--quiet", object], options, spawn);
  if (named.exited && named.code === 1) return null;
  throw failure;
}

/** The commit sha `ref` names, throwing a {@link ReleaseError} when git cannot resolve it. */
export function resolveCommit(cwd: string, ref: string, spawn?: SpawnSync): string {
  return gitExec(cwd, ["rev-parse", "--verify", `${ref}^{commit}`], spawn);
}

/** The tree sha `ref` names, throwing a {@link ReleaseError} when git cannot resolve it. */
export function resolveTree(cwd: string, ref: string, spawn?: SpawnSync): string {
  return gitExec(cwd, ["rev-parse", "--verify", `${ref}^{tree}`], spawn);
}

/** The absolute git directory every worktree of the repository at `cwd` shares. */
export function gitCommonDir(cwd: string, spawn?: SpawnSync): string {
  return gitExec(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], spawn);
}

/** Returns the subject line of the most recent commit. */
export function getLastCommitMessage(cwd: string, spawn?: SpawnSync): string {
  return gitExec(cwd, ["log", "-1", "--format=%s"], spawn);
}

function readSigningSetting(cwd: string, key: "commit.gpgsign" | "tag.gpgSign", spawn?: SpawnSync): boolean {
  const setting = captureStreams("git", ["config", "--bool", key], { cwd, env: worktreeGitEnv() }, spawn);
  if (setting.exited && setting.code === 0) return setting.stdout.trim() === "true";
  // Exit 1 is git's answer for an unset key; any other failure would drop a signature unseen.
  if (setting.exited && setting.code === 1) return false;
  throw new ReleaseError("git-error", `git config ${key} could not be read, so nothing was signed or written: ${failureDetail(setting)}`);
}

/** Commits `files` on `parent`, the sha HEAD must still name, through a private index: the commit's sha, or `null`, without error, when nothing changed. */
export function commit(cwd: string, message: string, files: string[], parent: string, spawn?: SpawnSync): string | null {
  const env = worktreeGitEnv();
  const dir = mkdtempSync(join(tmpdir(), "forge-release-"));
  let next: string;
  try {
    // A private index, so a missing `.git/index` cannot empty the commit.
    const indexed = { ...env, GIT_INDEX_FILE: join(dir, "index") };
    gitExec(cwd, ["read-tree", parent], spawn, indexed);
    gitExec(cwd, ["add", "--", ...files], spawn, indexed);
    const diff = captureStreams("git", ["diff", "--cached", "--quiet", parent], { cwd, env: indexed }, spawn);
    if (diff.exited && diff.code === 0) return null;
    if (!diff.exited || diff.code !== 1) throw new ReleaseError("git-error", `git diff failed: ${failureDetail(diff)}`);
    const tree = gitExec(cwd, ["write-tree"], spawn, indexed);
    // `git commit` signs under `commit.gpgsign`; `commit-tree` is told explicitly so the release commit keeps that.
    const signed = readSigningSetting(cwd, "commit.gpgsign", spawn);
    next = gitExec(cwd, ["commit-tree", tree, "-p", parent, ...(signed ? ["-S"] : []), "-m", message], spawn, env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  gitExec(cwd, ["update-ref", "-m", `commit: ${message}`, "HEAD", next, parent], spawn, env);
  try {
    gitExec(cwd, ["reset", "-q", "--", ...files], spawn, env);
  } catch (err) {
    throw new StaleIndexError(
      `${next.slice(0, 8)} "${message}" landed, but the index still holds the old ${files.join(" ")}: ${err instanceof Error ? err.message : String(err)}\n` +
        `The user brings it in line with:\n  git reset -q -- ${files.join(" ")}`,
      next,
    );
  }
  // A reset that read `.git/index` as missing exits 0 having written back the release paths alone.
  const strays = gitExec(cwd, ["diff", "--cached", "--name-only", next], spawn, env).split("\n").filter(Boolean);
  if (strays.length > 0) {
    throw new StaleIndexError(
      `${next.slice(0, 8)} "${message}" landed, but the index no longer matches it at ${strays.length} path(s), ${strays.slice(0, 3).join(", ")} among them.\n` +
        "Unless the user staged those, they restore it from the commit with:\n  git reset -q",
      next,
    );
  }
  return next;
}

/** Every path the commit `sha` changed against its parent, relative to `cwd`. */
export function committedPaths(cwd: string, sha: string, spawn?: SpawnSync): string[] {
  const env = worktreeGitEnv();
  const prefix = gitExec(cwd, ["rev-parse", "--show-prefix"], spawn, env);
  const names = gitExec(cwd, ["diff", "--name-only", "--no-renames", "-z", `${sha}^`, sha], spawn, env);
  return names
    .split("\0")
    .filter(Boolean)
    .map((path) => posix.relative(`/${prefix}`, `/${path}`));
}

/** True when `tag` already exists in the repository. */
export function tagExists(cwd: string, tag: string, spawn?: SpawnSync): boolean {
  return gitExec(cwd, ["tag", "--list", tag], spawn) !== "";
}

/** Creates a git tag named `tag` on the commit `sha`: under `tag.gpgSign`, a signed tag whose message is its name, since git asks an editor for one otherwise. */
export function createTag(cwd: string, tag: string, sha: string, spawn?: SpawnSync): void {
  const signed = readSigningSetting(cwd, "tag.gpgSign", spawn);
  gitExec(cwd, ["tag", ...(signed ? ["-s", "-m", tag] : []), tag, sha], spawn);
}
