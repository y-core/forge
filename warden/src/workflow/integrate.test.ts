import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import type { WorkflowEnv } from "./git";
import { integrate, integratedTasks } from "./integrate";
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

const envOf = (fixture: FixtureRepo, check: readonly string[] = ["true"]): WorkflowEnv => ({
  cwd: fixture.cwd,
  check,
  logDir: fixture.logDir,
  checkTmp: fixture.top,
  log: () => {},
});

const ref = (fixture: FixtureRepo, name: string): string => {
  const read = spawnSync("git", ["rev-parse", "--verify", "--quiet", name], { cwd: fixture.cwd, encoding: "utf-8" });
  return read.status === 0 ? read.stdout.trim() : "";
};

const show = (fixture: FixtureRepo, rev: string, path: string): string => {
  const read = spawnSync("git", ["show", `${rev}:${path}`], { cwd: fixture.cwd, encoding: "utf-8" });
  return read.status === 0 ? read.stdout : "<absent>";
};

/** Cuts `task/<id>` from dev in its own worktree and commits each file on it; a body of `undefined` deletes the file. */
function task(fixture: FixtureRepo, id: string, files: Readonly<Record<string, string | undefined>>): ReturnType<FixtureRepo["worktree"]> {
  const wt = join(fixture.top, `work.task-${id}`);
  fixture.git("worktree", "add", "--quiet", "-b", `task/${id}`, wt, "dev");
  const t = fixture.worktree(wt);
  for (const [file, body] of Object.entries(files)) {
    if (body === undefined) {
      t.git("rm", "--quiet", file);
      t.git("commit", "--quiet", "-m", `Drop ${file}`);
    } else t.commit(file, body, `Change ${file}`);
  }
  return t;
}

function reviewed(fixture: FixtureRepo, id: string, paths = ""): { id: string; tip: string } {
  const scope = parseScope(fixture.cwd, `dev..task/${id}${paths === "" ? "" : ` -- ${paths}`}`);
  if (!scope.ok) throw new Error(scope.error);
  const recorded = recordScope(fixture.cwd, id, scope.data);
  if (!recorded.ok) throw new Error(recorded.error);
  return { id, tip: recorded.data.tip };
}

/** Commits `file` straight onto dev, as another task's integration would. */
function onDev(fixture: FixtureRepo, file: string, body: string): string {
  const wt = join(fixture.top, `work.dev-${String(Date.now())}-${String(Math.random()).slice(2, 8)}`);
  fixture.git("worktree", "add", "--quiet", "--detach", wt, "dev");
  const sha = fixture.worktree(wt).commit(file, body, `Dev ${file}`);
  fixture.git("update-ref", "refs/heads/dev", sha);
  fixture.git("worktree", "remove", "--force", wt);
  return sha;
}

/** Renames `from` to `to` straight onto dev, keeping its content so git would read it as a rename. */
function renameOnDev(fixture: FixtureRepo, from: string, to: string): string {
  const wt = join(fixture.top, `work.dev-${String(Date.now())}-${String(Math.random()).slice(2, 8)}`);
  fixture.git("worktree", "add", "--quiet", "--detach", wt, "dev");
  const at = fixture.worktree(wt);
  at.git("mv", from, to);
  at.git("commit", "--quiet", "-m", `Move ${from}`);
  const sha = at.git("rev-parse", "HEAD");
  fixture.git("update-ref", "refs/heads/dev", sha);
  fixture.git("worktree", "remove", "--force", wt);
  return sha;
}

describe("git merge-tree with an explicit base", () => {
  it("writes the merged tree and exits 0 on a clean merge, and names the conflicted paths after the tree with exit 1", () => {
    const fixture = repo();
    const base = fixture.git("rev-parse", "dev");
    onDev(fixture, "base.txt", "dev\n");
    task(fixture, "a", { "base.txt": "task\n" });
    task(fixture, "b", { "lib/b.txt": "b\n" });
    const run = (tip: string) =>
      spawnSync("git", ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", `--merge-base=${base}`, "dev", tip], {
        cwd: fixture.cwd,
        encoding: "utf-8",
      });
    const clean = run("task/b");
    expect(clean.status).toBe(0);
    expect(clean.stdout.split("\0").filter((entry) => entry !== "")).toHaveLength(1);
    const conflicted = run("task/a");
    expect(conflicted.status).toBe(1);
    expect(
      conflicted.stdout
        .split("\0")
        .filter((entry) => entry !== "")
        .slice(1),
    ).toEqual(["base.txt"]);
  });
});

describe("integrate()", () => {
  it("lands one commit with the given subject on the old dev, merging the task onto what dev gained since its base", () => {
    const fixture = repo();
    task(fixture, "a", { "lib/a.txt": "a\n" });
    const given = reviewed(fixture, "a");
    const before = onDev(fixture, "lib/other.txt", "other\n");
    const done = integrate(envOf(fixture), { task: given, subject: "Add the a file" });
    if (!done.ok) throw new Error(done.error);
    expect(done.data.previous).toBe(before);
    expect(done.data.commit).toBe(ref(fixture, "dev"));
    expect(done.data.dev).toBe(ref(fixture, "dev"));
    expect(fixture.git("log", "-1", "--format=%s%x00%P", "dev")).toBe(`Add the a file\0${before}`);
    expect(show(fixture, "dev", "lib/a.txt")).toBe("a\n");
    expect(show(fixture, "dev", "lib/other.txt")).toBe("other\n");
    expect(ref(fixture, "refs/integrated/a")).toBe(ref(fixture, "dev"));
    expect(done.data.overlap).toEqual([]);
    expect(ref(fixture, "refs/review/a")).toBe(given.tip);
  });

  it("names the task's files dev also changed since the base as the overlap", () => {
    const fixture = repo();
    task(fixture, "a", { "lib/base.txt": "base\ntask\n" });
    const given = reviewed(fixture, "a");
    onDev(fixture, "lib/base.txt", "dev\nbase\n");
    const done = integrate(envOf(fixture), { task: given, subject: "Extend the base" });
    if (!done.ok) throw new Error(done.error);
    expect(done.data.overlap).toEqual(["lib/base.txt"]);
    expect(show(fixture, "dev", "lib/base.txt")).toBe("dev\nbase\ntask\n");
  });

  it("makes no commit for a change dev already holds, and sets the integrated ref at dev", () => {
    const fixture = repo();
    task(fixture, "a", { "lib/a.txt": "a\n" });
    const given = reviewed(fixture, "a");
    const before = onDev(fixture, "lib/a.txt", "a\n");
    const done = integrate(envOf(fixture), { task: given, subject: "Add the a file" });
    if (!done.ok) throw new Error(done.error);
    expect(done.data.commit).toBeUndefined();
    expect(done.data.dev).toBe(before);
    expect(ref(fixture, "dev")).toBe(before);
    expect(ref(fixture, "refs/integrated/a")).toBe(before);
  });

  it("takes only a path-limited scope's files, a deletion included, and leaves every other file at dev's blob", () => {
    const fixture = repo();
    task(fixture, "a", { "lib/a.txt": "a\n", "outside.txt": "not reviewed\n", "lib/base.txt": undefined });
    const given = reviewed(fixture, "a", "lib");
    const done = integrate(envOf(fixture), { task: given, subject: "Rework lib" });
    if (!done.ok) throw new Error(done.error);
    expect(show(fixture, "dev", "lib/a.txt")).toBe("a\n");
    expect(show(fixture, "dev", "lib/base.txt")).toBe("<absent>");
    expect(show(fixture, "dev", "outside.txt")).toBe("<absent>");
    expect(show(fixture, "dev", "base.txt")).toBe("base\n");
  });

  it("refuses a conflict in the scope and moves nothing", () => {
    const fixture = repo();
    task(fixture, "a", { "base.txt": "task\n" });
    const given = reviewed(fixture, "a");
    const before = onDev(fixture, "base.txt", "dev\n");
    const done = integrate(envOf(fixture), { task: given, subject: "Change the base" });
    expect(done.ok ? "" : done.error).toBe("not integrated — a conflicts with dev on base.txt");
    expect(ref(fixture, "dev")).toBe(before);
    expect(ref(fixture, "refs/integrated/a")).toBe("");
  });

  it.each([
    ["a path-limited", "lib"],
    ["an unlimited", ""],
  ])("refuses %s scope whose edited file dev renamed after the base, and moves nothing", (_, paths) => {
    const fixture = repo();
    const body = "one\ntwo\nthree\nfour\nfive\nsix\n";
    onDev(fixture, "lib/x.txt", body);
    task(fixture, "a", { "lib/x.txt": `${body}task\n` });
    const given = reviewed(fixture, "a", paths);
    const before = renameOnDev(fixture, "lib/x.txt", "lib/y.txt");
    const done = integrate(envOf(fixture), { task: given, subject: "Extend the x file" });
    expect(done.ok ? "" : done.error).toBe("not integrated — a conflicts with dev on lib/x.txt");
    expect(ref(fixture, "dev")).toBe(before);
    expect(ref(fixture, "refs/integrated/a")).toBe("");
  });

  it("ignores a conflict outside a path-limited scope, keeping dev's side of that file", () => {
    const fixture = repo();
    task(fixture, "a", { "base.txt": "task\n", "lib/a.txt": "a\n" });
    const given = reviewed(fixture, "a", "lib");
    onDev(fixture, "base.txt", "dev\n");
    const done = integrate(envOf(fixture), { task: given, subject: "Add the a file" });
    if (!done.ok) throw new Error(done.error);
    expect(show(fixture, "dev", "base.txt")).toBe("dev\n");
    expect(show(fixture, "dev", "lib/a.txt")).toBe("a\n");
  });

  it("moves nothing when the task check is red on the merged tree", () => {
    const fixture = repo();
    task(fixture, "a", { "lib/a.txt": "a\n" });
    const given = reviewed(fixture, "a");
    const before = ref(fixture, "dev");
    const done = integrate(envOf(fixture, ["false"]), { task: given, subject: "Add the a file" });
    expect(done.ok ? "" : done.error).toStartWith("not integrated — the merged tree is red — `false` is red (exit 1)");
    expect(ref(fixture, "dev")).toBe(before);
    expect(ref(fixture, "refs/integrated/a")).toBe("");
  });

  it("refuses a tip that is not the recorded one, and a task with no recorded scope", () => {
    const fixture = repo();
    const t = task(fixture, "a", { "lib/a.txt": "a\n" });
    const given = reviewed(fixture, "a");
    const later = t.commit("lib/a.txt", "later\n", "Later");
    const moved = integrate(envOf(fixture), { task: { id: "a", tip: later }, subject: "Add the a file" });
    expect(moved.ok ? "" : moved.error).toBe(
      `not integrated — a: the reviewed tip ${later} is not the recorded tip ${given.tip.slice(0, 8)} — the review covered another commit`,
    );
    const none = integrate(envOf(fixture), { task: { id: "b", tip: given.tip }, subject: "Add the a file" });
    expect(none.ok ? "" : none.error).toBe("not integrated — b has no recorded scope — hand it off first");
  });

  it("refuses while dev is checked out in any worktree", () => {
    const fixture = repo();
    task(fixture, "a", { "lib/a.txt": "a\n" });
    const given = reviewed(fixture, "a");
    const wt = join(fixture.top, "work.on-dev");
    fixture.git("worktree", "add", "--quiet", wt, "dev");
    const done = integrate(envOf(fixture), { task: given, subject: "Add the a file" });
    expect(done.ok ? "" : done.error).toContain(`dev is checked out at ${wt}`);
    expect(ref(fixture, "refs/integrated/a")).toBe("");
  });

  it("rebuilds on the new dev when dev moves during the check, and refuses once the attempts run out", () => {
    const fixture = repo();
    task(fixture, "a", { "lib/a.txt": "a\n" });
    const given = reviewed(fixture, "a");
    const start = ref(fixture, "dev");
    const other = onDev(fixture, "lib/other.txt", "other\n");
    fixture.git("update-ref", "refs/heads/dev", start);
    const marker = join(fixture.top, "moved-once");
    const moveOnce = ["sh", "-c", `test -e ${marker} || { touch ${marker}; git update-ref refs/heads/dev ${other}; }`];
    const lines: string[] = [];
    const done = integrate({ ...envOf(fixture, moveOnce), log: (line) => lines.push(line) }, { task: given, subject: "Add the a file" });
    if (!done.ok) throw new Error(done.error);
    expect(done.data.previous).toBe(other);
    expect(fixture.git("log", "-1", "--format=%P", "dev")).toBe(other);
    expect(lines.some((line) => line.includes("attempt 1 of 3"))).toBe(true);

    const second = repo();
    task(second, "a", { "lib/a.txt": "a\n" });
    const again = reviewed(second, "a");
    const elsewhere = onDev(second, "lib/other.txt", "other\n");
    second.git("update-ref", "refs/heads/dev", "origin/main");
    const always = ["sh", "-c", `git update-ref refs/heads/dev ${elsewhere}`];
    const out = integrate(envOf(second, always), { task: again, subject: "Add the a file", attempts: 1 });
    expect(out.ok ? "" : out.error).toBe("not integrated — dev moved during each of 1 attempt(s); run integrate again");
    expect(ref(second, "refs/integrated/a")).toBe("");
  });

  it("refuses while another process holds the main lock", () => {
    const fixture = repo();
    task(fixture, "a", { "lib/a.txt": "a\n" });
    const given = reviewed(fixture, "a");
    const before = ref(fixture, "dev");
    const lock = join(fixture.cwd, ".git", "forge-main.lock");
    writeFileSync(lock, JSON.stringify({ pid: process.pid, host: hostname(), worktree: "elsewhere", startedAt: Date.now() }));
    const done = integrate(envOf(fixture), { task: given, subject: "Add the a file", lockWaitMs: 0 });
    expect(done.ok ? "" : done.error).toStartWith(
      `not integrated — another push or integration holds ${lock} (pid ${String(process.pid)} in elsewhere`,
    );
    expect(ref(fixture, "dev")).toBe(before);
    expect(ref(fixture, "refs/integrated/a")).toBe("");
  });

  it("removes the review worktree, and the task worktree and branch once dev holds them, keeping the review ref and scope", () => {
    const fixture = repo();
    const t = task(fixture, "a", { "lib/a.txt": "a\n" });
    const given = reviewed(fixture, "a");
    const review = join(fixture.top, "work-review-a");
    fixture.git("worktree", "add", "--quiet", "--detach", review, given.tip);
    const done = integrate(envOf(fixture), { task: given, subject: "Add the a file" });
    if (!done.ok) throw new Error(done.error);
    expect(done.data.clean.green).toBe(true);
    expect(existsSync(review)).toBe(false);
    expect(existsSync(t.cwd)).toBe(false);
    expect(ref(fixture, "refs/heads/task/a")).toBe("");
    expect(ref(fixture, "refs/review/a")).toBe(given.tip);
    expect(existsSync(join(fixture.cwd, ".git", "forge-review", "a.scope"))).toBe(true);
  });

  it("keeps the task worktree and branch when the branch holds work outside the landed scope", () => {
    const fixture = repo();
    const t = task(fixture, "a", { "lib/a.txt": "a\n", "outside.txt": "kept\n" });
    const given = reviewed(fixture, "a", "lib");
    const done = integrate(envOf(fixture), { task: given, subject: "Add the a file" });
    if (!done.ok) throw new Error(done.error);
    expect(done.data.clean.green).toBe(false);
    expect(done.data.clean.items.map((entry) => `${entry.state} ${entry.item}: ${entry.detail}`)).toContain(
      "attention task/a: holds work dev does not, so it is kept",
    );
    expect(existsSync(t.cwd)).toBe(true);
    expect(ref(fixture, "refs/heads/task/a")).toBe(given.tip);
  });

  it.each([
    ["a ledger id", "Land feat-261202-20", "names the ledger id `feat-261202-20`"],
    ["a trailer", "Add the a file\n\nCo-Authored-By: someone <s@example.com>", "ends in the trailer `Co-Authored-By: someone <s@example.com>`"],
    ["a line of files", "lib/a.txt, lib/b.txt", "lists files — `lib/a.txt, lib/b.txt`"],
  ])("refuses a subject that carries %s, moving nothing", (_, subject, fault) => {
    const fixture = repo();
    task(fixture, "a", { "lib/a.txt": "a\n" });
    const given = reviewed(fixture, "a");
    const before = ref(fixture, "dev");
    const done = integrate(envOf(fixture), { task: given, subject });
    expect(done.ok ? "" : done.error).toBe(
      `not integrated — the commit message ${fault} — the ledger records the work and git the files, so drop it from the message`,
    );
    expect(ref(fixture, "dev")).toBe(before);
  });
});

describe("integratedTasks()", () => {
  it("lists each task integrated in upstream..x with its dev subject and reviewed tip, leaving out one already upstream", () => {
    const fixture = repo();
    task(fixture, "a", { "lib/a.txt": "a\n" });
    task(fixture, "b", { "lib/b.txt": "b\n" });
    const a = reviewed(fixture, "a");
    const b = reviewed(fixture, "b");
    const first = integrate(envOf(fixture), { task: a, subject: "Add the a file" });
    const second = integrate(envOf(fixture), { task: b, subject: "Add the b file" });
    if (!first.ok || !second.ok) throw new Error("integration failed");
    fixture.git("update-ref", "refs/integrated/old", "origin/main");
    fixture.git("update-ref", "refs/review/old", "origin/main");
    const listed = integratedTasks(fixture.cwd, "origin/main", "dev");
    if (!listed.ok) throw new Error(listed.error);
    expect(listed.data).toEqual([
      { id: "a", commit: first.data.commit ?? "", subject: "Add the a file", tip: a.tip },
      { id: "b", commit: second.data.commit ?? "", subject: "Add the b file", tip: b.tip },
    ]);
  });

  it("refuses an integrated task with no review ref", () => {
    const fixture = repo();
    task(fixture, "a", { "lib/a.txt": "a\n" });
    const done = integrate(envOf(fixture), { task: reviewed(fixture, "a"), subject: "Add the a file" });
    if (!done.ok) throw new Error(done.error);
    fixture.git("update-ref", "-d", "refs/review/a");
    const listed = integratedTasks(fixture.cwd, "origin/main", "dev");
    expect(listed.ok ? "" : listed.error).toBe(`a is integrated at ${(done.data.commit ?? "").slice(0, 8)} but refs/review/a names nothing`);
  });
});
