import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { captureStreams } from "../../cli/proc";
import type { EvalEnv, Snapshot } from "./types";

// Never measured: these names at any depth, and these root-relative paths, which a round writes its results into.
const SKIPPED_NAMES = new Set([".git", "node_modules"]);

const SKIPPED_PATHS = new Set(["tests/evals/results"]);

const SNAPSHOT_ID = /^[0-9a-f]{64}$/;

// Each snapshot of forge is about 32 MB, and each edit to a measured tree makes a new one.
const KEPT_SNAPSHOTS = 8;

interface IgnoreRule {
  /** The directory, relative to the source, whose `.gitignore` holds the rule; `""` for the root. */
  base: string;
  pattern: RegExp;
  /** True when the pattern holds a `/` before its end, so it matches the path from `base` rather than the name alone. */
  anchored: boolean;
  dirOnly: boolean;
  negate: boolean;
}

function globSource(glob: string): string {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] ?? "";
    if (char === "*" && glob[index + 1] === "*") {
      const slash = glob[index + 2] === "/";
      source += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return `^${source}$`;
}

/** Parses the subset of `.gitignore` forge uses: names, a trailing or leading `/`, `*`, `**`, `?` and `!` negation. */
export function parseIgnore(text: string, base = ""): IgnoreRule[] {
  return text.split("\n").flatMap((raw) => {
    let line = raw.replace(/\s+$/, "");
    if (line === "" || line.startsWith("#")) return [];
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    return line === "" ? [] : [{ base, pattern: new RegExp(globSource(line)), anchored, dirOnly, negate }];
  });
}

/** Whether the last rule matching `path` — relative to the source, `/`-separated — ignores it; a later rule overrides an earlier one. */
export function isIgnored(rules: readonly IgnoreRule[], path: string, isDir: boolean): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.base !== "" && !path.startsWith(`${rule.base}/`)) continue;
    if (rule.dirOnly && !isDir) continue;
    const local = rule.base === "" ? path : path.slice(rule.base.length + 1);
    const subject = rule.anchored ? local : local.slice(local.lastIndexOf("/") + 1);
    if (rule.pattern.test(subject)) ignored = !rule.negate;
  }
  return ignored;
}

type EntryKind = "file" | "exec" | "link";

interface Entry {
  path: string;
  kind: EntryKind;
}

function readRules(source: string, dir: string): IgnoreRule[] {
  const file = join(source, dir, ".gitignore");
  return existsSync(file) ? parseIgnore(readFileSync(file, "utf-8"), dir) : [];
}

function entryKind(dirent: Dirent, full: string): EntryKind | undefined {
  if (dirent.isSymbolicLink()) return "link";
  if (!dirent.isFile()) return undefined;
  return (statSync(full).mode & 0o111) === 0 ? "file" : "exec";
}

function walk(source: string): Entry[] {
  const entries: Entry[] = [];
  const visit = (dir: string, inherited: readonly IgnoreRule[]): void => {
    const rules = [...inherited, ...readRules(source, dir)];
    for (const dirent of readdirSync(join(source, dir), { withFileTypes: true })) {
      const path = dir === "" ? dirent.name : `${dir}/${dirent.name}`;
      const full = join(source, path);
      if (dirent.isDirectory()) {
        // As git does, an excluded directory is skipped unread, so no `!` rule re-includes a path inside it.
        if (SKIPPED_NAMES.has(dirent.name) || SKIPPED_PATHS.has(path) || isIgnored(rules, path, true)) continue;
        visit(path, rules);
        continue;
      }
      if (SKIPPED_NAMES.has(dirent.name)) continue;
      const kind = entryKind(dirent, full);
      if (kind !== undefined && !isIgnored(rules, path, false)) entries.push({ path, kind });
    }
  };
  visit("", []);
  return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function copyEntry(source: string, staging: string, entry: Entry): Uint8Array {
  const from = join(source, entry.path);
  const to = join(staging, entry.path);
  mkdirSync(dirname(to), { recursive: true });
  if (entry.kind === "link") {
    const target = readlinkSync(from);
    symlinkSync(target, to);
    return new TextEncoder().encode(target);
  }
  const bytes = readFileSync(from);
  writeFileSync(to, bytes);
  chmodSync(to, entry.kind === "exec" ? 0o755 : 0o644);
  return bytes;
}

function sourceBase(env: EvalEnv, source: string): string | null {
  const top = captureStreams("git", ["rev-parse", "--show-toplevel"], { cwd: source }, env.spawn);
  // A directory inside another repository's work tree, as an extracted release can be, has no base of its own.
  if (top.code !== 0 || resolve(top.stdout.trim()) !== realpathSync(source)) return null;
  const head = captureStreams("git", ["rev-parse", "HEAD"], { cwd: source }, env.spawn);
  return head.code === 0 ? head.stdout.trim() : null;
}

/** Marks a cache entry as just used, so `pruneCache` keeps it ahead of older ones. */
export function touchCacheEntry(path: string): void {
  const now = new Date();
  utimesSync(path, now, now);
}

/** Removes all but the `keep` most recently used entries of `dir` that `owns` names, each with the paths `companions` names beside it. */
export function pruneCache(dir: string, owns: (name: string) => boolean, keep: number, companions: (name: string) => string[] = () => []): void {
  const entries = readdirSync(dir)
    .filter(owns)
    .map((name) => ({ name, used: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.used - a.used);
  for (const { name } of entries.slice(keep)) {
    for (const path of [name, ...companions(name)]) rmSync(join(dir, path), { recursive: true, force: true });
  }
}

/** The eval task specs a snapshot holds, which a round runs in place of the checkout's. */
export function snapshotEvalsDir(snapshot: Snapshot): string {
  return join(snapshot.dir, "tests", "evals");
}

/** Copies the measured part of `source` into the cache as a snapshot, reusing one already there. */
export function takeSnapshot(env: EvalEnv, source: string = env.checkout): Snapshot {
  if (!existsSync(source)) throw new Error(`no source directory at ${source}`);
  const root = join(env.cacheDir, "snapshots");
  mkdirSync(root, { recursive: true });
  const staging = mkdtempSync(join(root, ".partial-"));
  try {
    const hash = createHash("sha256");
    for (const entry of walk(source)) {
      const bytes = copyEntry(source, staging, entry);
      hash.update(`${entry.path}\0${entry.kind}\0${bytes.byteLength}\0`);
      hash.update(bytes);
    }
    const id = hash.digest("hex");
    const dir = join(root, id);
    if (!existsSync(dir)) {
      try {
        renameSync(staging, dir);
      } catch (error) {
        // Another process finished the same snapshot first; its copy holds the same bytes.
        if (!existsSync(dir)) throw error;
      }
    }
    touchCacheEntry(dir);
    pruneCache(root, (name) => name !== id && SNAPSHOT_ID.test(name), KEPT_SNAPSHOTS - 1);
    return { id, dir, base: sourceBase(env, source) };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
