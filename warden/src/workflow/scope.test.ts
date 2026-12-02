import { afterAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { type FixtureRepo, fixtureRepo } from "./repo.fixture";
import { coverage, forgetScope, formatScope, integratedRef, loadScope, parseScope, recordScope, type Scope } from "./scope";

const repos: FixtureRepo[] = [];
afterAll(() => {
  for (const made of repos) made.remove();
});

function repo(): FixtureRepo {
  const made = fixtureRepo();
  repos.push(made);
  return made;
}

function record(fixture: FixtureRepo, id: string, text: string): Scope {
  const parsed = parseScope(fixture.cwd, text);
  if (!parsed.ok) throw new Error(parsed.error);
  const recorded = recordScope(fixture.cwd, id, parsed.data);
  if (!recorded.ok) throw new Error(recorded.error);
  return recorded.data;
}

function states(fixture: FixtureRepo, x: string, reviewed: { id: string; tip: string }[]): Record<string, string> {
  const read = coverage(fixture.cwd, x, reviewed);
  if (!read.ok) throw new Error(read.error);
  return Object.fromEntries(read.data.files.map((file) => [file.path, `${file.state} ${file.tasks.join(",")}`]));
}

describe("parseScope() and recordScope()", () => {
  it("resolves both ends and a single commit's parent to full shas, keeps the paths, and records the ref and the file", () => {
    const fixture = repo();
    const tip = fixture.commit("lib/a.txt", "a\n");
    const parent = fixture.git("rev-parse", "HEAD^");
    const scope = record(fixture, "feat-1", `${tip}^..${tip} -- lib docs`);

    expect(scope).toEqual({ id: "feat-1", base: parent, tip, paths: ["lib", "docs"] });
    expect(formatScope(scope, 8)).toBe(`${parent.slice(0, 8)}..${tip.slice(0, 8)} -- lib docs`);
    expect(fixture.git("rev-parse", "refs/review/feat-1")).toBe(tip);
    expect(loadScope(fixture.cwd, "feat-1")).toEqual({ ok: true, data: scope });
    expect(existsSync(join(fixture.cwd, ".git", "forge-review", "feat-1.scope"))).toBe(true);
  });

  it("records since only when it is given, never from an earlier unjudged record", () => {
    const fixture = repo();
    const first = fixture.commit("lib/a.txt", "a\n");
    record(fixture, "feat-1", "origin/main..main");
    const second = fixture.commit("lib/a.txt", "a2\n");
    const again = record(fixture, "feat-1", "origin/main..main");
    expect(again).toEqual({ id: "feat-1", base: again.base, tip: second, paths: [] });
    const scope = parseScope(fixture.cwd, "origin/main..main");
    if (!scope.ok) throw new Error(scope.error);
    expect(recordScope(fixture.cwd, "feat-1", scope.data, first)).toMatchObject({ ok: true, data: { tip: second, since: first } });
    expect(loadScope(fixture.cwd, "feat-1")).toMatchObject({ ok: true, data: { since: first } });
    expect(recordScope(fixture.cwd, "feat-1", scope.data, "abc").ok).toBe(false);
  });

  it("records and reads the reviewed scope's base with since, and refuses one without since or off since's history", () => {
    const fixture = repo();
    const base = fixture.git("rev-parse", "HEAD");
    const first = fixture.commit("lib/a.txt", "a\n");
    fixture.git("switch", "--quiet", "--detach", base);
    const side = fixture.commit("lib/b.txt", "b\n");
    fixture.git("switch", "--quiet", "main");
    const scope = parseScope(fixture.cwd, `${base}..${side}`);
    if (!scope.ok) throw new Error(scope.error);
    expect(recordScope(fixture.cwd, "feat-1", scope.data, first, base)).toMatchObject({ ok: true, data: { since: first, sinceBase: base } });
    expect(loadScope(fixture.cwd, "feat-1")).toMatchObject({ ok: true, data: { tip: side, since: first, sinceBase: base } });
    expect(recordScope(fixture.cwd, "feat-1", scope.data, undefined, base)).toEqual({
      ok: false,
      error: "feat-1: a since base needs the since tip it starts",
    });
    expect(recordScope(fixture.cwd, "feat-1", scope.data, first, side)).toEqual({
      ok: false,
      error: `feat-1: the since base ${side.slice(0, 8)} is not an ancestor of the since tip ${first.slice(0, 8)}`,
    });
  });

  it("refuses a base that is not an ancestor of the tip, a malformed scope and a name that is no commit", () => {
    const fixture = repo();
    fixture.git("switch", "--quiet", "-c", "side");
    const side = fixture.commit("lib/s.txt", "s\n");
    fixture.git("switch", "--quiet", "main");
    const tip = fixture.commit("lib/a.txt", "a\n");

    const refused = parseScope(fixture.cwd, `${side}..${tip}`);
    expect(refused.ok ? "" : refused.error).toBe(`the scope's base ${side.slice(0, 8)} is not an ancestor of its tip ${tip.slice(0, 8)}`);
    expect(recordScope(fixture.cwd, "feat-1", { base: side, tip, paths: [] }).ok).toBe(false);
    expect(parseScope(fixture.cwd, "main").ok ? "" : "malformed").toBe("malformed");
    expect(parseScope(fixture.cwd, "main..nope").ok).toBe(false);
  });

  it("records a scope from a linked worktree in the common dir, where the main worktree loads it", () => {
    const fixture = repo();
    const linked = join(fixture.top, "work.task-a");
    fixture.git("worktree", "add", "--quiet", "-b", "task/a", linked, "origin/main");
    const tip = fixture.worktree(linked).commit("lib/a.txt", "a\n", "Add a");
    const parsed = parseScope(linked, "origin/main..task/a");
    if (!parsed.ok) throw new Error(parsed.error);
    const recorded = recordScope(linked, "a", parsed.data);
    if (!recorded.ok) throw new Error(recorded.error);

    expect(existsSync(join(fixture.cwd, ".git", "forge-review", "a.scope"))).toBe(true);
    expect(existsSync(join(fixture.cwd, ".git", "worktrees", "work.task-a", "forge-review"))).toBe(false);
    expect(loadScope(fixture.cwd, "a")).toEqual({ ok: true, data: { id: "a", base: fixture.git("rev-parse", "origin/main"), tip, paths: [] } });
    expect(fixture.git("rev-parse", "refs/review/a")).toBe(tip);
  });

  it("forgets a scope's ref, its integrated ref and its file", () => {
    const fixture = repo();
    fixture.commit("lib/a.txt", "a\n");
    record(fixture, "feat-1", "origin/main..main");
    fixture.git("update-ref", integratedRef("feat-1"), "main");
    expect(forgetScope(fixture.cwd, "feat-1").ok).toBe(true);
    expect(loadScope(fixture.cwd, "feat-1")).toEqual({ ok: true, data: undefined });
    expect(() => fixture.git("rev-parse", "--verify", "--quiet", "refs/review/feat-1")).toThrow();
    expect(() => fixture.git("rev-parse", "--verify", "--quiet", "refs/integrated/feat-1")).toThrow();
  });
});

describe("coverage()", () => {
  it("keeps an amended tip with the same content covered", () => {
    const fixture = repo();
    const tip = fixture.commit("lib/a.txt", "a\n", "Do a");
    record(fixture, "a", "origin/main..main");
    fixture.git("commit", "--quiet", "--amend", "-m", "Do a, reworded");

    expect(fixture.git("rev-parse", "HEAD")).not.toBe(tip);
    expect(states(fixture, "HEAD", [{ id: "a", tip }])).toEqual({ "lib/a.txt": "covered a" });
  });

  it("keeps task A covered when task B's reviewed edit to a shared file is what the candidate holds", () => {
    const fixture = repo();
    fixture.commit("CHANGELOG.md", "a\n");
    const a = fixture.commit("lib/a.txt", "a\n");
    record(fixture, "a", "origin/main..main");
    fixture.commit("CHANGELOG.md", "a\nb\n");
    const b = fixture.commit("lib/b.txt", "b\n");
    record(fixture, "b", `${a}..${b}`);

    const read = coverage(fixture.cwd, b, [
      { id: "a", tip: a },
      { id: "b", tip: b },
    ]);
    expect(read.ok && read.data).toEqual({
      files: [
        { path: "CHANGELOG.md", state: "covered", tasks: ["b"] },
        { path: "lib/a.txt", state: "covered", tasks: ["a"] },
        { path: "lib/b.txt", state: "covered", tasks: ["b"] },
      ],
      covering: ["b", "a"],
      stale: [],
      uncovered: [],
    });
  });

  it("reads an unreviewed edit to a scoped file as stale, proposing the scope reopened on the candidate", () => {
    const fixture = repo();
    const a = fixture.commit("lib/a.txt", "a\n");
    const scope = record(fixture, "a", "origin/main..main -- lib");
    const x = fixture.commit("lib/a.txt", "a, unreviewed\n");

    const read = coverage(fixture.cwd, x, [{ id: "a", tip: a }]);
    expect(read.ok && read.data.stale).toEqual([
      { id: "a", files: ["lib/a.txt"], reopen: { id: "a", base: scope.base, tip: x, paths: ["lib"], since: a } },
    ]);
    expect(read.ok && read.data.files).toEqual([{ path: "lib/a.txt", state: "stale", tasks: ["a"] }]);
  });

  it("reads a scoped file that origin/main also changed as stale once main is rebased onto it", () => {
    const fixture = repo();
    fixture.commit("lib/ctx.txt", "top\nmid\nbottom\n");
    fixture.git("push", "--quiet", "origin", "main");
    const a = fixture.commit("lib/ctx.txt", "top\nmid\nBOTTOM\n");
    record(fixture, "a", "origin/main..main");
    fixture.git("switch", "--quiet", "-c", "other", "origin/main");
    fixture.commit("lib/ctx.txt", "TOP\nmid\nbottom\n");
    fixture.git("push", "--quiet", "origin", "other:main");
    fixture.git("switch", "--quiet", "main");
    fixture.git("fetch", "--quiet", "origin");
    fixture.git("rebase", "--quiet", "origin/main");

    expect(states(fixture, "main", [{ id: "a", tip: a }])).toEqual({ "lib/ctx.txt": "stale a" });
  });

  it("reports a file no reviewed scope names as uncovered, a path-limited scope's other files included", () => {
    const fixture = repo();
    fixture.commit("docs/x.md", "x\n");
    const a = fixture.commit("lib/a.txt", "a\n");
    record(fixture, "a", "origin/main..main -- lib");
    fixture.commit("base.txt", "edited\n");

    const read = coverage(fixture.cwd, "main", [{ id: "a", tip: a }]);
    expect(read.ok && read.data.uncovered).toEqual(["base.txt", "docs/x.md"]);
    expect(read.ok && read.data.covering).toEqual(["a"]);
  });

  it("reads a reviewed deletion as covered", () => {
    const fixture = repo();
    fixture.git("rm", "--quiet", "lib/base.txt");
    fixture.git("commit", "--quiet", "-m", "drop");
    const a = fixture.git("rev-parse", "HEAD");
    record(fixture, "a", "origin/main..main");
    expect(states(fixture, a, [{ id: "a", tip: a }])).toEqual({ "lib/base.txt": "covered a" });
  });

  it("refuses a reviewed tip that is not the recorded one, a moved review ref and a task with no scope", () => {
    const fixture = repo();
    const a = fixture.commit("lib/a.txt", "a\n");
    record(fixture, "a", "origin/main..main");
    const later = fixture.commit("lib/a.txt", "a2\n");

    const wrong = coverage(fixture.cwd, later, [{ id: "a", tip: later }]);
    expect(wrong.ok ? "" : wrong.error).toStartWith(`a: the reviewed tip ${later} is not the recorded tip ${a.slice(0, 8)}`);
    fixture.git("update-ref", "refs/review/a", later);
    const moved = coverage(fixture.cwd, later, [{ id: "a", tip: a }]);
    expect(moved.ok ? "" : moved.error).toStartWith("a: refs/review/a does not point at the reviewed tip");
    expect(coverage(fixture.cwd, later, [{ id: "b", tip: a }])).toEqual({ ok: false, error: "b has no recorded scope — hand it off first" });
  });
});
