import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type FixtureRepo, fixtureRepo, type HostFixture, hostFixture } from "./repo.fixture";
import { handoffScript, integrateScript, pushScript, workspaceScript } from "./script";

const repos: { remove(): void }[] = [];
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
    expect(
      handoffScript(["feat-1", "feat-2=main..task/feat-1 -- lib"], {
        cwd: fixture.cwd,
        workRoot: fixture.workRoot,
        check: ["true"],
        log: () => {},
      }),
    ).toBe(0);
    expect(printed.at(-1)).toBe(
      `\ncc-reviewer brief:\nhandoff: 2 task(s) in review\nids: feat-1, feat-2\nscope: feat-1 ${base}..${tip}\nscope: feat-2 ${base}..${tip} -- lib`,
    );
    expect(printed[1]).toEndWith(", reused)");
  });

  it("exits 2 with the usage on no ids or a flag, and 1 when a handoff stops", () => {
    expect(handoffScript([], { cwd: "/" })).toBe(2);
    expect(handoffScript(["a", "--message=x"], { cwd: "/" })).toBe(2);
    expect(handoffScript(["a", "--integrated", "b"], { cwd: "/" })).toBe(2);
    const fixture = repo();
    expect(handoffScript(["feat-9"], { cwd: fixture.cwd, workRoot: fixture.workRoot, check: ["true"], log: () => {} })).toBe(1);
    expect(printed.at(-1)).toBe("handoff stopped: feat-9: the scope's tip `task/feat-9` names no commit");
  });
});

/** Detaches the fixture's main worktree, hands off task/<id> cut from dev in its own worktree, and integrates it as `Add <id>`. */
function integrated(fixture: FixtureRepo, id: string, env: { cwd: string; workRoot: string; check: string[]; log: () => void }): string {
  const wt = join(fixture.top, `work.task-${id}`);
  fixture.git("worktree", "add", "--quiet", "-b", `task/${id}`, wt, "dev");
  const tip = fixture.worktree(wt).commit(`lib/${id}.txt`, `${id}\n`, `Change ${id}`);
  expect(handoffScript([id], env)).toBe(0);
  expect(integrateScript([`${id}=${tip}`, "--subject", `Add ${id}`], env)).toBe(0);
  return tip;
}

describe("pushScript()", () => {
  it("prints a promotion's status, refuses a push without --checked, pushes with --checked and --integrated, realigns, and cleans", () => {
    const fixture = fixtureRepo();
    repos.push(fixture);
    fixture.git("switch", "--quiet", "--detach");
    const env = { cwd: fixture.cwd, workRoot: fixture.workRoot, check: ["true"], log: () => {} };
    integrated(fixture, "feat-1", env);
    const x = fixture.git("rev-parse", "dev");
    expect(handoffScript([`p=origin/main..${x}`, "--integrated", "p"], env)).toBe(0);
    expect(printed.at(-1)).toEndWith(`scope: p ${fixture.git("rev-parse", "--short=8", "origin/main")}..${x.slice(0, 8)} integrated`);

    printed = [];
    expect(pushScript(["status", "--integrated", `p=${x}`], env)).toBe(0);
    expect(printed.filter((line) => /^(mode|dev|task|combined|overlap|integrated|waiting|realign):/.test(line))).toEqual([
      "mode: promotion",
      `dev: ${x}`,
      `task: feat-1 ${x.slice(0, 8)} Add feat-1`,
      "combined: none",
      "overlap: none",
      `integrated: p at ${x} — covers this promotion`,
      "waiting: none",
      "realign: dev replays onto the pushed commit",
    ]);

    const sweep = { tmp: fixture.top };
    expect(pushScript(["push", x, "--subject", "Promote feat-1", "--integrated", `p=${x}`], env, sweep)).toBe(1);
    expect(printed.at(-1)).toBe(`push stopped: not pushed — send \`bun run verify\` on ${x} to cc-tester, then rerun with --checked ${x}`);
    printed = [];
    expect(pushScript(["push", x, "--subject", "Promote feat-1", "--checked", x, `--integrated=p=${x}`], env, sweep)).toBe(0);
    const s = fixture.git("rev-parse", "main");
    expect(printed.slice(0, 3)).toEqual([
      `pushed ${s} for ${x}: tree equal (${fixture.git("rev-parse", `${x}^{tree}`)})`,
      `main: ${s}`,
      `dev: ${s}`,
    ]);
    expect(printed.at(-1)).toBe("clean: green");
    expect(pushScript(["realign"], env)).toBe(0);
    expect(printed.at(-1)).toBe(`dev: ${s} already descends from origin/main`);
    expect(pushScript(["clean", "--ids", "feat-1"], env, sweep)).toBe(0);
    expect(printed.at(-1)).toBe("clean: green");
  });

  it("prints the line it replayed when a hotfix is pushed from its own worktree", () => {
    const fixture = fixtureRepo();
    repos.push(fixture);
    fixture.git("switch", "--quiet", "--detach");
    const wt = join(fixture.top, "work.task-a");
    fixture.git("worktree", "add", "--quiet", "-b", "task/a", wt, "origin/main");
    const t = fixture.worktree(wt);
    const tip = t.commit("lib/a.txt", "a\n", "Add a");
    t.commit("lib/wip.txt", "w\n", "Work in progress");
    const env = { cwd: wt, workRoot: fixture.workRoot, check: ["true"], log: () => {} };
    expect(handoffScript([`a=origin/main..${tip}`], env)).toBe(0);

    expect(pushScript(["push", tip, "--hotfix", "--subject", "Add a", "--checked", tip, "--reviewed", `a=${tip}`], env, { tmp: fixture.top })).toBe(
      0,
    );
    const s = fixture.git("rev-parse", "main");
    expect(printed.filter((line) => /^(pushed|main:|dev:|line:) /.test(line))).toEqual([
      `pushed ${s} for ${tip}: tree equal (${fixture.git("rev-parse", `${tip}^{tree}`)})`,
      `main: ${s}`,
      `dev: ${s}`,
      `line: task/a replayed onto ${s}`,
    ]);
  });

  it("prints a hotfix's stale line naming every task that shares a reopen scope and its drifted files, with one handoff command", () => {
    const fixture = repo();
    const tip = fixture.git("rev-parse", "task/feat-1");
    const base = fixture.git("rev-parse", "main");
    const env = { cwd: fixture.cwd, workRoot: fixture.workRoot, check: ["true"], log: () => {} };
    expect(handoffScript(["feat-1", "feat-2=main..task/feat-1"], env)).toBe(0);
    fixture.git("merge", "--quiet", "--ff-only", "task/feat-1");
    const x = fixture.commit("lib/a.txt", "drifted\n", "Drift a");

    expect(pushScript(["status", x, "--hotfix", "--reviewed", `feat-1=${tip},feat-2=${tip}`], env)).toBe(0);
    expect(printed.filter((line) => line.startsWith("stale:"))).toEqual([
      `stale: feat-1, feat-2 on lib/a.txt — reopen with handoff.ts 'feat-1=${base}..${x}' 'feat-2=${base}..${x}' --since feat-1=${tip} --since feat-2=${tip}`,
    ]);
    expect(printed).toContain("mode: hotfix");
  });

  it("exits 2 on an unknown step, a missing candidate, a malformed pair or flags that do not fit the mode, and 1 when a push stops", () => {
    for (const argv of [
      ["merge"],
      ["status", "--hotfix", "--reviewed", "a=b"],
      ["status", "abc", "--reviewed", "a=b"],
      ["status", "abc", "--hotfix"],
      ["status", "abc", "--integrated", "p"],
      ["push", "abc", "--subject", "s", "--hotfix", "--reviewed", "feat-1"],
      ["push", "abc", "--subject", "s", "--hotfix", "--reviewed", "feat-1=abc", "--integrated", "p=abc"],
      ["push", "abc", "--subject", "s", "--reviewed", "feat-1=abc"],
      ["push", "abc", "--integrated", "p=abc"],
      ["realign", "now"],
    ]) {
      expect(pushScript(argv, { cwd: "/" })).toBe(2);
      expect(printed.at(-1)).toStartWith("usage: push.ts status");
    }
    const fixture = repo();
    const env = { cwd: fixture.cwd, workRoot: fixture.workRoot };
    expect(pushScript(["push", "abc", "--subject", "s", "--integrated", "p=abc"], env)).toBe(1);
    expect(printed.at(-1)).toBe("push stopped: abc is not a full 40-hex sha — name the candidate status reported");
  });

  it("stops each step with exit 1 when the checkout is no clone under the work root, before it reads or writes anything", () => {
    const fixture = repo();
    const refusal = `${fixture.cwd} has a local origin but is not its clone under the work root, ${join(fixture.top, "home", "work")}`;
    const env = { cwd: fixture.cwd, workRoot: join(fixture.top, "home"), check: ["true"], log: () => {} };
    const tip = fixture.git("rev-parse", "task/feat-1");
    expect(handoffScript(["feat-1"], env)).toBe(1);
    expect(printed.at(-1)).toBe(`handoff stopped: ${refusal}`);
    for (const argv of [
      ["status", tip, "--hotfix", "--reviewed", `feat-1=${tip}`],
      ["status"],
      ["push", tip, "--subject", "s", "--checked", tip, "--integrated", `p=${tip}`],
      ["push", tip, "--hotfix", "--subject", "s", "--checked", tip, "--reviewed", `feat-1=${tip}`],
      ["realign"],
      ["clean"],
    ]) {
      expect(pushScript(argv, env)).toBe(1);
      expect(printed.at(-1)).toBe(`push stopped: ${refusal}`);
    }
    expect(fixture.git("for-each-ref", "refs/review")).toBe("");
  });
});

/** A host checkout provisioned into its clone, with task/feat-1 cut from dev in its own worktree and one commit on it. */
function hosted(): { fixture: HostFixture; env: { cwd: string; workRoot: string; check: string[]; log: () => void }; wt: string; tip: string } {
  const fixture = hostFixture();
  repos.push(fixture);
  const env = { cwd: fixture.host, workRoot: fixture.workRoot, check: ["true"], log: () => {} };
  expect(workspaceScript(["task", "feat-1"], env)).toBe(0);
  const wt = printed.at(-1) ?? "";
  const tip = fixture.bind(wt).commit("lib/a.txt", "a\n", "Add a");
  return { fixture, env, wt, tip };
}

describe("handoffScript(), integrateScript() and pushScript() from the host checkout", () => {
  it("hand off, integrate, report, promote and clean in the clone, leaving the host only main's new commit and its files", () => {
    const { fixture, env, wt, tip } = hosted();
    const hostRefs = fixture.git("for-each-ref");
    expect(handoffScript(["feat-1"], env)).toBe(0);
    const clone = fixture.bind(fixture.clone);
    expect(clone.git("rev-parse", "refs/review/feat-1")).toBe(tip);
    expect(existsSync(join(fixture.clone, ".git", "forge-review", "feat-1.scope"))).toBe(true);
    expect([fixture.git("for-each-ref"), fixture.git("status", "--porcelain")]).toEqual([hostRefs, ""]);
    expect(existsSync(join(fixture.host, ".git", "forge-review"))).toBe(false);

    expect(workspaceScript(["review", "feat-1", tip], env)).toBe(0);
    const review = printed.at(-1) ?? "";
    expect(review).toBe(join(fixture.workRoot, "forge-review-feat-1"));
    expect(integrateScript([`feat-1=${tip}`, "--subject", "Add a"], env)).toBe(0);
    expect([existsSync(wt), existsSync(review)]).toEqual([false, false]);
    const x = clone.git("rev-parse", "dev");
    expect(handoffScript([`p=origin/main..${x}`, "--integrated", "p"], env)).toBe(0);

    expect(pushScript(["status", x, "--integrated", `p=${x}`], env)).toBe(0);
    expect(printed).toContain(`candidate: ${x} tree ${clone.git("rev-parse", `${x}^{tree}`)}`);

    expect(pushScript(["push", x, "--subject", "Add a", "--checked", x, "--integrated", `p=${x}`], env, { tmp: fixture.top })).toBe(0);
    const s = fixture.git("rev-parse", "main");
    expect(printed).toContain(`main: ${s}`);
    expect(clone.git("rev-parse", "dev")).toBe(s);
    expect(fixture.git("rev-parse", `${s}^{tree}`)).toBe(clone.git("rev-parse", `${x}^{tree}`));
    expect(readFileSync(join(fixture.host, "lib", "a.txt"), "utf-8")).toBe("a\n");
    expect(fixture.git("status", "--porcelain")).toBe("");
    expect(fixture.git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  });

  it("stops a hotfix push with exit 1 when no worktree's branch holds the candidate, or several do and the reviewed ids narrow to none", () => {
    const { fixture, env } = hosted();
    expect(workspaceScript(["task", "feat-2"], env)).toBe(0);
    expect(workspaceScript(["task", "feat-3"], env)).toBe(0);
    const clone = fixture.bind(fixture.clone);
    const dev = clone.git("rev-parse", "dev");
    const hotfixOf = (x: string, id: string): string[] => ["push", x, "--hotfix", "--subject", "s", "--checked", x, "--reviewed", `${id}=${x}`];
    expect(pushScript(hotfixOf(dev, "feat-9"), env)).toBe(1);
    expect(printed.at(-1)).toStartWith(`push stopped: no single worktree's branch holds ${dev.slice(0, 8)} — found `);
    const lone = clone.git("commit-tree", "dev^{tree}", "-m", "Lone");
    expect(pushScript(hotfixOf(lone, "feat-1"), env)).toBe(1);
    expect(printed.at(-1)).toBe(`push stopped: no single worktree's branch holds ${lone.slice(0, 8)}; run the push from the task's worktree`);
    expect(fixture.git("rev-parse", "main")).toBe(clone.git("rev-parse", "origin/main"));
  });
});

describe("integrateScript()", () => {
  it("lands a handed-off task on the clone's dev from the host checkout, prints the commit and the clean, and leaves the host alone", () => {
    const { fixture, env, wt, tip } = hosted();
    expect(handoffScript(["feat-1"], env)).toBe(0);
    const clone = fixture.bind(fixture.clone);
    const before = clone.git("rev-parse", "dev");
    const hostRefs = fixture.git("for-each-ref");
    printed = [];
    expect(integrateScript([`feat-1=${tip}`, "--subject", "Add the a file"], env)).toBe(0);
    const dev = clone.git("rev-parse", "dev");
    expect(clone.git("log", "-1", "--format=%s %P", "dev")).toBe(`Add the a file ${before}`);
    expect(clone.git("rev-parse", "refs/integrated/feat-1")).toBe(dev);
    expect(printed[0]).toBe(`feat-1: landed ${dev} on dev over ${before}`);
    expect(printed).toContain(`repaired  task worktree ${wt} — removed`);
    expect(printed.at(-1)).toBe("clean: green");
    expect(fixture.git("for-each-ref")).toBe(hostRefs);
  });

  it("exits 2 with the usage on a malformed pair, a missing or repeated subject, or a stray flag, and 1 when it stops", () => {
    for (const argv of [
      [],
      ["feat-1", "--subject", "s"],
      ["=abc", "--subject", "s"],
      ["feat-1=", "--subject", "s"],
      ["feat-1=abc"],
      ["feat-1=abc", "--subject", ""],
      ["feat-1=abc", "--subject", "s", "--subject", "t"],
      ["feat-1=abc", "feat-2=abc", "--subject", "s"],
      ["feat-1=abc", "--subject", "s", "--since", "x"],
    ]) {
      expect(integrateScript(argv, { cwd: "/" })).toBe(2);
      expect(printed.at(-1)).toBe("usage: integrate.ts <task-id>=<reviewed tip> --subject <task summary>");
    }
    const { fixture, env, tip } = hosted();
    const clone = fixture.bind(fixture.clone);
    const before = clone.git("rev-parse", "dev");
    expect(integrateScript([`feat-1=${tip}`, "--subject", "Add the a file"], env)).toBe(1);
    expect(printed.at(-1)).toBe("integrate stopped: not integrated — feat-1 has no recorded scope — hand it off first");
    expect(clone.git("rev-parse", "dev")).toBe(before);
    expect(integrateScript([`feat-1=${tip}`, "--subject", "s"], { cwd: "/" })).toBe(1);
    expect(printed.at(-1)).toBe("integrate stopped: / is not inside a git checkout");
  });
});

describe("workspaceScript()", () => {
  it("prints the clone and the host's note and exits 0, exits 2 with the usage on an argument, and 1 when it stops", () => {
    const fixture = hostFixture();
    repos.push(fixture);
    expect(workspaceScript([], { cwd: fixture.host, workRoot: fixture.workRoot })).toBe(0);
    expect(printed.at(-1)).toBe(fixture.clone);
    expect(printed.at(-2)).toStartWith("set receive.denyCurrentBranch to updateInstead");

    expect(workspaceScript(["task"], { cwd: fixture.host, workRoot: fixture.workRoot })).toBe(2);
    expect(printed.at(-1)).toStartWith("usage: workspace.ts");

    expect(workspaceScript([], { cwd: "/", workRoot: fixture.workRoot })).toBe(1);
    expect(printed.at(-1)).toBe("workspace stopped: / is not inside a git checkout");
  });

  it("prints a task's worktree for task, again on a second run, and from origin/main with --from main", () => {
    const fixture = hostFixture();
    repos.push(fixture);
    const env = { cwd: fixture.host, workRoot: fixture.workRoot };
    expect(workspaceScript(["task", "feat-1"], env)).toBe(0);
    expect(printed.at(-1)).toBe(`${fixture.clone}.task-feat-1`);
    expect(workspaceScript(["task", "feat-1"], env)).toBe(0);
    expect(printed.at(-1)).toBe(`${fixture.clone}.task-feat-1`);
    expect(workspaceScript(["task", "bug-1", "--from", "main"], env)).toBe(0);
    expect(printed.at(-1)).toBe(`${fixture.clone}.task-bug-1`);
    expect(workspaceScript(["task", "../x"], env)).toBe(1);
    expect(printed.at(-1)).toBe("workspace stopped: `../x` is not a task id");
    for (const argv of [
      ["task"],
      ["task", "a", "b"],
      ["task", "a", "--from", "trunk"],
      ["task", "a", "--to", "main"],
      ["review", "a"],
      ["review", "a", "b", "c"],
      ["clone"],
    ]) {
      expect(workspaceScript(argv, env)).toBe(2);
      expect(printed.at(-1)).toStartWith("usage: workspace.ts");
    }
  });

  it("prints the review worktree for review, moves it to a new tip, and stops on one with changes", () => {
    const fixture = hostFixture();
    repos.push(fixture);
    const env = { cwd: fixture.host, workRoot: fixture.workRoot };
    expect(workspaceScript(["task", "feat-1"], env)).toBe(0);
    const t = fixture.bind(printed.at(-1) ?? "");
    const first = t.commit("lib/a.txt", "a\n", "Add a");
    const second = t.commit("lib/b.txt", "b\n", "Add b");
    const review = join(fixture.workRoot, "forge-review-feat-1");
    expect(workspaceScript(["review", "feat-1", first], env)).toBe(0);
    expect(printed.at(-1)).toBe(review);
    expect(workspaceScript(["review", "feat-1", second], env)).toBe(0);
    expect(fixture.bind(review).git("rev-parse", "HEAD")).toBe(second);
    writeFileSync(join(review, "base.txt"), "notes\n");
    expect(workspaceScript(["review", "feat-1", first], env)).toBe(1);
    expect(printed.at(-1)).toStartWith(`workspace stopped: ${review} has changes`);
  });
});
