import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";

import { fixtureRepo, type HostFixture, hostFixture, type HostFixtureOptions } from "./repo.fixture";
import {
  cloneTarget,
  cloneWorktree,
  diffRoot,
  ensureDev,
  resolveWorkspace,
  reviewWorktree,
  taskWorktree,
  workRootOf,
  workspaceEnv,
  worktreeHolding,
} from "./workspace";

const made: { remove(): void }[] = [];
afterAll(() => {
  for (const fixture of made) fixture.remove();
});

function host(options: HostFixtureOptions = {}): HostFixture {
  const fixture = hostFixture(options);
  made.push(fixture);
  return fixture;
}

function provisioned(fixture: HostFixture) {
  const workspace = resolveWorkspace({ cwd: fixture.host, workRoot: fixture.workRoot });
  if (!workspace.ok) throw new Error(workspace.error);
  return workspace.data;
}

const real = (path: string): string => realpathSync(path);

function denyCurrentBranch(dir: string): string | undefined {
  const read = spawnSync("git", ["config", "--get", "receive.denyCurrentBranch"], { cwd: dir, encoding: "utf-8" });
  return read.status === 0 ? read.stdout.trim() : undefined;
}

describe("resolveWorkspace() from the host checkout", () => {
  it("clones the host under the work root, detached, with origin the host and main equal to the host's", () => {
    const fixture = host();
    const workspace = provisioned(fixture);
    expect(workspace).toMatchObject({ clone: fixture.clone, repo: "forge", from: "host", action: "cloned" });
    expect(real(workspace.host)).toBe(real(fixture.host));
    const clone = fixture.bind(fixture.clone);
    expect(real(clone.git("remote", "get-url", "origin"))).toBe(real(fixture.host));
    expect(spawnSync("git", ["symbolic-ref", "--quiet", "HEAD"], { cwd: fixture.clone }).status).not.toBe(0);
    expect(clone.git("rev-parse", "main")).toBe(fixture.git("rev-parse", "main"));
  });

  it("fetches the clone on a second run, at the same path, and resolves to it from a subdirectory of the host", () => {
    const fixture = host();
    const first = provisioned(fixture);
    const tip = fixture.commit("new.txt", "new\n");
    const again = provisioned(fixture);
    expect(again).toMatchObject({ clone: first.clone, action: "fetched", from: "host" });
    expect(fixture.bind(fixture.clone).git("rev-parse", "origin/main")).toBe(tip);
    const fromLib = resolveWorkspace({ cwd: join(fixture.host, "lib"), workRoot: fixture.workRoot });
    expect(fromLib.ok && fromLib.data.clone).toBe(first.clone);
  });

  it("writes nothing outside the work root, and nothing in the host but the push setting", () => {
    const fixture = host();
    const state = () => [
      readdirSync(fixture.host).sort(),
      fixture.git("status", "--porcelain", "--untracked-files=all"),
      fixture.git("for-each-ref"),
    ];
    const before = state();
    provisioned(fixture);
    provisioned(fixture);
    expect(readdirSync(fixture.top).sort()).toEqual(["home", "src"]);
    expect(readdirSync(join(fixture.top, "home"))).toEqual(["work"]);
    expect(readdirSync(fixture.workRoot)).toEqual(["forge"]);
    expect(state()).toEqual(before);
  });

  it("refuses an unrelated repository at the target and leaves it untouched, and clones into an empty directory there", () => {
    const fixture = host();
    mkdirSync(fixture.workRoot, { recursive: true });
    spawnSync("git", ["init", "--quiet", "--initial-branch=main", fixture.clone]);
    const other = fixture.bind(fixture.clone);
    other.commit("other.txt", "other\n");
    const before = [readdirSync(fixture.clone).sort(), other.git("for-each-ref")];
    const refused = resolveWorkspace({ cwd: fixture.host, workRoot: fixture.workRoot });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toContain(`${fixture.clone} exists and is not a clone of`);
    expect([readdirSync(fixture.clone).sort(), other.git("for-each-ref")]).toEqual(before);

    const emptied = host({ name: "lib" });
    mkdirSync(emptied.clone, { recursive: true });
    expect(provisioned(emptied)).toMatchObject({ clone: emptied.clone, repo: "lib", action: "cloned" });
  });

  it("refuses a directory outside any git checkout", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-workflow-repo-host-none-"));
    made.push({ remove: () => rmSync(dir, { recursive: true, force: true }) });
    expect(resolveWorkspace({ cwd: dir, workRoot: join(dir, "work") })).toEqual({ ok: false, error: `${dir} is not inside a git checkout` });
  });
});

describe("resolveWorkspace() from the clone", () => {
  it("resolves to the clone itself from its main worktree and from a task worktree of it", () => {
    const fixture = host();
    const { clone } = provisioned(fixture);
    const fromClone = resolveWorkspace({ cwd: clone, workRoot: fixture.workRoot });
    expect(fromClone.ok && fromClone.data).toMatchObject({ from: "clone", action: "fetched" });
    expect(fromClone.ok && real(fromClone.data.clone)).toBe(real(clone));

    const task = join(fixture.workRoot, "forge.task-feat-1");
    fixture.bind(clone).git("worktree", "add", "--quiet", "-b", "task/feat-1", task, "origin/main");
    const fromTask = resolveWorkspace({ cwd: task, workRoot: fixture.workRoot });
    expect(fromTask.ok && real(fromTask.data.clone)).toBe(real(clone));
  });
});

describe("receive.denyCurrentBranch on the host", () => {
  it("is set to updateInstead with a note when unset, and left alone without one when already set", () => {
    const unset = host();
    expect(provisioned(unset).notes).toHaveLength(1);
    expect(denyCurrentBranch(unset.host)).toBe("updateInstead");

    const set = host({ updateInstead: "updateInstead" });
    expect(provisioned(set).notes).toEqual([]);
    expect(denyCurrentBranch(set.host)).toBe("updateInstead");
  });

  it("is left as refuse, with a note that a push of main will be refused", () => {
    const fixture = host({ updateInstead: "refuse" });
    const [note] = provisioned(fixture).notes;
    expect(note).toContain("a push of main will be refused until it is updateInstead");
    expect(denyCurrentBranch(fixture.host)).toBe("refuse");
  });
});

describe("a checkout with a local origin outside the work root", () => {
  it("is refused by resolveWorkspace() and workspaceEnv(), with nothing fetched into it and nothing written into its origin", () => {
    const fixture = fixtureRepo({ origin: "host" });
    made.push(fixture);
    const origin = fixture.worktree(fixture.origin);
    origin.git("config", "--unset", "receive.denyCurrentBranch");
    fixture.git("push", "--quiet", "origin", "HEAD:refs/heads/unfetched");
    fixture.git("update-ref", "-d", "refs/remotes/origin/unfetched");
    const refs = fixture.git("for-each-ref");
    const env = { cwd: join(fixture.cwd, "lib"), workRoot: join(fixture.top, "home", "work") };
    const refusal = `${fixture.cwd} has a local origin but is not its clone under the work root, ${join(env.workRoot, "host")}`;
    expect(resolveWorkspace(env)).toEqual({ ok: false, error: refusal });
    expect(workspaceEnv(env)).toEqual({ ok: false, error: refusal });
    expect(fixture.git("for-each-ref")).toBe(refs);
    expect(denyCurrentBranch(fixture.origin)).toBeUndefined();
  });
});

describe("workspaceEnv()", () => {
  it("moves a host env into the clone, and leaves a clone env as it is", () => {
    const fixture = host();
    const moved = workspaceEnv({ cwd: fixture.host, workRoot: fixture.workRoot });
    expect(moved.ok && moved.data).toEqual({ env: { cwd: fixture.clone, workRoot: fixture.workRoot }, from: "host" });
    const env = { cwd: join(fixture.clone, "lib"), workRoot: fixture.workRoot };
    const kept = workspaceEnv(env);
    expect(kept.ok && kept.data.env).toBe(env);
  });
});

describe("cloneTarget() and workRootOf()", () => {
  it("refuses a name that leaves the work root, and accepts a plain one", () => {
    const root = join(tmpdir(), "work");
    for (const name of ["..", ".", "a/b", "", "-x"]) expect(cloneTarget(root, name).ok).toBe(false);
    expect(cloneTarget(root, "forge")).toEqual({ ok: true, data: join(root, "forge") });
  });

  it("defaults the work root to ~/work", () => {
    expect(workRootOf({})).toBe(join(homedir(), "work"));
    expect(workRootOf({ workRoot: "/w" })).toBe("/w");
  });
});

function isUnder(root: string, path: string): boolean {
  const inside = relative(real(root), real(path));
  return inside !== "" && !inside.startsWith("..");
}

describe("dev in the clone", () => {
  it("is made at origin/main on the first resolve, and found present and left alone after", () => {
    const fixture = host();
    const first = provisioned(fixture);
    const clone = fixture.bind(first.clone);
    expect(first.dev).toBe("created");
    expect(clone.git("rev-parse", "dev")).toBe(clone.git("rev-parse", "origin/main"));
    expect(clone.git("rev-parse", "dev")).toBe(fixture.git("rev-parse", "main"));

    clone.git("switch", "--quiet", "--detach", "dev");
    const integrated = clone.commit("lib/integrated.txt", "i\n", "Integrate a task");
    clone.git("update-ref", "refs/heads/dev", integrated);
    clone.git("switch", "--quiet", "--detach", "origin/main");
    const again = provisioned(fixture);
    expect([again.dev, again.notes, clone.git("rev-parse", "dev")]).toEqual(["present", [], integrated]);
    expect(ensureDev(first.clone)).toEqual({ ok: true, data: "present" });
    expect(fixture.git("for-each-ref", "refs/heads")).not.toContain("refs/heads/dev");
  });

  it("notes a dev that does not descend from origin/main, and leaves it where it is", () => {
    const fixture = host({ updateInstead: "updateInstead" });
    const { clone } = provisioned(fixture);
    const dev = fixture.bind(clone).git("rev-parse", "dev");
    fixture.commit("host.txt", "h\n", "Commit on the host");
    const again = provisioned(fixture);
    expect(again.dev).toBe("present");
    expect(again.notes).toEqual([expect.stringContaining(`dev ${dev.slice(0, 8)} does not descend from origin/main`)]);
    expect(fixture.bind(clone).git("rev-parse", "dev")).toBe(dev);
  });

  it("is made by ensureDev() only when absent, at origin/main", () => {
    const fixture = host();
    const { clone } = provisioned(fixture);
    const bound = fixture.bind(clone);
    bound.git("update-ref", "-d", "refs/heads/dev");
    expect(ensureDev(clone)).toEqual({ ok: true, data: "created" });
    expect(bound.git("rev-parse", "dev")).toBe(bound.git("rev-parse", "origin/main"));
  });
});

describe("taskWorktree()", () => {
  it("cuts task/<id> from dev beside the clone under the work root, from the host checkout, and returns the same worktree again", () => {
    const fixture = host();
    const { clone } = provisioned(fixture);
    const bound = fixture.bind(clone);
    bound.git("switch", "--quiet", "--detach", "dev");
    const integrated = bound.commit("lib/integrated.txt", "i\n", "Integrate a task");
    bound.git("update-ref", "refs/heads/dev", integrated);
    bound.git("switch", "--quiet", "--detach", "origin/main");

    const env = { cwd: fixture.host, workRoot: fixture.workRoot };
    const cut = taskWorktree(env, "feat-1");
    expect(cut).toEqual({ ok: true, data: `${clone}.task-feat-1` });
    expect(cut.ok && isUnder(fixture.workRoot, cut.data)).toBe(true);
    const task = fixture.bind(`${clone}.task-feat-1`);
    expect([task.git("symbolic-ref", "--short", "HEAD"), task.git("rev-parse", "HEAD")]).toEqual(["task/feat-1", integrated]);
    task.commit("lib/a.txt", "a\n", "Add a");
    expect(taskWorktree(env, "feat-1")).toEqual(cut);
    expect(taskWorktree({ cwd: `${clone}.task-feat-1`, workRoot: fixture.workRoot }, "feat-1")).toEqual(cut);
  });

  it("cuts from origin/main with from main, fetching it first", () => {
    const fixture = host({ updateInstead: "updateInstead" });
    const { clone } = provisioned(fixture);
    const hotfixBase = fixture.commit("host.txt", "h\n", "Commit on the host");
    const cut = taskWorktree({ cwd: clone, workRoot: fixture.workRoot }, "bug-1", "main");
    if (!cut.ok) throw new Error(cut.error);
    expect(fixture.bind(cut.data).git("rev-parse", "HEAD")).toBe(hotfixBase);
    expect(fixture.bind(clone).git("rev-parse", "dev")).not.toBe(hotfixBase);
  });

  it("checks out an existing branch, and refuses one checked out elsewhere, a path that is not its worktree and an id that leaves the work root", () => {
    const fixture = host();
    const { clone } = provisioned(fixture);
    const bound = fixture.bind(clone);
    const env = { cwd: clone, workRoot: fixture.workRoot };
    bound.git("branch", "task/feat-2", "dev");
    expect(taskWorktree(env, "feat-2")).toEqual({ ok: true, data: `${clone}.task-feat-2` });

    const elsewhere = join(fixture.workRoot, "elsewhere");
    bound.git("worktree", "add", "--quiet", "-b", "task/feat-3", elsewhere, "dev");
    expect(taskWorktree(env, "feat-3")).toEqual({
      ok: false,
      error: `task/feat-3 is checked out at ${elsewhere} — work there, or switch that worktree off it first`,
    });

    mkdirSync(`${clone}.task-feat-4`);
    expect(taskWorktree(env, "feat-4")).toEqual({
      ok: false,
      error: `${clone}.task-feat-4 exists and is not a worktree of ${clone} — move it aside`,
    });
    expect(taskWorktree(env, "feat-2", "main")).toEqual({ ok: true, data: `${clone}.task-feat-2` });
    expect(taskWorktree(env, "../x")).toEqual({ ok: false, error: "`../x` is not a task id" });
    expect(readdirSync(fixture.workRoot).sort()).toEqual(["elsewhere", "forge", "forge.task-feat-2", "forge.task-feat-4"]);
  });

  it("refuses a checkout whose clone is outside the work root, making no worktree", () => {
    const fixture = fixtureRepo({ origin: "host" });
    made.push(fixture);
    const env = { cwd: fixture.cwd, workRoot: join(fixture.top, "home", "work") };
    expect(taskWorktree(env, "feat-1").ok).toBe(false);
    expect(reviewWorktree(env, "feat-1", "HEAD").ok).toBe(false);
    expect(fixture.git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  });
});

describe("reviewWorktree()", () => {
  it("makes the review worktree detached at the tip under the work root, moves it when clean, and refuses it with changes", () => {
    const fixture = host();
    const { clone } = provisioned(fixture);
    const env = { cwd: fixture.host, workRoot: fixture.workRoot };
    const task = taskWorktree(env, "feat-1");
    if (!task.ok) throw new Error(task.error);
    const t = fixture.bind(task.data);
    const first = t.commit("lib/a.txt", "a\n", "Add a");
    const second = t.commit("lib/b.txt", "b\n", "Add b");

    const path = join(fixture.workRoot, "forge-review-feat-1");
    expect(reviewWorktree(env, "feat-1", first)).toEqual({ ok: true, data: path });
    expect(isUnder(fixture.workRoot, path)).toBe(true);
    const review = fixture.bind(path);
    expect(spawnSync("git", ["symbolic-ref", "--quiet", "HEAD"], { cwd: path }).status).not.toBe(0);
    expect(review.git("rev-parse", "HEAD")).toBe(first);

    expect(reviewWorktree({ cwd: clone, workRoot: fixture.workRoot }, "feat-1", second)).toEqual({ ok: true, data: path });
    expect(review.git("rev-parse", "HEAD")).toBe(second);

    writeFileSync(join(path, "base.txt"), "notes\n");
    expect(reviewWorktree(env, "feat-1", first)).toEqual({
      ok: false,
      error: `${path} has changes, so it is not moved to ${first.slice(0, 8)} — the reviewer clears it first`,
    });
    expect(review.git("rev-parse", "HEAD")).toBe(second);
  });

  it("refuses a tip that names no commit and a path that is not its worktree", () => {
    const fixture = host();
    const { clone } = provisioned(fixture);
    const env = { cwd: clone, workRoot: fixture.workRoot };
    expect(reviewWorktree(env, "feat-1", "no-such-tip")).toEqual({ ok: false, error: `no-such-tip names no commit in ${clone}` });
    const path = join(fixture.workRoot, "forge-review-feat-1");
    mkdirSync(path);
    expect(reviewWorktree(env, "feat-1", "dev")).toEqual({ ok: false, error: `${path} exists and is not a worktree of ${clone} — move it aside` });
    expect(reviewWorktree(env, "../x", "dev")).toEqual({ ok: false, error: "`../x` is not a task id" });
  });
});

describe("worktreeHolding()", () => {
  it("answers the one worktree whose branch holds the commit, narrowed to the named tasks, and refuses none or several", () => {
    const fixture = host();
    const { clone } = provisioned(fixture);
    const env = { cwd: clone, workRoot: fixture.workRoot };
    const a = taskWorktree(env, "a");
    const b = taskWorktree(env, "b");
    if (!a.ok || !b.ok) throw new Error("no task worktree");
    const tip = fixture.bind(a.data).commit("lib/a.txt", "a\n", "Add a");
    expect(worktreeHolding(clone, tip, [])).toEqual({ ok: true, data: a.data });

    const base = fixture.bind(clone).git("rev-parse", "dev");
    expect(worktreeHolding(clone, base, ["b"])).toEqual({ ok: true, data: b.data });
    const several = worktreeHolding(clone, base, ["c"]);
    expect(several.ok ? "" : several.error).toBe(
      `no single worktree's branch holds ${base.slice(0, 8)} — found ${a.data} (task/a), ${b.data} (task/b); run the push from the task's worktree`,
    );
    const lone = fixture.bind(clone).git("commit-tree", "dev^{tree}", "-m", "Lone");
    expect(worktreeHolding(clone, lone, ["a"])).toEqual({
      ok: false,
      error: `no single worktree's branch holds ${lone.slice(0, 8)}; run the push from the task's worktree`,
    });
  });
});

describe("diffRoot() and cloneWorktree()", () => {
  it("reads in place inside the clone and in a host with no clone, and refuses a host with one, without making, fetching or configuring anything", () => {
    const fixture = host();
    const env = { cwd: fixture.host, workRoot: fixture.workRoot };
    expect(diffRoot(env)).toEqual({ ok: true, data: fixture.host });
    expect(readdirSync(fixture.top)).toEqual(["src"]);
    expect(denyCurrentBranch(fixture.host)).toBeUndefined();

    const { clone } = provisioned(fixture);
    const task = taskWorktree(env, "feat-1");
    if (!task.ok) throw new Error(task.error);
    const fetchHead = (): string[] => readdirSync(join(clone, ".git")).filter((name) => name === "FETCH_HEAD");
    const before = fetchHead();
    expect(diffRoot(env)).toEqual({
      ok: false,
      error: `a diff from the host checkout ${fixture.host} needs \`root\`, the worktree of ${clone} whose files are judged: ${task.data}`,
    });
    expect(diffRoot({ cwd: task.data, workRoot: fixture.workRoot })).toEqual({ ok: true, data: task.data });
    expect(diffRoot({ cwd: clone, workRoot: fixture.workRoot })).toEqual({ ok: true, data: clone });
    expect(fetchHead()).toEqual(before);
  });

  it("answers a worktree of the clone under the work root, and refuses any other path", () => {
    const fixture = host();
    const { clone } = provisioned(fixture);
    const env = { cwd: fixture.host, workRoot: fixture.workRoot };
    const task = taskWorktree(env, "feat-1");
    if (!task.ok) throw new Error(task.error);
    expect(cloneWorktree(env, task.data)).toEqual({ ok: true, data: task.data });
    expect(cloneWorktree({ cwd: task.data, workRoot: fixture.workRoot }, clone)).toEqual({ ok: true, data: clone });

    const stray = join(fixture.workRoot, "stray");
    mkdirSync(stray);
    expect(cloneWorktree(env, stray)).toEqual({ ok: false, error: `${stray} is not a worktree of ${clone}` });
    const outside = cloneWorktree(env, fixture.host);
    expect(outside.ok ? "" : outside.error).toContain("is not inside the work root");
  });
});
