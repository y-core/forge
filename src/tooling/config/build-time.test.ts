import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { packedConsumer } from "../gate/checks/packed-consumer.fixture";
import { createCloudflareWorkerSteps } from "../gate/presets";
import { flattenStepTiers } from "../gate/tiers";

const repoRoot = resolve(import.meta.dir, "../../..");

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const BUILD_TIME_TYPES = "@y-core/forge/tooling/build-time";

const fixtureApp = resolve(repoRoot, "tests/fixtures/build-time-consumer");

// The fixture extends forge's base and names the build-time file by in-tree paths; an installed app reaches both through `node_modules`.
const workerProgram = JSON.stringify({
  extends: "./node_modules/@y-core/forge/src/tooling/config/tsconfig.app.json",
  include: ["src/**/*.ts", ".types/**/*.d.ts"],
});

function configProgram(types: readonly string[]): string {
  return JSON.stringify({
    extends: "./tsconfig.json",
    compilerOptions: { types },
    include: ["config/**/*.ts", "scripts/**/*.ts", "playwright.config.ts", ".types/**/*.d.ts"],
  });
}

function installedApp(types: readonly string[]): string {
  const root = packedConsumer();
  roots.push(root);
  // An app installs Playwright itself; forge declares it a peer, which `packedConsumer()` does not link.
  mkdirSync(join(root, "node_modules", "@playwright"), { recursive: true });
  symlinkSync(join(repoRoot, "node_modules", "@playwright", "test"), join(root, "node_modules", "@playwright", "test"));
  cpSync(fixtureApp, root, { recursive: true });
  writeFileSync(join(root, "tsconfig.json"), workerProgram);
  writeFileSync(join(root, "tsconfig.config.json"), configProgram(types));
  return root;
}

function runConfigTypecheck(root: string): { status: number | null; errors: string[] } {
  const row = flattenStepTiers(createCloudflareWorkerSteps({ root })).find((step) => step.label === "typecheck:config");
  const [command = "", ...args] = row?.cmd ?? [];
  const run = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  const located = [...run.stdout.matchAll(/^(\S+\(\d+,\d+\): error TS\d+):/gm)].map((match) => match[1] ?? "");
  return { status: run.status, errors: located.filter((error) => !error.startsWith("node_modules/")) };
}

describe("`@y-core/forge/tooling/build-time` from an installed forge", () => {
  it("resolves through the exports map, so the `typecheck:config` row compiles an app's config/, scripts/ and Playwright config", () => {
    expect(runConfigTypecheck(installedApp([BUILD_TIME_TYPES]))).toEqual({ status: 0, errors: [] });
  });

  it("is what declares `process` and `import.meta.main`/`dir` there: the same app with `types: []` fails the row at each use", () => {
    expect(runConfigTypecheck(installedApp([]))).toEqual({
      status: 1,
      errors: [
        "playwright.config.ts(4,46): error TS2591",
        "playwright.config.ts(8,30): error TS2591",
        "scripts/seed.ts(8,9): error TS2591",
        "scripts/seed.ts(8,106): error TS2339",
        "scripts/seed.ts(12,17): error TS2339",
        "scripts/seed.ts(12,43): error TS2591",
      ],
    });
  });
});
