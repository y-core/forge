import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { worktreeGitEnv } from "../../cli/worktree";
import { cloneWorktree, worktreeFixture } from "../../cli/worktree.fixture";
import { recordVerifiedCommit } from "../verified-commit";

const hookPath = join(import.meta.dir, "pre-push.sh");
const GATED = `${JSON.stringify({ name: "app", scripts: { "verify:push": "forge verify --tier scheduled" } })}\n`;
const FORMERLY_GATED = `${JSON.stringify({ name: "app", scripts: { "verify:scheduled": "forge verify --tier scheduled" } })}\n`;
const UNGATED = `${JSON.stringify({ name: "lib", scripts: { test: "bun test" } })}\n`;

const scratch = mkdtempSync(join(tmpdir(), "forge-pre-push-"));
const templates = {
  gated: worktreeFixture({ "package.json": GATED }),
  formerlyGated: worktreeFixture({ "package.json": FORMERLY_GATED }),
  ungated: worktreeFixture({ "package.json": UNGATED }),
};
const roots = [scratch, ...Object.values(templates)];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function attempt(cwd: string, args: string[]): { ok: boolean; stderr: string } {
  const ran = spawnSync("git", args, { cwd, encoding: "utf-8", env: worktreeGitEnv() });
  return { ok: ran.status === 0, stderr: ran.stderr };
}

function git(cwd: string, args: string[]): string {
  const ran = spawnSync("git", args, { cwd, encoding: "utf-8", env: worktreeGitEnv() });
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${ran.stderr}`);
  return ran.stdout.trim();
}

let remotes = 0;

function repo(kind: keyof typeof templates = "gated", install: "config" | "file" = "config") {
  const root = cloneWorktree(templates[kind]);
  const remote = join(scratch, `remote-${remotes++}.git`);
  roots.push(root);
  git(root, ["init", "-q", "--bare", remote]);
  git(root, ["remote", "add", "origin", remote]);
  for (const [key, value] of [
    ["user.name", "gate"],
    ["user.email", "gate@fixture.invalid"],
    ["commit.gpgsign", "false"],
  ] as const)
    git(root, ["config", key, value]);
  if (install === "config") {
    git(root, ["config", "hook.forge-production.command", `sh '${hookPath}'`]);
    git(root, ["config", "hook.forge-production.event", "pre-push"]);
  } else {
    const file = join(root, ".git", "hooks", "pre-push");
    mkdirSync(join(root, ".git", "hooks"), { recursive: true });
    copyFileSync(hookPath, file);
    chmodSync(file, 0o755);
  }

  const commit = (text: string): string => {
    writeFileSync(join(root, "a.txt"), text);
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", `edit to ${text}`]);
    return git(root, ["rev-parse", "HEAD"]);
  };
  const clear = (sha: string): void => {
    recordVerifiedCommit(root, sha, { tree: "c".repeat(40), forge: "d".repeat(64), passedAt: "2026-12-27T00:00:00.000Z" });
  };
  return {
    root,
    head: git(root, ["rev-parse", "HEAD"]),
    commit,
    clear,
    push: (...args: string[]) => attempt(root, ["push", "origin", ...args]),
    remote,
    remoteAt: (name: string, namespace: "heads" | "tags" = "heads"): string | null => {
      const ran = spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/${namespace}/${name}^{commit}`], {
        cwd: remote,
        encoding: "utf-8",
        env: worktreeGitEnv(),
      });
      return ran.status === 0 ? ran.stdout.trim() : null;
    },
  };
}

const TO_MAIN = "HEAD:refs/heads/main";
const TO_PRODUCTION = "HEAD:refs/heads/production";

function published(kind: keyof typeof templates = "gated") {
  const fixture = repo(kind);
  fixture.clear(fixture.head);
  if (!fixture.push(TO_MAIN).ok) throw new Error("the first commit did not reach main");
  return fixture;
}

describe("pre-push.sh — the record", () => {
  it.each(["config", "file"] as const)(
    "refuses an unrecorded commit to main and sends nothing, then takes it once recorded, installed through %s",
    (install) => {
      const { head, push, clear, remoteAt } = repo("gated", install);

      const refused = push(TO_MAIN);
      expect([refused.ok, remoteAt("main")]).toEqual([false, null]);
      expect(refused.stderr).toContain(`push of main refused: the push gate has not passed on ${head}.`);
      expect(refused.stderr).toContain("bun run verify:push");

      clear(head);
      expect([push(TO_MAIN).ok, remoteAt("main")]).toEqual([true, head]);
    },
  );

  it("guards a commit that declares the script under its former name, `verify:scheduled`, and names that script", () => {
    const { head, push, clear, remoteAt } = repo("formerlyGated");
    const refused = push(TO_MAIN);
    expect([refused.ok, remoteAt("main")]).toEqual([false, null]);
    expect(refused.stderr).toContain("bun run verify:scheduled");

    clear(head);
    expect([push(TO_MAIN).ok, remoteAt("main")]).toEqual([true, head]);
  });

  it("refuses a commit whose parent alone is recorded, and still takes the parent", () => {
    const { head, commit, clear, push, remoteAt } = repo();
    clear(head);
    commit("next");

    expect([push(TO_MAIN).ok, remoteAt("main")]).toEqual([false, null]);
    expect([push(`${head}:refs/heads/main`).ok, remoteAt("main")]).toEqual([true, head]);
  });

  it("takes a recorded tip over parents that have no record", () => {
    const { commit, clear, push, remoteAt } = published();
    commit("unrecorded");
    const tip = commit("recorded");
    clear(tip);

    expect([push(TO_MAIN).ok, push(TO_PRODUCTION).ok, remoteAt("main"), remoteAt("production")]).toEqual([true, true, tip, tip]);
  });

  it("reads a record written in the main checkout when the push comes from a linked work tree", () => {
    const { root, head, clear, remoteAt } = repo();
    const linked = join(scratch, "linked");
    git(root, ["worktree", "add", "-q", "--detach", linked, "HEAD"]);
    const args = ["push", "origin", TO_MAIN];
    expect(attempt(linked, args).ok).toBe(false);

    clear(head);
    expect([attempt(linked, args).ok, remoteAt("main")]).toEqual([true, head]);
  });

  it("refuses the whole push when a guarded branch is one of several", () => {
    const { push, remoteAt } = repo();

    expect(push("HEAD:refs/heads/other", TO_MAIN, "HEAD:refs/heads/topic").ok).toBe(false);
    expect([remoteAt("main"), remoteAt("other"), remoteAt("topic")]).toEqual([null, null, null]);
  });

  it("refuses an unrecorded commit named by an expression that holds spaces", () => {
    const { commit, push, remoteAt } = repo();
    commit("next");

    expect([push("HEAD^{/edit to}:refs/heads/main").ok, remoteAt("main")]).toEqual([false, null]);
  });
});

describe("pre-push.sh — production takes only what main holds", () => {
  it("refuses an unrecorded commit", () => {
    const { commit, push, remoteAt } = published();
    const next = commit("next");

    expect(push(TO_PRODUCTION).stderr).toContain(`push of production refused: the push gate has not passed on ${next}.`);
    expect(remoteAt("production")).toBeNull();
  });

  it("refuses main and production in one push, then takes them in two", () => {
    const { commit, clear, push, remoteAt } = published();
    const next = commit("next");
    clear(next);

    const refused = push(TO_MAIN, TO_PRODUCTION);
    expect([refused.ok, remoteAt("main") === next, remoteAt("production")]).toEqual([false, false, null]);
    expect(refused.stderr).toContain(`push of production refused: ${next} is not on origin/main yet.`);
    expect(refused.stderr).toContain(`git push origin ${next}:refs/heads/main`);

    expect([push(TO_MAIN).ok, push(TO_PRODUCTION).ok, remoteAt("production")]).toEqual([true, true, next]);
  });

  it("refuses a recorded commit that only another branch holds", () => {
    const { commit, clear, push, remoteAt } = published();
    clear(commit("on a branch"));
    expect(push("HEAD:refs/heads/topic").ok).toBe(true);

    expect([push(TO_PRODUCTION).ok, remoteAt("production")]).toEqual([false, null]);
  });

  it("takes an earlier commit of main", () => {
    const { head, commit, clear, push, remoteAt } = published();
    clear(commit("next"));
    push(TO_MAIN);

    expect([push(`${head}:refs/heads/production`).ok, remoteAt("production")]).toEqual([true, head]);
  });

  it("refuses a push by URL, which names no main to read, and still takes main by URL", () => {
    const { root, remote, commit, clear, remoteAt } = published();
    const next = commit("next");
    clear(next);

    expect([attempt(root, ["push", remote, TO_MAIN]).ok, remoteAt("main")]).toEqual([true, next]);
    for (const ref of [TO_PRODUCTION, "HEAD:refs/tags/v1.0.0"]) {
      const refused = attempt(root, ["push", remote, ref]);
      expect(refused.ok).toBe(false);
      expect(refused.stderr).toContain("Push by the name of a remote instead");
    }
    expect([remoteAt("production"), remoteAt("v1.0.0", "tags")]).toEqual([null, null]);
  });
});

describe("pre-push.sh — a version tag takes only what main holds", () => {
  it.each([
    ["lightweight", ["tag", "v1.0.0"]],
    ["annotated", ["tag", "-a", "-m", "v1.0.0", "v1.0.0"]],
  ])("refuses a %s tag until its commit is recorded and on main", (_kind, tag) => {
    const { root, commit, clear, push, remoteAt } = published();
    const next = commit("next");
    git(root, tag);

    expect(push("v1.0.0").stderr).toContain(`push of v1.0.0 refused: the push gate has not passed on ${next}.`);
    clear(next);
    expect(push("v1.0.0").stderr).toContain(`push of v1.0.0 refused: ${next} is not on origin/main yet.`);
    expect(remoteAt("v1.0.0", "tags")).toBeNull();

    expect([push(TO_MAIN).ok, push("v1.0.0").ok, remoteAt("v1.0.0", "tags")]).toEqual([true, true, next]);
  });

  it("refuses a version tag that names no commit", () => {
    const { root, push } = published();
    git(root, ["tag", "v1.0.0", "HEAD^{tree}"]);

    expect(push("v1.0.0").stderr).toContain("names no commit");
  });

  it("takes any other tag, and the deletion of a version tag", () => {
    const { root, commit, push, remoteAt } = published();
    git(root, ["tag", "v1.0.0"]);
    expect(push("v1.0.0").ok).toBe(true);
    const next = commit("next");
    for (const name of ["nightly", "version-2"]) {
      git(root, ["tag", name]);
      expect([push(name).ok, remoteAt(name, "tags")]).toEqual([true, next]);
    }

    expect([push("--delete", "v1.0.0").ok, remoteAt("v1.0.0", "tags")]).toEqual([true, null]);
  });
});

describe("pre-push.sh — the branches only move forward", () => {
  it.each(["main", "production"])("refuses a forced push to %s of a recorded commit that is not a fast-forward", (branch) => {
    const { root, head, commit, clear, push, remoteAt } = published();
    const shipped = commit("shipped");
    clear(shipped);
    expect([push(TO_MAIN).ok, push(TO_PRODUCTION).ok]).toEqual([true, true]);
    git(root, ["reset", "-q", "--hard", head]);
    const diverged = commit("diverged");
    clear(diverged);

    const refused = push("--force", `HEAD:refs/heads/${branch}`);
    expect([refused.ok, remoteAt(branch)]).toEqual([false, shipped]);
    expect(refused.stderr).toContain(`push of ${branch} refused: ${diverged} is not a fast-forward of ${shipped}`);
  });

  it.each(["main", "production"])("refuses a forced rollback of %s to a commit older than the gate script, from any checkout", (branch) => {
    const { root, head: old, clear, push, remoteAt } = repo("ungated");
    writeFileSync(join(root, "package.json"), GATED);
    git(root, ["commit", "-q", "-am", "add the gate"]);
    const shipped = git(root, ["rev-parse", "HEAD"]);
    expect(push(`${old}:refs/heads/${branch}`).ok).toBe(false);
    clear(shipped);
    expect([push(TO_MAIN).ok, push(TO_PRODUCTION).ok]).toEqual([true, true]);

    expect([push("--force", `${old}:refs/heads/${branch}`).ok, remoteAt(branch)]).toEqual([false, shipped]);
    git(root, ["reset", "-q", "--hard", old]);
    expect([push("--force", `HEAD:refs/heads/${branch}`).ok, remoteAt(branch)]).toEqual([false, shipped]);
  });

  it("refuses an unrecorded commit that drops the gate script", () => {
    const { root, head, push, remoteAt } = published();
    writeFileSync(join(root, "package.json"), UNGATED);
    git(root, ["commit", "-q", "-am", "drop the gate"]);

    expect([push(TO_MAIN).ok, remoteAt("main")]).toEqual([false, head]);
  });

  it.each(["main", "production"])("refuses the deletion of %s", (branch) => {
    const { head, push, remoteAt } = published();
    push(TO_PRODUCTION);

    const refused = push("--delete", branch);
    expect([refused.ok, remoteAt(branch)]).toEqual([false, head]);
    expect(refused.stderr).toContain(`push of ${branch} refused: it deletes a branch that only moves forward`);
  });
});

describe("pre-push.sh — what it leaves alone", () => {
  it("takes an unrecorded, a forced and a deleting push of any other branch, one whose name ends in main or production included", () => {
    const { root, head, commit, push, remoteAt } = repo();
    commit("next");
    for (const branch of ["topic", "next/main", "next/production"]) expect(push(`HEAD:refs/heads/${branch}`).ok).toBe(true);
    git(root, ["reset", "-q", "--hard", head]);

    expect([push("--force", "HEAD:refs/heads/topic").ok, remoteAt("topic")]).toEqual([true, head]);
    expect([push("--delete", "topic").ok, remoteAt("topic")]).toEqual([true, null]);
  });

  it("takes any push in a repository with neither script", () => {
    const { root, head, commit, push, remoteAt } = repo("ungated");
    const next = commit("next");
    git(root, ["tag", "v1.0.0"]);

    expect(push("v1.0.0").ok).toBe(true);
    for (const branch of ["main", "production"]) {
      expect([push(`HEAD:refs/heads/${branch}`).ok, remoteAt(branch)]).toEqual([true, next]);
      expect([push("--force", `${head}:refs/heads/${branch}`).ok, remoteAt(branch)]).toEqual([true, head]);
    }
    expect([push("--delete", "production").ok, remoteAt("production")]).toEqual([true, null]);
  });
});
