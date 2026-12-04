import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { env as processEnv } from "node:process";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { localPushTargets } from "../../../src/tooling/cli/remote";
import {
  checkedGreen,
  commitOf,
  git,
  gitWithInput,
  isAncestor,
  isClean,
  mainWorktree,
  mergeTree,
  treeOf,
  type WorkflowEnv,
  worktreeEntries,
} from "./git";
import { type IntegratedTask, integratedTasks } from "./integrate";
import { withMainLock } from "./lock";
import { commitMessageFault, refuseMessage } from "./message";
import {
  type Coverage,
  coverage,
  forgetScope,
  formatScope,
  integratedRef,
  loadScope,
  type ReviewedTask,
  reviewedScope,
  scopeFiles,
  taskId,
} from "./scope";
import { checkedOutAt, porcelain, removeReviewWorktree, removeTaskBranch, removeTaskWorktree } from "./tidy";

/** The one push the script makes: no option, no refspec, no config. @public */
export const PUSH_ARGV: readonly string[] = ["push", "origin", "main"];

/** The temp paths `clean` reports when present, relative to the work tree. @internal */
export const CLEAN_ATTENTION_PATHS: readonly string[] = ["tmp/doc-standard/claims", "tmp/doc-standard/locks"];

const FULL_SHA = /^[0-9a-f]{40}$/;
const UPSTREAM = "origin/main";
const DEV = "refs/heads/dev";
const STALE_TMP_MS = 60 * 60 * 1000;
const HOST_DIRTY = /\[remote rejected\] main -> main \(Working directory has (?:unstaged|staged) changes\)/;

type PushMode = "promotion" | "hotfix";

/** What a push of the candidate would meet, read without moving any ref. @public */
export interface PushStatus {
  /** Whether the push promotes `dev`, or carries a hotfix cut from `origin/main`. */
  readonly mode: "promotion" | "hotfix";
  readonly x: string;
  readonly tree: string;
  readonly upstream: string;
  readonly dev: string;
  /** Whether `upstream` is an ancestor of the candidate, so its tree loses nothing upstream holds. */
  readonly contained: boolean;
  /** A promotion's tasks: each one whose integrated ref names a commit in `upstream..x`. */
  readonly tasks: readonly IntegratedTask[];
  readonly coverage: Coverage;
  /** The changed files that two or more of the covering tasks' scopes name. */
  readonly overlap: readonly string[];
  /** The tasks handed off but on no integrated ref and outside this push: each is in review, or closed and waiting to be integrated. */
  readonly waiting: readonly string[];
  /** The integrated review a promotion names, and why it does not cover the promotion when it does not. */
  readonly integrated?: { readonly id: string; readonly tip: string; readonly fault?: string };
  readonly structure: readonly string[];
  /** Why `dev` cannot be replayed onto the pushed commit; absent when it can. */
  readonly realign?: string;
  /** Whether the task check already ran green on the candidate's tree. */
  readonly checked: boolean;
}

/** The candidate a status is read for, and what its coverage is read against. @public */
export interface StatusOptions {
  /** Defaults to `dev`'s tip. */
  readonly x?: string;
  /** A hotfix's reviewed tips; a promotion reads its tasks from `refs/integrated` instead. */
  readonly reviewed?: readonly ReviewedTask[];
  /** A promotion's integrated review, whose recorded scope shall be exactly `origin/main..x`. */
  readonly integrated?: ReviewedTask;
  readonly hotfix?: boolean;
  /** Defaults to `origin/main`. */
  readonly upstream?: string;
}

/** A push of the candidate as one squashed commit on `origin/main`. @public */
export interface PushOptions {
  /** The candidate's full sha: `dev` or an ancestor of it, or a hotfix's reviewed tip. */
  readonly x: string;
  readonly subject: string;
  /** The sha `cc-tester` ran `bun run verify` on, green; it shall be `x`. */
  readonly checked: string;
  /** A hotfix's reviewed tips. */
  readonly reviewed?: readonly ReviewedTask[];
  /** A promotion's integrated review. */
  readonly integrated?: ReviewedTask;
  readonly hotfix?: boolean;
  /** The user approved the new root files and directories the candidate adds. */
  readonly structureApproved?: boolean;
  /** Where the clean after the push sweeps stale `forge-workflow-*` directories; defaults to the system temp. */
  readonly tmp?: string;
  /** How long the push waits for another holder of the main lock before it refuses. */
  readonly lockWaitMs?: number;
}

/** One thing `clean` looked at, and what it did or found. @public */
export interface CleanItem {
  readonly item: string;
  readonly state: "ok" | "repaired" | "attention";
  readonly detail: string;
}

/** Everything `clean` looked at; green only when nothing needs attention. @public */
export interface CleanReport {
  readonly items: readonly CleanItem[];
  readonly green: boolean;
}

/** What `clean` may repair, and where it looks. @public */
export interface CleanOptions {
  /** The pushed task ids whose review refs, integrated refs, scopes and branches `clean` owns. */
  readonly ids?: readonly string[];
  /** Where stale `forge-workflow-*` directories are swept; defaults to the system temp. */
  readonly tmp?: string;
  /** Paths reported when present; defaults to {@link CLEAN_ATTENTION_PATHS}. */
  readonly attention?: readonly string[];
  /** The candidate a push carried and the commit it pushed; a task branch the candidate contains is then held when both trees match. */
  readonly pushed?: { readonly candidate: string; readonly commit: string };
}

/** The squashed commit pushed, the candidate it carries, where `dev` went, and the clean that followed. @public */
export interface PushReport {
  readonly mode: "promotion" | "hotfix";
  readonly x: string;
  readonly s: string;
  readonly tree: string;
  /** Local `main` after the push: the pushed commit. */
  readonly main: string;
  /** `dev` after the push: its commits above the candidate, or above `origin/main` for a hotfix, replayed onto the pushed commit. */
  readonly dev: string;
  /** The hotfix branch the push ran from, when it held commits above the candidate that were replayed onto the pushed commit. */
  readonly line?: string;
  readonly clean: CleanReport;
}

/** A replay: where the replayed line ends, and each replayed commit mapped to the commit that now carries it. */
interface Realigned {
  readonly tip: string;
  readonly moved: ReadonlyMap<string, string>;
}

const nonEmpty = (text: string): string[] => text.split("\n").filter((line) => line !== "");

function treeEntries(cwd: string, ref: string, ...args: string[]): Result<Set<string>, string> {
  const listed = git(cwd, "ls-tree", "--name-only", ...args, ref);
  return listed.ok ? ok(new Set(nonEmpty(listed.data))) : err(listed.error);
}

// A layout change outlives every task that made it, so no agent's judgement stands in for the user's.
/** What `main` adds over `upstream`: each new root-level file, and each new directory at any depth. @internal */
export function addedStructure(cwd: string, upstream: string, main: string): Result<string[], string> {
  const lists = [treeEntries(cwd, upstream), treeEntries(cwd, upstream, "-r", "-d"), treeEntries(cwd, main), treeEntries(cwd, main, "-r", "-d")];
  const failed = lists.find((listed) => !listed.ok);
  if (failed !== undefined && !failed.ok) return err(failed.error);
  const [rootBefore, dirsBefore, rootAfter, dirsAfter] = lists.map((listed) => (listed.ok ? listed.data : new Set<string>()));
  const had = (set: Set<string> | undefined, name: string): boolean => set?.has(name) === true;
  const rootFiles = [...(rootAfter ?? [])].filter((name) => !had(rootBefore, name) && !had(dirsAfter, name));
  const dirs = [...(dirsAfter ?? [])].filter((dir) => !had(dirsBefore, dir));
  return ok([
    ...(rootFiles.length === 0 ? [] : [`new root file(s): ${rootFiles.sort().join(", ")}`]),
    ...(dirs.length === 0 ? [] : [`new director(ies): ${dirs.sort().join(", ")}`]),
  ]);
}

function replayCommit(cwd: string, sha: string, tree: string, parent: string): Result<string, string> {
  const meta = git(cwd, "log", "-1", "--format=%an%x00%ae%x00%ad", "--date=raw", sha);
  const message = git(cwd, "log", "-1", "--format=%B", sha);
  if (!meta.ok || !message.ok) return err(`commit ${sha.slice(0, 8)} could not be read to replay it`);
  const [name = "", email = "", date = ""] = meta.data.split("\0");
  const env = { ...processEnv, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date };
  const made = spawnSync("git", ["commit-tree", tree, "-p", parent, "-F", "-"], { cwd, env, encoding: "utf-8", input: `${message.data}\n` });
  return made.status === 0 ? ok((made.stdout ?? "").trim()) : err(`replaying ${sha.slice(0, 8)} failed: ${(made.stderr ?? "").trim()}`);
}

// Each commit is merged onto the new line from its own parent, so it carries only its own change; one whose change the line already holds is dropped.
/** Replays each commit of `from..until` onto `onto`, refusing a merge commit and naming the commit and files of the first conflict. @internal */
export function realign(
  cwd: string,
  from: string,
  onto: string,
  until: string,
): Result<{ tip: string; moved: ReadonlyMap<string, string> }, string> {
  const shas = git(cwd, "rev-list", "--reverse", "--topo-order", `${from}..${until}`);
  if (!shas.ok) return shas;
  const moved = new Map<string, string>();
  let parent = onto;
  for (const sha of nonEmpty(shas.data)) {
    const meta = git(cwd, "log", "-1", "--format=%P%x00%s", sha);
    if (!meta.ok) return err(`commit ${sha.slice(0, 8)} could not be read to replay it`);
    const [parents = "", subject = ""] = meta.data.split("\0");
    const named = `${sha.slice(0, 8)} "${subject}"`;
    if (parents === "" || parents.includes(" ")) return err(`${named} is a root or a merge commit, which is not replayed`);
    const merged = mergeTree(cwd, parents, parent, sha);
    if (!merged.ok) return merged;
    if (merged.data.conflicts.length > 0) return err(`${named} conflicts on ${[...new Set(merged.data.conflicts)].join(", ")}`);
    const lineTree = treeOf(cwd, parent);
    if (lineTree.ok && merged.data.tree === lineTree.data) {
      moved.set(sha, parent);
      continue;
    }
    const made = replayCommit(cwd, sha, merged.data.tree, parent);
    if (!made.ok) return made;
    moved.set(sha, made.data);
    parent = made.data;
  }
  return ok({ tip: parent, moved });
}

/** `dev` replayed onto `s`: a promotion's commits above `x` with `dev`'s tree kept, a hotfix's commits above `upstream`. */
function devOnto(cwd: string, mode: PushMode, x: string, upstream: string, s: string, dev: string): Result<Realigned, string> {
  if (mode === "promotion" && !isAncestor(cwd, x, dev)) return err(`${x.slice(0, 8)} is no longer dev or an ancestor of it`);
  const replayed = realign(cwd, mode === "promotion" ? x : upstream, s, dev);
  if (!replayed.ok || mode === "hotfix") return replayed;
  const before = treeOf(cwd, dev);
  const after = treeOf(cwd, replayed.data.tip);
  return before.ok && after.ok && before.data === after.data ? replayed : err("replaying dev above the candidate would change its tree");
}

function remapIntegrated(cwd: string, moved: ReadonlyMap<string, string>): Result<void, string> {
  const listed = git(cwd, "for-each-ref", "--format=%(refname) %(objectname)", "refs/integrated/");
  if (!listed.ok) return listed;
  for (const [ref = "", commit = ""] of nonEmpty(listed.data).map((line) => line.split(" "))) {
    const next = moved.get(commit);
    if (next === undefined || next === commit) continue;
    const updated = git(cwd, "update-ref", "-m", "realign: remapped", ref, next, commit);
    if (!updated.ok) return updated;
  }
  return ok(undefined);
}

function integratedFault(cwd: string, task: ReviewedTask, upstream: string, x: string): string | undefined {
  const scope = reviewedScope(cwd, task);
  if (!scope.ok) return scope.error;
  const x8 = x.slice(0, 8);
  if (scope.data.paths.length > 0) return `${task.id}'s scope names paths, but an integrated review covers origin/main..${x8} whole`;
  if (scope.data.base !== upstream || scope.data.tip !== x)
    return `${task.id} reviewed ${formatScope(scope.data, 8)}, not origin/main..${x8} (${upstream.slice(0, 8)}..${x8}) — hand it off again with that scope`;
  return undefined;
}

function overlapOf(cwd: string, reviewed: readonly ReviewedTask[], changed: ReadonlySet<string>): Result<string[], string> {
  const named = new Map<string, number>();
  for (const task of reviewed) {
    const scope = loadScope(cwd, task.id);
    if (!scope.ok) return scope;
    if (scope.data === undefined) continue;
    const files = scopeFiles(cwd, scope.data);
    if (!files.ok) return files;
    for (const path of files.data.filter((file) => changed.has(file))) named.set(path, (named.get(path) ?? 0) + 1);
  }
  return ok([...named].filter(([, count]) => count > 1).map(([path]) => path));
}

function waitingOf(cwd: string, outside: ReadonlySet<string>): Result<string[], string> {
  const listed = git(cwd, "for-each-ref", "--format=%(refname)", "refs/review/");
  if (!listed.ok) return listed;
  const ids = nonEmpty(listed.data).map((ref) => ref.slice("refs/review/".length));
  return ok(ids.filter((id) => !outside.has(id) && !git(cwd, "rev-parse", "--verify", "--quiet", integratedRef(id)).ok).sort());
}

function simulatedRealign(cwd: string, mode: PushMode, x: string, tree: string, upstream: string, dev: string): string | undefined {
  const s = git(cwd, "commit-tree", tree, "-p", upstream, "-m", "push status: the commit a push would make");
  if (!s.ok) return s.error;
  const replayed = devOnto(cwd, mode, x, upstream, s.data, dev);
  return replayed.ok ? undefined : replayed.error;
}

/** Reads what a push of `x` would meet — its tasks, coverage, integrated review, `dev`'s realign, structure and the check — after fetching, moving no ref. @public */
export function pushStatus(env: WorkflowEnv, options: StatusOptions = {}): Result<PushStatus, string> {
  const { cwd } = env;
  const mode: PushMode = options.hotfix === true ? "hotfix" : "promotion";
  const upstreamName = options.upstream ?? UPSTREAM;
  const fetched = git(cwd, "fetch", "--quiet", "origin");
  if (!fetched.ok) return fetched;
  const dev = commitOf(cwd, DEV);
  if (!dev.ok) return err("there is no dev — run the workspace command to make it");
  const x = commitOf(cwd, options.x ?? DEV);
  if (!x.ok) return err(`${options.x ?? "dev"} names no commit`);
  const upstream = commitOf(cwd, upstreamName);
  if (!upstream.ok) return err(`${upstreamName} names no commit`);
  if (mode === "promotion" && !isAncestor(cwd, x.data, dev.data))
    return err(`${x.data.slice(0, 8)} is not dev or an ancestor of it — a promotion carries what dev holds`);
  const tree = treeOf(cwd, x.data);
  if (!tree.ok) return tree;
  const tasks = mode === "promotion" ? integratedTasks(cwd, upstream.data, x.data) : ok<IntegratedTask[]>([]);
  if (!tasks.ok) return tasks;
  const reviewed = mode === "promotion" ? tasks.data.map(({ id, tip }) => ({ id, tip })) : (options.reviewed ?? []);
  const covered = coverage(cwd, x.data, reviewed, upstream.data);
  if (!covered.ok) return covered;
  const overlap = overlapOf(cwd, reviewed, new Set(covered.data.files.map((file) => file.path)));
  if (!overlap.ok) return overlap;
  const pushed = [...reviewed.map((task) => task.id), ...(options.integrated === undefined ? [] : [options.integrated.id])];
  const waiting = waitingOf(cwd, new Set(pushed));
  if (!waiting.ok) return waiting;
  const structure = addedStructure(cwd, upstream.data, x.data);
  if (!structure.ok) return structure;
  const contained = isAncestor(cwd, upstream.data, x.data);
  const fault = options.integrated === undefined ? undefined : integratedFault(cwd, options.integrated, upstream.data, x.data);
  const realigned = contained ? simulatedRealign(cwd, mode, x.data, tree.data, upstream.data, dev.data) : undefined;
  return ok({
    mode,
    x: x.data,
    tree: tree.data,
    upstream: upstream.data,
    dev: dev.data,
    contained,
    tasks: tasks.data,
    coverage: covered.data,
    overlap: overlap.data,
    waiting: waiting.data,
    ...(options.integrated === undefined ? {} : { integrated: { ...options.integrated, ...(fault === undefined ? {} : { fault }) } }),
    structure: structure.data,
    ...(realigned === undefined ? {} : { realign: realigned }),
    checked: checkedGreen(env, tree.data),
  });
}

function coverageFault(status: PushStatus): string | undefined {
  const { stale, uncovered } = status.coverage;
  if (status.mode === "hotfix" && stale.length > 0)
    return `the candidate drifted from what was reviewed on ${[...new Set(stale.flatMap((task) => task.files))].join(", ")}, so ${stale.length} task(s) reopen — run push status for the handoff command`;
  if (uncovered.length > 0) return `no reviewed scope covers ${uncovered.join(", ")}`;
  if (status.mode === "hotfix") return undefined;
  const { integrated } = status;
  if (integrated === undefined)
    return `a promotion needs its integrated review — hand off a "Promote dev to main" task with scope origin/main..${status.x} and --integrated, then rerun with --integrated <id>=${status.x}`;
  return integrated.fault === undefined ? undefined : `the integrated review does not cover this promotion — ${integrated.fault}`;
}

function gateFault(status: PushStatus, options: PushOptions): string | undefined {
  const x8 = status.x.slice(0, 8);
  if (!status.contained)
    return status.mode === "promotion"
      ? `origin/main ${status.upstream.slice(0, 8)} is not an ancestor of ${x8}, so its tree would drop upstream work — run push.ts realign to rebase dev onto origin/main, then status again`
      : `origin/main ${status.upstream.slice(0, 8)} is not an ancestor of ${x8}, so its tree would drop upstream work — rebase the hotfix onto origin/main and hand it off again`;
  const covered = coverageFault(status);
  if (covered !== undefined) return covered;
  if (status.realign !== undefined) return `dev cannot be replayed onto the pushed commit — ${status.realign}`;
  if (status.structure.length > 0 && options.structureApproved !== true)
    return `the candidate adds structure the user has not approved — ${status.structure.join("; ")}. Ask the user, and rerun with --structure-approved only once they say yes`;
  if (options.checked === "") return `send \`bun run verify\` on ${status.x} to cc-tester, then rerun with --checked ${status.x}`;
  if (options.checked !== status.x) return `--checked names ${options.checked}, but the candidate is ${status.x} — the full gate must run on it`;
  return undefined;
}

const short = (ref: string): string => ref.replace(/^refs\/heads\//, "");

interface Line {
  readonly ref: string;
  readonly tip: string;
}

/** The branch a hotfix is pushed from when it holds commits above the candidate, which the push replays onto the pushed commit. */
function hotfixLine(cwd: string, x: string): Result<Line | undefined, string> {
  const ref = git(cwd, "symbolic-ref", "--quiet", "HEAD");
  if (!ref.ok || ref.data === DEV) return ok(undefined);
  const tip = commitOf(cwd, ref.data);
  if (!tip.ok || tip.data === x || !isAncestor(cwd, x, tip.data)) return ok(undefined);
  return isClean(cwd)
    ? ok({ ref: ref.data, tip: tip.data })
    : err(
        `${short(ref.data)} holds commits above the candidate and its worktree has uncommitted changes — somebody is working there, so nothing is pushed`,
      );
}

function modeFault(options: PushOptions): string | undefined {
  if (options.hotfix === true)
    return options.integrated === undefined ? undefined : "a hotfix's coverage is strict, so it takes no integrated review";
  return options.reviewed === undefined ? undefined : "a promotion reads its tasks from refs/integrated, so --reviewed belongs to a hotfix";
}

function preflight(cwd: string, x: string): Result<string, string> {
  const main = commitOf(cwd, "refs/heads/main");
  if (!main.ok) return err("there is no local main to push");
  const x8 = x.slice(0, 8);
  for (const [ref, name] of [
    ["refs/heads/main", "main"],
    [DEV, "dev"],
  ] as const) {
    const holder = checkedOutAt(cwd, ref)[0];
    if (holder !== undefined)
      return err(
        `${name} is checked out at ${holder}, so moving it would change that worktree's files — run \`git -C ${holder} switch --detach\` there first`,
      );
  }
  if (!isAncestor(cwd, main.data, x))
    return err(`local main ${main.data.slice(0, 8)} holds commits ${x8} does not, and pushing ${x8} would drop them`);
  return main;
}

interface Landing {
  readonly main: string;
  readonly s: string;
  readonly line?: { readonly ref: string; readonly tip: string; readonly next: string };
}

function landed(cwd: string, landing: Landing, dev: Realigned, previous: string): Result<string, string> {
  const { s, main } = landing;
  const s8 = s.slice(0, 8);
  const moved = git(cwd, "update-ref", "-m", "push: squashed candidate", "refs/heads/main", s, main);
  if (!moved.ok) return err(`not pushed — main moved while the gates ran: ${moved.error}`);
  const pushed = git(cwd, ...PUSH_ARGV);
  if (!pushed.ok) {
    git(cwd, "update-ref", "-m", "push: refused, main restored", "refs/heads/main", main, s);
    const back = `main is back at ${main.slice(0, 8)} and dev is unchanged`;
    if (HOST_DIRTY.test(pushed.error))
      return err(`not pushed — the host has uncommitted changes on main; the user commits or stashes them on the host, and ${back}`);
    if (/non-fast-forward|fetch first|\[rejected\]/.test(pushed.error))
      return err(`origin/main moved while the push ran, so nothing is pushed, ${back} — run status again`);
    return err(`the push failed, ${back} — ${pushed.error}`);
  }
  const devMoved = git(cwd, "update-ref", "-m", "push: dev replayed onto the pushed commit", DEV, dev.tip, previous);
  if (!devMoved.ok) return err(`pushed ${s8}, but dev could not take the replayed ${dev.tip.slice(0, 8)} — ${devMoved.error}; run push.ts realign`);
  const remapped = remapIntegrated(cwd, dev.moved);
  if (!remapped.ok) return err(`pushed ${s8} and moved dev, but the integrated refs above the candidate were not remapped — ${remapped.error}`);
  const { line } = landing;
  if (line === undefined) return ok(dev.tip);
  const replay = git(cwd, "update-ref", "-m", "push: replayed above the pushed commit", line.ref, line.next, line.tip);
  return replay.ok
    ? ok(dev.tip)
    : err(`pushed ${s8}, but ${short(line.ref)} could not take the replayed ${line.next.slice(0, 8)} — ${replay.error}`);
}

function lineOnto(cwd: string, line: Line | undefined, x: string, s: string): Result<Landing["line"], string> {
  if (line === undefined) return ok(undefined);
  const next = realign(cwd, x, s, line.tip);
  if (!next.ok) return err(`not pushed — ${next.error}`);
  const before = treeOf(cwd, line.tip);
  const after = treeOf(cwd, next.data.tip);
  if (!before.ok || !after.ok || before.data !== after.data)
    return err(`not pushed — replaying the commits above the candidate would change ${short(line.ref)}'s tree`);
  return ok({ ...line, next: next.data.tip });
}

// Under the lock: dev is read again and replayed, main moves, the push runs, main is restored on a refusal, then dev and its integrated refs move.
/** Pushes `x` as one commit on `origin/main` once every gate holds again, replays `dev` onto it, and cleans what the push leaves: a promotion of `dev` by default, a hotfix with `hotfix`. @public */
export function push(env: WorkflowEnv, options: PushOptions): Result<PushReport, string> {
  const { cwd } = env;
  if (!FULL_SHA.test(options.x)) return err(`${options.x} is not a full 40-hex sha — name the candidate status reported`);
  const origin = localPushTargets(cwd, "origin");
  if (!origin.ok)
    return err(
      `not pushed — ${origin.error}. The push script pushes only to a local origin, the host repo; publishing beyond it is the user's step on the host`,
    );
  const wrongMode = modeFault(options);
  if (wrongMode !== undefined) return err(`not pushed — ${wrongMode}`);
  const main = preflight(cwd, options.x);
  if (!main.ok) return main;
  const line = options.hotfix === true ? hotfixLine(cwd, options.x) : ok(undefined);
  if (!line.ok) return line;
  const fault = commitMessageFault(cwd, options.subject);
  if (fault !== undefined) return err(`not pushed — ${refuseMessage(fault)}`);

  const status = pushStatus(env, {
    x: options.x,
    ...(options.hotfix === true ? { hotfix: true, reviewed: options.reviewed ?? [] } : {}),
    ...(options.integrated === undefined ? {} : { integrated: options.integrated }),
  });
  if (!status.ok) return err(`not pushed — ${status.error}`);
  const gate = gateFault(status.data, options);
  if (gate !== undefined) return err(`not pushed — ${gate}`);
  const { mode, x, tree, upstream } = status.data;

  const s = gitWithInput(cwd, `${options.subject}\n`, "commit-tree", tree, "-p", upstream, "-F", "-");
  if (!s.ok) return s;
  const squashed = treeOf(cwd, s.data);
  if (!squashed.ok || squashed.data !== tree) return err(`not pushed — the squashed commit's tree is not ${x.slice(0, 8)}'s`);
  const lineNext = lineOnto(cwd, line.data, x, s.data);
  if (!lineNext.ok) return lineNext;
  const landing: Landing = { main: main.data, s: s.data, ...(lineNext.data === undefined ? {} : { line: lineNext.data }) };

  let locked = false;
  const done = withMainLock(
    cwd,
    () => {
      locked = true;
      const previous = commitOf(cwd, DEV);
      if (!previous.ok) return err("not pushed — dev is gone");
      const dev = devOnto(cwd, mode, x, upstream, s.data, previous.data);
      if (!dev.ok) return err(`not pushed — dev cannot be replayed onto the pushed commit: ${dev.error}`);
      return landed(cwd, landing, dev.data, previous.data);
    },
    { ...(options.lockWaitMs === undefined ? {} : { waitMs: options.lockWaitMs }), ...(env.log === undefined ? {} : { log: env.log }) },
  );
  if (!done.ok) return locked ? done : err(`not pushed — ${done.error}`);
  const ids =
    mode === "promotion"
      ? [...status.data.tasks.map((task) => task.id), ...(options.integrated === undefined ? [] : [options.integrated.id])]
      : (options.reviewed ?? []).map((task) => task.id);
  return ok({
    mode,
    x,
    s: s.data,
    tree,
    main: s.data,
    dev: done.data,
    ...(lineNext.data === undefined ? {} : { line: short(lineNext.data.ref) }),
    clean: clean(env, { ids, pushed: { candidate: x, commit: s.data }, ...(options.tmp === undefined ? {} : { tmp: options.tmp }) }),
  });
}

/** Rebases `dev` onto `origin/main` under the main lock when it no longer descends from it, pushing nothing; a conflict leaves `dev` unchanged. @public */
export function realignDev(env: WorkflowEnv, options: { readonly lockWaitMs?: number } = {}): Result<{ previous: string; dev: string }, string> {
  const { cwd } = env;
  const fetched = git(cwd, "fetch", "--quiet", "origin");
  if (!fetched.ok) return err(`not realigned — ${fetched.error}`);
  const holder = checkedOutAt(cwd, DEV)[0];
  if (holder !== undefined) return err(`not realigned — dev is checked out at ${holder}, so moving it would change that worktree's files`);
  return withMainLock(
    cwd,
    () => {
      const previous = commitOf(cwd, DEV);
      if (!previous.ok) return err("not realigned — there is no dev; run the workspace command to make it");
      const upstream = commitOf(cwd, UPSTREAM);
      if (!upstream.ok) return err("not realigned — origin/main names no commit");
      if (isAncestor(cwd, upstream.data, previous.data)) return ok({ previous: previous.data, dev: previous.data });
      const replayed = realign(cwd, upstream.data, upstream.data, previous.data);
      if (!replayed.ok) return err(`not realigned, dev is unchanged — ${replayed.error}`);
      const moved = git(cwd, "update-ref", "-m", "realign: dev onto origin/main", DEV, replayed.data.tip, previous.data);
      if (!moved.ok) return err(`not realigned — ${moved.error}`);
      const remapped = remapIntegrated(cwd, replayed.data.moved);
      return remapped.ok
        ? ok({ previous: previous.data, dev: replayed.data.tip })
        : err(`dev moved to ${replayed.data.tip.slice(0, 8)}, but its integrated refs were not remapped — ${remapped.error}`);
    },
    { ...(options.lockWaitMs === undefined ? {} : { waitMs: options.lockWaitMs }), ...(env.log === undefined ? {} : { log: env.log }) },
  );
}

function cleanTask(at: string, here: string, id: string, carried?: string): CleanItem[] {
  const items: CleanItem[] = [];
  const scope = loadScope(at, id);
  const held = git(at, "rev-parse", "--verify", "--quiet", `refs/review/${id}`).ok || (scope.ok && scope.data !== undefined);
  const forgot = forgetScope(at, id);
  items.push(
    forgot.ok
      ? { item: `review ${id}`, state: held ? "repaired" : "ok", detail: held ? "review ref and scope deleted" : "nothing held" }
      : { item: `review ${id}`, state: "attention", detail: forgot.error },
  );
  items.push(removeReviewWorktree(at, id));
  const checked = taskId(id);
  if (!checked.ok) return [...items, { item: `task/${id}`, state: "attention", detail: checked.error }];
  items.push(...removeTaskWorktree(at, here, id, UPSTREAM, carried));
  return [...items, removeTaskBranch(at, id, UPSTREAM, carried)];
}

function sweepTmp(dir: string): CleanItem {
  const now = Date.now();
  const stale = readdirSync(dir).filter((name) => {
    const swept = (name.startsWith("forge-workflow-") && !name.startsWith("forge-workflow-repo-")) || name.startsWith("forge-check-");
    if (!swept) return false;
    try {
      return now - statSync(join(dir, name)).mtimeMs > STALE_TMP_MS;
    } catch {
      return false;
    }
  });
  for (const name of stale) rmSync(join(dir, name), { recursive: true, force: true });
  return {
    item: `temp ${dir}`,
    state: stale.length === 0 ? "ok" : "repaired",
    detail: stale.length === 0 ? "no stale check logs" : `removed ${stale.join(", ")}`,
  };
}

function advancePrimary(at: string, commit: string): CleanItem {
  const item = `primary clone ${at}`;
  const c8 = commit.slice(0, 8);
  const branch = git(at, "symbolic-ref", "--quiet", "HEAD");
  if (branch.ok)
    return branch.data === "refs/heads/main"
      ? { item, state: "ok", detail: "on main" }
      : { item, state: "attention", detail: `on ${short(branch.data)}, so it is left there` };
  const head = commitOf(at, "HEAD");
  if (!head.ok) return { item, state: "attention", detail: `HEAD is unreadable: ${head.error}` };
  if (head.data === commit) return { item, state: "ok", detail: `detached at the pushed ${c8}` };
  const h8 = head.data.slice(0, 8);
  if (porcelain(at) !== "") return { item, state: "attention", detail: `has changes, so its detached HEAD stays at ${h8}` };
  if (!isAncestor(at, head.data, commit))
    return { item, state: "attention", detail: `detached at ${h8}, which the pushed ${c8} does not contain, so it is left there` };
  const moved = git(at, "switch", "--quiet", "--detach", commit);
  return moved.ok
    ? { item, state: "repaired", detail: `detached HEAD moved from ${h8} to the pushed ${c8}` }
    : { item, state: "attention", detail: `moving its detached HEAD to ${c8} failed — ${moved.error}` };
}

function otherWorktrees(at: string, here: string): CleanItem[] {
  const listed = worktreeEntries(at);
  if (!listed.ok) return [{ item: "worktrees", state: "attention", detail: listed.error }];
  const review = `${basename(at)}-review-`;
  return listed.data
    .filter(({ path, branch }) => resolve(path) !== resolve(here) && existsSync(path) && branch?.startsWith("refs/heads/task/") !== true)
    .filter(({ path }) => !basename(path).startsWith(review) && !basename(path).startsWith("forge-check-"))
    .filter(({ path }) => porcelain(path) !== "")
    .map(({ path }) => ({ item: `worktree ${basename(path)}`, state: "attention", detail: `${path} has changes` }));
}

const STASH_BRANCH = /^(?:WIP on|On) (.+?): /;

function stashItem(cwd: string, ids: readonly string[]): CleanItem {
  const listed = git(cwd, "stash", "list", "--format=%gs");
  if (!listed.ok) return { item: "stash", state: "attention", detail: listed.error };
  const entries = listed.data.split("\n").filter((line) => line !== "");
  if (entries.length === 0) return { item: "stash", state: "ok", detail: "empty" };
  const branch = git(cwd, "symbolic-ref", "--quiet", "--short", "HEAD");
  const owned = new Set([...(branch.ok ? [branch.data] : []), ...ids.map((id) => `task/${id}`)]);
  const ours = entries.filter((entry) => owned.has(STASH_BRANCH.exec(entry)?.[1] ?? "")).length;
  return ours === 0
    ? { item: "stash", state: "ok", detail: "none from this worktree" }
    : { item: "stash", state: "attention", detail: `holds ${ours} entr(ies) from this worktree` };
}

function devItem(cwd: string): CleanItem {
  const dev = commitOf(cwd, DEV);
  const upstream = commitOf(cwd, UPSTREAM);
  if (!dev.ok) return { item: "dev", state: "ok", detail: "absent" };
  if (upstream.ok && isAncestor(cwd, upstream.data, dev.data)) return { item: "dev", state: "ok", detail: "descends from origin/main" };
  return { item: "dev", state: "attention", detail: `${dev.data.slice(0, 8)} does not descend from origin/main — run push.ts realign` };
}

function reported(cwd: string, attention: readonly string[], ids: readonly string[]): CleanItem[] {
  const items: CleanItem[] = [];
  const main = commitOf(cwd, "refs/heads/main");
  const upstream = commitOf(cwd, "origin/main");
  items.push(
    main.ok && upstream.ok && main.data === upstream.data
      ? { item: "main", state: "ok", detail: "at origin/main" }
      : { item: "main", state: "attention", detail: "local main is not origin/main" },
  );
  items.push(devItem(cwd));
  items.push(
    isClean(cwd)
      ? { item: "work tree", state: "ok", detail: "clean" }
      : { item: "work tree", state: "attention", detail: "has uncommitted changes" },
  );
  items.push(stashItem(cwd, ids));
  const remote = git(cwd, "branch", "--remotes", "--list", "origin/worktree-agent-*");
  items.push(
    remote.ok && remote.data === ""
      ? { item: "remote agent branches", state: "ok", detail: "none" }
      : {
          item: "remote agent branches",
          state: "attention",
          detail: `the user's to prune: ${remote.ok ? remote.data.replace(/\s+/g, " ").trim() : remote.error}`,
        },
  );
  const top = git(cwd, "rev-parse", "--show-toplevel");
  for (const path of attention)
    if (existsSync(join(top.ok ? top.data : cwd, path))) items.push({ item: path, state: "attention", detail: "present" });
  return items;
}

/** The pushed candidate, when its tree is the pushed commit's, so every branch it contains is on origin/main. */
function carriedCandidate(cwd: string, pushed: CleanOptions["pushed"]): string | undefined {
  if (pushed === undefined) return undefined;
  const candidate = treeOf(cwd, pushed.candidate);
  const commit = treeOf(cwd, pushed.commit);
  return candidate.ok && commit.ok && candidate.data === commit.data ? pushed.candidate : undefined;
}

/** Deletes what a push leaves behind and the script owns, and reports what needs a person: main off origin/main, a dirty tree, stash, changed worktrees, agent branches. @public */
export function clean(env: WorkflowEnv, options: CleanOptions = {}): CleanReport {
  const { cwd } = env;
  const ids = options.ids ?? [];
  const main = mainWorktree(cwd);
  const at = main.ok ? main.data : resolve(cwd);
  const top = git(cwd, "rev-parse", "--show-toplevel");
  const here = top.ok ? top.data : cwd;
  const local = reported(cwd, options.attention ?? CLEAN_ATTENTION_PATHS, ids);
  const carried = carriedCandidate(at, options.pushed);
  const tasks = ids.flatMap((id) => cleanTask(at, here, id, carried));
  const pruned = git(at, "worktree", "prune", "--verbose");
  const items: CleanItem[] = [
    ...tasks,
    pruned.ok
      ? { item: "worktree prune", state: pruned.data === "" ? "ok" : "repaired", detail: pruned.data === "" ? "nothing stale" : pruned.data }
      : { item: "worktree prune", state: "attention", detail: pruned.error },
    sweepTmp(options.tmp ?? tmpdir()),
    ...(options.pushed === undefined ? [] : [advancePrimary(at, options.pushed.commit)]),
    ...otherWorktrees(at, here),
    ...local,
  ];
  return { items, green: items.every((entry) => entry.state !== "attention") };
}
