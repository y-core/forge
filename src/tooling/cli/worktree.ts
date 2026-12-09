import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";

import { captureStreams } from "./proc";
import type { WorktreeListing } from "./types";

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

const GIT_LISTING_MAX_BYTES = 256 * 1024 * 1024;

function git(cwd: string, args: string[], env?: Record<string, string | undefined>): { ok: boolean; out: string } {
  const result = captureStreams("git", args, { cwd, env: env ?? worktreeGitEnv(), maxBuffer: GIT_LISTING_MAX_BYTES });
  return { ok: result.code === 0, out: result.stdout };
}

/** Resolves `name` inside the git directory of the work tree at `cwd`, or `undefined` outside one. */
export function worktreeGitPath(cwd: string, name: string): string | undefined {
  const result = git(cwd, ["rev-parse", "--git-path", name]);
  return result.ok ? resolve(cwd, result.out.trim()) : undefined;
}

// A lowercase tag is assume-unchanged and `S` is skip-worktree, and `git add -A` reads neither entry from disk.
const HIDDEN_ENTRY = /^(?:[a-z]|S) /;

function unhideIndexEntries(cwd: string, env: Record<string, string | undefined>): boolean {
  const listing = git(cwd, ["ls-files", "-v", "-z"], env);
  if (!listing.ok) return false;
  const hidden = paths(listing.out)
    .filter((entry) => HIDDEN_ENTRY.test(entry))
    .map((entry) => entry.slice(2));
  if (hidden.length === 0) return true;
  return ["--no-assume-unchanged", "--no-skip-worktree"].every((flag) => git(cwd, ["update-index", flag, "--", ...hidden], env).ok);
}

/** Hashes the working tree at `cwd` byte for byte, as `git write-tree` would after `git add -A` with no attributes, leaving the real index untouched. */
export function worktreeHash(cwd: string): string | undefined {
  const index = worktreeGitPath(cwd, "index");
  if (index === undefined) return undefined;
  const dir = mkdtempSync(join(tmpdir(), "forge-receipt-"));
  try {
    if (existsSync(index)) copyFileSync(index, join(dir, "index"));
    const env = { ...worktreeGitEnv(), GIT_INDEX_FILE: join(dir, "index") };
    if (!unhideIndexEntries(cwd, env)) return undefined;
    const emptyTree = git(cwd, ["hash-object", "-t", "tree", "/dev/null"], env);
    if (!emptyTree.ok) return undefined;
    const verbatim = [`--attr-source=${emptyTree.out.trim()}`, "-c", "core.autocrlf=false", "-c", "core.safecrlf=false"];
    if (!git(cwd, [...verbatim, "add", "-A"], env).ok) return undefined;
    const written = git(cwd, ["write-tree"], env);
    return written.ok ? written.out.trim() : undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The commit `HEAD` names in the work tree at `cwd`, or `undefined` outside one or before its first commit. */
export function worktreeHead(cwd: string): string | undefined {
  const head = git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  return head.ok ? head.out.trim() : undefined;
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

/** Lists every path the working tree at `cwd` changes against `HEAD`, untracked files in and ignored ones out, relative to `cwd`. */
export function worktreeChanges(cwd: string): readonly string[] | undefined {
  const prefix = git(cwd, ["rev-parse", "--show-prefix"]);
  if (!prefix.ok) return undefined;
  const headless = !git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).ok;
  const listings = headless
    ? [git(cwd, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--full-name", ":/"])]
    : [
        git(cwd, ["diff", "--name-only", "--no-renames", "-z", "HEAD"]),
        git(cwd, ["ls-files", "-z", "--others", "--exclude-standard", "--full-name", ":/"]),
      ];
  if (listings.some((listing) => !listing.ok)) return undefined;
  const base = "/" + prefix.out.trim();
  const relative = listings.flatMap((listing) => paths(listing.out)).map((path) => posix.relative(base, "/" + path));
  return [...new Set(relative)].sort();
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
