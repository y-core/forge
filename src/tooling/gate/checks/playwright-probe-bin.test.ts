import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { err, ok } from "../../../result/result";
import { gateFixtureRoot } from "./gate.fixture";
import type { PlaywrightProbeRequest } from "./types";

const probeBin = fileURLToPath(new URL("playwright-probe-bin.ts", import.meta.url));

const SPEC = "src/x.workerd.ts";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function probe(config: string, input?: string): { status: number | null; stdout: string; answer: unknown } {
  const root = gateFixtureRoot({ "playwright.config.ts": config, [SPEC]: "export {};\n" }, "forge-probe-");
  roots.push(root);
  const request: PlaywrightProbeRequest = { root, configFile: "playwright.config.ts", files: [SPEC, "playwright.config.ts"] };
  const run = spawnSync(process.execPath, [probeBin], { cwd: root, input: input ?? JSON.stringify(request), encoding: "utf-8", timeout: 30_000 });
  const last = run.stdout.trim().split("\n").at(-1) ?? "";
  return { status: run.status, stdout: run.stdout, answer: last === "" ? undefined : JSON.parse(last) };
}

describe("playwright-probe-bin", () => {
  it("answers the entries a config with a RegExp `testMatch` selects, exiting 0", () => {
    const { status, answer } = probe('console.log("loading");\nexport default { projects: [{ testMatch: /\\.workerd\\.ts$/ }] };\n');

    expect([status, answer]).toEqual([
      0,
      ok([
        { file: "playwright.config.ts", kind: "playwright", declaredIn: "playwright.config.ts" },
        { file: SPEC, kind: "playwright", declaredIn: "playwright.config.ts" },
      ]),
    ]);
  });

  it("answers why a config that throws could not be loaded, exiting 1", () => {
    const { status, answer } = probe('throw new Error("boom");\n');

    expect([status, answer]).toEqual([1, err("boom")]);
  });

  it("answers what a config throws that is not an Error, exiting 1", () => {
    const { status, answer } = probe('throw "plain boom";\n');

    expect([status, answer]).toEqual([1, err("plain boom")]);
  });

  it("answers only the config itself for a config with no default export", () => {
    const { status, answer } = probe("export const unrelated = 1;\n");

    expect([status, answer]).toEqual([0, ok([{ file: "playwright.config.ts", kind: "playwright", declaredIn: "playwright.config.ts" }])]);
  });

  it("exits even when the config leaves a handle open", () => {
    const { status } = probe("setInterval(() => {}, 1000);\nexport default {};\n");

    expect(status).toBe(0);
  });

  it("crashes on a malformed request, printing nothing to stdout", () => {
    const { status, stdout } = probe("export default {};\n", '{"root":1}');

    expect([status === 0, stdout]).toEqual([false, ""]);
  });
});
