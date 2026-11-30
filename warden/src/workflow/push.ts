import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { env as processEnv } from "node:process";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { localPushTargets } from "../../../src/tooling/cli/remote";
import {
  changedFiles,
  checkedGreen,
  commitOf,
  git,
  gitWithInput,
  isAncestor,
  isClean,
  mainWorktree,
  runCheck,
  treeOf,
  type WorkflowEnv,
} from "./git";
import { withMainLock } from "./lock";
import { commitMessageFault, refuseMessage } from "./message";
import { type Coverage, coverage, forgetScope, loadScope, type ReviewedTask, taskId } from "./scope";

/** The one push the script makes: no option, no refspec, no config. @public */
export const PUSH_ARGV: readonly string[] = ["push", "origin", "main"];

/** The temp paths `clean` reports when present, relative to the work tree. @internal */
export const CLEAN_ATTENTION_PATHS: readonly string[] = ["tmp/doc-standard/claims", "tmp/doc-standard/locks"];

const FULL_SHA = /^[0-9a-f]{40}$/;
const STALE_TMP_MS = 60 * 60 * 1000;
const HOST_DIRTY = /\[remote rejected\] main -> main \(Working directory has (?:unstaged|staged) changes\)/;

/** What a push of the candidate would meet, read without moving any ref. @public */
export interface PushStatus {
  readonly x: string;
  readonly tree: string;
  readonly upstream: string;
  /** Whether `upstream` is an ancestor of the candidate, so its tree loses nothing upstream holds. */
  readonly contained: boolean;
  readonly coverage: Coverage;
  readonly structure: readonly string[];
  /** Whether the task check already ran green on the candidate's tree. */
  readonly checked: boolean;
}

/** The candidate and the reviewed tips a status or a push is read against. @public */
export interface StatusOptions {
  readonly x: string;
  readonly reviewed: readonly ReviewedTask[];
  /** Defaults to `origin/main`. */
  readonly upstream?: string;
}

/** A push of the candidate as one squashed commit on `origin/main`. @public */
export interface PushOptions {
  /** The candidate's full sha; it is the pushing worktree's branch or an ancestor of it. */
  readonly x: string;
  readonly subject: string;
  readonly reviewed: readonly ReviewedTask[];
  /** The push that closes an epic: the full gate is cc-tester's, so the push needs the sha it checked. */
  readonly full?: boolean;
  /** The sha `cc-tester` ran `bun run verify` on, green. */
  readonly checked?: string;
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
  /** The pushed task ids whose review refs, scopes and branches `clean` owns. */
  readonly ids?: readonly string[];
  /** Where stale `forge-workflow-*` directories are swept; defaults to the system temp. */
  readonly tmp?: string;
  /** Paths reported when present; defaults to {@link CLEAN_ATTENTION_PATHS}. */
  readonly attention?: readonly string[];
  /** The candidate a push carried and the commit it pushed; a task branch the candidate contains is then held when both trees match. */
  readonly pushed?: { readonly candidate: string; readonly commit: string };
}

/** The squashed commit pushed, the candidate it carries, and the clean that followed. @public */
export interface PushReport {
  readonly x: string;
  readonly s: string;
  readonly tree: string;
  /** Local `main` after the push: the pushed commit, with the commits above the candidate replayed onto it when the push ran from `main`. */
  readonly main: string;
  /** The branch the push ran from, whose commits above the candidate were replayed onto the pushed commit. */
  readonly line: string;
  readonly clean: CleanReport;
}

function treeEntries(cwd: string, ref: string, ...args: string[]): Result<Set<string>, string> {
  const listed = git(cwd, "ls-tree", "--name-only", ...args, ref);
  return listed.ok ? ok(new Set(listed.data.split("\n").filter((line) => line !== ""))) : err(listed.error);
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

/** Reads what a push of `x` would meet — coverage, structure and the check — after fetching, moving no local ref. @public */
export function pushStatus(env: WorkflowEnv, options: StatusOptions): Result<PushStatus, string> {
  const { cwd } = env;
  const upstreamName = options.upstream ?? "origin/main";
  const fetched = git(cwd, "fetch", "--quiet", "origin");
  if (!fetched.ok) return fetched;
  const x = commitOf(cwd, options.x);
  if (!x.ok) return err(`${options.x} names no commit`);
  const upstream = commitOf(cwd, upstreamName);
  if (!upstream.ok) return err(`${upstreamName} names no commit`);
  const tree = treeOf(cwd, x.data);
  if (!tree.ok) return tree;
  const covered = coverage(cwd, x.data, options.reviewed, upstream.data);
  if (!covered.ok) return covered;
  const structure = addedStructure(cwd, upstream.data, x.data);
  if (!structure.ok) return structure;
  return ok({
    x: x.data,
    tree: tree.data,
    upstream: upstream.data,
    contained: isAncestor(cwd, upstream.data, x.data),
    coverage: covered.data,
    structure: structure.data,
    checked: checkedGreen(env, tree.data),
  });
}

function gateFault(env: WorkflowEnv, status: PushStatus, options: PushOptions): string | undefined {
  if (!status.contained)
    return `origin/main ${status.upstream.slice(0, 8)} is not an ancestor of ${status.x.slice(0, 8)}, so its tree would drop upstream work — rebase the branch you push from onto origin/main and run status again`;
  const { stale, uncovered } = status.coverage;
  if (stale.length > 0)
    return `the candidate drifted from what was reviewed on ${[...new Set(stale.flatMap((task) => task.files))].join(", ")}, so ${stale.length} task(s) reopen — run push status for the handoff command`;
  if (uncovered.length > 0) return `no reviewed scope covers ${uncovered.join(", ")}`;
  if (status.structure.length > 0 && options.structureApproved !== true)
    return `the candidate adds structure the user has not approved — ${status.structure.join("; ")}. Ask the user, and rerun with --structure-approved only once they say yes`;
  if (options.full === true) {
    if (options.checked === undefined) return `send \`bun run verify\` on ${status.x} to cc-tester, then rerun with --checked ${status.x}`;
    if (options.checked !== status.x) return `--checked names ${options.checked}, but the candidate is ${status.x} — the full gate must run on it`;
    return undefined;
  }
  const ran = runCheck(env, status.x);
  return ran.ok ? undefined : ran.error;
}

function replayed(cwd: string, from: string, onto: string, until: string): Result<string, string> {
  const shas = git(cwd, "rev-list", "--reverse", "--topo-order", `${from}..${until}`);
  if (!shas.ok) return shas;
  let parent = onto;
  for (const sha of shas.data.split("\n").filter((line) => line !== "")) {
    const meta = git(cwd, "log", "-1", "--format=%an%x00%ae%x00%ad%x00%P", "--date=raw", sha);
    const message = git(cwd, "log", "-1", "--format=%B", sha);
    const tree = treeOf(cwd, sha);
    if (!meta.ok || !message.ok || !tree.ok) return err(`commit ${sha.slice(0, 8)} could not be read to replay it`);
    const [name = "", email = "", date = "", parents = ""] = meta.data.split("\0");
    if (parents.includes(" ")) return err(`${sha.slice(0, 8)} above the candidate is a merge, which is not replayed — rebase it away first`);
    const env = { ...processEnv, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date };
    const made = spawnSync("git", ["commit-tree", tree.data, "-p", parent, "-F", "-"], { cwd, env, encoding: "utf-8", input: `${message.data}\n` });
    if (made.status !== 0) return err(`replaying ${sha.slice(0, 8)} failed: ${(made.stderr ?? "").trim()}`);
    parent = (made.stdout ?? "").trim();
  }
  return ok(parent);
}

const short = (ref: string): string => ref.replace(/^refs\/heads\//, "");

/** Pushes `x` as one commit on `origin/main` once every gate holds again, replays the commits above it on the pushing worktree's branch, and cleans what the push leaves. @public */
export function push(env: WorkflowEnv, options: PushOptions): Result<PushReport, string> {
  const { cwd } = env;
  if (!FULL_SHA.test(options.x)) return err(`${options.x} is not a full 40-hex sha — name the candidate status reported`);
  const origin = localPushTargets(cwd, "origin");
  if (!origin.ok)
    return err(
      `not pushed — ${origin.error}. The push script pushes only to a local origin, the host repo; publishing beyond it is the user's step on the host`,
    );
  if (!isClean(cwd)) return err("the worktree you push from has uncommitted changes — somebody is working there, so nothing is pushed");
  const line = git(cwd, "symbolic-ref", "--quiet", "HEAD");
  if (!line.ok) return err("the worktree you push from has no branch checked out — push from main's worktree or the task's");
  const onMain = line.data === "refs/heads/main";
  const lineTip = commitOf(cwd, line.data);
  if (!lineTip.ok) return err(`${short(line.data)} names no commit to push`);
  const main = commitOf(cwd, "refs/heads/main");
  if (!main.ok) return err("there is no local main to push");
  const x8 = options.x.slice(0, 8);
  if (!isAncestor(cwd, options.x, lineTip.data)) return err(`${x8} is not local ${short(line.data)} or an ancestor of it`);
  if (!onMain) {
    const holder = checkedOutAt(cwd, "refs/heads/main")[0];
    if (holder !== undefined)
      return err(
        `main is checked out at ${holder}, so moving it would change that worktree's files — run \`git -C ${holder} switch --detach\` there first`,
      );
    if (!isAncestor(cwd, main.data, options.x))
      return err(
        `local main ${main.data.slice(0, 8)} holds commits ${x8} does not, and pushing from ${short(line.data)} would drop them — push them from main's worktree first`,
      );
  }
  const fault = commitMessageFault(cwd, options.subject);
  if (fault !== undefined) return err(`not pushed — ${refuseMessage(fault)}`);

  const status = pushStatus(env, { x: options.x, reviewed: options.reviewed });
  if (!status.ok) return err(`not pushed — ${status.error}`);
  const gate = gateFault(env, status.data, options);
  if (gate !== undefined) return err(`not pushed — ${gate}`);

  const s = gitWithInput(cwd, `${options.subject}\n`, "commit-tree", status.data.tree, "-p", status.data.upstream, "-F", "-");
  if (!s.ok) return s;
  const squashed = treeOf(cwd, s.data);
  if (!squashed.ok || squashed.data !== status.data.tree)
    return err(`not pushed — the squashed commit's tree is not ${status.data.x.slice(0, 8)}'s`);
  const next = replayed(cwd, status.data.x, s.data, lineTip.data);
  if (!next.ok) return err(`not pushed — ${next.error}`);
  const nextTree = treeOf(cwd, next.data);
  const lineTree = treeOf(cwd, lineTip.data);
  if (!nextTree.ok || !lineTree.ok || nextTree.data !== lineTree.data)
    return err(`not pushed — replaying the commits above the candidate would change ${short(line.data)}'s tree`);

  let locked = false;
  const landed = withMainLock(
    cwd,
    () => {
      locked = true;
      const moved = git(cwd, "update-ref", "-m", "push: squashed candidate", "refs/heads/main", s.data, main.data);
      if (!moved.ok) return err(`not pushed — main moved while the gates ran: ${moved.error}`);
      const pushed = git(cwd, ...PUSH_ARGV);
      if (!pushed.ok) {
        git(cwd, "update-ref", "-m", "push: refused, main restored", "refs/heads/main", main.data, s.data);
        if (HOST_DIRTY.test(pushed.error))
          return err(
            `not pushed — the host has uncommitted changes on main; the user commits or stashes them on the host, and local main is back at ${main.data.slice(0, 8)}`,
          );
        if (/non-fast-forward|fetch first|\[rejected\]/.test(pushed.error))
          return err(`origin/main moved while the push ran, so nothing is pushed and main is back at ${main.data.slice(0, 8)} — run status again`);
        return err(`the push failed, and main is back at ${main.data.slice(0, 8)} — ${pushed.error}`);
      }
      const replay = git(cwd, "update-ref", "-m", "push: replayed above the pushed commit", line.data, next.data, onMain ? s.data : lineTip.data);
      if (!replay.ok)
        return err(`pushed ${s.data.slice(0, 8)}, but ${short(line.data)} could not take the replayed ${next.data.slice(0, 8)} — ${replay.error}`);
      return ok(undefined);
    },
    { ...(options.lockWaitMs === undefined ? {} : { waitMs: options.lockWaitMs }), ...(env.log === undefined ? {} : { log: env.log }) },
  );
  if (!landed.ok) return locked ? landed : err(`not pushed — ${landed.error}`);
  return ok({
    x: status.data.x,
    s: s.data,
    tree: status.data.tree,
    main: onMain ? next.data : s.data,
    line: short(line.data),
    clean: clean(env, {
      ids: options.reviewed.map((task) => task.id),
      pushed: { candidate: status.data.x, commit: s.data },
      ...(options.tmp === undefined ? {} : { tmp: options.tmp }),
    }),
  });
}

function porcelain(cwd: string): string {
  const listed = git(cwd, "status", "--porcelain");
  return listed.ok ? listed.data : "unreadable";
}

function branchHeld(cwd: string, branch: string, upstream: string, carried?: string): boolean {
  if (isAncestor(cwd, branch, upstream)) return true;
  if (carried !== undefined && isAncestor(cwd, branch, carried)) return true;
  const fork = git(cwd, "merge-base", branch, upstream);
  if (!fork.ok) return false;
  const files = changedFiles(cwd, fork.data, branch);
  return files.ok && (files.data.length === 0 || git(cwd, "diff", "--quiet", branch, upstream, "--", ...files.data).ok);
}

interface WorktreeEntry {
  readonly path: string;
  readonly branch?: string;
}

function worktreeEntries(cwd: string): Result<WorktreeEntry[], string> {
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

function checkedOutAt(cwd: string, ref: string): string[] {
  const entries = worktreeEntries(cwd);
  return entries.ok ? entries.data.filter((entry) => entry.branch === ref).map((entry) => entry.path) : [];
}

/** The review worktree of task `id`: `<main worktree>-review-<id>` beside the clone's main worktree. @internal */
export function reviewWorktreePath(cwd: string, id: string): Result<string, string> {
  const checked = taskId(id);
  if (!checked.ok) return checked;
  const main = mainWorktree(cwd);
  return main.ok ? ok(join(dirname(main.data), `${basename(main.data)}-review-${id}`)) : main;
}

function removeReviewWorktree(cwd: string, id: string): CleanItem {
  const path = reviewWorktreePath(cwd, id);
  if (!path.ok) return { item: `review worktree ${id}`, state: "attention", detail: path.error };
  const item = `review worktree ${path.data}`;
  if (!existsSync(path.data)) return { item, state: "ok", detail: "absent" };
  const registered = worktreeEntries(cwd);
  if (!registered.ok) return { item, state: "attention", detail: registered.error };
  if (!registered.data.some((listed) => resolve(listed.path) === resolve(path.data)))
    return { item, state: "attention", detail: "not a worktree of this clone, left as it is" };
  if (porcelain(path.data) !== "") return { item, state: "attention", detail: "has changes, so it is left as it is" };
  const removed = git(cwd, "worktree", "remove", path.data);
  return removed.ok ? { item, state: "repaired", detail: "removed" } : { item, state: "attention", detail: removed.error };
}

function removeTaskWorktree(at: string, here: string, id: string, carried?: string): CleanItem[] {
  const checked = taskId(id);
  if (!checked.ok) return [{ item: `task worktree ${id}`, state: "attention", detail: checked.error }];
  const branch = `task/${id}`;
  return checkedOutAt(at, `refs/heads/${branch}`)
    .filter((path) => resolve(path) !== resolve(at))
    .map((path): CleanItem => {
      const item = `task worktree ${path}`;
      if (porcelain(path) !== "") return { item, state: "attention", detail: "has changes, so it is kept" };
      if (!branchHeld(at, branch, "origin/main", carried))
        return { item, state: "attention", detail: "its branch holds work origin/main does not, so it is kept" };
      const removed = git(at, "worktree", "remove", path);
      if (!removed.ok) return { item, state: "attention", detail: removed.error };
      const moved = resolve(path) === resolve(here) ? `; work continues in ${at}` : "";
      return { item, state: "repaired", detail: `removed${moved}` };
    });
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
  const branch = `task/${id}`;
  const checked = taskId(id);
  if (!checked.ok) return [...items, { item: branch, state: "attention", detail: checked.error }];
  items.push(...removeTaskWorktree(at, here, id, carried));
  if (!git(at, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).ok)
    return [...items, { item: branch, state: "ok", detail: "no branch" }];
  if (!branchHeld(at, branch, "origin/main", carried))
    return [...items, { item: branch, state: "attention", detail: "holds work origin/main does not, so it is kept" }];
  if (checkedOutAt(at, `refs/heads/${branch}`).length > 0)
    return [...items, { item: branch, state: "attention", detail: "checked out in a worktree, so it is kept" }];
  const deleted = git(at, "branch", "--quiet", "-D", branch);
  return [
    ...items,
    deleted.ok
      ? { item: branch, state: "repaired", detail: "deleted, its work is on origin/main" }
      : { item: branch, state: "attention", detail: deleted.error },
  ];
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

function reported(cwd: string, attention: readonly string[], ids: readonly string[]): CleanItem[] {
  const items: CleanItem[] = [];
  const main = commitOf(cwd, "refs/heads/main");
  const upstream = commitOf(cwd, "origin/main");
  items.push(
    main.ok && upstream.ok && main.data === upstream.data
      ? { item: "main", state: "ok", detail: "at origin/main" }
      : { item: "main", state: "attention", detail: "local main is not origin/main" },
  );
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
