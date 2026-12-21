import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { v } from "../../../validation/validation";
import { capture, captureStreams } from "../../cli/proc";
import type { SpawnSync } from "../../cli/types";
import { CHANGELOG, changelogHunks, editUnreleased } from "./changelog";
import { pruneCache, touchCacheEntry } from "./snapshot";
import type { EvalEnv, EvalTask, Snapshot, TreeKind, UnitFailure } from "./types";

const PACKAGE = "@y-core/forge";

const CONSUMER_TEMPLATE = /^consumer-(.+)$/;

// Each consumer template, with its installed dependencies, is about 365 MB.
const KEPT_TEMPLATES = 3;

const COMMITTER = ["-c", "user.name=forge-eval", "-c", "user.email=forge-eval@localhost", "-c", "commit.gpgsign=false"];

/** Runs a command in `cwd`, returning its stdout and throwing with its stderr on a non-zero exit. */
export function step(command: string, args: string[], cwd: string, spawn?: SpawnSync, input?: string): string {
  const result = captureStreams(command, args, { cwd, maxBuffer: 256 * 1024 * 1024, ...(input === undefined ? {} : { input }) }, spawn);
  if (result.code !== 0) throw new Error(`${command} ${args.join(" ")} exited ${result.code} in ${cwd}\n${result.stderr}`);
  return result.stdout;
}

/** The commit HEAD names in `cwd`. */
export function headSha(cwd: string, spawn?: SpawnSync): string {
  return step("git", ["rev-parse", "HEAD"], cwd, spawn).trim();
}

/** Stages everything but `node_modules` — a symlink, an ignored directory or absent — and commits it, empty or not, returning the new commit. */
export function commitAll(tree: string, message: string, spawn: SpawnSync): string {
  step("git", ["add", "-A"], tree, spawn);
  // `node_modules/` in .gitignore matches a directory only, so a forge tree's symlinked node_modules is staged above and unstaged here.
  step("git", ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", "node_modules"], tree, spawn);
  step("git", [...COMMITTER, "commit", "-q", "--no-verify", "--allow-empty", "-m", message], tree, spawn);
  return headSha(tree, spawn);
}

function gitApply(tree: string, args: readonly string[], spawn: SpawnSync): boolean {
  return captureStreams("git", ["apply", "--whitespace=nowarn", ...args], { cwd: tree }, spawn).code === 0;
}

/** Applies a patch to the working copy, its changelog hunks by text inside `[Unreleased]`, leaving the tree unchanged when it does not apply. */
export function applyPatch(tree: string, patch: string, spawn: SpawnSync): boolean {
  const hunks = changelogHunks(readFileSync(patch, "utf-8"));
  if (hunks.length === 0) return gitApply(tree, [patch], spawn);
  const changelog = join(tree, CHANGELOG);
  const edited = existsSync(changelog) ? editUnreleased(readFileSync(changelog, "utf-8"), hunks) : undefined;
  if (edited === undefined || !gitApply(tree, [`--exclude=${CHANGELOG}`, patch], spawn)) return false;
  writeFileSync(changelog, edited, "utf-8");
  return true;
}

/** Puts the tree back at `sha`, removing what a later patch added but leaving the `node_modules` link alone. */
export function resetTree(tree: string, sha: string, spawn: SpawnSync): void {
  step("git", ["reset", "-q", "--hard", sha], tree, spawn);
  step("git", ["clean", "-fdq", "-e", "node_modules"], tree, spawn);
}

/** The diff between two commits of the tree. */
export function diffBetween(tree: string, from: string, to: string, spawn: SpawnSync): string {
  return step("git", ["diff", "--no-color", "--no-ext-diff", from, to], tree, spawn);
}

const UNIT_TAIL_LINES = 10;

const UnitFailuresSchema = v.pipe(v.string(), v.parseJson(), v.array(v.object({ step: v.string(), message: v.string() })));

function readUnitFailure(output: string): UnitFailure {
  // `bun run` frames the gate's array with its own lines; the array opens and closes at column 0, and every line inside it is indented.
  const lines = output.split("\n");
  const start = lines.findLastIndex((line) => line === "[" || line === "[]");
  const end = lines.indexOf(lines[start] === "[]" ? "[]" : "]", start);
  const parsed = v.safeParse(UnitFailuresSchema, start === -1 || end === -1 ? "" : lines.slice(start, end + 1).join("\n"));
  const first = parsed.success ? parsed.output[0] : undefined;
  if (first !== undefined) return { step: first.step, message: first.message };
  const tail = lines
    .filter((line) => line.trim() !== "")
    .slice(-UNIT_TAIL_LINES)
    .join("\n");
  return { step: null, message: tail === "" ? "it printed nothing" : tail };
}

/** Runs `bun run verify:unit --json` in the tree, failing with the first step it names, else with the tail of its output. */
export function verifyUnit(tree: string, spawn: SpawnSync): Result<void, UnitFailure> {
  const result = capture("bun", ["run", "verify:unit", "--json"], { cwd: tree }, spawn);
  return result.code === 0 ? ok() : err(readUnitFailure(result.output));
}

/** Builds the consumer template for a snapshot once: the fixture, the eval overlay, and the snapshot packed and installed. */
export function consumerTemplate(env: EvalEnv, snapshot: Snapshot): string {
  const template = join(env.cacheDir, `consumer-${snapshot.id}`);
  if (existsSync(template)) {
    touchCacheEntry(template);
    return template;
  }
  const staging = `${template}.partial`;
  const tarball = join(env.cacheDir, `forge-${snapshot.id}.tgz`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(env.cacheDir, { recursive: true });
  try {
    cpSync(join(snapshot.dir, "tests", "fixtures", "workers-consumer"), staging, { recursive: true });
    cpSync(join(snapshot.dir, "tests", "evals", "consumer-base"), staging, { recursive: true });
    step("bun", ["pm", "pack", "--ignore-scripts", "--quiet", "--filename", tarball], snapshot.dir, env.spawn);
    const manifestPath = join(staging, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as { dependencies?: Record<string, string> };
    manifest.dependencies = { ...manifest.dependencies, [PACKAGE]: `file:${tarball}` };
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf-8");
    step("bun", ["install"], staging, env.spawn);
    // The seed's unit tier fails a types-only asset artifact (ASSET_PIPELINE.md §4b); `.forge/` is ignored, so the built one rides along uncommitted.
    step("bun", ["run", "build:assets"], staging, env.spawn);
    step("git", ["init", "-q"], staging, env.spawn);
    commitAll(staging, "consumer template", env.spawn);
    renameSync(staging, template);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  pruneCache(
    env.cacheDir,
    (name) => name !== `consumer-${snapshot.id}` && CONSUMER_TEMPLATE.test(name) && !name.endsWith(".partial"),
    KEPT_TEMPLATES - 1,
    (name) => [`forge-${name.replace(CONSUMER_TEMPLATE, "$1")}.tgz`],
  );
  return template;
}

function borrowHistory(env: EvalEnv, snapshot: Snapshot, at: string): void {
  // `validate-doc-symbols` reads the last release tag reachable from HEAD, so the tree reads the checkout's objects and tags, never writing them.
  const common = captureStreams("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: env.checkout }, env.spawn);
  if (common.code !== 0 || common.stdout.trim() === "") return;
  const info = join(at, ".git", "objects", "info");
  mkdirSync(info, { recursive: true });
  writeFileSync(join(info, "alternates"), `${join(common.stdout.trim(), "objects")}\n`, "utf-8");
  const tags = step("git", ["for-each-ref", "--format=create %(refname) %(objectname)", "refs/tags"], env.checkout, env.spawn);
  if (tags.trim() !== "") step("git", ["update-ref", "--stdin"], at, env.spawn, tags);
  const { base } = snapshot;
  if (base !== null && captureStreams("git", ["cat-file", "-e", `${base}^{commit}`], { cwd: at }, env.spawn).code === 0) {
    step("git", ["update-ref", "HEAD", base], at, env.spawn);
  }
}

/** Creates a throwaway tree at `at` for a task of `kind`, from the snapshot. */
export function createTree(env: EvalEnv, kind: TreeKind, snapshot: Snapshot, at: string): void {
  removeTree(at);
  mkdirSync(dirname(at), { recursive: true });
  if (kind === "forge") {
    touchCacheEntry(snapshot.dir);
    cpSync(snapshot.dir, at, { recursive: true, verbatimSymlinks: true });
    symlinkSync(join(env.checkout, "node_modules"), join(at, "node_modules"), "dir");
    step("git", ["init", "-q"], at, env.spawn);
    borrowHistory(env, snapshot, at);
    commitAll(at, `eval snapshot ${snapshot.id}`, env.spawn);
  } else cpSync(consumerTemplate(env, snapshot), at, { recursive: true, verbatimSymlinks: true });
  // The synced corpus names its checkout by directory, so a tree re-renders it for `at` or its own `warden` row reports drift.
  step("bun", kind === "forge" ? ["warden/src/bin.ts", "sync"] : ["run", "warden", "sync"], at, env.spawn);
}

/** Removes a throwaway tree; a tree that is already gone is not an error. */
export function removeTree(at: string): void {
  rmSync(at, { recursive: true, force: true });
}

/** Applies the task's bait and commits it, returning the commit every session starts from. */
export function prepareBase(env: EvalEnv, task: EvalTask, tree: string): string {
  for (const bait of task.bait) {
    if (!applyPatch(tree, join(task.dir, bait), env.spawn)) throw new Error(`${task.id}: bait ${bait} does not apply`);
  }
  return commitAll(tree, `eval base: ${task.id}`, env.spawn);
}
