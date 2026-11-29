import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { clean, PUSH_ARGV, push, pushStatus } from "./push";
import { type FixtureRepo, fixtureRepo } from "./repo.fixture";
import { parseScope, recordScope } from "./scope";

const repos: FixtureRepo[] = [];
afterAll(() => {
  for (const made of repos) made.remove();
});

function repo(): FixtureRepo {
  const made = fixtureRepo();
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

const remoteMain = (fixture: FixtureRepo): string => fixture.git("ls-remote", "origin", "refs/heads/main").split("\t")[0] ?? "";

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
    expect(result.data.clean.items.slice(0, 2).map((entry) => `${entry.state} ${entry.item}`)).toEqual(["repaired review a", "repaired task/a"]);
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

describe("clean()", () => {
  it("deletes only the named review refs and contained branches, resets a clean review worktree, sweeps old check dirs, and reports a dirty agent worktree", () => {
    const fixture = repo();
    const top = dirname(fixture.cwd);
    const old = fixture.git("rev-parse", "HEAD");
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
    fixture.git("worktree", "add", "--quiet", "--detach", join(top, "work-review"), old);
    fixture.git("worktree", "add", "--quiet", "--detach", join(top, "forge-review"), old);
    fixture.git("worktree", "add", "--quiet", "-b", "worktree-agent-1", join(top, "agents", "agent-1"));
    writeFileSync(join(top, "agents", "agent-1", "base.txt"), "agent edit\n");
    const tmp = join(top, "tmp");
    for (const name of ["forge-workflow-old", "forge-workflow-repo-old", "forge-workflow-new"]) mkdirSync(join(tmp, name), { recursive: true });
    for (const name of ["forge-workflow-old", "forge-workflow-repo-old"]) utimesSync(join(tmp, name), new Date(0), new Date(0));

    const report = clean({ cwd: fixture.cwd }, { ids: ["a", "b"], tmp });
    expect(readFileSync(join(top, "agents", "agent-1", "base.txt"), "utf-8")).toBe("agent edit\n");
    expect(fixture.git("for-each-ref", "--format=%(refname)", "refs/review", "refs/heads/task").split("\n")).toEqual(["refs/heads/task/b"]);
    expect(fixture.git("-C", join(top, "work-review"), "rev-parse", "HEAD")).toBe(fixture.git("rev-parse", "origin/main"));
    expect(fixture.git("-C", join(top, "forge-review"), "rev-parse", "HEAD")).toBe(old);
    expect(report.items.map((entry) => `${entry.state} ${entry.item}`)).toEqual([
      "repaired review a",
      "repaired task/a",
      "repaired review b",
      "attention task/b",
      "ok worktree prune",
      `repaired review worktree ${join(top, "work-review")}`,
      `repaired temp ${tmp}`,
      "attention worktree agent-1",
      "ok main",
      "ok work tree",
      "ok stash",
      "ok remote agent branches",
    ]);
    expect(report.items.find((entry) => entry.item.startsWith("temp"))?.detail).toBe("removed forge-workflow-old");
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
});
