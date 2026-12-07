import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";

import { createCloudflareWorkerSteps } from "../../src/tooling/gate/presets";
import { isCheckStep } from "../../src/tooling/gate/steps";
import { flattenStepTiers, mergeTiers, resolveTiers } from "../../src/tooling/gate/tiers";
import { resolveLibraryDocsDir } from "./corpus/dependency";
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

    const result = await step.run("static");

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => `${finding.file}: ${finding.message}`)).toEqual(["CHANGELOG.md: file does not exist"]);
  });

  it("defers the walk until the runner calls it, so building a table touches no disk", () => {
    expect(() => createDocsStep({ root: "/nowhere/forge-no-such-root", packageName: "@scope/pkg", exports: EXPORTS })).not.toThrow();
  });
});

describe("warden steps — watches", () => {
  it("derives the changelog row's watches from the two files it reads", () => {
    expect(createChangelogStep({ root: "/nowhere", packageVersion: "1.0.0" }).watches).toEqual(["CHANGELOG.md", "config/changelog-sections.json"]);
  });

  it("honours the changelog row's file and sectionsFile overrides", () => {
    const step = createChangelogStep({ root: "/nowhere", packageVersion: "1.0.0", file: "HISTORY.md", sectionsFile: "meta/sections.json" });

    expect(step.watches).toEqual(["HISTORY.md", "meta/sections.json"]);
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

  it("refuses the retrieval benchmark's `questions` and `baseline` options at compile time", () => {
    const rejected = [
      // @ts-expect-error `questions` went with the retrieval benchmark
      () => createWardenAppSteps({ root: options.root, packageName: options.packageName, questions: [] }),
      // @ts-expect-error `baseline` went with the retrieval benchmark
      () => createWardenAppSteps({ root: options.root, packageName: options.packageName, baseline: "config/retrieval-baseline.json" }),
    ];

    expect(rejected.map((call) => call().unit?.map((entry) => ("label" in entry ? entry.label : entry)))).toEqual([
      ["warden:index", "warden:duplicates"],
      ["warden:index", "warden:duplicates"],
    ]);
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
      { level: "warn", rule: "apps-code-review-raw-env", file: "src/services/mail.ts", line: 2 },
    ]);
  });

  it("merges onto the Cloudflare preset into a table that resolves, the index rows after `test`", () => {
    const merged = resolveTiers(mergeTiers(createCloudflareWorkerSteps({ root: options.root }), createWardenAppSteps(options)));

    if (!merged.ok) throw new Error(merged.error);
    expect(merged.data.unit?.steps.map((step) => step.label).slice(-3)).toEqual(["test", "warden:index", "warden:duplicates"]);
    expect(merged.data.static?.steps.map((step) => step.label)).toContain("validate-docs");
  });

  it("defaults `citableDirs` to the installed canon's shared and kind trees, addressed from the repository", () => {
    expect(listCanonCitableDirs("/app", "apps", "/app/node_modules/@y-core/forge/warden/canon")).toEqual([
      "node_modules/@y-core/forge/warden/canon/shared",
      "node_modules/@y-core/forge/warden/canon/apps",
    ]);
  });

  it("appends nothing to `citableDirs` where there is no installed library", () => {
    // Run inside the library, `resolveLibraryDocsDir` is `undefined` — the same condition under which the
    // three index rows serve no dependency corpus — so a consumer's list reaches the check as given.
    expect(resolveLibraryDocsDir(options.root)).toBeUndefined();
  });

  it("builds check steps, and touches no disk doing it", () => {
    expect(() => flattenStepTiers(createWardenAppSteps(options)).every((step) => isCheckStep(step))).not.toThrow();
    expect(flattenStepTiers(createWardenAppSteps(options)).every((step) => isCheckStep(step))).toBe(true);
  });
});
