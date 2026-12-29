import { expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { worktreeHash } from "../../cli/worktree";
import { worktreeFixture } from "../../cli/worktree.fixture";

const read = (root: string): string[] =>
  spawnSync(process.execPath, [join(import.meta.dir, "tree-state-bin.ts")], { cwd: root, encoding: "utf-8" }).stdout.split(" ");

it("prints the tree's hash and a digest of its change times, and only the digest differs once an edit is undone", () => {
  const root = worktreeFixture({ "a.ts": "a" });
  try {
    const [before, same] = [read(root), read(root)];
    for (const text of ["b", "a"]) writeFileSync(join(root, "a.ts"), text);
    const after = read(root);
    expect([before[0], same, after[0], after[1] === before[1]]).toEqual([worktreeHash(root) ?? "", before, before[0] ?? "", false]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
