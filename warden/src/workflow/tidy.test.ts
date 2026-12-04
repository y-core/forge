import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type FixtureRepo, fixtureRepo } from "./repo.fixture";
import { branchHeld, checkedOutAt, porcelain, removeReviewWorktree, removeTaskBranch, removeTaskWorktree, reviewWorktreePath } from "./tidy";

const repos: FixtureRepo[] = [];
afterAll(() => {
  for (const made of repos) made.remove();
});

function repo(): FixtureRepo {
  const made = fixtureRepo();
  repos.push(made);
  return made;
}

/** `task/<id>` from dev in its own worktree, holding one commit of `lib/<id>.txt`. */
function task(fixture: FixtureRepo, id: string): ReturnType<FixtureRepo["worktree"]> {
  const wt = join(fixture.top, `work.task-${id}`);
  fixture.git("worktree", "add", "--quiet", "-b", `task/${id}`, wt, "dev");
  const t = fixture.worktree(wt);
  t.commit(`lib/${id}.txt`, `${id}\n`, `Add ${id}`);
  return t;
}

/** Lands `lib/<id>.txt` on dev as one squashed commit, as integrate does. */
function squashOnDev(fixture: FixtureRepo, id: string): void {
  const tree = fixture.git("rev-parse", `task/${id}^{tree}`);
  const commit = fixture.git("commit-tree", tree, "-p", "dev", "-m", `Land ${id}`);
  fixture.git("update-ref", "refs/heads/dev", commit);
}

describe("porcelain()", () => {
  it("is empty for a clean worktree, lists a change, and reads unreadable outside a checkout", () => {
    const fixture = repo();
    expect(porcelain(fixture.cwd)).toBe("");
    writeFileSync(join(fixture.cwd, "base.txt"), "changed\n");
    expect(porcelain(fixture.cwd)).toBe("M base.txt");
    const outside = join(fixture.top, "plain");
    mkdirSync(outside);
    expect(porcelain(outside)).toBe("unreadable");
  });
});

describe("checkedOutAt()", () => {
  it("names each worktree with the ref checked out, and none for a ref no worktree holds", () => {
    const fixture = repo();
    const t = task(fixture, "a");
    expect(checkedOutAt(fixture.cwd, "refs/heads/task/a")).toEqual([t.cwd]);
    expect(checkedOutAt(fixture.cwd, "refs/heads/main")).toEqual([fixture.cwd]);
    expect(checkedOutAt(fixture.cwd, "refs/heads/dev")).toEqual([]);
  });
});

describe("branchHeld()", () => {
  it("holds a branch the upstream contains, or whose every file the upstream holds as the branch does, or the carried candidate contains", () => {
    const fixture = repo();
    task(fixture, "a");
    expect(branchHeld(fixture.cwd, "task/a", "refs/heads/dev")).toBe(false);
    expect(branchHeld(fixture.cwd, "task/a", "refs/heads/dev", "task/a")).toBe(true);
    squashOnDev(fixture, "a");
    expect(branchHeld(fixture.cwd, "task/a", "refs/heads/dev")).toBe(true);
    fixture.git("update-ref", "refs/heads/merged", "task/a");
    expect(branchHeld(fixture.cwd, "task/a", "refs/heads/merged")).toBe(true);
  });
});

/** Task `id` from dev editing line `line` of the five-line `shared.md`, as tasks share CHANGELOG.md. */
function sharedEdit(fixture: FixtureRepo, id: string, line: number): ReturnType<FixtureRepo["worktree"]> {
  const wt = join(fixture.top, `work.task-${id}`);
  fixture.git("worktree", "add", "--quiet", "-b", `task/${id}`, wt, "dev");
  const t = fixture.worktree(wt);
  const lines = SHARED.split("\n");
  lines[line] = `${id}`;
  t.commit("shared.md", lines.join("\n"), `Edit ${id}`);
  return t;
}

/** Lands task `id` on dev as integrate does: one squashed commit of its change merged onto dev from where it forked. */
function landOnDev(fixture: FixtureRepo, id: string): void {
  const fork = fixture.git("merge-base", `task/${id}`, "dev");
  const tree = fixture.git("merge-tree", "--write-tree", `--merge-base=${fork}`, "dev", `task/${id}`);
  const commit = fixture.git("commit-tree", tree, "-p", "dev", "-m", `Land ${id}`);
  fixture.git("update-ref", "refs/heads/dev", commit);
}

const SHARED = "one\ntwo\nthree\nfour\nfive\n";

/** A repo whose dev holds `shared.md`, with task a landed and task b's later edit to the same file landed after it. */
function landedBeneathLaterEdit(): { fixture: FixtureRepo; a: ReturnType<FixtureRepo["worktree"]> } {
  const fixture = repo();
  fixture.git("checkout", "--quiet", "dev");
  fixture.commit("shared.md", SHARED, "shared");
  fixture.git("checkout", "--quiet", "main");
  const a = sharedEdit(fixture, "a", 0);
  sharedEdit(fixture, "b", 4);
  landOnDev(fixture, "a");
  landOnDev(fixture, "b");
  return { fixture, a };
}

describe("a landed task beneath another task's later edit to the same file", () => {
  it("is held, so its worktree is removed and its branch deleted", () => {
    const { fixture, a } = landedBeneathLaterEdit();
    expect(branchHeld(fixture.cwd, "task/a", "refs/heads/dev")).toBe(true);
    expect(removeTaskWorktree(fixture.cwd, fixture.cwd, "a", "refs/heads/dev")).toEqual([
      { item: `task worktree ${a.cwd}`, state: "repaired", detail: "removed" },
    ]);
    expect(removeTaskBranch(fixture.cwd, "a", "refs/heads/dev")).toEqual({
      item: "task/a",
      state: "repaired",
      detail: "deleted, its work is on dev",
    });
  });

  it("is kept once the branch holds a commit dev lacks, a clean one or one conflicting with dev", () => {
    const { fixture, a } = landedBeneathLaterEdit();
    a.commit("shared.md", "a\ntwo\nthree\nfour\nfive\nsix\n", "Add six");
    expect(branchHeld(fixture.cwd, "task/a", "refs/heads/dev")).toBe(false);
    expect(removeTaskWorktree(fixture.cwd, fixture.cwd, "a", "refs/heads/dev")).toEqual([
      { item: `task worktree ${a.cwd}`, state: "attention", detail: "its branch holds work dev does not, so it is kept" },
    ]);
    a.commit("shared.md", "a\ntwo\nthree\nfour\nmine\n", "Rewrite five");
    expect(branchHeld(fixture.cwd, "task/a", "refs/heads/dev")).toBe(false);
    expect(removeTaskBranch(fixture.cwd, "a", "refs/heads/dev").detail).toBe("holds work dev does not, so it is kept");
  });
});

describe("reviewWorktreePath()", () => {
  it("puts the review worktree beside the clone's main worktree, and refuses a bad id", () => {
    const fixture = repo();
    expect(reviewWorktreePath(fixture.cwd, "a")).toEqual({ ok: true, data: join(fixture.top, "work-review-a") });
    const bad = reviewWorktreePath(fixture.cwd, "../a");
    expect(bad.ok ? "" : bad.error).toBe("`../a` is not a task id");
  });
});

describe("removeReviewWorktree()", () => {
  it("removes a clean review worktree, keeps a changed one, leaves a stranger directory, and reports an absent one", () => {
    const fixture = repo();
    const review = join(fixture.top, "work-review-a");
    expect(removeReviewWorktree(fixture.cwd, "a")).toEqual({ item: `review worktree ${review}`, state: "ok", detail: "absent" });
    fixture.git("worktree", "add", "--quiet", "--detach", review, "dev");
    writeFileSync(join(review, "base.txt"), "changed\n");
    expect(removeReviewWorktree(fixture.cwd, "a").detail).toBe("has changes, so it is left as it is");
    fixture.git("-C", review, "checkout", "--quiet", "--", "base.txt");
    expect(removeReviewWorktree(fixture.cwd, "a")).toEqual({ item: `review worktree ${review}`, state: "repaired", detail: "removed" });
    expect(existsSync(review)).toBe(false);
    mkdirSync(review);
    expect(removeReviewWorktree(fixture.cwd, "a").detail).toBe("not a worktree of this clone, left as it is");
  });
});

describe("removeTaskWorktree()", () => {
  it("keeps a changed worktree and one whose branch the upstream does not hold, and removes it once held", () => {
    const fixture = repo();
    const t = task(fixture, "a");
    const item = `task worktree ${t.cwd}`;
    expect(removeTaskWorktree(fixture.cwd, fixture.cwd, "a", "refs/heads/dev")).toEqual([
      { item, state: "attention", detail: "its branch holds work dev does not, so it is kept" },
    ]);
    squashOnDev(fixture, "a");
    writeFileSync(join(t.cwd, "lib", "a.txt"), "changed\n");
    expect(removeTaskWorktree(fixture.cwd, fixture.cwd, "a", "refs/heads/dev")).toEqual([
      { item, state: "attention", detail: "has changes, so it is kept" },
    ]);
    t.git("checkout", "--quiet", "--", "lib/a.txt");
    expect(removeTaskWorktree(fixture.cwd, t.cwd, "a", "refs/heads/dev")).toEqual([
      { item, state: "repaired", detail: `removed; work continues in ${fixture.cwd}` },
    ]);
    expect(existsSync(t.cwd)).toBe(false);
  });

  it("refuses a bad id", () => {
    const fixture = repo();
    expect(removeTaskWorktree(fixture.cwd, fixture.cwd, "../a", "origin/main")).toEqual([
      { item: "task worktree ../a", state: "attention", detail: "`../a` is not a task id" },
    ]);
  });
});

describe("removeTaskBranch()", () => {
  it("reports no branch, keeps one the upstream does not hold or a worktree has checked out, and deletes it once held", () => {
    const fixture = repo();
    expect(removeTaskBranch(fixture.cwd, "a", "refs/heads/dev")).toEqual({ item: "task/a", state: "ok", detail: "no branch" });
    const t = task(fixture, "a");
    expect(removeTaskBranch(fixture.cwd, "a", "refs/heads/dev").detail).toBe("holds work dev does not, so it is kept");
    squashOnDev(fixture, "a");
    expect(removeTaskBranch(fixture.cwd, "a", "refs/heads/dev").detail).toBe("checked out in a worktree, so it is kept");
    fixture.git("worktree", "remove", t.cwd);
    expect(removeTaskBranch(fixture.cwd, "a", "refs/heads/dev")).toEqual({
      item: "task/a",
      state: "repaired",
      detail: "deleted, its work is on dev",
    });
    expect(removeTaskBranch(fixture.cwd, "../a", "origin/main").detail).toBe("`../a` is not a task id");
  });
});
