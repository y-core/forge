import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { gateFixtureRoot } from "../gate/checks/gate.fixture";
import { worktreeGitEnv } from "./worktree";

const IDENTITY = ["-c", "user.name=gate", "-c", "user.email=gate@fixture.invalid", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];

/** Runs git in `root` under a fixture identity, throwing what it printed when it fails. */
export function gitIn(root: string, args: string[]): void {
  const result = spawnSync("git", [...IDENTITY, ...args], {
    cwd: root,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    env: worktreeGitEnv(),
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${root}: ${result.stderr ?? ""}`);
}

function initIn(root: string): void {
  gitIn(root, ["init", "-q"]);
  // A commit otherwise leaves maintenance running detached, and its lock can vanish while a copy walks `.git`. A clone inherits this file.
  const config = join(root, ".git", "config");
  writeFileSync(config, `${readFileSync(config, "utf-8")}[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n`, "utf-8");
}

/** A throwaway git repository holding exactly `files`, all committed. */
export function worktreeFixture(files: Record<string, string> = {}): string {
  const root = gateFixtureRoot(files, "forge-worktree-");
  initIn(root);
  gitIn(root, ["add", "-A"]);
  gitIn(root, ["commit", "-q", "--allow-empty", "-m", "fixture"]);
  return root;
}

/** Makes `root` a git work tree with nothing committed, writing `ignore` as its `.gitignore` when given and adding each of `track` to the index. */
export function gitWorkTree(root: string, options: { ignore?: string; track?: readonly string[] } = {}): void {
  initIn(root);
  if (options.ignore !== undefined) writeFileSync(join(root, ".gitignore"), options.ignore, "utf-8");
  if (options.track !== undefined && options.track.length > 0) gitIn(root, ["add", "-f", "--", ...options.track]);
}

/** A fresh copy of a `worktreeFixture` repository, history included, without spawning git. */
export function cloneWorktree(template: string): string {
  const root = gateFixtureRoot({}, "forge-worktree-");
  cpSync(template, root, { recursive: true });
  return root;
}
