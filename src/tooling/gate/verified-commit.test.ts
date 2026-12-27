import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { worktreeGitEnv } from "../cli/worktree";
import { cloneWorktree, worktreeFixture } from "../cli/worktree.fixture";
import { gateFixtureRoot } from "./checks/gate.fixture";
import { recordVerifiedCommit, withdrawVerifiedCommit } from "./verified-commit";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function kept(root: string): string {
  roots.push(root);
  return root;
}

const template = kept(worktreeFixture());
const clone = (): string => kept(cloneWorktree(template));

const COMMIT = "a".repeat(40);
const EARLIER = "b".repeat(40);
const RECORD = { tree: "c".repeat(40), forge: "d".repeat(64), passedAt: "2026-12-27T00:00:00.000Z" };
const DIR = ".git/forge-verified";

describe("recordVerifiedCommit()", () => {
  it("writes one file per commit, named for it, and leaves no temporary file", () => {
    const root = clone();

    expect([recordVerifiedCommit(root, EARLIER, RECORD), recordVerifiedCommit(root, COMMIT, RECORD)]).toEqual([true, true]);
    expect(readdirSync(join(root, DIR)).sort()).toEqual([COMMIT, EARLIER]);
    expect(JSON.parse(readFileSync(join(root, DIR, COMMIT), "utf-8"))).toEqual(RECORD);
  });

  it("writes into the main repository's git directory from a linked work tree", () => {
    const root = clone();
    const linked = join(kept(gateFixtureRoot()), "linked");
    const added = spawnSync("git", ["worktree", "add", "-q", "--detach", linked, "HEAD"], { cwd: root, env: worktreeGitEnv() });
    expect(added.status).toBe(0);

    expect(recordVerifiedCommit(linked, COMMIT, RECORD)).toBe(true);
    expect(existsSync(join(root, DIR, COMMIT))).toBe(true);
    expect(withdrawVerifiedCommit(root, COMMIT)).toBe(true);
    expect(existsSync(join(root, DIR, COMMIT))).toBe(false);
  });

  it("answers false outside a git work tree, and where the directory cannot be made", () => {
    const root = clone();
    writeFileSync(join(root, DIR), "in the way\n");

    expect([recordVerifiedCommit(kept(gateFixtureRoot()), COMMIT, RECORD), recordVerifiedCommit(root, COMMIT, RECORD)]).toEqual([false, false]);
  });
});

describe("withdrawVerifiedCommit()", () => {
  it("removes that commit's record alone, and counts an absent one as withdrawn", () => {
    const root = clone();
    recordVerifiedCommit(root, EARLIER, RECORD);
    recordVerifiedCommit(root, COMMIT, RECORD);

    expect([withdrawVerifiedCommit(root, COMMIT), withdrawVerifiedCommit(root, COMMIT)]).toEqual([true, true]);
    expect(readdirSync(join(root, DIR))).toEqual([EARLIER]);
  });

  it("answers false when the record may still stand", () => {
    const root = clone();
    mkdirSync(join(root, DIR, COMMIT, "held"), { recursive: true });

    expect(withdrawVerifiedCommit(root, COMMIT)).toBe(false);
  });
});
