import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { blobs, changedFiles, checkedGreen, git, isClean, runCheck } from "./git";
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

describe("runCheck()", () => {
  it("writes the check's stream under the git dir by its tree, and reuses a green log for the same tree without running again", () => {
    const fixture = repo();
    const env = { cwd: fixture.cwd, check: counted(fixture) };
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

  it("checks another commit's tree out detached, runs on it, and puts the branch back", () => {
    const fixture = repo();
    const old = fixture.git("rev-parse", "HEAD");
    fixture.commit("base.txt", "moved on\n");
    const ran = runCheck({ cwd: fixture.cwd, logDir: fixture.logDir, check: counted(fixture) }, old);

    expect(ran.ok && readFileSync(ran.data.log, "utf-8")).toBe("base\n");
    expect(ran.ok && ran.data.tree).toBe(fixture.git("rev-parse", `${old}^{tree}`));
    expect(fixture.git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("refuses a dirty tree, and names the log and the tail of a red check, which it does not reuse", () => {
    const fixture = repo();
    const env = { cwd: fixture.cwd, logDir: fixture.logDir, check: counted(fixture, 3) };
    writeFileSync(join(fixture.cwd, "base.txt"), "dirty\n");
    const dirty = runCheck(env, "HEAD");
    expect(dirty.ok ? "" : dirty.error).toStartWith("the work tree has uncommitted changes");
    fixture.git("checkout", "--", "base.txt");

    const red = runCheck(env, "HEAD");
    expect(red.ok ? "" : red.error).toMatch(/is red \(exit 3\) — full log at .+\.log\nbase$/);
    runCheck(env, "HEAD");
    expect(runs(fixture)).toBe(2);
    expect(checkedGreen(env, fixture.git("rev-parse", "HEAD^{tree}"))).toBe(false);
  });

  it("refuses a work tree holding an untracked file, so a check that read it never marks the tree green", () => {
    const fixture = repo();
    const env = { cwd: fixture.cwd, logDir: fixture.logDir, check: ["true"] };
    writeFileSync(join(fixture.cwd, "forgotten.ts"), "export const x = 1;\n");
    const refused = runCheck(env, "HEAD");
    expect(refused.ok ? "" : refused.error).toStartWith("the work tree has untracked files");
    expect(refused.ok ? "" : refused.error).toContain("forgotten.ts");
    expect(checkedGreen(env, fixture.git("rev-parse", "HEAD^{tree}"))).toBe(false);
  });
});
