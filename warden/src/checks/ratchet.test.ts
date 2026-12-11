import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { gateFixtureRoot } from "../../../src/tooling/gate/checks/gate.fixture";
import type { CheckResult } from "../../../src/tooling/gate/types";
import type { RegisteredRule, RuleDetector } from "../rules/types";
import { createRatchetStep } from "../steps";
import { checkRatchet, type RatchetBaseline, computeRatchetBaseline } from "./ratchet";

const repoPath = resolve(import.meta.dir, "../../..");

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function rule(id: string, detector: RuleDetector): RegisteredRule {
  return {
    id,
    statement: "Never do a.",
    detectors: [detector],
    origin: "repo",
    scope: ["libs"],
    rationale: { corpus: "project", path: "docs/RULES.md", section: "1", line: 3, chunk: "project:docs/RULES.md#1" },
    declaredIn: "config/rules.config.ts",
  };
}

const linted = rule("forge-a", { kind: "lint", key: "forge/a" });
const reviewed = rule("forge-b", { kind: "review" });

const BASELINE: RatchetBaseline = { rules: { total: 2, reviewOnly: 1 } };

function fixture(files: Record<string, string>): string {
  const root = gateFixtureRoot(files, "warden-ratchet-");
  roots.push(root);
  return root;
}

function run(baseline: unknown, rules: readonly RegisteredRule[] = [linted, reviewed]): CheckResult {
  const files = { "docs/A.md": "Prose.\n" };
  const root = fixture(
    baseline === undefined ? files : { ...files, "config/rules-baseline.json": typeof baseline === "string" ? baseline : JSON.stringify(baseline) },
  );
  return checkRatchet({ root, rules });
}

function messages(result: CheckResult): string[] {
  return result.findings.map((finding) => `${finding.file ?? "-"}: ${finding.message}`);
}

describe("checkRatchet()", () => {
  it("passes a tree that matches its baseline", () => {
    const result = run(BASELINE);

    expect(messages(result)).toEqual([]);
    expect(result.summary).toBe("2 rules, 50.0% (1/2) review-only");
  });

  it("fails with no baseline", () => {
    expect(messages(run(undefined))).toEqual(["config/rules-baseline.json: no ratchet baseline — run the `warden:ratchet` fixer to write one"]);
  });

  it("fails on a baseline that is not one", () => {
    expect(run("{ not json").ok).toBe(false);
    expect(messages(run({ rules: { total: 1 } }))[0]).toContain("could not be read as a ratchet baseline");
  });

  it("fails where the review-only share rose", () => {
    const result = run(BASELINE, [linted, reviewed, rule("forge-c", { kind: "review" })]);

    expect(messages(result)).toEqual([
      "config/rules-baseline.json: the review-only share rose to 66.7% (2/3), above the baseline's 50.0% (1/2) — give a rule a detector",
    ]);
  });

  it("leaves guidance out of the share, so adding it neither raises nor dilutes it", () => {
    const guided = [linted, reviewed, rule("forge-c", { kind: "guidance" }), rule("forge-d", { kind: "guidance" })];
    const result = run(BASELINE, guided);

    expect(messages(result)).toEqual([]);
    expect(result.summary).toBe("2 rules, 50.0% (1/2) review-only");
    expect(run(BASELINE, [linted, rule("forge-c", { kind: "guidance" }), reviewed, rule("forge-d", { kind: "review" })]).ok).toBe(false);
  });

  it("tightens to the counted rules, guidance excluded", () => {
    const tightened = computeRatchetBaseline(BASELINE, [linted, reviewed, rule("forge-c", { kind: "guidance" })]);

    expect(tightened.ok && tightened.data.rules).toEqual({ total: 2, reviewOnly: 1 });
  });

  it("holds a share that fell, even as review-only rules were added", () => {
    const rules = [linted, linted, linted, reviewed, rule("forge-c", { kind: "review" })];

    expect(run(BASELINE, rules).ok).toBe(true);
  });
});

describe("computeRatchetBaseline()", () => {
  it("writes the rule counts alone", () => {
    expect(computeRatchetBaseline(BASELINE, [linted, reviewed])).toEqual({ ok: true, data: { rules: { total: 2, reviewOnly: 1 } } });
  });

  it("records the rule counts where the share fell", () => {
    const tightened = computeRatchetBaseline(BASELINE, [linted, linted, reviewed]);

    expect(tightened.ok && tightened.data.rules).toEqual({ total: 3, reviewOnly: 1 });
  });

  it("errs where the share rose, recording nothing", () => {
    const tightened = computeRatchetBaseline(BASELINE, [reviewed]);

    expect(tightened.ok).toBe(false);
    expect(!tightened.ok && tightened.error).toContain("only tightens");
  });

  it("seeds a baseline from the current counts where there is none", () => {
    expect(computeRatchetBaseline(undefined, [reviewed])).toEqual({ ok: true, data: { rules: { total: 1, reviewOnly: 1 } } });
  });
});

describe("createRatchetStep()", () => {
  const files = {
    "canon/shared/AGENT_GUIDE.md": "Canon prose.\n",
    "docs/RULES.md": ["## 1. Rules", "", "<!-- rule:forge-a --> Because tokens theme.", ""].join("\n"),
    "config/rules.config.ts": `export const rules = [{ id: "forge-a", statement: "Never do a.", detectors: [{ kind: "review" }] }];\n`,
  };

  function step(root: string): ReturnType<typeof createRatchetStep> {
    return createRatchetStep({
      root,
      kind: "libs",
      trees: ["shared", "libs", "apps"],
      canonRoot: join(root, "canon"),
      canonRulesRoot: join(root, "rules"),
    });
  }

  it("is labeled warden:ratchet and carries a fixer", () => {
    const built = step("/nowhere/forge-no-such-root");

    expect(built.label).toBe("warden:ratchet");
    expect(built.fix).toBeDefined();
  });

  it("writes a baseline its own check then passes", async () => {
    const root = fixture(files);
    const built = step(root);

    expect((await built.run("unit")).ok).toBe(false);
    await built.fix?.();

    const written = readFileSync(join(root, "config/rules-baseline.json"), "utf-8");
    expect(JSON.parse(written)).toEqual({ rules: { total: 1, reviewOnly: 1 } });
    expect((await built.run("unit")).ok).toBe(true);
  });

  it("writes the baseline in the layout the repository's formatter leaves unchanged", async () => {
    const oxfmt = JSON.parse(readFileSync(join(repoPath, ".oxfmtrc.json"), "utf-8")) as Record<string, unknown>;
    const { sortTailwindcss: _tailwind, ignorePatterns: _ignored, ...layout } = oxfmt;
    const root = fixture({ ...files, ".oxfmtrc.json": JSON.stringify(layout) });
    await step(root).fix?.();

    const check = spawnSync("bun", ["fmt", "--no-script", "--check", "config/rules-baseline.json"], { cwd: root, encoding: "utf-8" });
    expect(check.status).toBe(0);
    expect(readFileSync(join(root, "config/rules-baseline.json"), "utf-8")).toBe('{ "rules": { "total": 1, "reviewOnly": 1 } }\n');
  });

  it("throws from its fixer where the share rose, leaving the baseline as it was", async () => {
    const baseline = JSON.stringify({ rules: { total: 1, reviewOnly: 0 } });
    const root = fixture({ ...files, "config/rules-baseline.json": baseline });

    expect(() => step(root).fix?.()).toThrow("only tightens");
    expect(readFileSync(join(root, "config/rules-baseline.json"), "utf-8")).toBe(baseline);
  });
});
