import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";

import { captureBytes, captureStreams } from "./proc";
import type { ChangedBlock, WorktreeListing } from "./types";

const GIT_LOCATION_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
];

/** The process environment without git's repository-location variables. */
export function worktreeGitEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of GIT_LOCATION_VARIABLES) delete env[name];
  return env;
}

/** The most output one git command may print before its read is refused: git prints a whole listing or file, past the 1 MiB a spawn allows. @internal */
export const GIT_OUTPUT_MAX_BYTES = 256 * 1024 * 1024;

function git(cwd: string, args: string[], env?: Record<string, string | undefined>): { ok: boolean; out: string } {
  const result = captureStreams("git", args, { cwd, env: env ?? worktreeGitEnv(), maxBuffer: GIT_OUTPUT_MAX_BYTES });
  return { ok: result.code === 0, out: result.stdout };
}

/** Resolves `name` inside the git directory of the work tree at `cwd`, or `undefined` outside one. */
export function worktreeGitPath(cwd: string, name: string): string | undefined {
  const result = git(cwd, ["rev-parse", "--git-path", name]);
  return result.ok ? resolve(cwd, result.out.trim()) : undefined;
}

/** Resolves `name` inside the git directory every work tree of the repository at `cwd` shares, or `undefined` outside one. */
export function worktreeCommonGitPath(cwd: string, name: string): string | undefined {
  const result = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return result.ok ? join(result.out.replace(/\n$/, ""), name) : undefined;
}

/** Whether `cwd` is the top directory of its git work tree. */
export function isWorktreeRoot(cwd: string): boolean {
  const prefix = git(cwd, ["rev-parse", "--show-prefix"]);
  return prefix.ok && prefix.out.trim() === "";
}

// Set, it marks each entry git writes assume-unchanged, and `git add -A` then skips the file.
const READ_EVERY_FILE = ["-c", "core.ignoreStat=false"];

function fillIndex(cwd: string, env: Record<string, string | undefined>): boolean {
  const options = { cwd, maxBuffer: GIT_OUTPUT_MAX_BYTES };
  const entries = captureBytes("git", ["ls-files", "-s", "-z", "--full-name", ":/"], { ...options, env: worktreeGitEnv() });
  if (entries.code !== 0) return false;
  // No stat data or flags reach the index, so `git add -A` reads every file: a copied index vouches for a same-second edit and for bytes a filter normalized.
  return captureBytes("git", [...READ_EVERY_FILE, "update-index", "-z", "--index-info"], { ...options, env, input: entries.stdout }).code === 0;
}

function withPrivateIndex<T>(cwd: string, read: (env: Record<string, string | undefined>) => T | undefined): T | undefined {
  const dir = mkdtempSync(join(tmpdir(), "forge-receipt-"));
  try {
    const env = { ...worktreeGitEnv(), GIT_INDEX_FILE: join(dir, "index") };
    return fillIndex(cwd, env) ? read(env) : undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Hashes the working tree at `cwd` byte for byte, as `git write-tree` would after `git add -A` with no attributes, leaving the real index untouched. */
export function worktreeHash(cwd: string): string | undefined {
  return withPrivateIndex(cwd, (env) => {
    const emptyTree = git(cwd, ["hash-object", "-t", "tree", "/dev/null"], env);
    if (!emptyTree.ok) return undefined;
    const verbatim = [...READ_EVERY_FILE, `--attr-source=${emptyTree.out.trim()}`, "-c", "core.autocrlf=false", "-c", "core.safecrlf=false"];
    if (!git(cwd, [...verbatim, "add", "-A"], env).ok) return undefined;
    const written = git(cwd, ["write-tree"], env);
    return written.ok ? written.out.trim() : undefined;
  });
}

/** Digests the change time of every file of the work tree that holds `cwd`, ignored ones out, and of each folder that holds one; unlike {@link worktreeHash} it also tells an edit that was undone; `undefined` where git cannot list them. @internal */
export function worktreeChangeTimes(cwd: string): string | undefined {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  const root = top.out.replace(/\n$/, "");
  const files = top.ok ? worktreeFiles(root) : undefined;
  if (files === undefined) return undefined;
  const found = new Set(["."]);
  for (const file of files) for (let path = file; !found.has(path); path = posix.dirname(path)) found.add(path);
  const times = [...found].map((path) => `${path}\0${lstatSync(join(root, path), { throwIfNoEntry: false })?.ctimeMs}`);
  return createHash("sha256").update(times.join("\0")).digest("hex");
}

/** The commit `HEAD` names in the work tree at `cwd`, or `undefined` outside one or before its first commit. */
export function worktreeHead(cwd: string): string | undefined {
  const head = git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  return head.ok ? head.out.trim() : undefined;
}

/** The commit `ref` names in the work tree at `cwd`, or `undefined` where it names none. @internal */
export function worktreeCommit(cwd: string, ref: string): string | undefined {
  const commit = git(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  return commit.ok ? commit.out.trim() : undefined;
}

/** The tree id of the commit `ref` names in the work tree at `cwd`, or `undefined` where it names none. @internal */
export function worktreeTree(cwd: string, ref = "HEAD"): string | undefined {
  const tree = git(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}^{tree}`]);
  return tree.ok ? tree.out.trim() : undefined;
}

/** Each commit of `HEAD`'s history and the tree it holds, every commit before its parents; empty outside a work tree or before the first commit. @internal */
export function worktreeHistory(cwd: string): { commit: string; tree: string }[] {
  const history = git(cwd, ["rev-list", "--topo-order", "--no-commit-header", "--format=%H %T", "HEAD", "--"]);
  return [...history.out.matchAll(/^(\S+) (\S+)$/gm)].map(([, commit = "", tree = ""]) => ({ commit, tree }));
}

/** The commit where `HEAD` left `origin/main`; `undefined` where `origin/main` holds `HEAD` or does not exist. @internal */
export function worktreePushedBase(cwd: string): string | undefined {
  const fork = git(cwd, ["merge-base", "HEAD", "refs/remotes/origin/main"]);
  const commit = fork.out.trim();
  return fork.ok && commit !== worktreeHead(cwd) ? commit : undefined;
}

function parseCatFileBatch(bytes: Uint8Array, count: number): (string | null)[] | undefined {
  const decoder = new TextDecoder();
  const contents: (string | null)[] = [];
  let at = 0;
  while (contents.length < count) {
    const end = bytes.indexOf(10, at);
    if (end < 0) return undefined;
    const header = decoder.decode(bytes.subarray(at, end));
    at = end + 1;
    if (header.endsWith(" missing")) {
      contents.push(null);
      continue;
    }
    const size = Number(header.split(" ")[2]);
    if (!Number.isInteger(size)) return undefined;
    contents.push(header.split(" ")[1] === "blob" ? decoder.decode(bytes.subarray(at, at + size)) : null);
    at += size + 1;
  }
  return contents;
}

/** The content commit `ref` holds at each of `files`, relative to `cwd`, in one git call: `null` for a path the commit holds no file at, `undefined` outside a work tree, where `ref` names no commit, or where a path holds a newline, which one `cat-file --batch` line cannot name. */
export function worktreeSourcesAt(cwd: string, files: readonly string[], ref = "HEAD"): Map<string, string | null> | undefined {
  if (files.some((path) => path.includes("\n"))) return undefined;
  if (!git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok) return undefined;
  if (files.length === 0) return new Map();
  const input = files.map((path) => `${ref}:./${path}\n`).join("");
  // Bytes, not text: git counts each object's size in bytes, and a tree or binary blob does not survive a UTF-8 round trip.
  const result = captureBytes("git", ["cat-file", "--batch"], { cwd, env: worktreeGitEnv(), maxBuffer: GIT_OUTPUT_MAX_BYTES, input });
  if (result.code !== 0) return undefined;
  const contents = parseCatFileBatch(result.stdout, files.length);
  return contents === undefined ? undefined : new Map(files.map((path, index) => [path, contents[index] ?? null]));
}

/** The newest tag reachable from `HEAD` whose name starts with `prefix`, or `undefined` where none is, or outside a work tree. */
export function worktreeLatestTag(cwd: string, prefix: string): string | undefined {
  const described = git(cwd, ["describe", "--tags", "--abbrev=0", "--match", `${prefix}*`, "HEAD"]);
  return described.ok && described.out.trim() !== "" ? described.out.trim() : undefined;
}

/** The content commit `ref` holds at `path`, relative to `cwd`: `null` where the commit holds no such file, `undefined` outside a work tree or where `ref` names no commit. */
export function worktreeSourceAt(cwd: string, path: string, ref = "HEAD"): string | null | undefined {
  return worktreeSourcesAt(cwd, [path], ref)?.get(path);
}

function paths(out: string): string[] {
  return out.split("\0").filter((path) => path !== "");
}

/** Lists every file under `cwd` the work tree holds, tracked or untracked and never ignored, relative to `cwd`; `undefined` outside a work tree. */
export function worktreeFiles(cwd: string): readonly string[] | undefined {
  const listing = git(cwd, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const deleted = git(cwd, ["ls-files", "-z", "--deleted"]);
  if (!listing.ok || !deleted.ok) return undefined;
  const absent = new Set(paths(deleted.out));
  return [...new Set(paths(listing.out))].filter((path) => !absent.has(path)).sort();
}

/** The files a copy of the work tree at `cwd` needs: tracked and untracked, minus what is ignored, gone from disk or under a `node_modules`; `undefined` outside a work tree. @internal */
export function worktreeCopyFiles(cwd: string): string[] | undefined {
  return worktreeFiles(cwd)?.filter(
    (path) => !path.split("/").includes("node_modules") && lstatSync(join(cwd, path), { throwIfNoEntry: false }) !== undefined,
  );
}

function hiddenPaths(root: string, listing: string): string[] {
  return paths(listing).flatMap((entry) => {
    const [tag, path] = [entry.slice(0, 1), entry.slice(2)];
    const skipped = tag.toUpperCase() === "S";
    const assumed = tag !== tag.toUpperCase();
    if (!skipped && !assumed) return [];
    // A sparse checkout marks each path it leaves out skip-worktree, so an absent one is no change.
    return skipped && lstatSync(join(root, path), { throwIfNoEntry: false }) === undefined ? [] : [path];
  });
}

function hiddenChanges(cwd: string): string[] | undefined {
  const listed = git(cwd, ["ls-files", "-v", "-z", "--full-name", ":/"]);
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!listed.ok || !top.ok) return undefined;
  const hidden = new Set(hiddenPaths(top.out.replace(/\n$/, ""), listed.out));
  if (hidden.size === 0) return [];
  // Over the real index git leaves a marked path out of every diff, so these are read through an index without the marks.
  return withPrivateIndex(cwd, (env) => {
    const changed = git(cwd, [...READ_EVERY_FILE, "-c", "diff.autoRefreshIndex=true", "diff", "--name-only", "--no-renames", "-z", "HEAD"], env);
    return changed.ok ? paths(changed.out).filter((path) => hidden.has(path)) : undefined;
  });
}

/** Lists every path the working tree at `cwd` changes against commit `ref`, untracked files and ones marked skip-worktree or assume-unchanged in and ignored ones out, relative to `cwd`; `undefined` outside a work tree or where `ref` names no commit. */
export function worktreeChanges(cwd: string, ref = "HEAD"): readonly string[] | undefined {
  const prefix = git(cwd, ["rev-parse", "--show-prefix"]);
  if (!prefix.ok) return undefined;
  const headless = !git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).ok;
  const listings = headless
    ? [git(cwd, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--full-name", ":/"])]
    : [
        git(cwd, ["diff", "--name-only", "--no-renames", "-z", ref, "--"]),
        git(cwd, ["ls-files", "-z", "--others", "--exclude-standard", "--full-name", ":/"]),
      ];
  const hidden = headless ? [] : hiddenChanges(cwd);
  if (hidden === undefined || listings.some((listing) => !listing.ok)) return undefined;
  const base = "/" + prefix.out.trim();
  const relative = [...listings.flatMap((listing) => paths(listing.out)), ...hidden].map((path) => posix.relative(base, "/" + path));
  return [...new Set(relative)].sort();
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;

/** Each run of lines the working tree changes against commit `ref`, by file relative to `cwd`: `null` for a file `ref` does not hold; `undefined` outside a work tree or where `ref` names no commit. @internal */
export function worktreeChangedBlocks(
  cwd: string,
  files: readonly string[],
  ref = "HEAD",
): Map<string, readonly ChangedBlock[] | null> | undefined {
  const held = worktreeSourcesAt(cwd, files, ref);
  if (held === undefined) return undefined;
  return withPrivateIndex(cwd, (env) => {
    const blocks = new Map<string, readonly ChangedBlock[] | null>();
    for (const file of files) {
      const source = held.get(file) ?? null;
      if (source === null) {
        blocks.set(file, null);
        continue;
      }
      const diff = git(
        cwd,
        [...READ_EVERY_FILE, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--text", "-U0", ref, "--", `:(literal)${file}`],
        env,
      );
      if (!diff.ok) return undefined;
      const lines = source.split(/(?<=\n)/);
      const hunks = [...diff.out.matchAll(HUNK)].map(([, oldStart, oldCount = "1", start, count = "1"]) => ({
        line: Number(start),
        count: Number(count),
        old: lines.slice(Number(oldStart) - 1, Number(oldStart) - 1 + Number(oldCount)).join(""),
      }));
      blocks.set(file, hunks);
    }
    return blocks;
  });
}

function underGitCheckout(cwd: string): boolean {
  // Read from the filesystem rather than from git's message, so a broken repository is never mistaken for none.
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return true;
    if (dirname(dir) === dir) return false;
  }
}

/** Lists the files git tracks under `pathspec`, relative to `cwd`: `outside` where no `.git` sits at or above `cwd`, `failed` where one does and git could not list it. @internal */
export function worktreeTracked(cwd: string, pathspec: string): WorktreeListing {
  const listing = captureStreams("git", ["ls-files", "-z", "--", pathspec], { cwd, env: worktreeGitEnv() });
  if (listing.exited && listing.code === 0) return { kind: "listed", paths: paths(listing.stdout) };
  if (!underGitCheckout(cwd)) return { kind: "outside" };
  return { kind: "failed", reason: listing.stderr.trim().split("\n")[0] || `git exited ${listing.code}` };
}

/** The `candidates` no ignore rule at `cwd` matches, in input order, tracked or not; `undefined` outside a work tree or where git cannot run. @internal */
export function worktreeUnignored(cwd: string, candidates: readonly string[]): string[] | undefined {
  const unignored: string[] = [];
  for (const candidate of candidates) {
    const result = captureStreams("git", ["check-ignore", "-q", "--no-index", "--", candidate], { cwd, env: worktreeGitEnv() });
    if (!result.exited || (result.code !== 0 && result.code !== 1)) return undefined;
    if (result.code === 1) unignored.push(candidate);
  }
  return unignored;
}

/** The untracked paths under `pathspec` that git ignores, relative to `cwd`, an ignored directory as one entry ending in `/`; `undefined` outside a work tree. */
export function worktreeIgnored(cwd: string, pathspec: string): ReadonlySet<string> | undefined {
  const listing = git(cwd, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", pathspec]);
  return listing.ok ? new Set(listing.out.split("\0").filter((path) => path !== "")) : undefined;
}
