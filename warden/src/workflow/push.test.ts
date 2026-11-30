import { afterAll, describe, expect, it } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";

import { err } from "../../../src/result/result";
import { handoff } from "./handoff";
import { clean, PUSH_ARGV, push, pushStatus } from "./push";
import { type FixtureOptions, type FixtureRepo, fixtureRepo } from "./repo.fixture";
import { parseScope, recordScope } from "./scope";
import { handoffScript, pushScript } from "./script";

const repos: FixtureRepo[] = [];
afterAll(() => {
  for (const made of repos) made.remove();
});

function repo(options?: FixtureOptions): FixtureRepo {
  const made = fixtureRepo(options);
  repos.push(made);
  return made;
}

function reviewed(fixture: FixtureRepo, id: string, text: string): { id: string; tip: string } {
  const scope = parseScope(fixture.cwd, text);
  if (!scope.ok) throw new Error(scope.error);
  const recorded = recordScope(fixture.cwd, id, scope.data);
  if (!recorded.ok) throw new Error(recorded.error);
  return { id, tip: recorded.data.tip };
}

function oneTask(fixture: FixtureRepo): { x: string; task: { id: string; tip: string } } {
  fixture.git("switch", "--quiet", "-c", "task/a");
  fixture.commit("lib/a.txt", "a\n", "Start a");
  const x = fixture.commit("lib/a.txt", "a done\n", "Finish a");
  fixture.git("switch", "--quiet", "main");
  fixture.git("merge", "--quiet", "--ff-only", "task/a");
  return { x, task: reviewed(fixture, "a", "origin/main..task/a") };
}

/** The fixture's own directory as the temp root, so the clean after a push never sweeps the system temp. */
const ownTmp = (fixture: FixtureRepo): { tmp: string } => ({ tmp: dirname(fixture.cwd) });

const hostGit = (host: string, ...args: string[]): string => {
  const result = spawnSync("git", args, { cwd: host, encoding: "utf-8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.replace(/\n$/, "");
};

const remoteMain = (fixture: FixtureRepo): string => fixture.git("ls-remote", "origin", "refs/heads/main").split("\t")[0] ?? "";

/** Settles once the child has exited and been reaped, so its pid reads as gone. */
const exited = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.on("close", () => resolve());
  });

const lockFile = (fixture: FixtureRepo): string => join(fixture.cwd, ".git", "forge-main.lock");

const stashCount = (fixture: FixtureRepo): number =>
  fixture
    .git("stash", "list")
    .split("\n")
    .filter((line) => line !== "").length;

/** Detaches the main worktree and starts `task/<id>` in a worktree of its own from origin/main, holding one commit. */
function taskWorktree(fixture: FixtureRepo, id: string): { wt: string; t: ReturnType<FixtureRepo["worktree"]>; tip: string } {
  fixture.git("switch", "--quiet", "--detach");
  const wt = join(fixture.top, `work.task-${id}`);
  fixture.git("worktree", "add", "--quiet", "-b", `task/${id}`, wt, "origin/main");
  const t = fixture.worktree(wt);
  return { wt, t, tip: t.commit(`lib/${id}.txt`, `${id}\n`, `Add ${id}`) };
}

const worktreeList = (fixture: FixtureRepo): string[] =>
  fixture
    .git("worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "));

const stashItemOf = (report: { items: readonly { item: string }[] }): unknown => report.items.find((entry) => entry.item === "stash");

/** Stacks `task/a` then `task/b` on main, both editing one file, and fast-forwards main to `task/b`. */
function stackedTasks(fixture: FixtureRepo): { x: string; tasks: { id: string; tip: string }[] } {
  fixture.git("switch", "--quiet", "-c", "task/a");
  fixture.commit("lib/shared.txt", "a\n", "Add a");
  const a = reviewed(fixture, "a", "origin/main..task/a");
  fixture.git("switch", "--quiet", "-c", "task/b");
  const x = fixture.commit("lib/shared.txt", "a and b\n", "Add b");
  const b = reviewed(fixture, "b", "task/a..task/b");
  fixture.git("switch", "--quiet", "main");
  fixture.git("merge", "--quiet", "--ff-only", "task/b");
  return { x, tasks: [a, b] };
}

describe("push()", () => {
  it("pushes the candidate's tree as one commit on origin/main with exactly `git push origin main`, then cleans what it owns", () => {
    expect(PUSH_ARGV).toEqual(["push", "origin", "main"]);
    const fixture = repo();
    const upstream = fixture.git("rev-parse", "origin/main");
    const { x, task } = oneTask(fixture);
    const result = push({ cwd: fixture.cwd, check: ["true"], log: () => {} }, { x, subject: "Add a", reviewed: [task], ...ownTmp(fixture) });
    if (!result.ok) throw new Error(result.error);

    const { s } = result.data;
    expect(remoteMain(fixture)).toBe(s);
    expect(fixture.git("rev-parse", "main")).toBe(s);
    expect(fixture.git("rev-parse", `${s}^`)).toBe(upstream);
    expect(fixture.git("rev-parse", `${s}^{tree}`)).toBe(fixture.git("rev-parse", `${x}^{tree}`));
    expect(fixture.git("log", "-1", "--format=%B", s)).toBe("Add a");
    expect(fixture.git("for-each-ref", "refs/review", "refs/heads/task")).toBe("");
    expect(result.data.clean.items.slice(0, 3).map((entry) => `${entry.state} ${entry.item}`)).toEqual([
      "repaired review a",
      `ok review worktree ${join(dirname(fixture.cwd), "work-review-a")}`,
      "repaired task/a",
    ]);
  });

  it("replays the commits above the candidate onto the pushed commit with main's tree unchanged", () => {
    const fixture = repo();
    const { x, task } = oneTask(fixture);
    fixture.commit("lib/wip.txt", "w\n", "Work in progress");
    const before = fixture.commit("lib/wip.txt", "w2\n", "More work");
    const result = push({ cwd: fixture.cwd, check: ["true"], log: () => {} }, { x, subject: "Add a", reviewed: [task], ...ownTmp(fixture) });
    if (!result.ok) throw new Error(result.error);

    expect(fixture.git("rev-parse", "main^{tree}")).toBe(fixture.git("rev-parse", `${before}^{tree}`));
    expect(fixture.git("log", "--format=%s", "origin/main..main").split("\n")).toEqual(["More work", "Work in progress"]);
    expect(fixture.git("rev-parse", "main~2")).toBe(result.data.s);
    expect(fixture.git("status", "--porcelain")).toBe("");
  });

  it("refuses a reviewed tip that is not the recorded one, a short sha, and a candidate that is not on local main", () => {
    const fixture = repo();
    const { x } = oneTask(fixture);
    const env = { cwd: fixture.cwd, check: ["true"], log: () => {} };
    const wrong = push(env, { x, subject: "Add a", reviewed: [{ id: "a", tip: fixture.git("rev-parse", "task/a~1") }], ...ownTmp(fixture) });
    expect(wrong.ok ? "" : wrong.error).toStartWith("not pushed — a: the reviewed tip");
    expect(push(env, { x: x.slice(0, 8), subject: "Add a", reviewed: [], ...ownTmp(fixture) }).ok).toBe(false);
    fixture.git("switch", "--quiet", "-c", "side", "origin/main");
    const side = fixture.commit("lib/s.txt", "s\n");
    fixture.git("switch", "--quiet", "main");
    expect(push(env, { x: side, subject: "Add s", reviewed: [], ...ownTmp(fixture) })).toEqual({
      ok: false,
      error: `${side.slice(0, 8)} is not local main or an ancestor of it`,
    });
    expect(remoteMain(fixture)).toBe(fixture.git("rev-parse", "origin/main"));
  });

  it("stops cleanly when origin/main moved past what the fetch saw, putting main back", () => {
    const fixture = repo();
    const { x, task } = oneTask(fixture);
    fixture.git("push", "--quiet", "origin", "main:keep");
    fixture.git("config", "remote.origin.fetch", "+refs/heads/keep:refs/remotes/origin/keep");
    fixture.git("switch", "--quiet", "-c", "other", "origin/main");
    const raced = fixture.commit("lib/other.txt", "o\n");
    fixture.git("push", "--quiet", "origin", "other:main");
    fixture.git("switch", "--quiet", "main");

    const result = push({ cwd: fixture.cwd, check: ["true"], log: () => {} }, { x, subject: "Add a", reviewed: [task], ...ownTmp(fixture) });
    expect(result).toEqual({
      ok: false,
      error: `origin/main moved while the push ran, so nothing is pushed and main is back at ${x.slice(0, 8)} — run status again`,
    });
    expect(fixture.git("rev-parse", "main")).toBe(x);
    expect(remoteMain(fixture)).toBe(raced);
    expect(fixture.git("rev-parse", "refs/review/a")).toBe(x);
  });

  it("refuses stale coverage, unapproved structure and an epic push without its checked sha", () => {
    const fixture = repo();
    const { x, task } = oneTask(fixture);
    const env = { cwd: fixture.cwd, check: ["true"], log: () => {} };
    fixture.commit("lib/a.txt", "unreviewed\n");
    const drifted = push(env, { x: fixture.git("rev-parse", "main"), subject: "Add a", reviewed: [task], ...ownTmp(fixture) });
    expect(drifted.ok ? "" : drifted.error).toBe(
      "not pushed — the candidate drifted from what was reviewed on lib/a.txt, so 1 task(s) reopen — run push status for the handoff command",
    );
    fixture.git("reset", "--quiet", "--hard", x);

    const published = fixture.git("rev-parse", "origin/main");
    fixture.commit("lib/unscoped.txt", "nobody reviewed this\n");
    const uncovered = push(env, { x: fixture.git("rev-parse", "main"), subject: "Add a", reviewed: [task], ...ownTmp(fixture) });
    expect(uncovered).toEqual({ ok: false, error: "not pushed — no reviewed scope covers lib/unscoped.txt" });
    expect(fixture.git("rev-parse", "origin/main")).toBe(published);
    fixture.git("reset", "--quiet", "--hard", x);

    expect(push(env, { x, subject: "Add a", reviewed: [task], full: true, ...ownTmp(fixture) })).toEqual({
      ok: false,
      error: `not pushed — send \`bun run verify\` on ${x} to cc-tester, then rerun with --checked ${x}`,
    });
    expect(push(env, { x, subject: "Add a", reviewed: [task], ...ownTmp(fixture) }).ok).toBe(true);

    const structured = repo();
    structured.commit("TODO.md", "t\n", "Add todo");
    const todo = reviewed(structured, "t", "origin/main..main");
    const refused = push({ ...env, cwd: structured.cwd }, { x: todo.tip, subject: "Add todo", reviewed: [todo], ...ownTmp(structured) });
    expect(refused.ok ? "" : refused.error).toStartWith(
      "not pushed — the candidate adds structure the user has not approved — new root file(s): TODO.md",
    );
    expect(
      push({ ...env, cwd: structured.cwd }, { x: todo.tip, subject: "Add todo", reviewed: [todo], structureApproved: true, ...ownTmp(structured) })
        .ok,
    ).toBe(true);
  });

  it("pushing one session's ids leaves another session's review ref, scope file, review worktree and branch intact", () => {
    const fixture = repo();
    const top = dirname(fixture.cwd);
    fixture.git("switch", "--quiet", "-c", "task/b", "origin/main");
    fixture.commit("lib/b.txt", "b\n", "Add b");
    fixture.git("switch", "--quiet", "-c", "task/a", "origin/main");
    fixture.commit("lib/b.txt", "b\n", "Carry b");
    const x = fixture.commit("lib/a.txt", "a\n", "Add a");
    fixture.git("switch", "--quiet", "main");
    fixture.git("merge", "--quiet", "--ff-only", "task/a");
    const a = reviewed(fixture, "a", "origin/main..task/a");
    const b = reviewed(fixture, "b", "origin/main..task/b");
    fixture.git("worktree", "add", "--quiet", "--detach", join(top, "work-review-b"), "task/b");

    const result = push({ cwd: fixture.cwd, check: ["true"], log: () => {} }, { x, subject: "Add a", reviewed: [a], ...ownTmp(fixture) });
    if (!result.ok) throw new Error(result.error);
    expect(remoteMain(fixture)).toBe(result.data.s);
    expect(fixture.git("for-each-ref", "--format=%(refname) %(objectname)", "refs/review", "refs/heads/task").split("\n")).toEqual([
      `refs/heads/task/b ${b.tip}`,
      `refs/review/b ${b.tip}`,
    ]);
    expect([
      existsSync(join(fixture.cwd, ".git", "forge-review", "a.scope")),
      existsSync(join(fixture.cwd, ".git", "forge-review", "b.scope")),
    ]).toEqual([false, true]);
    expect(fixture.git("-C", join(top, "work-review-b"), "rev-parse", "HEAD")).toBe(b.tip);
    expect(result.data.clean.items.filter((entry) => /\bb\b|task\/b|review-b/.test(entry.item))).toEqual([]);
  });

  it("a second push refuses readably once the wait on a live holder's lock is over, moving nothing, and lands once the holder is gone", async () => {
    const fixture = repo();
    const { x, task } = oneTask(fixture);
    const path = lockFile(fixture);
    const holder = spawn("sleep", ["30"]);
    const pid = holder.pid ?? 0;
    const startedAt = Date.now();
    writeFileSync(path, `${JSON.stringify({ pid, host: hostname(), worktree: "elsewhere", startedAt })}\n`);
    const published = remoteMain(fixture);
    const env = { cwd: fixture.cwd, check: ["true"], log: () => {} };

    try {
      expect(push(env, { x, subject: "Add a", reviewed: [task], lockWaitMs: 300, ...ownTmp(fixture) })).toEqual(
        err(
          `not pushed — another push holds ${path} (pid ${pid} in elsewhere since ${new Date(startedAt).toISOString()}) — main and origin/main are unchanged; run push again once it finishes`,
        ),
      );
      expect([
        remoteMain(fixture),
        fixture.git("rev-parse", "main"),
        fixture.git("rev-parse", "refs/review/a"),
        fixture.git("rev-parse", "task/a"),
      ]).toEqual([published, x, task.tip, x]);
      expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({ pid, host: hostname(), worktree: "elsewhere", startedAt });
    } finally {
      holder.kill();
      await exited(holder);
    }

    const lines: string[] = [];
    const landed = push({ ...env, log: (line) => lines.push(line) }, { x, subject: "Add a", reviewed: [task], lockWaitMs: 0, ...ownTmp(fixture) });
    if (!landed.ok) throw new Error(landed.error);
    expect(remoteMain(fixture)).toBe(landed.data.s);
    expect(lines).toContain(`broke the stale lock ${path} (pid ${pid}, gone)`);
    expect(existsSync(path)).toBe(false);
  });

  it("a second push waits on the lock while its holder finishes, then lands", async () => {
    const fixture = repo();
    const { x, task } = oneTask(fixture);
    const path = lockFile(fixture);
    const holder = spawn("sh", ["-c", `sleep 0.4; rm -f '${path}'`]);
    writeFileSync(path, `${JSON.stringify({ pid: holder.pid, host: hostname(), worktree: "elsewhere", startedAt: Date.now() })}\n`);

    const landed = push(
      { cwd: fixture.cwd, check: ["true"], log: () => {} },
      { x, subject: "Add a", reviewed: [task], lockWaitMs: 5000, ...ownTmp(fixture) },
    );
    await exited(holder);
    if (!landed.ok) throw new Error(landed.error);
    expect(remoteMain(fixture)).toBe(landed.data.s);
    expect(existsSync(path)).toBe(false);
  });

  it("refuses a dirty pushing worktree, and ignores a dirty sibling worktree", () => {
    const fixture = repo();
    const sibling = join(dirname(fixture.cwd), "work.task-z");
    const { x, task } = oneTask(fixture);
    fixture.git("worktree", "add", "--quiet", "-b", "task/z", sibling, "origin/main");
    writeFileSync(join(sibling, "untracked.txt"), "sibling\n");
    writeFileSync(join(sibling, "base.txt"), "sibling edit\n");
    const env = { cwd: fixture.cwd, check: ["true"], log: () => {} };
    const published = remoteMain(fixture);

    writeFileSync(join(fixture.cwd, "base.txt"), "dirty\n");
    expect(push(env, { x, subject: "Add a", reviewed: [task], ...ownTmp(fixture) })).toEqual(
      err("the worktree you push from has uncommitted changes — somebody is working there, so nothing is pushed"),
    );
    expect([remoteMain(fixture), fixture.git("rev-parse", "main")]).toEqual([published, x]);
    fixture.git("checkout", "--quiet", "--", "base.txt");

    const landed = push(env, { x, subject: "Add a", reviewed: [task], ...ownTmp(fixture) });
    if (!landed.ok) throw new Error(landed.error);
    expect(remoteMain(fixture)).toBe(landed.data.s);
    expect([readFileSync(join(sibling, "untracked.txt"), "utf-8"), readFileSync(join(sibling, "base.txt"), "utf-8")]).toEqual([
      "sibling\n",
      "sibling edit\n",
    ]);
    expect(landed.data.clean.items.some((entry) => entry.item.includes("work.task-z"))).toBe(false);
  });

  const NOT_LOCAL =
    "not pushed — origin is not a local directory: https://example.com/forge.git names another machine. The push script pushes only to a local origin, the host repo; publishing beyond it is the user's step on the host";

  const remotes: { name: string; configure: (fixture: FixtureRepo) => void }[] = [
    { name: "an https origin", configure: (fixture) => fixture.git("remote", "set-url", "origin", "https://example.com/forge.git") },
    {
      name: "a local url with an https pushurl",
      configure: (fixture) => fixture.git("config", "remote.origin.pushurl", "https://example.com/forge.git"),
    },
  ];

  for (const { name, configure } of remotes) {
    it(`refuses ${name} before fetching or checking, and moves nothing`, () => {
      const fixture = repo();
      const { x, task } = oneTask(fixture);
      const bare = join(fixture.top, "origin.git");
      const published = fixture.git("ls-remote", bare, "refs/heads/main");
      configure(fixture);
      const env = { cwd: fixture.cwd, check: ["false"], log: () => {} };
      expect(push(env, { x, subject: "Add a", reviewed: [task], ...ownTmp(fixture) })).toEqual(err(NOT_LOCAL));
      expect([
        fixture.git("rev-parse", "main"),
        fixture.git("rev-parse", "refs/review/a"),
        fixture.git("rev-parse", "task/a"),
        fixture.git("ls-remote", bare, "refs/heads/main"),
      ]).toEqual([x, task.tip, x, published]);
    });
  }
});

describe("push() to the host's checkout", () => {
  const DIRTY_HOST = (x: string): string =>
    `not pushed — the host has uncommitted changes on main; the user commits or stashes them on the host, and local main is back at ${x.slice(0, 8)}`;

  const dirt: { name: string; dirty: (host: string) => void; status: string }[] = [
    { name: "an unstaged change", dirty: () => {}, status: " M base.txt" },
    { name: "a staged change", dirty: (host) => hostGit(host, "add", "base.txt"), status: "M  base.txt" },
  ];

  for (const { name, dirty, status } of dirt) {
    it(`refuses a host with ${name} on main by naming it, putting local main back and leaving the host's edit alone`, () => {
      const fixture = repo({ origin: "host" });
      const host = fixture.origin;
      const before = hostGit(host, "rev-parse", "main");
      const { x, task } = oneTask(fixture);
      writeFileSync(join(host, "base.txt"), "host edit\n");
      dirty(host);
      const env = { cwd: fixture.cwd, check: ["true"], log: () => {} };
      expect(push(env, { x, subject: "Add a", reviewed: [task], ...ownTmp(fixture) })).toEqual(err(DIRTY_HOST(x)));
      expect({
        main: fixture.git("rev-parse", "main"),
        review: fixture.git("rev-parse", "refs/review/a"),
        hostMain: hostGit(host, "rev-parse", "main"),
        hostFile: readFileSync(join(host, "base.txt"), "utf-8"),
        hostStatus: hostGit(host, "status", "--porcelain"),
      }).toEqual({ main: x, review: task.tip, hostMain: before, hostFile: "host edit\n", hostStatus: status });
    });
  }

  it("lands on a clean host and updates its checked-out files", () => {
    const fixture = repo({ origin: "host" });
    const host = fixture.origin;
    const { x, task } = oneTask(fixture);
    const result = push({ cwd: fixture.cwd, check: ["true"], log: () => {} }, { x, subject: "Add a", reviewed: [task], ...ownTmp(fixture) });
    if (!result.ok) throw new Error(result.error);
    expect({
      hostMain: hostGit(host, "rev-parse", "main"),
      file: readFileSync(join(host, "lib/a.txt"), "utf-8"),
      status: hostGit(host, "status", "--porcelain"),
    }).toEqual({ hostMain: result.data.s, file: "a done\n", status: "" });
  });
});

describe("clean() after a push: the primary clone", () => {
  const primaryItem = (fixture: FixtureRepo, report: { items: readonly { item: string }[] }): unknown =>
    report.items.find((entry) => entry.item === `primary clone ${fixture.cwd}`);

  /** Pushes task a from its own worktree, after `arrange` has shaped the primary clone. */
  function pushFromTask(
    fixture: FixtureRepo,
    arrange: () => void = () => {},
  ): { b: string; s: string; report: { items: readonly { item: string }[] } } {
    const b = fixture.git("rev-parse", "origin/main");
    const { wt, tip } = taskWorktree(fixture, "a");
    arrange();
    const task = reviewed(fixture, "a", "origin/main..task/a");
    const pushed = push({ cwd: wt, check: ["true"], log: () => {} }, { x: tip, subject: "Add a", reviewed: [task], tmp: fixture.top });
    if (!pushed.ok) throw new Error(pushed.error);
    return { b, s: pushed.data.s, report: pushed.data.clean };
  }

  it("moves a clean detached primary to the pushed commit, and a second clean finds it there", () => {
    const fixture = repo();
    const { b, s, report } = pushFromTask(fixture);
    expect(primaryItem(fixture, report)).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "repaired",
      detail: `detached HEAD moved from ${b.slice(0, 8)} to the pushed ${s.slice(0, 8)}`,
    });
    expect([fixture.git("rev-parse", "HEAD"), fixture.git("rev-parse", "--abbrev-ref", "HEAD")]).toEqual([s, "HEAD"]);
    const again = clean({ cwd: fixture.cwd }, { pushed: { candidate: s, commit: s }, ...ownTmp(fixture) });
    expect(primaryItem(fixture, again)).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "ok",
      detail: `detached at the pushed ${s.slice(0, 8)}`,
    });
  });

  it("reports a dirty detached primary and leaves its HEAD and its edit alone", () => {
    const fixture = repo();
    const { b, report } = pushFromTask(fixture, () => writeFileSync(join(fixture.cwd, "base.txt"), "dirty\n"));
    expect(primaryItem(fixture, report)).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "attention",
      detail: `has changes, so its detached HEAD stays at ${b.slice(0, 8)}`,
    });
    expect([fixture.git("rev-parse", "HEAD"), readFileSync(join(fixture.cwd, "base.txt"), "utf-8")]).toEqual([b, "dirty\n"]);
  });

  it("reports a primary on another branch and leaves it there", () => {
    const fixture = repo();
    const { b, report } = pushFromTask(fixture, () => fixture.git("switch", "--quiet", "-c", "side", "origin/main"));
    expect(primaryItem(fixture, report)).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "attention",
      detail: "on side, so it is left there",
    });
    expect([fixture.git("symbolic-ref", "--short", "HEAD"), fixture.git("rev-parse", "side")]).toEqual(["side", b]);
  });

  it("reads a primary on main as ok", () => {
    const fixture = repo();
    const { x, task } = oneTask(fixture);
    const pushed = push({ cwd: fixture.cwd, check: ["true"], log: () => {} }, { x, subject: "Add a", reviewed: [task], ...ownTmp(fixture) });
    if (!pushed.ok) throw new Error(pushed.error);
    expect(primaryItem(fixture, pushed.data.clean)).toEqual({ item: `primary clone ${fixture.cwd}`, state: "ok", detail: "on main" });
  });

  it("reports a primary detached at a commit the pushed one does not contain, and leaves it there", () => {
    const fixture = repo();
    let h = "";
    const { s, report } = pushFromTask(fixture, () => {
      h = fixture.git("commit-tree", "origin/main^{tree}", "-p", "origin/main", "-m", "Elsewhere");
      fixture.git("switch", "--quiet", "--detach", h);
    });
    expect(primaryItem(fixture, report)).toEqual({
      item: `primary clone ${fixture.cwd}`,
      state: "attention",
      detail: `detached at ${h.slice(0, 8)}, which the pushed ${s.slice(0, 8)} does not contain, so it is left there`,
    });
    expect(fixture.git("rev-parse", "HEAD")).toBe(h);
  });

  it("leaves the primary out of a clean that names no pushed commit", () => {
    const fixture = repo();
    taskWorktree(fixture, "a");
    const report = clean({ cwd: fixture.cwd }, { ...ownTmp(fixture) });
    expect(report.items.filter((entry) => entry.item.startsWith("primary clone"))).toEqual([]);
    expect(fixture.git("rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
  });
});

describe("push() from a task's own worktree", () => {
  it("hands off and pushes a task from its own worktree, keeping its refs, scope and check log in the common dir, and the clean removes the worktree", () => {
    const fixture = repo();
    const common = join(fixture.cwd, ".git");
    const upstream = fixture.git("rev-parse", "origin/main");
    const { wt, tip } = taskWorktree(fixture, "a");
    const env = { cwd: wt, check: ["true"], log: () => {} };
    const handed = handoff(env, [{ id: "a" }]);
    if (!handed.ok) throw new Error(handed.error);

    const tree = fixture.git("rev-parse", `${tip}^{tree}`);
    expect(existsSync(join(common, "worktrees", "work.task-a"))).toBe(true);
    expect(existsSync(join(common, "forge-review", "a.scope"))).toBe(true);
    expect(fixture.git("rev-parse", "refs/review/a")).toBe(tip);
    expect(handed.data.tasks[0]?.log).toStartWith(join(common, "forge-checks", tree));
    expect(existsSync(handed.data.tasks[0]?.log ?? "")).toBe(true);
    expect(readdirSync(join(common, "worktrees", "work.task-a")).filter((name) => name.startsWith("forge-"))).toEqual([]);

    const pushed = push(env, { x: tip, subject: "Add a", reviewed: [{ id: "a", tip }], tmp: fixture.top });
    if (!pushed.ok) throw new Error(pushed.error);
    const { s } = pushed.data;
    expect([remoteMain(fixture), fixture.git("rev-parse", "main"), fixture.git("rev-parse", `${s}^`)]).toEqual([s, s, upstream]);
    expect(fixture.git("rev-parse", `${s}^{tree}`)).toBe(tree);
    expect([pushed.data.main, pushed.data.line]).toEqual([s, "task/a"]);
    expect(existsSync(wt)).toBe(false);
    expect(worktreeList(fixture)).toEqual([`worktree ${fixture.cwd}`]);
    expect(fixture.git("for-each-ref", "refs/review", "refs/heads/task")).toBe("");
    expect(existsSync(join(common, "forge-review", "a.scope"))).toBe(false);
    expect(pushed.data.clean.items.slice(0, 4)).toEqual([
      { item: "review a", state: "repaired", detail: "review ref and scope deleted" },
      { item: `review worktree ${join(fixture.top, "work-review-a")}`, state: "ok", detail: "absent" },
      { item: `task worktree ${wt}`, state: "repaired", detail: `removed; work continues in ${fixture.cwd}` },
      { item: "task/a", state: "repaired", detail: "deleted, its work is on origin/main" },
    ]);
    expect(pushed.data.clean.green).toBe(true);
  });

  it("replays the task branch's commits above the candidate onto the pushed commit, leaving main at it and keeping the worktree", () => {
    const fixture = repo();
    const { wt, t, tip } = taskWorktree(fixture, "a");
    const env = { cwd: wt, check: ["true"], log: () => {} };
    expect(handoff(env, [{ id: "a" }]).ok).toBe(true);
    const wip = t.commit("lib/wip.txt", "w\n", "Work in progress");

    const pushed = push(env, { x: tip, subject: "Add a", reviewed: [{ id: "a", tip }], tmp: fixture.top });
    if (!pushed.ok) throw new Error(pushed.error);
    const { s } = pushed.data;
    expect([remoteMain(fixture), fixture.git("rev-parse", "main"), pushed.data.main]).toEqual([s, s, s]);
    expect(fixture.git("rev-parse", "task/a~1")).toBe(s);
    expect(fixture.git("rev-parse", "task/a^{tree}")).toBe(fixture.git("rev-parse", `${wip}^{tree}`));
    expect(fixture.git("log", "--format=%s", "origin/main..task/a")).toBe("Work in progress");
    expect([existsSync(wt), t.git("symbolic-ref", "--short", "HEAD"), t.git("status", "--porcelain")]).toEqual([true, "task/a", ""]);
    expect(pushed.data.clean.items.filter((entry) => entry.item.includes("task"))).toEqual([
      { item: `task worktree ${wt}`, state: "attention", detail: "its branch holds work origin/main does not, so it is kept" },
      { item: "task/a", state: "attention", detail: "holds work origin/main does not, so it is kept" },
    ]);
    expect(pushed.data.clean.green).toBe(false);
  });

  it("refuses a task-worktree push while main is checked out elsewhere, while main holds commits the candidate lacks, and from a detached HEAD", () => {
    const fixture = repo();
    const published = remoteMain(fixture);
    const wt = join(fixture.top, "work.task-a");
    fixture.git("worktree", "add", "--quiet", "-b", "task/a", wt, "origin/main");
    const t = fixture.worktree(wt);
    const tip = t.commit("lib/a.txt", "a\n", "Add a");
    const x8 = tip.slice(0, 8);
    const env = { cwd: wt, check: ["true"], log: () => {} };
    const options = { x: tip, subject: "Add a", reviewed: [], tmp: fixture.top };

    expect(fixture.git("symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(push(env, options)).toEqual(
      err(
        `main is checked out at ${fixture.cwd}, so moving it would change that worktree's files — run \`git -C ${fixture.cwd} switch --detach\` there first`,
      ),
    );

    fixture.git("switch", "--quiet", "--detach");
    const extra = fixture.git("commit-tree", "origin/main^{tree}", "-p", "origin/main", "-m", "Only on main");
    fixture.git("update-ref", "refs/heads/main", extra);
    expect(push(env, options)).toEqual(
      err(
        `local main ${extra.slice(0, 8)} holds commits ${x8} does not, and pushing from task/a would drop them — push them from main's worktree first`,
      ),
    );

    fixture.git("update-ref", "refs/heads/main", fixture.git("rev-parse", "origin/main"));
    const side = fixture.git("commit-tree", "origin/main^{tree}", "-p", "origin/main", "-m", "Side");
    expect(push(env, { ...options, x: side })).toEqual(err(`${side.slice(0, 8)} is not local task/a or an ancestor of it`));

    t.git("switch", "--quiet", "--detach");
    expect(push(env, options)).toEqual(err("the worktree you push from has no branch checked out — push from main's worktree or the task's"));

    const unborn = join(fixture.top, "work.task-u");
    fixture.git("worktree", "add", "--quiet", "--orphan", "-b", "task/u", unborn);
    expect(push({ ...env, cwd: unborn }, options)).toEqual(err("task/u names no commit to push"));

    expect([remoteMain(fixture), fixture.git("rev-parse", "main"), fixture.git("rev-parse", "task/a")]).toEqual([published, published, tip]);
  });

  it("the clean leaves another session's task, review and check worktrees alone and unreported, and still reports a changed agent worktree", () => {
    const fixture = repo();
    const { wt, tip } = taskWorktree(fixture, "a");
    const other = join(fixture.top, "work.task-b");
    const review = join(fixture.top, "work-review-b");
    const check = join(fixture.top, "forge-check-b");
    const agent = join(fixture.top, "agents", "agent-1");
    fixture.git("worktree", "add", "--quiet", "-b", "task/b", other, "origin/main");
    writeFileSync(join(other, "base.txt"), "b at work\n");
    fixture.git("worktree", "add", "--quiet", "--detach", review, "origin/main");
    writeFileSync(join(review, "notes.txt"), "review notes\n");
    fixture.git("worktree", "add", "--quiet", "--detach", check, "origin/main");
    writeFileSync(join(check, "base.txt"), "mid-check\n");
    fixture.git("worktree", "add", "--quiet", "-b", "worktree-agent-1", agent, "origin/main");
    writeFileSync(join(agent, "base.txt"), "agent edit\n");
    const env = { cwd: wt, check: ["true"], log: () => {} };
    expect(handoff(env, [{ id: "a" }]).ok).toBe(true);

    const pushed = push(env, { x: tip, subject: "Add a", reviewed: [{ id: "a", tip }], tmp: fixture.top });
    if (!pushed.ok) throw new Error(pushed.error);
    expect([
      readFileSync(join(other, "base.txt"), "utf-8"),
      readFileSync(join(review, "notes.txt"), "utf-8"),
      readFileSync(join(check, "base.txt"), "utf-8"),
    ]).toEqual(["b at work\n", "review notes\n", "mid-check\n"]);
    expect(worktreeList(fixture).sort()).toEqual([fixture.cwd, other, review, check, agent].map((path) => `worktree ${path}`).sort());
    expect(
      pushed.data.clean.items.filter((entry) => /work\.task-b|work-review-b|forge-check-b|task\/b/.test(`${entry.item} ${entry.detail}`)),
    ).toEqual([]);
    expect(pushed.data.clean.items.find((entry) => entry.item === "worktree agent-1")).toEqual({
      item: "worktree agent-1",
      state: "attention",
      detail: `${agent} has changes`,
    });
  });
});

describe("pushStatus()", () => {
  it("reads coverage, structure and the check, moving no ref", () => {
    const fixture = repo();
    fixture.commit("lib/mod.ts", 'export { a, b, c } from "./a";\n');
    fixture.git("push", "--quiet", "origin", "main");
    const x = fixture.commit("lib/mod.ts", 'export { a } from "./a";\n', "Drop b and c");
    const task = reviewed(fixture, "a", "origin/main..main");
    fixture.commit("lib/extra.txt", "e\n");

    const status = pushStatus({ cwd: fixture.cwd, check: ["true"] }, { x, reviewed: [task] });
    if (!status.ok) throw new Error(status.error);
    expect(status.data).toMatchObject({ x, contained: true, structure: [], checked: false });
    expect(status.data.coverage.files).toEqual([{ path: "lib/mod.ts", state: "covered", tasks: ["a"] }]);
  });
});

/** Stacks `task/b` on `task/a`, records both scopes, moves origin/main, and rebases `task/b` onto it, checked out. */
function rebasedStack(fixture: FixtureRepo): { a: { id: string; tip: string }; b: { id: string; tip: string }; recordedBase: string } {
  fixture.git("switch", "--quiet", "-c", "task/a");
  fixture.commit("lib/a.txt", "a\n", "Add a");
  const a = reviewed(fixture, "a", "origin/main..task/a");
  fixture.git("switch", "--quiet", "-c", "task/b");
  fixture.commit("lib/b.txt", "b\n", "Add b");
  const b = reviewed(fixture, "b", "task/a..task/b");
  fixture.git("switch", "--quiet", "-c", "other", "origin/main");
  fixture.commit("lib/up.txt", "up\n", "Move upstream");
  fixture.git("push", "--quiet", "origin", "other:main");
  fixture.git("switch", "--quiet", "task/b");
  fixture.git("rebase", "--quiet", "origin/main");
  return { a, b, recordedBase: a.tip };
}

/** What `push.ts status` prints for `x`, read with console.log captured. */
function statusPrinted(fixture: FixtureRepo, x: string, tasks: readonly { id: string; tip: string }[]): string[] {
  const printed: string[] = [];
  const { log, error } = console;
  console.log = (line: string) => printed.push(line);
  console.error = (line: string) => printed.push(line);
  try {
    const code = pushScript(["status", x, "--reviewed", tasks.map((task) => `${task.id}=${task.tip}`).join(",")], {
      cwd: fixture.cwd,
      check: ["true"],
    });
    if (code !== 0) throw new Error(printed.join("\n"));
  } finally {
    console.log = log;
    console.error = error;
  }
  return printed;
}

/** The handoff.ts argv a printed stale line names, with its shell quotes taken off. */
const handoffArgv = (line: string): string[] =>
  [...(line.split("handoff.ts ")[1] ?? "").matchAll(/'([^']*)'|(\S+)/g)].map((word) => word[1] ?? word[2] ?? "");

describe("push status after a rebased stack", () => {
  it("prints a reopen scope whose base is the rebased equivalent of the recorded one, and handoff takes the printed line as is", () => {
    const fixture = repo();
    const { a, b, recordedBase } = rebasedStack(fixture);
    const x = fixture.commit("lib/b.txt", "b, drifted\n", "Drift b");
    const rebasedA = fixture.git("rev-parse", `${x}~2`);
    expect(fixture.git("log", "-1", "--format=%s", rebasedA)).toBe("Add a");
    expect(rebasedA).not.toBe(recordedBase);

    const stale = statusPrinted(fixture, x, [a, b]).filter((line) => line.startsWith("stale:"));
    expect(stale).toEqual([`stale: b on lib/b.txt — reopen with handoff.ts 'b=${rebasedA}..${x}' --since b=${b.tip}`]);
    expect(fixture.git("merge-base", "--is-ancestor", rebasedA, x)).toBe("");

    const { log } = console;
    console.log = () => {};
    try {
      expect(handoffScript(handoffArgv(stale[0] ?? ""), { cwd: fixture.cwd, check: ["true"], log: () => {} })).toBe(0);
    } finally {
      console.log = log;
    }
    expect(fixture.git("rev-parse", "refs/review/b")).toBe(x);
  });

  it("names the base unresolved, with why, when no commit over upstream carries the reviewed scope's first change", () => {
    const fixture = repo();
    const { a, b, recordedBase } = rebasedStack(fixture);
    fixture.git("reset", "--quiet", "--hard", "HEAD~1");
    const x = fixture.commit("lib/b.txt", "b, reworked\n", "Add b");

    const stale = statusPrinted(fixture, x, [a, b]).filter((line) => line.startsWith("stale:"));
    expect(stale).toEqual([
      `stale: b on lib/b.txt — base unresolved: the recorded base ${recordedBase.slice(0, 8)} is not an ancestor of the candidate ${x.slice(0, 8)}, and no commit over upstream carries the change of its first commit ${b.tip.slice(0, 8)} "Add b"; choose the commit its review starts from, then reopen with handoff.ts 'b=<base>..${x}' --since b=${b.tip}`,
    ]);
  });
});

describe("clean()", () => {
  it("deletes stacked task branches the pushed candidate contains, though the later one changed a file the earlier one did", () => {
    const fixture = repo();
    const { x, tasks } = stackedTasks(fixture);

    const pushed = push({ cwd: fixture.cwd, check: ["true"], log: () => {} }, { x, subject: "Add a and b", reviewed: tasks, ...ownTmp(fixture) });
    if (!pushed.ok) throw new Error(pushed.error);
    expect(pushed.data.clean.items.filter((entry) => entry.item.startsWith("task/"))).toEqual([
      { item: "task/a", state: "repaired", detail: "deleted, its work is on origin/main" },
      { item: "task/b", state: "repaired", detail: "deleted, its work is on origin/main" },
    ]);
    expect(fixture.git("for-each-ref", "refs/heads/task")).toBe("");
  });

  it("keeps the earlier of two stacked task branches when no push names the candidate, since its file differs from origin/main's", () => {
    const fixture = repo();
    const { x } = stackedTasks(fixture);
    const s = fixture.git("commit-tree", `${x}^{tree}`, "-p", "origin/main", "-m", "Add a and b");
    fixture.git("push", "--quiet", "origin", `${s}:refs/heads/main`);
    fixture.git("fetch", "--quiet", "origin");
    fixture.git("reset", "--quiet", "--hard", s);

    const report = clean({ cwd: fixture.cwd }, { ids: ["a", "b"], ...ownTmp(fixture) });
    expect(report.items.filter((entry) => entry.item.startsWith("task/"))).toEqual([
      { item: "task/a", state: "attention", detail: "holds work origin/main does not, so it is kept" },
      { item: "task/b", state: "repaired", detail: "deleted, its work is on origin/main" },
    ]);
  });

  it("keeps a pushed id's task branch that holds work origin/main lacks, and names it", () => {
    const fixture = repo();
    const top = dirname(fixture.cwd);
    fixture.git("switch", "--quiet", "-c", "task/c");
    const ahead = fixture.commit("lib/c.txt", "c\n");
    fixture.git("switch", "--quiet", "main");
    mkdirSync(join(top, "tmp"));

    const report = clean({ cwd: fixture.cwd }, { ids: ["c"], tmp: join(top, "tmp") });
    expect(fixture.git("rev-parse", "--verify", "--quiet", "refs/heads/task/c")).toBe(ahead);
    expect(report.items.find((entry) => entry.item === "task/c")).toEqual({
      item: "task/c",
      state: "attention",
      detail: "holds work origin/main does not, so it is kept",
    });
    expect(report.green).toBe(false);
  });

  it("removes a pushed id's clean task worktree, keeps a dirty one and its branch, and never removes the main worktree", () => {
    const fixture = repo();
    const c = join(fixture.top, "work.task-c");
    const d = join(fixture.top, "elsewhere", "d");
    fixture.git("worktree", "add", "--quiet", "-b", "task/c", c, "origin/main");
    fixture.git("worktree", "add", "--quiet", "-b", "task/d", d, "origin/main");
    writeFileSync(join(d, "base.txt"), "d at work\n");
    fixture.git("switch", "--quiet", "-c", "task/e");

    const report = clean({ cwd: fixture.cwd }, { ids: ["c", "d", "e"], tmp: fixture.top });
    expect(report.items.filter((entry) => /task/.test(entry.item))).toEqual([
      { item: `task worktree ${c}`, state: "repaired", detail: "removed" },
      { item: "task/c", state: "repaired", detail: "deleted, its work is on origin/main" },
      { item: `task worktree ${d}`, state: "attention", detail: "has changes, so it is kept" },
      { item: "task/d", state: "attention", detail: "checked out in a worktree, so it is kept" },
      { item: "task/e", state: "attention", detail: "checked out in a worktree, so it is kept" },
    ]);
    expect(worktreeList(fixture)).toEqual([`worktree ${fixture.cwd}`, `worktree ${d}`]);
    expect(readFileSync(join(d, "base.txt"), "utf-8")).toBe("d at work\n");
    expect([existsSync(c), fixture.git("symbolic-ref", "--short", "HEAD")]).toEqual([false, "task/e"]);
    expect(fixture.git("for-each-ref", "--format=%(refname)", "refs/heads/task").split("\n")).toEqual(["refs/heads/task/d", "refs/heads/task/e"]);
    expect(report.green).toBe(false);
  });

  it("refuses an id that is no task id before looking for its task worktree, so a `..` id never removes another branch's worktree", () => {
    const fixture = repo();
    const sibling = join(fixture.top, "work.other");
    fixture.git("worktree", "add", "--quiet", "-b", "other", sibling, "origin/main");

    const report = clean({ cwd: fixture.cwd }, { ids: ["../other"], tmp: fixture.top });
    expect(report.items.slice(0, 3)).toEqual([
      { item: "review ../other", state: "attention", detail: "`../other` is not a task id" },
      { item: "review worktree ../other", state: "attention", detail: "`../other` is not a task id" },
      { item: "task/../other", state: "attention", detail: "`../other` is not a task id" },
    ]);
    expect(worktreeList(fixture)).toEqual([`worktree ${fixture.cwd}`, `worktree ${sibling}`]);
    expect(fixture.git("rev-parse", "--verify", "--quiet", "refs/heads/other")).toBe(fixture.git("rev-parse", "origin/main"));
  });

  it("refuses an id that is no task id before building a path from it, so a `..` id never removes a sibling worktree", () => {
    const fixture = repo();
    const top = dirname(fixture.cwd);
    const sibling = join(top, "work.task-other");
    fixture.git("worktree", "add", "--quiet", "-b", "task/other", sibling);
    mkdirSync(join(top, "tmp"));

    const report = clean({ cwd: fixture.cwd }, { ids: ["x/../work.task-other"], tmp: join(top, "tmp") });
    expect(fixture.git("worktree", "list").includes(sibling)).toBe(true);
    expect(existsSync(join(sibling, "base.txt"))).toBe(true);
    expect(report.items.find((entry) => entry.item === "review worktree x/../work.task-other")).toEqual({
      item: "review worktree x/../work.task-other",
      state: "attention",
      detail: "`x/../work.task-other` is not a task id",
    });
    expect(report.items.some((entry) => entry.state === "repaired" && entry.detail === "removed")).toBe(false);
    expect(fixture.git("rev-parse", "--verify", "--quiet", "refs/heads/task/other")).not.toBe("");
  });

  it("deletes only the named review refs, review worktrees and contained branches, sweeps old check dirs, and reports a dirty agent worktree", () => {
    const fixture = repo();
    const top = dirname(fixture.cwd);
    fixture.git("switch", "--quiet", "-c", "task/a");
    fixture.commit("lib/a.txt", "a\n");
    fixture.git("switch", "--quiet", "main");
    fixture.git("merge", "--quiet", "--ff-only", "task/a");
    fixture.git("push", "--quiet", "origin", "main");
    fixture.git("switch", "--quiet", "-c", "task/b");
    fixture.commit("lib/b.txt", "b\n");
    fixture.git("switch", "--quiet", "main");
    reviewed(fixture, "a", "origin/main~1..task/a");
    reviewed(fixture, "b", "main..task/b");
    fixture.git("worktree", "add", "--quiet", "--detach", join(top, "work-review-a"), "task/a");
    fixture.git("worktree", "add", "--quiet", "--detach", join(top, "work-review-b"), "task/b");
    fixture.git("worktree", "add", "--quiet", "-b", "worktree-agent-1", join(top, "agents", "agent-1"));
    writeFileSync(join(top, "agents", "agent-1", "base.txt"), "agent edit\n");
    const tmp = join(top, "tmp");
    for (const name of ["forge-workflow-old", "forge-workflow-repo-old", "forge-workflow-new", "forge-check-old", "forge-check-new"])
      mkdirSync(join(tmp, name), { recursive: true });
    for (const name of ["forge-workflow-old", "forge-workflow-repo-old", "forge-check-old"]) utimesSync(join(tmp, name), new Date(0), new Date(0));

    const report = clean({ cwd: fixture.cwd }, { ids: ["a"], tmp });
    expect(readFileSync(join(top, "agents", "agent-1", "base.txt"), "utf-8")).toBe("agent edit\n");
    expect(fixture.git("for-each-ref", "--format=%(refname)", "refs/review", "refs/heads/task").split("\n")).toEqual([
      "refs/heads/task/b",
      "refs/review/b",
    ]);
    expect([existsSync(join(top, "work-review-a")), fixture.git("worktree", "list").includes(join(top, "work-review-a"))]).toEqual([false, false]);
    expect(fixture.git("-C", join(top, "work-review-b"), "rev-parse", "HEAD")).toBe(fixture.git("rev-parse", "task/b"));
    expect(fixture.git("worktree", "list").includes(join(top, "work-review-b"))).toBe(true);
    expect(report.items.map((entry) => `${entry.state} ${entry.item}`)).toEqual([
      "repaired review a",
      `repaired review worktree ${join(top, "work-review-a")}`,
      "repaired task/a",
      "ok worktree prune",
      `repaired temp ${tmp}`,
      "attention worktree agent-1",
      "ok main",
      "ok work tree",
      "ok stash",
      "ok remote agent branches",
    ]);
    const swept = report.items.find((entry) => entry.item.startsWith("temp"))?.detail ?? "";
    expect(swept).toStartWith("removed ");
    expect(swept.slice("removed ".length).split(", ").sort()).toEqual(["forge-check-old", "forge-workflow-old"]);
    expect(readdirSync(tmp).sort()).toEqual(["forge-check-new", "forge-workflow-new", "forge-workflow-repo-old"]);
    expect(report.green).toBe(false);
  });

  it("leaves a dirty review worktree of a pushed id, and names it", () => {
    const fixture = repo();
    const review = join(dirname(fixture.cwd), "work-review-a");
    oneTask(fixture);
    fixture.git("worktree", "add", "--quiet", "--detach", review, "task/a");
    writeFileSync(join(review, "notes.txt"), "review notes\n");

    const report = clean({ cwd: fixture.cwd }, { ids: ["a"], ...ownTmp(fixture) });
    expect(report.items.find((entry) => entry.item.startsWith("review worktree"))).toEqual({
      item: `review worktree ${review}`,
      state: "attention",
      detail: "has changes, so it is left as it is",
    });
    expect(readFileSync(join(review, "notes.txt"), "utf-8")).toBe("review notes\n");
    expect(fixture.git("worktree", "list").includes(review)).toBe(true);
    expect(report.green).toBe(false);
  });

  it("leaves a directory at a review path that is no worktree", () => {
    const fixture = repo();
    const review = join(dirname(fixture.cwd), "work-review-a");
    oneTask(fixture);
    mkdirSync(review);
    writeFileSync(join(review, "kept.txt"), "kept\n");

    const report = clean({ cwd: fixture.cwd }, { ids: ["a"], ...ownTmp(fixture) });
    expect(report.items.find((entry) => entry.item.startsWith("review worktree"))).toEqual({
      item: `review worktree ${review}`,
      state: "attention",
      detail: "not a worktree of this clone, left as it is",
    });
    expect(readFileSync(join(review, "kept.txt"), "utf-8")).toBe("kept\n");
    expect(report.green).toBe(false);
  });

  it("reports main off origin/main, a dirty tree, a stash entry, a remote agent branch and a listed temp path, and changes none of them", () => {
    const fixture = repo();
    fixture.git("push", "--quiet", "origin", "HEAD:refs/heads/worktree-agent-9");
    fixture.git("fetch", "--quiet", "origin");
    writeFileSync(join(fixture.cwd, "base.txt"), "stashed\n");
    fixture.git("stash", "--quiet");
    const ahead = fixture.commit("lib/ahead.txt", "ahead\n");
    writeFileSync(join(fixture.cwd, "base.txt"), "dirty\n");
    mkdirSync(join(fixture.cwd, "tmp/doc-standard/claims"), { recursive: true });

    const report = clean({ cwd: fixture.cwd }, { ...ownTmp(fixture) });
    const attention = report.items.filter((entry) => entry.state === "attention").map((entry) => entry.item);
    expect(attention).toEqual(["main", "work tree", "stash", "remote agent branches", "tmp/doc-standard/claims"]);
    expect(stashItemOf(report)).toEqual({ item: "stash", state: "attention", detail: "holds 1 entr(ies) from this worktree" });
    expect(report.green).toBe(false);
    expect([
      fixture.git("rev-parse", "main"),
      readFileSync(join(fixture.cwd, "base.txt"), "utf-8"),
      fixture
        .git("stash", "list")
        .split("\n")
        .filter((line) => line !== "").length,
      fixture.git("branch", "--remotes", "--list", "origin/worktree-agent-9"),
      existsSync(join(fixture.cwd, "tmp/doc-standard/claims")),
    ]).toEqual([ahead, "dirty\n", 1, "origin/worktree-agent-9", true]);
  });

  it("reports a stash entry made on another worktree's branch as none from this worktree, and leaves it", () => {
    const fixture = repo();
    const sibling = join(dirname(fixture.cwd), "work.task-z");
    fixture.git("worktree", "add", "--quiet", "-b", "other", sibling, "origin/main");
    writeFileSync(join(sibling, "base.txt"), "theirs\n");
    fixture.git("-C", sibling, "stash", "--quiet");
    writeFileSync(join(sibling, "base.txt"), "theirs again\n");
    fixture.git("-C", sibling, "stash", "push", "--quiet", "-m", "named");

    const report = clean({ cwd: fixture.cwd }, { ...ownTmp(fixture) });
    expect(stashItemOf(report)).toEqual({ item: "stash", state: "ok", detail: "none from this worktree" });
    expect(stashCount(fixture)).toBe(2);
    expect(stashItemOf(clean({ cwd: sibling }, { ...ownTmp(fixture) }))).toEqual({
      item: "stash",
      state: "attention",
      detail: "holds 2 entr(ies) from this worktree",
    });
  });

  it("reports a stash entry made on a pushed task's branch only when that task is among the ids", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "-c", "task/a");
    writeFileSync(join(fixture.cwd, "base.txt"), "on a\n");
    fixture.git("stash", "--quiet");
    fixture.git("switch", "--quiet", "main");

    expect(stashItemOf(clean({ cwd: fixture.cwd }, { ids: [], ...ownTmp(fixture) }))).toEqual({
      item: "stash",
      state: "ok",
      detail: "none from this worktree",
    });
    expect(stashItemOf(clean({ cwd: fixture.cwd }, { ids: ["a"], ...ownTmp(fixture) }))).toEqual({
      item: "stash",
      state: "attention",
      detail: "holds 1 entr(ies) from this worktree",
    });
    expect(stashCount(fixture)).toBe(1);
  });

  it("reads the listed temp paths under the pushing worktree's top level, never a sibling worktree's", () => {
    const fixture = repo();
    const sibling = join(dirname(fixture.cwd), "work.task-z");
    fixture.git("worktree", "add", "--quiet", "-b", "task/z", sibling, "origin/main");
    mkdirSync(join(sibling, "tmp/doc-standard/locks"), { recursive: true });
    mkdirSync(join(fixture.cwd, "tmp/doc-standard/claims"), { recursive: true });

    const report = clean({ cwd: join(fixture.cwd, "lib") }, { ...ownTmp(fixture) });
    expect(report.items.filter((entry) => entry.item.startsWith("tmp/"))).toEqual([
      { item: "tmp/doc-standard/claims", state: "attention", detail: "present" },
    ]);
  });
});
