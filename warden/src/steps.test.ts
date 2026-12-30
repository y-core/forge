import { describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

import { gitIn, worktreeFixture } from "../../src/tooling/cli/worktree.fixture";
import { gateFixtureRoot } from "../../src/tooling/gate/checks/gate.fixture";
import { createCloudflareWorkerSteps } from "../../src/tooling/gate/presets";
import { isCheckStep } from "../../src/tooling/gate/steps";
import { flattenStepTiers, mergeTiers, resolveTiers } from "../../src/tooling/gate/tiers";
import { rules } from "./rules/canon/shared/CODE_RULES";
import {
  listCanonCitableDirs,
  createChangelogStep,
  createDesignStep,
  createDocFencesStep,
  createDocsStep,
  createDuplicatesStep,
  createWardenAppSteps,
  createWardenStep,
} from "./steps";

const EXPORTS = { ".": "./src/mod.ts" };

const STEPS = [
  createDocsStep({ root: "/nowhere", packageName: "@scope/pkg", exports: EXPORTS }),
  createChangelogStep({ root: "/nowhere", packageVersion: "1.0.0" }),
  createDesignStep({ root: "/nowhere", packageName: "@scope/pkg", exports: EXPORTS, designDir: "design", cssDir: "css" }),
  createDocFencesStep({ root: "/nowhere", packageName: "@scope/pkg", exports: EXPORTS, fencedDocs: ["README.md"] }),
];

describe("warden steps", () => {
  it("gives every step the label that is its `--only` token", () => {
    expect(STEPS.map((step) => step.label)).toEqual(["validate-docs", "validate-changelog", "validate-design", "validate-doc-fences"]);
  });

  it("builds check steps, never command steps", () => {
    for (const step of STEPS) expect(isCheckStep(step)).toBe(true);
  });

  it("hands the config it was given to the check, rather than capturing one of its own", async () => {
    const step = createChangelogStep({ root: "/nowhere/forge-no-such-root", packageVersion: "1.0.0" });

    const result = await step.run();

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => `${finding.file}: ${finding.message}`)).toEqual(["CHANGELOG.md: file does not exist"]);
  });

  it("builds a docs row over a root that does not exist without throwing", () => {
    expect(() => createDocsStep({ root: "/nowhere/forge-no-such-root", packageName: "@scope/pkg", exports: EXPORTS })).not.toThrow();
  });
});

describe("warden steps — watches", () => {
  it("derives the changelog row's watches from the files it reads, the manifest whose version it holds the top heading to included", () => {
    expect(createChangelogStep({ root: "/nowhere", packageVersion: "1.0.0" }).watches).toEqual([
      "CHANGELOG.md",
      "config/changelog-sections.json",
      "package.json",
    ]);
  });

  it("honors the changelog row's file and sectionsFile overrides", () => {
    const step = createChangelogStep({ root: "/nowhere", packageVersion: "1.0.0", file: "HISTORY.md", sectionsFile: "meta/sections.json" });

    expect(step.watches).toEqual(["HISTORY.md", "meta/sections.json", "package.json"]);
  });

  it("derives nothing for the rows that read paths across the tree", () => {
    const scope = { root: "/nowhere", kind: "libs" } as const;
    const rows = [
      createDocsStep({ root: "/nowhere", packageName: "@scope/pkg", exports: EXPORTS }),
      createDesignStep({ root: "/nowhere", packageName: "@scope/pkg", exports: EXPORTS, designDir: "design", cssDir: "css" }),
      createDocFencesStep({ root: "/nowhere", packageName: "@scope/pkg", exports: EXPORTS, fencedDocs: ["README.md"] }),
      createWardenStep(scope),
      createDuplicatesStep(scope),
    ];

    expect(rows.filter((step) => Object.hasOwn(step, "watches")).map((step) => step.label)).toEqual([]);
  });
});

describe("createChangelogStep() — the release tags it reads", () => {
  const stampAt = async (root: string, tagPrefix?: string): Promise<string | undefined> =>
    createChangelogStep({ root, packageVersion: "1.0.0", ...(tagPrefix === undefined ? {} : { tagPrefix }) }).stamp?.(root);

  it("stamps the released versions, so a new version tag changes it and another tag does not", async () => {
    const root = worktreeFixture({ "CHANGELOG.md": "# Changelog\n" });
    try {
      const untagged = await stampAt(root);
      gitIn(root, ["tag", "v1.0.0"]);
      const [released, prefixed] = [await stampAt(root), await stampAt(root, "app-v")];
      gitIn(root, ["tag", "nightly"]);

      expect([typeof released, released === untagged, prefixed === untagged, (await stampAt(root)) === released]).toEqual([
        "string",
        false,
        true,
        true,
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('stamps "none" outside a git repository, where no tag can be listed', async () => {
    const root = gateFixtureRoot({ "CHANGELOG.md": "# Changelog\n" });
    try {
      expect(await stampAt(root)).toBe("none");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("createWardenAppSteps()", () => {
  const options = {
    root: "/nowhere/forge-no-such-root",
    packageName: "consumer-app",
    citableDirs: ["node_modules/@y-core/forge/warden/canon/shared"],
  };

  it("declares the pattern and docs rows on static and the index rows on unit, with no refs and no other tier", () => {
    const tiers = createWardenAppSteps(options);

    expect(Object.keys(tiers)).toEqual(["static", "unit"]);
    expect(tiers.static?.map((entry) => ("label" in entry ? entry.label : entry))).toEqual(["warden:check", "validate-docs"]);
    expect(tiers.unit?.map((entry) => ("label" in entry ? entry.label : entry))).toEqual(["warden:index", "warden:duplicates"]);
  });

  it("warns on the workers-consumer app's planted raw `c.env.SECRET` read through its warden:check row", async () => {
    const root = resolve(import.meta.dir, "../../tests/fixtures/workers-consumer/app");
    const step = createWardenAppSteps({ ...options, root })
      .static?.filter((entry) => "label" in entry)
      .find((entry) => isCheckStep(entry) && entry.label === "warden:check");
    if (step === undefined || !isCheckStep(step)) throw new Error("no warden:check row");
    const result = await step.run("static");

    expect(result.ok).toBe(true);
    expect(result.findings.map(({ level, rule, file, line }) => ({ level, rule, file, line }))).toEqual([
      { level: "warn", rule: "apps-code-review-raw-env", file: "src/services/mail.ts", line: 3 },
    ]);
  });

  it("merges onto the Cloudflare preset into a table that resolves, the index rows after the tests and their red proof", () => {
    const merged = resolveTiers(mergeTiers(createCloudflareWorkerSteps({ root: options.root }), createWardenAppSteps(options)));

    if (!merged.ok) throw new Error(merged.error);
    expect(merged.data.unit?.steps.map((step) => step.label).slice(-4)).toEqual(["test", "red-proof", "warden:index", "warden:duplicates"]);
    expect(merged.data.static?.steps.map((step) => step.label)).toContain("validate-docs");
  });

  it("runs, in the Cloudflare preset's table, the one step that detects a change no test was seen to fail for", () => {
    const rule = rules.find(({ id }) => id === "code-rules-failing-test-first");
    const named = rule?.detectors.flatMap((detector) => (detector.kind === "step" ? [detector.label] : []));
    const run = flattenStepTiers(createCloudflareWorkerSteps({ root: options.root })).map(({ label }) => label);

    expect([named, run.filter((label) => label.startsWith("red-proof"))]).toEqual([["red-proof"], ["red-proof"]]);
  });

  it("defaults `citableDirs` to the installed canon's shared and kind trees, addressed from the repository", () => {
    expect(listCanonCitableDirs("/app", "apps", "/app/node_modules/@y-core/forge/warden/canon")).toEqual([
      "node_modules/@y-core/forge/warden/canon/shared",
      "node_modules/@y-core/forge/warden/canon/apps",
    ]);
  });

  it("builds check steps only", () => {
    expect(flattenStepTiers(createWardenAppSteps(options)).every((step) => isCheckStep(step))).toBe(true);
  });
});
