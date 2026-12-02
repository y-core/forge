import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { blobs, changedFiles, checkedGreen, git, gitWithEnv, isClean, mainWorktree, runCheck, worktreeEntries } from "./git";
import { type FixtureRepo, fixtureRepo } from "./repo.fixture";

const repos: FixtureRepo[] = [];
afterAll(() => {
  for (const made of repos) made.remove();
});

function repo(): FixtureRepo {
  const made = fixtureRepo();
  repos.push(made);
  return made;
}

function counted(fixture: FixtureRepo, exit = 0): readonly string[] {
  return ["sh", "-c", `cat base.txt; echo run >> "${fixture.logDir}.count"; exit ${exit}`];
}

function runs(fixture: FixtureRepo): number {
  const counter = `${fixture.logDir}.count`;
  return existsSync(counter)
    ? readFileSync(counter, "utf-8")
        .split("\n")
        .filter((line) => line !== "").length
    : 0;
}

describe("git()", () => {
  it("answers trimmed stdout, or names the command and what git said", () => {
    const { cwd } = repo();
    expect(git(cwd, "rev-parse", "--abbrev-ref", "HEAD")).toEqual({ ok: true, data: "main" });
    const missing = git(cwd, "rev-parse", "--verify", "no-such-ref");
    expect(missing.ok ? "" : missing.error).toStartWith("git rev-parse --verify no-such-ref failed (exit 128)");
  });
});

describe("gitWithEnv()", () => {
  it("lays its variables over the environment for that one run, and names git's failure", () => {
    const fixture = repo();
    const index = join(fixture.top, "scratch.index");
    expect(gitWithEnv(fixture.cwd, { GIT_INDEX_FILE: index }, "read-tree", "HEAD").ok).toBe(true);
    expect(existsSync(index)).toBe(true);
    expect(gitWithEnv(fixture.cwd, { GIT_INDEX_FILE: index }, "ls-files")).toEqual({ ok: true, data: "base.txt\nlib/base.txt" });
    expect(fixture.git("status", "--porcelain")).toBe("");
    const failed = gitWithEnv(fixture.cwd, {}, "rev-parse", "--verify", "no-such-ref");
    expect(failed.ok ? "" : failed.error).toStartWith("git rev-parse --verify no-such-ref failed (exit 128)");
  });
});

describe("worktreeEntries()", () => {
  it("lists every worktree, the main one first, with the branch each has checked out and none for a detached one", () => {
    const fixture = repo();
    const task = join(fixture.top, "work.task-a");
    const detached = join(fixture.top, "work-review-a");
    fixture.git("worktree", "add", "--quiet", "-b", "task/a", task, "origin/main");
    fixture.git("worktree", "add", "--quiet", "--detach", detached, "origin/main");
    expect(worktreeEntries(fixture.cwd)).toEqual({
      ok: true,
      data: [{ path: fixture.cwd, branch: "refs/heads/main" }, { path: detached }, { path: task, branch: "refs/heads/task/a" }],
    });
  });
});

describe("blobs() and changedFiles()", () => {
  it("maps each path a commit holds to its blob, leaves a missing path out, and lists a deletion and both sides of a rename", () => {
    const fixture = repo();
    const before = fixture.git("rev-parse", "HEAD");
    fixture.git("mv", "lib/base.txt", "lib/moved.txt");
    fixture.git("commit", "--quiet", "-m", "move");
    const held = blobs(fixture.cwd, "HEAD", ["base.txt", "lib/moved.txt", "lib/base.txt"]);

    expect(held.ok && [...held.data.keys()].sort()).toEqual(["base.txt", "lib/moved.txt"]);
    expect(held.ok && held.data.get("base.txt")).toBe(fixture.git("rev-parse", "HEAD:base.txt"));
    expect(changedFiles(fixture.cwd, before, "HEAD")).toEqual({ ok: true, data: ["lib/base.txt", "lib/moved.txt"] });
  });
});

describe("isClean()", () => {
  it("reads a tracked edit as dirty and an untracked file as clean", () => {
    const fixture = repo();
    writeFileSync(join(fixture.cwd, "new.txt"), "x\n");
    expect(isClean(fixture.cwd)).toBe(true);
    writeFileSync(join(fixture.cwd, "base.txt"), "changed\n");
    expect(isClean(fixture.cwd)).toBe(false);
  });
});

describe("mainWorktree()", () => {
  it("answers the main worktree from itself and from a linked worktree, and names git's failure outside a repository", () => {
    const fixture = repo();
    const linked = join(dirname(fixture.cwd), "linked");
    fixture.git("worktree", "add", "--quiet", "--detach", linked);

    expect(mainWorktree(fixture.cwd)).toEqual({ ok: true, data: fixture.cwd });
    expect(mainWorktree(linked)).toEqual({ ok: true, data: fixture.cwd });
    const outside = mainWorktree(dirname(fixture.cwd));
    expect(outside.ok ? "" : outside.error).toStartWith("git worktree list --porcelain failed (exit 128)");
  });
});

function checkTmp(fixture: FixtureRepo): string {
  const dir = join(dirname(fixture.cwd), "checks");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function worktrees(fixture: FixtureRepo): string[] {
  return fixture
    .git("worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "));
}

describe("runCheck()", () => {
  it("writes the check's stream under the git dir by its tree, and reuses a green log for the same tree without running again", () => {
    const fixture = repo();
    const env = { cwd: fixture.cwd, check: counted(fixture), checkTmp: checkTmp(fixture) };
    const first = runCheck(env, "HEAD");
    if (!first.ok) throw new Error(first.error);

    const tree = fixture.git("rev-parse", "HEAD^{tree}");
    expect(first.data.cached).toBe(false);
    expect(first.data.log).toStartWith(join(fixture.cwd, ".git", "forge-checks", tree));
    expect(readFileSync(first.data.log, "utf-8")).toBe("base\n");
    expect(checkedGreen(env, tree)).toBe(true);

    fixture.git("commit", "--quiet", "--allow-empty", "-m", "same tree");
    expect(runCheck(env, "HEAD")).toEqual({ ok: true, data: { tree, log: first.data.log, cached: true } });
    expect(runs(fixture)).toBe(1);
    expect(checkedGreen({ ...env, check: ["true"] }, tree)).toBe(false);
  });

  it("checks another rev's tree without touching the caller's HEAD, index or dirty file, and leaves no worktree behind", () => {
    const fixture = repo();
    const old = fixture.git("rev-parse", "HEAD");
    fixture.git("switch", "--quiet", "-c", "task/a");
    fixture.commit("base.txt", "moved on\n");
    writeFileSync(join(fixture.cwd, "lib/base.txt"), "dirty\n");
    writeFileSync(join(fixture.cwd, "staged.txt"), "staged\n");
    fixture.git("add", "staged.txt");
    const status = fixture.git("status", "--porcelain=v1");
    const head = fixture.git("rev-parse", "HEAD");
    const env = { cwd: fixture.cwd, logDir: fixture.logDir, check: counted(fixture), checkTmp: checkTmp(fixture) };
    const ran = runCheck(env, old);
    if (!ran.ok) throw new Error(ran.error);

    const oldTree = fixture.git("rev-parse", `${old}^{tree}`);
    expect(readFileSync(ran.data.log, "utf-8")).toBe("base\n");
    expect(ran.data.tree).toBe(oldTree);
    expect(checkedGreen(env, oldTree)).toBe(true);
    expect(fixture.git("symbolic-ref", "--short", "HEAD")).toBe("task/a");
    expect(fixture.git("rev-parse", "HEAD")).toBe(head);
    expect(fixture.git("status", "--porcelain=v1")).toBe(status);
    expect(fixture.git("diff", "--name-only")).toBe("lib/base.txt");
    expect(fixture.git("diff", "--cached", "--name-only")).toBe("staged.txt");
    expect(readFileSync(join(fixture.cwd, "lib/base.txt"), "utf-8")).toBe("dirty\n");
    expect(worktrees(fixture)).toEqual([`worktree ${fixture.cwd}`]);
    expect(readdirSync(env.checkTmp)).toEqual([]);
  });

  it("names the log and the tail of a red check, which it does not reuse, and removes its worktree after each run", () => {
    const fixture = repo();
    const env = { cwd: fixture.cwd, logDir: fixture.logDir, check: counted(fixture, 3), checkTmp: checkTmp(fixture) };
    const red = runCheck(env, "HEAD");
    expect(red.ok ? "" : red.error).toMatch(/is red \(exit 3\) — full log at .+\.log\nbase$/);
    expect(worktrees(fixture)).toEqual([`worktree ${fixture.cwd}`]);
    expect(readdirSync(env.checkTmp)).toEqual([]);

    expect(runCheck(env, "HEAD").ok).toBe(false);
    expect(runs(fixture)).toBe(2);
    expect(checkedGreen(env, fixture.git("rev-parse", "HEAD^{tree}"))).toBe(false);
    expect(worktrees(fixture)).toEqual([`worktree ${fixture.cwd}`]);
    expect(readdirSync(env.checkTmp)).toEqual([]);
  });

  it("leaves a green another run earned for the same tree, and writes its own red log beside it", () => {
    const fixture = repo();
    const flag = `${fixture.logDir}.flaky`;
    const restore = `for held in "${fixture.logDir}"/*.held; do mv "$held" "\${held%.held}"; done`;
    const check = ["sh", "-c", `if [ -e "${flag}" ]; then ${restore}; echo flaky; exit 3; fi; cat base.txt`];
    const env = { cwd: fixture.cwd, logDir: fixture.logDir, check, checkTmp: checkTmp(fixture) };
    const green = runCheck(env, "HEAD");
    if (!green.ok) throw new Error(green.error);
    const okFile = green.data.log.replace(/\.log$/, ".ok");
    writeFileSync(`${okFile}.held`, readFileSync(okFile, "utf-8"));
    rmSync(okFile);
    writeFileSync(flag, "");

    const red = runCheck(env, "HEAD");
    const redLog = green.data.log.replace(/\.log$/, ".red.log");
    expect(red.ok ? "" : red.error).toBe(`\`${check.join(" ")}\` is red (exit 3) — full log at ${redLog}\nflaky`);
    expect(checkedGreen(env, green.data.tree)).toBe(true);
    expect(readFileSync(green.data.log, "utf-8")).toBe("base\n");
    expect(readFileSync(redLog, "utf-8")).toBe("flaky\n");
  });

  it("never reads the caller's untracked file", () => {
    const fixture = repo();
    const env = { cwd: fixture.cwd, logDir: fixture.logDir, check: ["sh", "-c", "test ! -e forgotten.ts"], checkTmp: checkTmp(fixture) };
    writeFileSync(join(fixture.cwd, "forgotten.ts"), "export const x = 1;\n");
    expect(runCheck(env, "HEAD").ok).toBe(true);
    expect(checkedGreen(env, fixture.git("rev-parse", "HEAD^{tree}"))).toBe(true);
  });

  it("installs when the tree holds bun.lock, writing the install ahead of the check in the log, and skips the install otherwise", () => {
    const install = ["sh", "-c", "echo installed; echo x > marker"];
    const locked = repo();
    locked.commit("bun.lock", "{}\n");
    const ran = runCheck({ cwd: locked.cwd, logDir: locked.logDir, install, check: ["cat", "marker"], checkTmp: checkTmp(locked) }, "HEAD");
    if (!ran.ok) throw new Error(ran.error);
    expect(readFileSync(ran.data.log, "utf-8")).toBe("installed\nx\n");

    const unlocked = repo();
    const env = { cwd: unlocked.cwd, logDir: unlocked.logDir, install, check: ["sh", "-c", "test ! -e marker"], checkTmp: checkTmp(unlocked) };
    const skipped = runCheck(env, "HEAD");
    if (!skipped.ok) throw new Error(skipped.error);
    expect(readFileSync(skipped.data.log, "utf-8")).toBe("");
  });

  it("reads an install that fails or does not start as red, names the install, marks nothing green and removes the worktree", () => {
    const cases: { install: string[]; expected: RegExp; log: string }[] = [
      {
        install: ["sh", "-c", "echo nope; exit 4"],
        expected: /^`sh -c echo nope; exit 4` failed in the check worktree \(exit 4\) — full log at .+\.log$/,
        log: "nope\n",
      },
      { install: ["/no/such/install"], expected: /^`\/no\/such\/install` did not start: /, log: "" },
    ];
    for (const { install, expected, log } of cases) {
      const fixture = repo();
      fixture.commit("bun.lock", "{}\n");
      const env = { cwd: fixture.cwd, logDir: fixture.logDir, install, check: counted(fixture), checkTmp: checkTmp(fixture) };
      const failed = runCheck(env, "HEAD");
      const error = failed.ok ? "" : failed.error;
      expect(error).toMatch(expected);
      expect(runs(fixture)).toBe(0);
      expect(
        readdirSync(fixture.logDir)
          .filter((name) => name.endsWith(".log"))
          .map((name) => [name.endsWith(".red.log"), readFileSync(join(fixture.logDir, name), "utf-8")]),
      ).toEqual([[true, log]]);
      expect(checkedGreen(env, fixture.git("rev-parse", "HEAD^{tree}"))).toBe(false);
      expect(worktrees(fixture)).toEqual([`worktree ${fixture.cwd}`]);
      expect(readdirSync(env.checkTmp)).toEqual([]);
    }
  });

  it("writes a check run from a linked worktree under the common dir, where the main worktree reads it as green", () => {
    const fixture = repo();
    const linked = join(fixture.top, "work.task-a");
    fixture.git("worktree", "add", "--quiet", "-b", "task/a", linked, "origin/main");
    const tree = fixture.git("rev-parse", "HEAD^{tree}");
    const ran = runCheck({ cwd: linked, check: ["true"], checkTmp: checkTmp(fixture) }, "HEAD");
    if (!ran.ok) throw new Error(ran.error);

    expect(ran.data.log).toStartWith(join(fixture.cwd, ".git", "forge-checks", tree));
    expect(existsSync(join(fixture.cwd, ".git", "worktrees", "work.task-a", "forge-checks"))).toBe(false);
    expect(checkedGreen({ cwd: fixture.cwd, check: ["true"] }, tree)).toBe(true);
  });

  it("names a check command that does not start, marks nothing green, and still removes its worktree", () => {
    const fixture = repo();
    const env = { cwd: fixture.cwd, logDir: fixture.logDir, check: ["/no/such/bin"], checkTmp: checkTmp(fixture) };
    const failed = runCheck(env, "HEAD");
    expect(failed.ok ? "" : failed.error).toStartWith("`/no/such/bin` did not start: ");
    expect(checkedGreen(env, fixture.git("rev-parse", "HEAD^{tree}"))).toBe(false);
    expect(worktrees(fixture)).toEqual([`worktree ${fixture.cwd}`]);
    expect(readdirSync(env.checkTmp)).toEqual([]);
  });
});
