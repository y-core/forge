import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { handoff } from "./handoff";
import { type FixtureRepo, fixtureRepo } from "./repo.fixture";

const repos: FixtureRepo[] = [];
afterAll(() => {
  for (const repo of repos) repo.remove();
});

function withTask(commits: number): FixtureRepo {
  const repo = fixtureRepo();
  repos.push(repo);
  repo.git("switch", "--quiet", "-c", "task/feat-1");
  for (let i = 0; i < commits; i++) repo.commit(`lib/f${i}.txt`, `${i}\n`, `Step ${i}`);
  repo.git("switch", "--quiet", "main");
  return repo;
}

function counting(repo: FixtureRepo, exit = 0): { check: readonly string[]; runs: () => number } {
  const counter = `${repo.logDir}.count`;
  return {
    check: ["sh", "-c", `echo run >> "${counter}"; exit ${exit}`],
    runs: () =>
      existsSync(counter)
        ? readFileSync(counter, "utf-8")
            .split("\n")
            .filter((line) => line !== "").length
        : 0,
  };
}

describe("handoff()", () => {
  it("records a multi-commit branch's scope as it stands, writes the review ref, and returns the resolution and the brief", () => {
    const repo = withTask(3);
    const base = repo.git("rev-parse", "main");
    const tip = repo.git("rev-parse", "task/feat-1");
    const result = handoff({ cwd: repo.cwd, check: ["true"], log: () => {} }, [{ id: "feat-1" }]);
    if (!result.ok) throw new Error(result.error);

    expect(repo.git("rev-parse", "task/feat-1")).toBe(tip);
    expect(repo.git("rev-parse", "refs/review/feat-1")).toBe(tip);
    expect(result.data.tasks[0]?.resolution).toBe(`scope: ${base}..${tip}; check: true green;`);
    expect(result.data.brief).toBe(`handoff: 1 task(s) in review\nids: feat-1\nscope: feat-1 ${base.slice(0, 8)}..${tip.slice(0, 8)}`);
    expect(repo.git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("hands off tasks that share commits under path-limited scopes, checking their shared tree once", () => {
    const repo = withTask(2);
    const { check, runs } = counting(repo);
    const base = repo.git("rev-parse", "main");
    const tip = repo.git("rev-parse", "task/feat-1");
    const result = handoff({ cwd: repo.cwd, check, log: () => {} }, [
      { id: "a", scope: "main..task/feat-1 -- lib/f0.txt" },
      { id: "b", scope: "main..task/feat-1 -- lib/f1.txt" },
      { id: "c", scope: "main..task/feat-1" },
    ]);
    if (!result.ok) throw new Error(result.error);

    expect(result.data.tasks.map((task) => task.cached)).toEqual([false, true, true]);
    expect(runs()).toBe(1);
    expect(result.data.tasks[1]?.resolution).toBe(`scope: ${base}..${tip} -- lib/f1.txt; check: ${check.join(" ")} green;`);
    expect(result.data.brief.split("\n").slice(1)).toEqual([
      "ids: a, b, c",
      `scope: a ${base.slice(0, 8)}..${tip.slice(0, 8)} -- lib/f0.txt`,
      `scope: b ${base.slice(0, 8)}..${tip.slice(0, 8)} -- lib/f1.txt`,
      `scope: c ${base.slice(0, 8)}..${tip.slice(0, 8)}`,
    ]);
    expect(repo.git("rev-parse", "refs/review/b")).toBe(tip);
  });

  it("names no since when a task is handed off again before any verdict, names the reviewed tip it is given, and reuses the green log of an unchanged tree", () => {
    const repo = withTask(1);
    const { check, runs } = counting(repo);
    const env = { cwd: repo.cwd, check, log: () => {} };
    const first = repo.git("rev-parse", "task/feat-1");
    expect(handoff(env, [{ id: "feat-1" }]).ok).toBe(true);
    repo.git("switch", "--quiet", "task/feat-1");
    repo.git("commit", "--quiet", "--amend", "-m", "Step 0, reworded");
    repo.git("switch", "--quiet", "main");
    const second = repo.git("rev-parse", "task/feat-1");

    const again = handoff(env, [{ id: "feat-1" }]);
    expect(again.ok && again.data.brief.split("\n").at(-1)).toEndWith(`..${second.slice(0, 8)}`);
    expect(again.ok && again.data.tasks[0]?.scope.since).toBeUndefined();
    expect(again.ok && again.data.tasks[0]?.cached).toBe(true);

    const reopened = handoff(env, [{ id: "feat-1", since: first }]);
    expect(reopened.ok && reopened.data.brief.split("\n").at(-1)).toEndWith(`..${second.slice(0, 8)} since ${first.slice(0, 8)}`);
    expect(runs()).toBe(1);
  });

  it("hands off from a dirty caller tree on another branch, checking the tip's tree and leaving the caller's HEAD and file alone", () => {
    const repo = withTask(1);
    repo.git("switch", "--quiet", "-c", "side");
    writeFileSync(join(repo.cwd, "base.txt"), "dirty\n");
    const checkTmp = join(dirname(repo.cwd), "checks");
    mkdirSync(checkTmp, { recursive: true });
    const tip = repo.git("rev-parse", "task/feat-1");
    const result = handoff({ cwd: repo.cwd, check: ["sh", "-c", "test -e lib/f0.txt"], checkTmp, log: () => {} }, [{ id: "feat-1" }]);
    if (!result.ok) throw new Error(result.error);

    expect(repo.git("rev-parse", "refs/review/feat-1")).toBe(tip);
    expect(repo.git("symbolic-ref", "--short", "HEAD")).toBe("side");
    expect(readFileSync(join(repo.cwd, "base.txt"), "utf-8")).toBe("dirty\n");
    expect(repo.git("diff", "--name-only")).toBe("base.txt");
    expect(readdirSync(checkTmp)).toEqual([]);
  });

  it("does not hand off a tip whose check is red, and records no scope for it", () => {
    const repo = withTask(1);
    const result = handoff({ cwd: repo.cwd, check: ["false"], log: () => {} }, [{ id: "feat-1" }]);
    expect(result.ok ? "" : result.error).toStartWith("feat-1: not handed off — `false` is red (exit 1)");
    expect(() => repo.git("rev-parse", "--verify", "--quiet", "refs/review/feat-1")).toThrow();
  });

  it("names a missing branch, a scope with no commit and a base that is not an ancestor of the tip", () => {
    const repo = withTask(1);
    const env = { cwd: repo.cwd, check: ["true"], log: () => {} };
    expect(handoff(env, [{ id: "feat-9" }])).toEqual({ ok: false, error: "feat-9: the scope's tip `task/feat-9` names no commit" });
    expect(handoff(env, [{ id: "feat-1", scope: "main..main" }])).toEqual({
      ok: false,
      error: "feat-1: the scope `main..main` holds no commit, so there is nothing to review",
    });
    repo.commit("lib/main-moved.txt", "m\n");
    const refused = handoff(env, [{ id: "feat-1", scope: "main..task/feat-1" }]);
    expect(refused.ok ? "" : refused.error).toContain("is not an ancestor of its tip");
  });

  it("refuses any commit in the scope whose message copies the ledger or git, before it checks", () => {
    const repo = withTask(1);
    repo.git("switch", "--quiet", "task/feat-1");
    const bad = repo.commit("lib/g.txt", "g\n", "Add the thing\n\nCo-Authored-By: A <a@example.com>");
    repo.commit("lib/h.txt", "h\n", "Finish the thing");
    repo.git("switch", "--quiet", "main");
    const result = handoff({ cwd: repo.cwd, check: ["false"], log: () => {} }, [{ id: "feat-1" }]);
    expect(result.ok ? "" : result.error).toStartWith(
      `feat-1: commit ${bad.slice(0, 8)}: the commit message ends in the trailer \`Co-Authored-By: A <a@example.com>\``,
    );
  });
});
