import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { env as processEnv } from "node:process";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { changedFiles, checkedGreen, commitOf, git, gitWithInput, isAncestor, isClean, runCheck, treeOf, type WorkflowEnv } from "./git";
import { commitMessageFault, refuseMessage } from "./message";
import { type Coverage, coverage, forgetScope, loadScope, type ReviewedTask } from "./scope";

/** The one push the script makes: no option, no refspec, no config. @public */
export const PUSH_ARGV: readonly string[] = ["push", "origin", "main"];

/** The temp paths `clean` reports when present, relative to the work tree. @internal */
export const CLEAN_ATTENTION_PATHS: readonly string[] = ["tmp/doc-standard/claims", "tmp/doc-standard/locks"];

const FULL_SHA = /^[0-9a-f]{40}$/;
const STALE_TMP_MS = 60 * 60 * 1000;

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
  /** The candidate's full sha; it is local `main` or an ancestor of it. */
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
  /** Defaults to `../<repository>-review` beside the work tree, `<repository>` being its top-level directory's name. */
  readonly reviewWorktree?: string;
  /** Where stale `forge-workflow-*` directories are swept; defaults to the system temp. */
  readonly tmp?: string;
  /** Paths reported when present; defaults to {@link CLEAN_ATTENTION_PATHS}. */
  readonly attention?: readonly string[];
}

/** The squashed commit pushed, the candidate it carries, and the clean that followed. @public */
export interface PushReport {
  readonly x: string;
  readonly s: string;
  readonly tree: string;
  /** Local `main` after the commits above the candidate were replayed onto the pushed commit. */
  readonly main: string;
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
    return `origin/main ${status.upstream.slice(0, 8)} is not an ancestor of ${status.x.slice(0, 8)}, so its tree would drop upstream work — rebase main onto origin/main and run status again`;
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

/** Pushes `x` as one commit on `origin/main` once every gate holds again, replays local commits above it, and cleans what the push leaves. @public */
export function push(env: WorkflowEnv, options: PushOptions): Result<PushReport, string> {
  const { cwd } = env;
  if (!FULL_SHA.test(options.x)) return err(`${options.x} is not a full 40-hex sha — name the candidate status reported`);
  if (!isClean(cwd)) return err("the work tree has uncommitted changes — somebody is working there, so nothing is pushed");
  const main = commitOf(cwd, "refs/heads/main");
  if (!main.ok) return err("there is no local main to push");
  if (!isAncestor(cwd, options.x, main.data)) return err(`${options.x.slice(0, 8)} is not local main or an ancestor of it`);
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
  const next = replayed(cwd, status.data.x, s.data, main.data);
  if (!next.ok) return err(`not pushed — ${next.error}`);
  const nextTree = treeOf(cwd, next.data);
  const mainTree = treeOf(cwd, main.data);
  if (!nextTree.ok || !mainTree.ok || nextTree.data !== mainTree.data)
    return err("not pushed — replaying the commits above the candidate would change main's tree");

  const moved = git(cwd, "update-ref", "-m", "push: squashed candidate", "refs/heads/main", s.data, main.data);
  if (!moved.ok) return err(`not pushed — main moved while the gates ran: ${moved.error}`);
  const pushed = git(cwd, ...PUSH_ARGV);
  if (!pushed.ok) {
    git(cwd, "update-ref", "-m", "push: refused, main restored", "refs/heads/main", main.data, s.data);
    if (/non-fast-forward|fetch first|\[rejected\]/.test(pushed.error))
      return err(`origin/main moved while the push ran, so nothing is pushed and main is back at ${main.data.slice(0, 8)} — run status again`);
    return err(`the push failed, and main is back at ${main.data.slice(0, 8)} — ${pushed.error}`);
  }
  const replay = git(cwd, "update-ref", "-m", "push: replayed above the pushed commit", "refs/heads/main", next.data, s.data);
  if (!replay.ok) return err(`pushed ${s.data.slice(0, 8)}, but main could not take the replayed ${next.data.slice(0, 8)} — ${replay.error}`);
  return ok({
    x: status.data.x,
    s: s.data,
    tree: status.data.tree,
    main: next.data,
    clean: clean(env, { ids: options.reviewed.map((task) => task.id), ...(options.tmp === undefined ? {} : { tmp: options.tmp }) }),
  });
}

function porcelain(cwd: string): string {
  const listed = git(cwd, "status", "--porcelain");
  return listed.ok ? listed.data : "unreadable";
}

function branchHeld(cwd: string, branch: string, upstream: string): boolean {
  if (isAncestor(cwd, branch, upstream)) return true;
  const fork = git(cwd, "merge-base", branch, upstream);
  if (!fork.ok) return false;
  const files = changedFiles(cwd, fork.data, branch);
  return files.ok && (files.data.length === 0 || git(cwd, "diff", "--quiet", branch, upstream, "--", ...files.data).ok);
}

function cleanTask(cwd: string, id: string): CleanItem[] {
  const items: CleanItem[] = [];
  const scope = loadScope(cwd, id);
  const held = git(cwd, "rev-parse", "--verify", "--quiet", `refs/review/${id}`).ok || (scope.ok && scope.data !== undefined);
  const forgot = forgetScope(cwd, id);
  items.push(
    forgot.ok
      ? { item: `review ${id}`, state: held ? "repaired" : "ok", detail: held ? "review ref and scope deleted" : "nothing held" }
      : { item: `review ${id}`, state: "attention", detail: forgot.error },
  );
  const branch = `task/${id}`;
  if (!git(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).ok)
    return [...items, { item: branch, state: "ok", detail: "no branch" }];
  if (!branchHeld(cwd, branch, "origin/main"))
    return [...items, { item: branch, state: "attention", detail: "holds work origin/main does not, so it is kept" }];
  const deleted = git(cwd, "branch", "--quiet", "-D", branch);
  return [
    ...items,
    deleted.ok
      ? { item: branch, state: "repaired", detail: "deleted, its work is on origin/main" }
      : { item: branch, state: "attention", detail: deleted.error },
  ];
}

function resetReview(cwd: string, dir: string): CleanItem {
  const item = `review worktree ${dir}`;
  if (!existsSync(dir)) return { item, state: "ok", detail: "absent" };
  const status = porcelain(dir);
  if (status !== "") return { item, state: "attention", detail: "has changes, so it is left as it is" };
  const before = commitOf(dir, "HEAD");
  const target = commitOf(cwd, "origin/main");
  if (!target.ok) return { item, state: "attention", detail: "origin/main names no commit" };
  if (before.ok && before.data === target.data) return { item, state: "ok", detail: "at origin/main" };
  const switched = git(dir, "switch", "--quiet", "--detach", target.data);
  if (!switched.ok) return { item, state: "attention", detail: switched.error };
  if (before.ok && !git(dir, "diff", "--quiet", before.data, target.data, "--", "bun.lock").ok) {
    const installed = spawnSync("bun", ["install"], { cwd: dir, encoding: "utf-8" });
    if (installed.status !== 0) return { item, state: "attention", detail: "reset to origin/main, but `bun install` failed" };
    return { item, state: "repaired", detail: "reset to origin/main and reinstalled" };
  }
  return { item, state: "repaired", detail: "reset to origin/main" };
}

function sweepTmp(dir: string): CleanItem {
  const now = Date.now();
  const stale = readdirSync(dir).filter((name) => {
    if (!name.startsWith("forge-workflow-") || name.startsWith("forge-workflow-repo-")) return false;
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

function otherWorktrees(cwd: string, review: string): CleanItem[] {
  const listed = git(cwd, "worktree", "list", "--porcelain");
  if (!listed.ok) return [{ item: "worktrees", state: "attention", detail: listed.error }];
  const top = git(cwd, "rev-parse", "--show-toplevel");
  const paths = listed.data
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
    .filter((path) => path !== (top.ok ? top.data : cwd) && resolve(path) !== review && existsSync(path));
  return paths
    .filter((path) => porcelain(path) !== "")
    .map((path) => ({ item: `worktree ${basename(path)}`, state: "attention", detail: `${path} has changes` }));
}

function reported(cwd: string, attention: readonly string[]): CleanItem[] {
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
  const stash = git(cwd, "stash", "list");
  items.push(
    stash.ok && stash.data === ""
      ? { item: "stash", state: "ok", detail: "empty" }
      : { item: "stash", state: "attention", detail: "holds entries" },
  );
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
  for (const path of attention) if (existsSync(join(cwd, path))) items.push({ item: path, state: "attention", detail: "present" });
  return items;
}

/** Deletes what a push leaves behind and the script owns, and reports what needs a person: main off origin/main, a dirty tree, stash, changed worktrees, agent branches. @public */
export function clean(env: WorkflowEnv, options: CleanOptions = {}): CleanReport {
  const { cwd } = env;
  const top = git(cwd, "rev-parse", "--show-toplevel");
  const root = top.ok ? top.data : resolve(cwd);
  const review = resolve(options.reviewWorktree ?? join(root, "..", `${basename(root)}-review`));
  const pruned = git(cwd, "worktree", "prune", "--verbose");
  const items: CleanItem[] = [
    ...(options.ids ?? []).flatMap((id) => cleanTask(cwd, id)),
    pruned.ok
      ? { item: "worktree prune", state: pruned.data === "" ? "ok" : "repaired", detail: pruned.data === "" ? "nothing stale" : pruned.data }
      : { item: "worktree prune", state: "attention", detail: pruned.error },
    resetReview(cwd, review),
    sweepTmp(options.tmp ?? tmpdir()),
    ...otherWorktrees(cwd, review),
    ...reported(cwd, options.attention ?? CLEAN_ATTENTION_PATHS),
  ];
  return { items, green: items.every((entry) => entry.state !== "attention") };
}
