import { existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { localPushTargets } from "../../../src/tooling/cli/remote";
import { commitOf, git, isAncestor, mainWorktree, type WorkflowEnv, worktreeEntries } from "./git";
import { taskId } from "./scope";
import { reviewWorktreePath } from "./tidy";

/** The clone under the work root that agents work in, the host checkout it pushes to, and how it was reached. @public */
export interface Workspace {
  /** The clone's main worktree, under the work root. */
  readonly clone: string;
  /** The host checkout the clone was made from and pushes main back to. */
  readonly host: string;
  /** The host checkout's directory name, which is also the clone's. */
  readonly repo: string;
  /** Whether the run started in the host checkout or in the clone. */
  readonly from: "host" | "clone";
  /** Whether the clone was made by this run, or already existed and was fetched. */
  readonly action: "cloned" | "fetched";
  /** Whether this run made the clone's `dev` trunk at `origin/main`, or found it there and left it alone. */
  readonly dev: "created" | "present";
  /** What a person should know about the host's push setting and the clone's `dev`. */
  readonly notes: readonly string[];
}

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const UPDATE_INSTEAD = "updateInstead";
const DEV = "refs/heads/dev";
const ORIGIN_MAIN = "refs/remotes/origin/main";

type Located = { readonly main: string; readonly from: "clone"; readonly host: string } | { readonly main: string; readonly from: "host" };

/** The directory every clone and worktree is made under: `env.workRoot`, else `~/work`. @internal */
export function workRootOf(env: Pick<WorkflowEnv, "workRoot">): string {
  return env.workRoot ?? join(homedir(), "work");
}

function isBelow(root: string, target: string): boolean {
  const inside = relative(root, target);
  return inside !== "" && !isAbsolute(inside) && !inside.startsWith("..");
}

/** Where the clone of `repo` goes under `workRoot`, refusing a name that would land anywhere else. @internal */
export function cloneTarget(workRoot: string, repo: string): Result<string, string> {
  if (!REPO_NAME.test(repo) || repo === "." || repo === "..") return err(`${JSON.stringify(repo)} is not a repository name a clone can take`);
  const root = resolve(workRoot);
  const target = resolve(root, repo);
  return isBelow(root, target) ? ok(target) : err(`${target} is not inside the work root ${root}`);
}

function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

// Read through symlinks, since git names a worktree by its real path and the work root may be named through a link.
function underWorkRoot(env: Pick<WorkflowEnv, "workRoot">, path: string): Result<string, string> {
  const root = realOrResolved(workRootOf(env));
  return isBelow(root, join(realOrResolved(dirname(path)), basename(path))) ? ok(path) : err(`${path} is not inside the work root ${root}`);
}

function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function locate(env: WorkflowEnv): Result<Located, string> {
  const main = mainWorktree(env.cwd);
  if (!main.ok) return err(`${env.cwd} is not inside a git checkout`);
  const targets = localPushTargets(main.data, "origin");
  if (!targets.ok) return ok({ main: main.data, from: "host" });
  const [host] = targets.data;
  if (targets.data.length !== 1 || host === undefined) return err(`origin pushes to ${String(targets.data.length)} directories`);
  const clone = cloneTarget(workRootOf(env), basename(host));
  if (!clone.ok) return clone;
  if (!samePath(main.data, clone.data)) return err(`${main.data} has a local origin but is not its clone under the work root, ${clone.data}`);
  return ok({ main: main.data, from: "clone", host });
}

function ensureUpdateInstead(host: string): Result<string[], string> {
  const bare = git(host, "rev-parse", "--is-bare-repository");
  if (!bare.ok) return bare;
  if (bare.data === "true") return ok([]);
  const value = git(host, "config", "--default", "", "--get", "receive.denyCurrentBranch");
  if (!value.ok) return value;
  if (value.data === UPDATE_INSTEAD) return ok([]);
  if (value.data !== "") {
    return ok([
      `${host} sets receive.denyCurrentBranch to ${value.data}, so a push of main will be refused until it is ${UPDATE_INSTEAD} — left as it is`,
    ]);
  }
  const set = git(host, "config", "receive.denyCurrentBranch", UPDATE_INSTEAD);
  return set.ok ? ok([`set receive.denyCurrentBranch to ${UPDATE_INSTEAD} in ${host}, so a push of main updates its checkout`]) : set;
}

function isCloneOf(target: string, host: string): boolean {
  const main = mainWorktree(target);
  if (!main.ok || !samePath(main.data, target)) return false;
  const targets = localPushTargets(target, "origin");
  return targets.ok && targets.data.length === 1 && targets.data[0] !== undefined && samePath(targets.data[0], host);
}

function provision(host: string, workRoot: string): Result<{ clone: string; action: Workspace["action"] }, string> {
  const target = cloneTarget(workRoot, basename(host));
  if (!target.ok) return target;
  const clone = target.data;
  if (existsSync(clone) && readdirSync(clone).length > 0) {
    if (!isCloneOf(clone, host)) return err(`${clone} exists and is not a clone of ${host} — move it aside`);
    const fetched = git(clone, "fetch", "--quiet", "origin");
    return fetched.ok ? ok({ clone, action: "fetched" }) : fetched;
  }
  mkdirSync(resolve(workRoot), { recursive: true });
  const cloned = git(resolve(workRoot), "clone", "--quiet", host, clone);
  if (!cloned.ok) return cloned;
  // The clone's main worktree stays detached, so main is checked out nowhere and a push may move it.
  const detached = git(clone, "switch", "--quiet", "--detach");
  return detached.ok ? ok({ clone, action: "cloned" }) : detached;
}

/** Makes the clone's `dev` trunk at `origin/main` when it has none, and never moves one that exists. @internal */
export function ensureDev(clone: string): Result<"created" | "present", string> {
  if (commitOf(clone, DEV).ok) return ok("present");
  // An empty old value makes the update create-only, so a dev made meanwhile is never overwritten.
  const made = git(clone, "update-ref", "-m", "workspace: dev at origin/main", DEV, ORIGIN_MAIN, "");
  if (made.ok) return ok("created");
  return commitOf(clone, DEV).ok ? ok("present") : err(`making dev at origin/main in ${clone} failed — ${made.error}`);
}

function devNotes(clone: string): string[] {
  const dev = commitOf(clone, DEV);
  const upstream = commitOf(clone, ORIGIN_MAIN);
  if (!dev.ok || !upstream.ok || isAncestor(clone, upstream.data, dev.data)) return [];
  return [
    `dev ${dev.data.slice(0, 8)} does not descend from origin/main ${upstream.data.slice(0, 8)} — it is left as it is until a promotion or a realign moves it`,
  ];
}

function finish(clone: string, host: string, from: Workspace["from"], action: Workspace["action"]): Result<Workspace, string> {
  const notes = ensureUpdateInstead(host);
  if (!notes.ok) return notes;
  const dev = ensureDev(clone);
  if (!dev.ok) return dev;
  return ok({ clone, host, repo: basename(host), from, action, dev: dev.data, notes: [...notes.data, ...devNotes(clone)] });
}

/** Finds the clone under the work root from the host checkout or from the clone itself, making or fetching it, makes its `dev` when absent, and lets the host take a push of main. @public */
export function resolveWorkspace(env: WorkflowEnv): Result<Workspace, string> {
  const located = locate(env);
  if (!located.ok) return located;
  const { main } = located.data;
  if (located.data.from === "clone") {
    const fetched = git(main, "fetch", "--quiet", "origin");
    return fetched.ok ? finish(main, located.data.host, "clone", "fetched") : fetched;
  }
  const made = provision(main, workRootOf(env));
  return made.ok ? finish(made.data.clone, main, "host", made.data.action) : made;
}

/** `env` moved into the clone when it starts in the host checkout, and unchanged, with nothing fetched, when it starts in the clone. @internal */
export function workspaceEnv(env: WorkflowEnv): Result<{ env: WorkflowEnv; from: "host" | "clone" }, string> {
  const located = locate(env);
  if (!located.ok) return located;
  if (located.data.from === "clone") return ok({ env, from: "clone" });
  const workspace = resolveWorkspace(env);
  return workspace.ok ? ok({ env: { ...env, cwd: workspace.data.clone }, from: "host" }) : workspace;
}

function foundClone(env: Pick<WorkflowEnv, "cwd" | "workRoot">): Result<Located & { readonly clone: string }, string> {
  const located = locate(env);
  if (!located.ok) return located;
  if (located.data.from === "clone") return ok({ ...located.data, clone: located.data.main });
  const target = cloneTarget(workRootOf(env), basename(located.data.main));
  if (!target.ok) return target;
  return isCloneOf(target.data, located.data.main)
    ? ok({ ...located.data, clone: target.data })
    : err(`${located.data.main} has no clone at ${target.data} yet`);
}

/** Where a diff started at `env.cwd` is read: in place, unless `env.cwd` is a host checkout with a clone, which is refused with the clone's worktrees to choose from. @internal */
export function diffRoot(env: Pick<WorkflowEnv, "cwd" | "workRoot">): Result<string, string> {
  const found = foundClone(env);
  if (!found.ok || found.data.from === "clone") return ok(env.cwd);
  const { clone } = found.data;
  const entries = worktreeEntries(clone);
  const choices = entries.ok ? entries.data.map(({ path }) => path).filter((path) => !samePath(path, clone)) : [];
  const listed = choices.length === 0 ? "" : `: ${choices.join(", ")}`;
  return err(`a diff from the host checkout ${found.data.main} needs \`root\`, the worktree of ${clone} whose files are judged${listed}`);
}

/** `path` when it is a worktree of the clone `env.cwd` belongs to or was made from, and under the work root. @internal */
export function cloneWorktree(env: Pick<WorkflowEnv, "cwd" | "workRoot">, path: string): Result<string, string> {
  const found = foundClone(env);
  if (!found.ok) return found;
  const inside = underWorkRoot(env, resolve(path));
  if (!inside.ok) return inside;
  const entries = worktreeEntries(found.data.clone);
  if (!entries.ok) return entries;
  const entry = entries.data.find((candidate) => samePath(candidate.path, inside.data));
  return entry === undefined ? err(`${path} is not a worktree of ${found.data.clone}`) : ok(entry.path);
}

function cloneOf(env: WorkflowEnv): Result<string, string> {
  const moved = workspaceEnv(env);
  return moved.ok ? mainWorktree(moved.data.env.cwd) : moved;
}

function cutFrom(clone: string, from: "dev" | "main"): Result<string, string> {
  if (from === "main") {
    const fetched = git(clone, "fetch", "--quiet", "origin");
    if (!fetched.ok) return fetched;
    const upstream = commitOf(clone, ORIGIN_MAIN);
    return upstream.ok ? upstream : err(`origin/main names no commit in ${clone}`);
  }
  const dev = ensureDev(clone);
  if (!dev.ok) return dev;
  const tip = commitOf(clone, DEV);
  return tip.ok ? tip : err(`dev names no commit in ${clone}`);
}

/** The worktree of `task/<id>` at `<clone>.task-<id>`, cutting the branch from `dev`, or from `origin/main` when `from` is `main`, when it does not exist. @internal */
export function taskWorktree(env: WorkflowEnv, id: string, from: "dev" | "main" = "dev"): Result<string, string> {
  const checked = taskId(id);
  if (!checked.ok) return checked;
  const clone = cloneOf(env);
  if (!clone.ok) return clone;
  const path = underWorkRoot(env, `${clone.data}.task-${id}`);
  if (!path.ok) return path;
  const branch = `refs/heads/task/${id}`;
  const entries = worktreeEntries(clone.data);
  if (!entries.ok) return entries;
  const registered = entries.data.find((entry) => resolve(entry.path) === resolve(path.data));
  if (registered !== undefined) {
    if (registered.branch === branch) return ok(path.data);
    return err(`${path.data} is a worktree of ${clone.data} with ${registered.branch ?? "a detached HEAD"} checked out, not task/${id}`);
  }
  if (existsSync(path.data)) return err(`${path.data} exists and is not a worktree of ${clone.data} — move it aside`);
  if (commitOf(clone.data, branch).ok) {
    const holder = entries.data.find((entry) => entry.branch === branch);
    if (holder !== undefined) return err(`task/${id} is checked out at ${holder.path} — work there, or switch that worktree off it first`);
    const added = git(clone.data, "worktree", "add", "--quiet", path.data, `task/${id}`);
    return added.ok ? ok(path.data) : added;
  }
  const base = cutFrom(clone.data, from);
  if (!base.ok) return base;
  const added = git(clone.data, "worktree", "add", "--quiet", "-b", `task/${id}`, path.data, base.data);
  return added.ok ? ok(path.data) : added;
}

/** The review worktree of task `id`, detached at `tip`: made when absent, moved when it is clean, and refused when it has changes. @internal */
export function reviewWorktree(env: WorkflowEnv, id: string, tip: string): Result<string, string> {
  const clone = cloneOf(env);
  if (!clone.ok) return clone;
  const named = reviewWorktreePath(clone.data, id);
  if (!named.ok) return named;
  const path = underWorkRoot(env, named.data);
  if (!path.ok) return path;
  const commit = commitOf(clone.data, tip);
  if (!commit.ok) return err(`${tip} names no commit in ${clone.data}`);
  const entries = worktreeEntries(clone.data);
  if (!entries.ok) return entries;
  if (entries.data.some((entry) => resolve(entry.path) === resolve(path.data))) {
    const status = git(path.data, "status", "--porcelain");
    if (!status.ok) return status;
    if (status.data !== "") return err(`${path.data} has changes, so it is not moved to ${commit.data.slice(0, 8)} — the reviewer clears it first`);
    const moved = git(path.data, "checkout", "--quiet", "--detach", commit.data);
    return moved.ok ? ok(path.data) : moved;
  }
  if (existsSync(path.data)) return err(`${path.data} exists and is not a worktree of ${clone.data} — move it aside`);
  const added = git(clone.data, "worktree", "add", "--quiet", "--detach", path.data, commit.data);
  return added.ok ? ok(path.data) : added;
}

/** The one worktree whose checked-out branch holds `x`, narrowed to the `task/<id>` branches of `ids` when several do. @internal */
export function worktreeHolding(cwd: string, x: string, ids: readonly string[]): Result<string, string> {
  const commit = commitOf(cwd, x);
  if (!commit.ok) return err(`${x} names no commit`);
  const entries = worktreeEntries(cwd);
  if (!entries.ok) return entries;
  const holding = entries.data.filter((entry) => entry.branch !== undefined && isAncestor(cwd, commit.data, entry.branch));
  const tasks = new Set(ids.map((id) => `refs/heads/task/${id}`));
  const narrowed = holding.length > 1 ? holding.filter((entry) => tasks.has(entry.branch ?? "")) : holding;
  const [only] = narrowed;
  if (narrowed.length === 1 && only !== undefined) return ok(only.path);
  const found = holding.map((entry) => `${entry.path} (${(entry.branch ?? "").replace(/^refs\/heads\//, "")})`).join(", ");
  return err(
    `no single worktree's branch holds ${commit.data.slice(0, 8)}${found === "" ? "" : ` — found ${found}`}; run the push from the task's worktree`,
  );
}
