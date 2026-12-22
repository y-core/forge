import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { configExportName } from "../../../src/tooling/cli/config-module";
import { gateFixtureRoot } from "../../../src/tooling/gate/checks/gate.fixture";
import { buildRgArgv, detectorReaches } from "./check";
import { defineRules } from "./define";
import {
  applyDetectorExcludes,
  DEFAULT_DETECTOR_EXCLUDES_FILE,
  DEFAULT_RULES_FILE,
  loadRegister,
  listRegisterGlobs,
  loadRuleSources,
  registerTrees,
  listRuleDocuments,
} from "./load";
import type { RegisteredRule, RgDetector } from "./types";

const definePath = resolve(import.meta.dir, "define.ts");

const ENTRY = `{ id: "forge-x", statement: "Never do x.", detectors: [{ kind: "review" }] }`;

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): string {
  const root = gateFixtureRoot(files, "warden-rules-load-");
  roots.push(root);
  return root;
}

describe("registerTrees()", () => {
  it("takes every tree where the canon is authored inside the repository", () => {
    expect(registerTrees("/repo", "libs", "/repo/warden/canon")).toEqual(["shared", "libs", "apps"]);
  });

  it("takes shared and the repository's own tree where the canon is installed under it", () => {
    expect(registerTrees("/app", "apps", "/app/node_modules/@y-core/forge/warden/canon")).toEqual(["shared", "apps"]);
  });

  it("takes shared and the repository's own tree where the canon lies outside it", () => {
    expect(registerTrees("/app", "libs", "/elsewhere/warden/canon")).toEqual(["shared", "libs"]);
  });
});

describe("listRuleDocuments()", () => {
  const root = fixture({
    "canon/shared/AGENT_GUIDE.md": "# a\n",
    "canon/libs/CODE_RULES.md": "# b\n",
    "canon/apps/APP_ARCHITECTURE.md": "# c\n",
    "docs/NAMESPACES.md": "# d\n",
  });

  it("reads the canon documents of exactly the trees named, then the repository's own", () => {
    const docs = listRuleDocuments(root, "libs", ["shared", "apps"], join(root, "canon"));

    expect(docs.map((doc) => `${doc.corpus}:${doc.tree ?? "-"}:${doc.path}`)).toEqual([
      "canon:shared:AGENT_GUIDE.md",
      "canon:apps:APP_ARCHITECTURE.md",
      "project:-:docs/NAMESPACES.md",
    ]);
  });
});

describe("loadRuleSources()", () => {
  it("reads `rules`, the export forge's config-export rule names for `defineRules`", () => {
    expect(configExportName(defineRules.name)).toBe("rules");
  });

  it("declares nothing where neither config/rules.config.ts nor a canon rule file exists", () => {
    const root = fixture({});

    expect(loadRuleSources({ root, trees: ["shared", "libs"], canonRulesRoot: join(root, "rules") })).toEqual({ ok: true, data: [] });
  });

  it("reads `DEFAULT_RULES_FILE` as the repository's own source when `rulesFile` names none", () => {
    const root = fixture({ [DEFAULT_RULES_FILE]: `export const rules = [${ENTRY}];\n` });

    const loaded = loadRuleSources({ root, trees: ["shared"], canonRulesRoot: join(root, "rules") });

    expect(loaded).toEqual({
      ok: true,
      data: [
        { origin: "repo", file: "config/rules.config.ts", entries: [{ id: "forge-x", statement: "Never do x.", detectors: [{ kind: "review" }] }] },
      ],
    });
  });

  it("finds each canon rule file by walking the trees named, importing what it imports, and skips a test beside it", () => {
    const entry = `import { defineRules } from ${JSON.stringify(definePath)};\nexport const rules = defineRules([${ENTRY.replace("forge-x", "libs-testing-x")}]);\n`;
    const root = fixture({
      "rules/libs/TESTING.ts": entry,
      "rules/libs/TESTING.test.ts": "throw new Error('never loaded');\n",
      "rules/apps/TESTING.ts": "throw new Error('apps is not read');\n",
    });

    const loaded = loadRuleSources({ root, trees: ["shared", "libs"], canonRulesRoot: join(root, "rules") });

    if (!loaded.ok) throw new Error(loaded.error);
    expect(loaded.data.map(({ origin, file, tree, doc }) => ({ origin, file, tree, doc }))).toEqual([
      { origin: "canon", file: "rules/libs/TESTING.ts", tree: "libs", doc: "TESTING.md" },
    ]);
    expect(loaded.data[0]?.entries.map((rule) => rule.id)).toEqual(["libs-testing-x"]);
  });

  it("refuses a `rules` export that is not an array, naming the file", () => {
    const root = fixture({ "config/rules.config.ts": `export const rules = { rules: [] };\n` });

    expect(loadRuleSources({ root, trees: [], canonRulesRoot: join(root, "rules") })).toEqual({
      ok: false,
      error: "config/rules.config.ts: the `rules` export is not an array of rule entries — export `const rules = defineRules([...])`",
    });
  });

  it("refuses a rule file with only a default export, naming the file and `rules`", () => {
    const root = fixture({ "config/rules.config.ts": `export default [];\n` });

    expect(loadRuleSources({ root, trees: [], canonRulesRoot: join(root, "rules") })).toEqual({
      ok: false,
      error: "config/rules.config.ts: has no `rules` export — export `const rules = defineRules([...])`",
    });
  });

  it("refuses a rule file that throws on load, naming the file and the error", () => {
    const root = fixture({ "rules/shared/AGENT_GUIDE.ts": "throw new Error('boom');\n" });

    expect(loadRuleSources({ root, trees: ["shared"], canonRulesRoot: join(root, "rules") })).toEqual({
      ok: false,
      error: "rules/shared/AGENT_GUIDE.ts: could not be loaded — boom",
    });
  });
});

describe("detectorExcludes", () => {
  const RG_ENTRY = `{ id: "forge-y", statement: "Never do y.", detectors: [{ kind: "rg", pattern: "y", paths: ["src/"], exclude: ["*.test.*"], level: "warn", triage: "t" }] }`;
  const EXCLUDES = `export const detectorExcludes = { rules: { "forge-y": { globs: ["src/gen/**"], reason: "Generated." } } };\n`;

  it("reads `DEFAULT_DETECTOR_EXCLUDES_FILE` onto the repository's own source", () => {
    const root = fixture({ [DEFAULT_RULES_FILE]: `export const rules = [${RG_ENTRY}];\n`, [DEFAULT_DETECTOR_EXCLUDES_FILE]: EXCLUDES });

    const loaded = loadRuleSources({ root, trees: [], canonRulesRoot: join(root, "rules") });

    expect(loaded.ok && loaded.data[0]?.detectorExcludes).toEqual({
      file: DEFAULT_DETECTOR_EXCLUDES_FILE,
      excludes: { rules: { "forge-y": { globs: ["src/gen/**"], reason: "Generated." } } },
    });
  });

  it("refuses a `detectorExcludes` export not of `{ globs, reason }` entries, and a file without the export", () => {
    const load = (source: string) => {
      const root = fixture({ [DEFAULT_DETECTOR_EXCLUDES_FILE]: source });
      return loadRuleSources({ root, trees: [], canonRulesRoot: join(root, "rules") });
    };

    const SHAPE_ERROR =
      "config/detector-excludes.config.ts: the `detectorExcludes` export is not `{ all, warn, rules }` of `{ globs, reason }` entries — see `defineDetectorExcludes`";

    expect([
      load(`export const detectorExcludes = { rules: { "forge-y": ["src/gen/**"] } };\n`),
      load(`export const detectorExcludes = { warn: [{ globs: ["a/**"] }] };\n`),
      load("export const other = {};\n"),
    ]).toEqual([
      { ok: false, error: SHAPE_ERROR },
      { ok: false, error: SHAPE_ERROR },
      {
        ok: false,
        error:
          "config/detector-excludes.config.ts: has no `detectorExcludes` export — export `const detectorExcludes = defineDetectorExcludes({...})`",
      },
    ]);
  });

  it("adds a rule's globs to its rg detectors in the loaded register, so the rg command and the reach both skip them", () => {
    const root = fixture({
      [DEFAULT_RULES_FILE]: `export const rules = [${RG_ENTRY}];\n`,
      [DEFAULT_DETECTOR_EXCLUDES_FILE]: EXCLUDES,
      "docs/RULES.md": "## 1. Rules\n\n<!-- rule:forge-y --> Because.\n",
    });

    const register = loadRegister({ root, kind: "libs", trees: [], canonRulesRoot: join(root, "rules"), canonRoot: join(root, "canon") });
    if (!register.ok) throw new Error(register.error);
    const detector = register.data[0]?.detectors[0] as RgDetector;

    expect(detector.exclude).toEqual(["*.test.*", "src/gen/**", DEFAULT_RULES_FILE]);
    expect(buildRgArgv(detector)).toContain("!src/gen/**");
    expect([detectorReaches(detector, "src/gen/a.ts"), detectorReaches(detector, "src/a.ts")]).toEqual([false, true]);
  });

  it("leaves a rule the map does not name, and every non-rg detector, as declared", () => {
    const rule = {
      id: "forge-z",
      detectors: [
        { kind: "lint", key: "forge/z" },
        { kind: "rg", pattern: "z", paths: ["."], level: "warn" },
      ],
    } as unknown as RegisteredRule;

    expect(applyDetectorExcludes([rule], { rules: { "forge-other": { globs: ["a/**"], reason: "r" } } })).toEqual([rule]);
    expect(applyDetectorExcludes([rule], { rules: { "forge-z": { globs: ["a/**"], reason: "r" } } })[0]?.detectors).toEqual([
      { kind: "lint", key: "forge/z" },
      { kind: "rg", pattern: "z", paths: ["."], level: "warn", exclude: ["a/**"] },
    ]);
  });

  it("holds the `warn` globs out of warn-level detectors only, so a fail-level detector still reads them unless its rule's entry names them", () => {
    const rule = {
      id: "forge-z",
      detectors: [
        { kind: "rg", pattern: "w", paths: ["."], level: "warn" },
        { kind: "rg", pattern: "f", paths: ["."], level: "fail" },
      ],
    } as unknown as RegisteredRule;
    const warn = [{ globs: ["tests/fixtures/**"], reason: "Fixture apps." }];

    expect(applyDetectorExcludes([rule], { warn })[0]?.detectors).toEqual([
      { kind: "rg", pattern: "w", paths: ["."], level: "warn", exclude: ["tests/fixtures/**"] },
      { kind: "rg", pattern: "f", paths: ["."], level: "fail" },
    ]);
    expect(applyDetectorExcludes([rule], { warn, rules: { "forge-z": { globs: ["gen/**"], reason: "r" } } })[0]?.detectors).toEqual([
      { kind: "rg", pattern: "w", paths: ["."], level: "warn", exclude: ["gen/**", "tests/fixtures/**"] },
      { kind: "rg", pattern: "f", paths: ["."], level: "fail", exclude: ["gen/**"] },
    ]);
  });
});

describe("applyDetectorExcludes() — `all` and the held-out register", () => {
  const rule = {
    id: "forge-z",
    detectors: [
      { kind: "rg", pattern: "w", paths: ["."], level: "warn" },
      { kind: "rg", pattern: "f", paths: ["."], level: "fail" },
    ],
  } as unknown as RegisteredRule;

  it("holds the `all` globs and the held-out register out of every rg detector, fail-level included", () => {
    const all = [{ globs: ["src/plants.ts"], reason: "Fixture lines." }];

    expect(applyDetectorExcludes([rule], { all }, ["config/rules.config.ts"])[0]?.detectors).toEqual([
      { kind: "rg", pattern: "w", paths: ["."], level: "warn", exclude: ["config/rules.config.ts", "src/plants.ts"] },
      { kind: "rg", pattern: "f", paths: ["."], level: "fail", exclude: ["config/rules.config.ts", "src/plants.ts"] },
    ]);
  });
});

describe("listRegisterGlobs()", () => {
  const RULES = `export const rules = [${ENTRY}];\n`;
  const CANON = `export const rules = [];\n`;

  it("names the rule file `rulesFile` loads and the canon rule tree, never the detector-excludes file", () => {
    const root = fixture({
      "tools/my-rules.ts": RULES,
      "rules/shared/AGENT_GUIDE.ts": CANON,
      [DEFAULT_DETECTOR_EXCLUDES_FILE]: "export const detectorExcludes = {};\n",
    });
    const sources = loadRuleSources({ root, trees: ["shared"], rulesFile: "tools/my-rules.ts", canonRulesRoot: join(root, "rules") });
    if (!sources.ok) throw new Error(sources.error);

    expect(listRegisterGlobs(root, sources.data, join(root, "rules"))).toEqual(["tools/my-rules.ts", "rules/**"]);
  });

  it("names no canon tree that lies outside the repository, and no rule file where only the detector-excludes file loaded", () => {
    const root = fixture({ [DEFAULT_DETECTOR_EXCLUDES_FILE]: "export const detectorExcludes = {};\n" });
    const canonRules = join(fixture({ "rules/shared/AGENT_GUIDE.ts": CANON }), "rules");
    const sources = loadRuleSources({ root, trees: ["shared"], canonRulesRoot: canonRules });
    if (!sources.ok) throw new Error(sources.error);

    expect(sources.data.map((source) => source.origin)).toEqual(["repo", "canon"]);
    expect(listRegisterGlobs(root, sources.data, canonRules)).toEqual([]);
  });
});
