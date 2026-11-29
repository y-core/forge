import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { dirname, join } from "node:path";

import { type FixtureRepo, fixtureRepo } from "./repo.fixture";
import { handoffScript, pushScript } from "./script";

const repos: FixtureRepo[] = [];
afterAll(() => {
  for (const made of repos) made.remove();
});

let printed: string[] = [];
const { log, error } = console;
beforeEach(() => {
  printed = [];
  console.log = (line: string) => printed.push(line);
  console.error = (line: string) => printed.push(line);
});
afterEach(() => {
  console.log = log;
  console.error = error;
});

function repo(): FixtureRepo {
  const made = fixtureRepo();
  repos.push(made);
  made.git("switch", "--quiet", "-c", "task/feat-1");
  made.commit("lib/a.txt", "a\n", "wip");
  made.git("switch", "--quiet", "main");
  return made;
}

describe("handoffScript()", () => {
  it("reads <id>=<scope> with paths after the first =, prints each resolution and the brief, and exits 0", () => {
    const fixture = repo();
    const base = fixture.git("rev-parse", "--short=8", "main");
    const tip = fixture.git("rev-parse", "--short=8", "task/feat-1");
    expect(handoffScript(["feat-1", "feat-2=main..task/feat-1 -- lib"], { cwd: fixture.cwd, check: ["true"], log: () => {} })).toBe(0);
    expect(printed.at(-1)).toBe(
      `\ncc-reviewer brief:\nhandoff: 2 task(s) in review\nids: feat-1, feat-2\nscope: feat-1 ${base}..${tip}\nscope: feat-2 ${base}..${tip} -- lib`,
    );
    expect(printed[1]).toEndWith(", reused)");
  });

  it("exits 2 with the usage on no ids or a flag, and 1 when a handoff stops", () => {
    expect(handoffScript([], { cwd: "/" })).toBe(2);
    expect(handoffScript(["a", "--message=x"], { cwd: "/" })).toBe(2);
    const fixture = repo();
    expect(handoffScript(["feat-9"], { cwd: fixture.cwd, check: ["true"], log: () => {} })).toBe(1);
    expect(printed.at(-1)).toBe("handoff stopped: feat-9: the scope's tip `task/feat-9` names no commit");
  });
});

describe("pushScript()", () => {
  it("reads --reviewed pairs, prints the status, pushes with the tree proof, and cleans", () => {
    const fixture = repo();
    const tip = fixture.git("rev-parse", "task/feat-1");
    const env = { cwd: fixture.cwd, check: ["true"], log: () => {} };
    expect(handoffScript(["feat-1"], env)).toBe(0);
    fixture.git("merge", "--quiet", "--ff-only", "task/feat-1");

    expect(pushScript(["status", tip, "--reviewed", `feat-1=${tip}`], env)).toBe(0);
    expect(printed.slice(-3)).toEqual([
      "coverage: 1 of 1 file(s) covered by feat-1",
      "structure: nothing new",
      `check: green on tree ${fixture.git("rev-parse", "--short=8", `${tip}^{tree}`)}`,
    ]);

    const sweep = { tmp: dirname(fixture.cwd) };
    expect(pushScript(["push", tip, "--subject", "Add a", `--reviewed=feat-1=${tip}`], env, sweep)).toBe(0);
    const pushed = printed.find((line) => line.startsWith("pushed "));
    expect(pushed).toBe(`pushed ${fixture.git("rev-parse", "main")} for ${tip}: tree equal (${fixture.git("rev-parse", `${tip}^{tree}`)})`);
    expect(printed.filter((line) => line.startsWith("line:"))).toEqual([]);
    expect(pushScript(["clean", "--ids", "feat-1"], env, sweep)).toBe(0);
    expect(printed.at(-1)).toBe("clean: green");
  });

  it("prints the line it replayed when it pushes from a task's own worktree, and none from main's", () => {
    const fixture = fixtureRepo();
    repos.push(fixture);
    fixture.git("switch", "--quiet", "--detach");
    const wt = join(fixture.top, "work.task-a");
    fixture.git("worktree", "add", "--quiet", "-b", "task/a", wt, "origin/main");
    const t = fixture.worktree(wt);
    const tip = t.commit("lib/a.txt", "a\n", "Add a");
    t.commit("lib/wip.txt", "w\n", "Work in progress");
    const env = { cwd: wt, check: ["true"], log: () => {} };
    expect(handoffScript([`a=origin/main..${tip}`], env)).toBe(0);

    expect(pushScript(["push", tip, "--subject", "Add a", "--reviewed", `a=${tip}`], env, { tmp: fixture.top })).toBe(0);
    const s = fixture.git("rev-parse", "main");
    expect(printed.filter((line) => /^(pushed|main:|line:) /.test(line))).toEqual([
      `pushed ${s} for ${tip}: tree equal (${fixture.git("rev-parse", `${tip}^{tree}`)})`,
      `main: ${s}`,
      `line: task/a replayed onto ${s}`,
    ]);
  });

  it("prints one stale line naming every task that shares a reopen scope and its drifted files, with one handoff command", () => {
    const fixture = repo();
    const tip = fixture.git("rev-parse", "task/feat-1");
    const base = fixture.git("rev-parse", "main");
    const env = { cwd: fixture.cwd, check: ["true"], log: () => {} };
    expect(handoffScript(["feat-1", "feat-2=main..task/feat-1"], env)).toBe(0);
    fixture.git("merge", "--quiet", "--ff-only", "task/feat-1");
    const x = fixture.commit("lib/a.txt", "drifted\n", "Drift a");

    expect(pushScript(["status", x, "--reviewed", `feat-1=${tip},feat-2=${tip}`], env)).toBe(0);
    expect(printed.filter((line) => line.startsWith("stale:"))).toEqual([
      `stale: feat-1, feat-2 on lib/a.txt — reopen with handoff.ts 'feat-1=${base}..${x}' 'feat-2=${base}..${x}' --since feat-1=${tip} --since feat-2=${tip}`,
    ]);
  });

  it("exits 2 on an unknown step, a missing candidate or a malformed pair, and 1 when a push stops", () => {
    expect(pushScript(["merge"], { cwd: "/" })).toBe(2);
    expect(pushScript(["status", "--reviewed", "a=b"], { cwd: "/" })).toBe(2);
    expect(pushScript(["push", "abc", "--subject", "s", "--reviewed", "feat-1"], { cwd: "/" })).toBe(2);
    const fixture = repo();
    expect(pushScript(["push", "abc", "--subject", "s", "--reviewed", "feat-1=abc"], { cwd: fixture.cwd })).toBe(1);
    expect(printed.at(-1)).toBe("push stopped: abc is not a full 40-hex sha — name the candidate status reported");
  });
});
