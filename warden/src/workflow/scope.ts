import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { blobs, changedFiles, commitOf, commonDir, git, gitWithInput, isAncestor } from "./git";

/** What a task changed: the commits `base..tip`, limited to `paths` when any are given, held as full shas. @public */
export interface Scope {
  readonly base: string;
  readonly tip: string;
  readonly paths: readonly string[];
}

/** A task's recorded scope, and the tip an earlier handoff of it named. @public */
export interface RecordedScope extends Scope {
  readonly id: string;
  readonly since?: string;
  /** The base of the reviewed scope `since` ends, present when a rebase left `since` no ancestor of the tip, so the review reads `sinceBase..since` against `base..tip` by range-diff. */
  readonly sinceBase?: string;
}

/** A task the reviewer closed, and the tip its review covered. @public */
export interface ReviewedTask {
  readonly id: string;
  readonly tip: string;
}

/** How one file the candidate changes over upstream is accounted for. @public */
export interface FileCoverage {
  readonly path: string;
  readonly state: "covered" | "stale" | "uncovered";
  /** The tasks whose reviewed tip holds the file as the candidate does when covered, else the tasks whose scope names it. */
  readonly tasks: readonly string[];
}

/** A reviewed task the candidate drifted from, and the scope that reopens it on the candidate. @public */
export interface StaleTask {
  readonly id: string;
  readonly files: readonly string[];
  readonly reopen: RecordedScope;
  /** Why the recorded base, no ancestor of the candidate, maps to none of its ancestors; `reopen.base` is then the recorded one, which handoff refuses. */
  readonly unresolved?: string;
}

/** Every file the candidate changes over upstream, read against the reviewed tips. @public */
export interface Coverage {
  readonly files: readonly FileCoverage[];
  /** The tasks that cover at least one file. */
  readonly covering: readonly string[];
  readonly stale: readonly StaleTask[];
  readonly uncovered: readonly string[];
}

const TASK_ID = /^[\w][\w.-]*$/;

/** `id` when it is a task id that is safe to build a ref or a path from, else the refusal naming it. @internal */
export function taskId(id: string): Result<string, string> {
  return TASK_ID.test(id) ? ok(id) : err(`\`${id}\` is not a task id`);
}

/** The ref that holds a task's reviewed tip alive. @internal */
export function reviewRef(id: string): string {
  return `refs/review/${id}`;
}

/** The ref that marks a task as landed on `dev`, at the commit that landed it. @internal */
export function integratedRef(id: string): string {
  return `refs/integrated/${id}`;
}

/** Writes a scope as `<base>..<tip>[ -- <paths>]`, with shas cut to `short` characters when given. @public */
export function formatScope(scope: Scope, short?: number): string {
  const cut = (sha: string): string => (short === undefined ? sha : sha.slice(0, short));
  return `${cut(scope.base)}..${cut(scope.tip)}${scope.paths.length === 0 ? "" : ` -- ${scope.paths.join(" ")}`}`;
}

/** Reads `<base>..<tip>[ -- <paths>]`, resolving each end to a full sha and refusing a base that is not an ancestor of the tip. @public */
export function parseScope(cwd: string, text: string): Result<Scope, string> {
  const [range = "", ...rest] = text.trim().split(/\s+--(?:\s+|$)/);
  const ends = range.split("..");
  if (ends.length !== 2 || ends.some((end) => end === "" || /\s/.test(end)) || rest.length > 1)
    return err(`\`${text}\` is not a scope — write it as <base>..<tip>[ -- <paths>]`);
  const [baseName = "", tipName = ""] = ends;
  const base = commitOf(cwd, baseName);
  if (!base.ok) return err(`the scope's base \`${baseName}\` names no commit`);
  const tip = commitOf(cwd, tipName);
  if (!tip.ok) return err(`the scope's tip \`${tipName}\` names no commit`);
  if (!isAncestor(cwd, base.data, tip.data))
    return err(`the scope's base ${base.data.slice(0, 8)} is not an ancestor of its tip ${tip.data.slice(0, 8)}`);
  const paths = (rest[0] ?? "").split(/\s+/).filter((path) => path !== "");
  return ok({ base: base.data, tip: tip.data, paths });
}

function scopeFile(cwd: string, id: string): Result<string, string> {
  const checked = taskId(id);
  if (!checked.ok) return checked;
  const common = commonDir(cwd);
  return common.ok ? ok(join(common.data, "forge-review", `${id}.scope`)) : common;
}

/** The scope a handoff recorded for `id`, or undefined when there is none. @public */
export function loadScope(cwd: string, id: string): Result<RecordedScope | undefined, string> {
  const path = scopeFile(cwd, id);
  if (!path.ok) return path;
  if (!existsSync(path.data)) return ok(undefined);
  const [line = "", sinceLine] = readFileSync(path.data, "utf-8").split("\n");
  const scope = /^([0-9a-f]{40})\.\.([0-9a-f]{40})(?: -- (.+))?$/.exec(line);
  if (scope === null) return err(`${path.data} holds no scope — hand ${id} off again`);
  const since = /^since (?:([0-9a-f]{40})\.\.)?([0-9a-f]{40})$/.exec(sinceLine ?? "");
  return ok({
    id,
    base: scope[1] ?? "",
    tip: scope[2] ?? "",
    paths: (scope[3] ?? "").split(" ").filter((entry) => entry !== ""),
    ...sinceOf(since?.[2], since?.[1]),
  });
}

function sinceOf(since?: string, sinceBase?: string): Pick<RecordedScope, "since" | "sinceBase"> {
  if (since === undefined) return {};
  return sinceBase === undefined ? { since } : { since, sinceBase };
}

function sinceFault(cwd: string, since?: string, sinceBase?: string): string | undefined {
  if (since === undefined) return sinceBase === undefined ? undefined : "a since base needs the since tip it starts";
  for (const sha of sinceBase === undefined ? [since] : [sinceBase, since]) {
    if (!/^[0-9a-f]{40}$/.test(sha)) return `since \`${sha}\` is not a full sha`;
    if (!commitOf(cwd, sha).ok) return `since ${sha.slice(0, 8)} names no commit`;
  }
  if (sinceBase !== undefined && !isAncestor(cwd, sinceBase, since))
    return `the since base ${sinceBase.slice(0, 8)} is not an ancestor of the since tip ${since.slice(0, 8)}`;
  return undefined;
}

// `since` is never inferred from an earlier record: a tip handed off but never judged is no reviewed tip, and a brief naming it would skip review.
/** Records `scope` as `id`'s, pointing `refs/review/<id>` at its tip; `since` is the reviewed tip a reopened task was judged at, and `sinceBase` the base of that reviewed scope once a rebase left `since` off the tip's history. @public */
export function recordScope(cwd: string, id: string, scope: Scope, since?: string, sinceBase?: string): Result<RecordedScope, string> {
  const path = scopeFile(cwd, id);
  if (!path.ok) return path;
  if (!isAncestor(cwd, scope.base, scope.tip))
    return err(`${id}: the scope's base ${scope.base.slice(0, 8)} is not an ancestor of its tip ${scope.tip.slice(0, 8)}`);
  const fault = sinceFault(cwd, since, sinceBase);
  if (fault !== undefined) return err(`${id}: ${fault}`);
  const moved = git(cwd, "update-ref", "--create-reflog", "-m", `review scope of ${id}`, reviewRef(id), scope.tip);
  if (!moved.ok) return moved;
  mkdirSync(join(path.data, ".."), { recursive: true });
  const sinceLine = since === undefined ? "" : `since ${sinceBase === undefined ? "" : `${sinceBase}..`}${since}\n`;
  writeFileSync(path.data, `${formatScope(scope)}\n${sinceLine}`, "utf-8");
  return ok({ id, ...scope, ...sinceOf(since, sinceBase) });
}

/** Deletes `id`'s review ref, integrated ref and recorded scope. @internal */
export function forgetScope(cwd: string, id: string): Result<void, string> {
  const path = scopeFile(cwd, id);
  if (!path.ok) return path;
  rmSync(path.data, { force: true });
  for (const ref of [reviewRef(id), integratedRef(id)]) {
    if (!git(cwd, "rev-parse", "--verify", "--quiet", ref).ok) continue;
    const deleted = git(cwd, "update-ref", "-d", ref);
    if (!deleted.ok) return deleted;
  }
  return ok(undefined);
}

/** The files a scope changes. @public */
export function scopeFiles(cwd: string, scope: Scope): Result<string[], string> {
  return changedFiles(cwd, scope.base, scope.tip, scope.paths);
}

interface Reviewed {
  readonly scope: RecordedScope;
  readonly files: ReadonlySet<string>;
  readonly blobs: ReadonlyMap<string, string>;
}

/** `task`'s recorded scope, once the given tip, the recorded tip and `refs/review/<id>` all name the same commit. @internal */
export function reviewedScope(cwd: string, task: ReviewedTask): Result<RecordedScope, string> {
  const recorded = loadScope(cwd, task.id);
  if (!recorded.ok) return recorded;
  if (recorded.data === undefined) return err(`${task.id} has no recorded scope — hand it off first`);
  const given = commitOf(cwd, task.tip);
  if (!given.ok || given.data !== recorded.data.tip)
    return err(
      `${task.id}: the reviewed tip ${task.tip} is not the recorded tip ${recorded.data.tip.slice(0, 8)} — the review covered another commit`,
    );
  const held = git(cwd, "rev-parse", "--verify", "--quiet", reviewRef(task.id));
  if (!held.ok || held.data !== recorded.data.tip)
    return err(`${task.id}: ${reviewRef(task.id)} does not point at the reviewed tip ${recorded.data.tip.slice(0, 8)} — hand it off again`);
  return ok(recorded.data);
}

function reviewedTask(cwd: string, task: ReviewedTask, changed: ReadonlySet<string>): Result<Reviewed, string> {
  const recorded = reviewedScope(cwd, task);
  if (!recorded.ok) return recorded;
  const files = scopeFiles(cwd, recorded.data);
  if (!files.ok) return files;
  const shared = files.data.filter((path) => changed.has(path));
  const atTip = blobs(cwd, recorded.data.tip, shared);
  return atTip.ok ? ok({ scope: recorded.data, files: new Set(files.data), blobs: atTip.data }) : atTip;
}

function patchIds(cwd: string, range: readonly string[]): Result<Map<string, string[]>, string> {
  const patches = git(cwd, "log", "-p", "--no-merges", "--format=commit %H", ...range);
  if (!patches.ok) return patches;
  const ids = gitWithInput(cwd, `${patches.data}\n`, "patch-id", "--stable");
  if (!ids.ok) return ids;
  const byPatch = new Map<string, string[]>();
  for (const [patch = "", sha = ""] of ids.data.split("\n").map((line) => line.split(" "))) {
    if (patch !== "") byPatch.set(patch, [...(byPatch.get(patch) ?? []), sha]);
  }
  return ok(byPatch);
}

// A rebase rewrites every sha but keeps each commit's diff, so the scope's first commit is found again by patch-id, and its parent is the base.
/** The reviewed scope's base as an ancestor of `x`: the recorded one, or the parent of the one commit over `upstream` carrying its first commit's change. */
function reopenBase(cwd: string, scope: Scope, x: string, upstream: string): Result<string, string> {
  if (isAncestor(cwd, scope.base, x)) return ok(scope.base);
  const unmapped = `the recorded base ${scope.base.slice(0, 8)} is not an ancestor of the candidate ${x.slice(0, 8)}`;
  const first = git(cwd, "rev-list", "--reverse", `${scope.base}..${scope.tip}`);
  const firstSha = first.ok ? first.data.split("\n")[0] : undefined;
  if (firstSha === undefined || firstSha === "") return err(`${unmapped}, and the reviewed scope holds no commit to find again`);
  const wanted = patchIds(cwd, ["-1", firstSha]);
  if (!wanted.ok) return wanted;
  const [patch] = [...wanted.data.keys()];
  const subject = git(cwd, "log", "-1", "--format=%s", firstSha);
  const named = `its first commit ${firstSha.slice(0, 8)}${subject.ok ? ` "${subject.data}"` : ""}`;
  if (patch === undefined) return err(`${unmapped}, and ${named} changes nothing to find again`);
  const over = patchIds(cwd, [`${upstream}..${x}`]);
  if (!over.ok) return over;
  const found = over.data.get(patch) ?? [];
  if (found.length !== 1)
    return err(
      `${unmapped}, and ${found.length === 0 ? "no commit over upstream carries" : `${found.length} commits over upstream carry`} the change of ${named}`,
    );
  const parent = commitOf(cwd, `${found[0] ?? ""}^`);
  return parent.ok ? parent : err(`${unmapped}, and the commit carrying the change of ${named} has no parent`);
}

/** Reads every file `upstream..x` changes against the reviewed tips: covered where one holds it as `x` does, stale where only drifted ones name it, uncovered where none does. @public */
export function coverage(cwd: string, x: string, reviewed: readonly ReviewedTask[], upstream = "origin/main"): Result<Coverage, string> {
  const candidate = commitOf(cwd, x);
  if (!candidate.ok) return err(`${x} names no commit`);
  const changed = changedFiles(cwd, upstream, candidate.data);
  if (!changed.ok) return changed;
  const changedSet = new Set(changed.data);
  const tasks: Reviewed[] = [];
  for (const task of reviewed) {
    const read = reviewedTask(cwd, task, changedSet);
    if (!read.ok) return read;
    tasks.push(read.data);
  }
  const atX = blobs(cwd, candidate.data, changed.data);
  if (!atX.ok) return atX;

  const files: FileCoverage[] = [];
  const drifted = new Map<string, string[]>();
  for (const path of changed.data) {
    const naming = tasks.filter((task) => task.files.has(path));
    const matching = naming.filter((task) => task.blobs.get(path) === atX.data.get(path));
    const state = naming.length === 0 ? "uncovered" : matching.length > 0 ? "covered" : "stale";
    files.push({ path, state, tasks: (state === "covered" ? matching : naming).map((task) => task.scope.id) });
    if (state === "stale") for (const task of naming) drifted.set(task.scope.id, [...(drifted.get(task.scope.id) ?? []), path]);
  }
  const stale = tasks
    .filter((task) => drifted.has(task.scope.id))
    .map(({ scope }): StaleTask => {
      const base = reopenBase(cwd, scope, candidate.data, upstream);
      return {
        id: scope.id,
        files: drifted.get(scope.id) ?? [],
        reopen: { id: scope.id, base: base.ok ? base.data : scope.base, tip: candidate.data, paths: scope.paths, since: scope.tip },
        ...(base.ok ? {} : { unresolved: base.error }),
      };
    });
  const covering = [...new Set(files.filter((entry) => entry.state === "covered").flatMap((entry) => entry.tasks))];
  return ok({ files, covering, stale, uncovered: files.filter((entry) => entry.state === "uncovered").map((entry) => entry.path) });
}
