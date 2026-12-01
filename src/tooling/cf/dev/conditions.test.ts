import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { appendForgeDev, DEV_CONDITION, FORGE_DEV_DEFINE, FORGE_DEV_DEFINE_ARG, isDevModule, WRANGLER_CONDITIONS } from "./conditions";

const WRANGLER_CLI = fileURLToPath(import.meta.resolve("wrangler"));

function matchOnce(source: string, anchor: RegExp, label: string): RegExpExecArray {
  const matches = [...source.matchAll(anchor)];
  if (matches.length !== 1) throw new Error(`${WRANGLER_CLI}: ${label} not found exactly once (found ${matches.length})`);
  return matches[0]!;
}

function wranglerDefaultConditions(): string[] {
  const cli = readFileSync(WRANGLER_CLI, "utf-8");
  const [, body] = matchOnce(cli, /function getBuildConditions\(\) \{([\s\S]*?)\n\}/g, "function getBuildConditions()");
  const [, literal] = matchOnce(body!, /return (\[[^\]]*\]);/g, "the default conditions literal in getBuildConditions()");
  matchOnce(cli, /conditions: getBuildConditions\(\)/g, "conditions: getBuildConditions()");
  return JSON.parse(literal!) as string[];
}

describe("appendForgeDev", () => {
  it("starts from wrangler's default conditions when the variable is unset", () => {
    expect(appendForgeDev(undefined)).toBe("workerd,worker,browser,forge-dev");
  });

  it("keeps an existing list in its order and appends forge-dev after it", () => {
    expect(appendForgeDev("workerd,custom")).toBe("workerd,custom,forge-dev");
  });

  it("does not repeat forge-dev when the list already carries it", () => {
    expect(appendForgeDev("workerd,forge-dev,custom")).toBe("workerd,custom,forge-dev");
  });

  it("drops the empty entries a stray comma or whitespace leaves", () => {
    expect(appendForgeDev(" workerd, ,worker ,")).toBe("workerd,worker,forge-dev");
  });

  it("treats a set but empty variable as an empty list rather than as unset", () => {
    expect(appendForgeDev("")).toBe("forge-dev");
  });
});

describe("the condition constants", () => {
  it("match the default conditions in the installed wrangler's bundle", () => {
    expect(WRANGLER_CONDITIONS).toEqual(wranglerDefaultConditions());
  });

  it("name forge's development condition", () => {
    expect(DEV_CONDITION).toBe("forge-dev");
  });
});

describe("the forge-dev define", () => {
  it("replaces `__FORGE_DEV__` with `true`", () => {
    expect(FORGE_DEV_DEFINE).toEqual({ name: "__FORGE_DEV__", value: "true" });
  });

  it("is spelled for wrangler's --define as `name:value`", () => {
    expect(FORGE_DEV_DEFINE_ARG).toBe("__FORGE_DEV__:true");
  });
});

describe("isDevModule", () => {
  it("derives a development module from the `*.dev.ts` suffix, in either extension", () => {
    expect(isDevModule("src/worker.dev.ts")).toBe(true);
    expect(isDevModule("src/controllers/logs.dev.tsx")).toBe(true);
  });

  it("does not mistake a production module or a lookalike name for one", () => {
    expect(isDevModule("src/worker.ts")).toBe(false);
    expect(isDevModule("src/dev-tools.ts")).toBe(false);
    expect(isDevModule("src/security/dev-allowance.ts")).toBe(false);
  });
});
