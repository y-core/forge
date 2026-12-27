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
    remoteAt: (branch: string): string | null => {
      const ran = spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
        cwd: remote,
        encoding: "utf-8",
        env: worktreeGitEnv(),
      });
      return ran.status === 0 ? ran.stdout.trim() : null;
    },
  };
}

const TO_PRODUCTION = "HEAD:refs/heads/production";

describe("pre-push.sh — the record", () => {
  it.each(["config", "file"] as const)(
    "refuses an unrecorded commit and sends nothing, then takes it once recorded, installed through %s",
    (install) => {
      const { head, push, clear, remoteAt } = repo("gated", install);

      const refused = push(TO_PRODUCTION);
      expect([refused.ok, remoteAt("production")]).toEqual([false, null]);
      expect(refused.stderr).toContain(`push to production refused: the full gate has not passed on ${head}.`);
      expect(refused.stderr).toContain("bun run verify:push");

      clear(head);
      expect([push(TO_PRODUCTION).ok, remoteAt("production")]).toEqual([true, head]);
    },
  );

  it("guards a commit that declares the script under its former name, `verify:scheduled`, and names that script", () => {
    const { head, push, clear, remoteAt } = repo("formerlyGated");
    const refused = push(TO_PRODUCTION);
    expect([refused.ok, remoteAt("production")]).toEqual([false, null]);
    expect(refused.stderr).toContain("bun run verify:scheduled");

    clear(head);
    expect([push(TO_PRODUCTION).ok, remoteAt("production")]).toEqual([true, head]);
  });

  it("refuses a commit whose parent alone is recorded, and still takes the parent", () => {
    const { head, commit, clear, push, remoteAt } = repo();
    clear(head);
    commit("next");

    expect([push(TO_PRODUCTION).ok, remoteAt("production")]).toEqual([false, null]);
    expect([push(`${head}:refs/heads/production`).ok, remoteAt("production")]).toEqual([true, head]);
  });

  it("reads a record written in the main checkout when the push comes from a linked work tree", () => {
    const { root, head, clear, remoteAt } = repo();
    const linked = join(scratch, "linked");
    git(root, ["worktree", "add", "-q", "--detach", linked, "HEAD"]);
    const args = ["push", "origin", TO_PRODUCTION];
    expect(attempt(linked, args).ok).toBe(false);

    clear(head);
    expect([attempt(linked, args).ok, remoteAt("production")]).toEqual([true, head]);
  });

  it("refuses the whole push when production is one of several branches", () => {
    const { push, remoteAt } = repo();

    expect(push("HEAD:refs/heads/main", TO_PRODUCTION, "HEAD:refs/heads/other").ok).toBe(false);
    expect([remoteAt("main"), remoteAt("production"), remoteAt("other")]).toEqual([null, null, null]);
  });

  it("refuses an unrecorded commit named by an expression that holds spaces", () => {
    const { commit, push, remoteAt } = repo();
    commit("next");

    expect([push("HEAD^{/edit to}:refs/heads/production").ok, remoteAt("production")]).toEqual([false, null]);
  });
});

describe("pre-push.sh — the branch only moves forward", () => {
  it("refuses a forced push of a recorded commit that is not a fast-forward", () => {
    const { root, head, commit, clear, push, remoteAt } = repo();
    const deployed = commit("deployed");
    clear(deployed);
    expect(push(TO_PRODUCTION).ok).toBe(true);
    git(root, ["reset", "-q", "--hard", head]);
    const diverged = commit("diverged");
    clear(diverged);

    const refused = push("--force", TO_PRODUCTION);
    expect([refused.ok, remoteAt("production")]).toEqual([false, deployed]);
    expect(refused.stderr).toContain(`${diverged} is not a fast-forward of ${deployed}`);
  });

  it("refuses a forced rollback to a commit older than the gate script, from any checkout", () => {
    const { root, head: old, clear, push, remoteAt } = repo("ungated");
    writeFileSync(join(root, "package.json"), GATED);
    git(root, ["commit", "-q", "-am", "add the gate"]);
    const deployed = git(root, ["rev-parse", "HEAD"]);
    expect(push(`${old}:refs/heads/production`).ok).toBe(false);
    clear(deployed);
    expect(push(TO_PRODUCTION).ok).toBe(true);

    expect([push("--force", `${old}:refs/heads/production`).ok, remoteAt("production")]).toEqual([false, deployed]);
    git(root, ["reset", "-q", "--hard", old]);
    expect([push("--force", TO_PRODUCTION).ok, remoteAt("production")]).toEqual([false, deployed]);
  });

  it("refuses an unrecorded commit that drops the gate script", () => {
    const { root, head, clear, push, remoteAt } = repo();
    clear(head);
    push(TO_PRODUCTION);
    writeFileSync(join(root, "package.json"), UNGATED);
    git(root, ["commit", "-q", "-am", "drop the gate"]);

    expect([push(TO_PRODUCTION).ok, remoteAt("production")]).toEqual([false, head]);
  });

  it("refuses a deletion", () => {
    const { head, clear, push, remoteAt } = repo();
    clear(head);
    push(TO_PRODUCTION);

    const refused = push("--delete", "production");
    expect([refused.ok, remoteAt("production")]).toEqual([false, head]);
    expect(refused.stderr).toContain("it deletes the branch the app deploys from");
  });
});

describe("pre-push.sh — what it leaves alone", () => {
  it("takes an unrecorded push to main, a force push of another branch and a branch whose name ends in production", () => {
    const { root, head, commit, push, remoteAt } = repo();
    commit("next");
    expect([push("HEAD:refs/heads/main").ok, push("HEAD:refs/heads/topic/production").ok]).toEqual([true, true]);
    git(root, ["reset", "-q", "--hard", head]);

    expect([push("--force", "HEAD:refs/heads/main").ok, remoteAt("main")]).toEqual([true, head]);
  });

  it("takes any push in a repository with neither script", () => {
    const { head, commit, push, remoteAt } = repo("ungated");
    const next = commit("next");

    expect([push(TO_PRODUCTION).ok, remoteAt("production")]).toEqual([true, next]);
    expect([push("--force", `${head}:refs/heads/production`).ok, remoteAt("production")]).toEqual([true, head]);
    expect([push("--delete", "production").ok, remoteAt("production")]).toEqual([true, null]);
  });
});
