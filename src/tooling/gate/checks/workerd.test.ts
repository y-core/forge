import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { gateFixtureRoot } from "./gate.fixture";
import { hasWorkerd } from "./workerd";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("hasWorkerd()", () => {
  it("reports true in this repository, where wrangler is a devDependency", () => {
    expect(hasWorkerd()).toBe(true);
  });

  it("reports false from an install where wrangler does not resolve", () => {
    const root = gateFixtureRoot({}, "forge-workerd-");
    roots.push(root);
    copyFileSync(join(import.meta.dir, "workerd.ts"), join(root, "workerd.ts"));
    const probe = spawnSync(process.execPath, ["--no-install", "-e", 'import { hasWorkerd } from "./workerd.ts"; console.log(hasWorkerd());'], {
      cwd: root,
      encoding: "utf-8",
    });

    expect([probe.status, probe.stdout.trim()]).toEqual([0, "false"]);
  });
});
