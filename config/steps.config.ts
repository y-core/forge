import { relative } from "node:path";
import { fileURLToPath } from "node:url";

import pkg from "../package.json" with { type: "json" };
import { DEFAULT_ASSETS_CONFIG } from "../src/tooling/assets/config";
import { ENV_CONFIG_DEFAULT } from "../src/tooling/cf/gen/cf-env-command";
import { bindingRegistry } from "../src/tooling/cf/gen/cf-env-registry";
import { deriveSecretFixturesPath, SECRETS_MODULE_DEFAULT } from "../src/tooling/cf/secrets/fixtures";
import { SITE_CONFIG_DEFAULT } from "../src/tooling/cf/zone/commands";
import { DEFAULT_FEATURE_MANIFEST } from "../src/tooling/curate/config";
import { DEFAULT_DB_CONFIG } from "../src/tooling/db/declared";
import { DB_LAYOUT } from "../src/tooling/db/migrations";
import {
  createAppBarrelsStep,
  createBarrelDisciplineStep,
  createBrowserStep,
  createBundleShadowStep,
  createBundleStep,
  createClassGroupsStep,
  createClassOrderStep,
  createClassTokensStep,
  createChangelogCoverageStep,
  createCoLocationStep,
  createCommentBudgetStep,
  createConfigFileStep,
  createConstantCasingStep,
  createContrastStep,
  createCrossEngineStep,
  createCrossEngineTagsStep,
  createCssSourcesStep,
  createCssTokensStep,
  createDbSteps,
  createDesignScaleStep,
  createDeclaredImportsStep,
  createDevBoundaryStep,
  createDocSymbolsStep,
  createExportsStep,
  createFakeNamesStep,
  createFadedTextStep,
  createFormatStep,
  createIccProfileStep,
  createImportBoundaryStep,
  createJsxStep,
  createNoBuildStep,
  createMarkdownStep,
  createModernCssStep,
  createNamespaceGraphStep,
  createNodeExportsStep,
  createPackagingStep,
  createQueryBudgetStep,
  createReachableFilesStep,
  createRedProofStep,
  createSecretsBoundaryStep,
  createSsrBoundaryStep,
  createStubGlobalsStep,
  createTestImportsStep,
  createTestStep,
  createTypeAwareLintStep,
  createTypecheckStep,
  createUnusedExportsStep,
  createWorkerdStep,
} from "../src/tooling/gate/builders";
import { BUNDLE_FIXER, listNodeBundles } from "../src/tooling/gate/checks/bundle";
import { MODERN_CSS_DEFERRED } from "../src/tooling/gate/checks/modern-css-deferred";
import { DEFAULT_QUERY_BUDGET_MODULE } from "../src/tooling/gate/checks/query-budget";
import { resolveSources } from "../src/tooling/gate/checks/source-scan";
import type { ExportsMap, NodeManifest } from "../src/tooling/gate/checks/types";
import { DEFAULT_STEPS_CONFIG } from "../src/tooling/gate/command";
import { createCheckResult } from "../src/tooling/gate/finding";
import { flattenStepTiers, defineStepsConfig, createTierRef } from "../src/tooling/gate/tiers";
import type { StepTiers } from "../src/tooling/gate/types";
import { DEFAULT_RELEASE_CONFIG } from "../src/tooling/release/release";
import { DEFAULT_COMMANDS_CONFIG } from "../src/tooling/root/root";
import { ACCEPTED_CONTRAST } from "../src/ui/contracts/theme/contrast-accepted";
import { CONTRAST_PAIRS, CRITERION } from "../src/ui/contracts/theme/contrast-pairs";
import { checkFenceOwners } from "../warden/src/checks/design";
import { rulesCanonRoot } from "../warden/src/paths";
import { DEFAULT_DETECTOR_EXCLUDES_FILE, DEFAULT_RULES_FILE } from "../warden/src/rules/load";
import {
  createChangelogStep,
  createDesignStep,
  createDocFencesStep,
  createDocsStep,
  createDuplicatesStep,
  createPatternStep,
  createRatchetStep,
  createRulesStep,
  createWardenStep,
} from "../warden/src/steps";
import {
  BROWSER_ONLY,
  CN_FIXTURE_SPECS,
  CO_LOCATION_EXEMPT,
  DESIGN_CORPUS_EXCLUDED,
  DEV_BOUNDARY_EXCLUDED,
  DOC_SYMBOL_NON_EXPORTS,
  LICENSE_HEADERS,
  RED_PROOF_EXCLUDED,
  RED_PROOF_EXEMPT,
  SURFACE_SPECS,
  TOOLING_CROSSINGS,
} from "./exemptions";
import { MARKDOWN } from "./markdown";
import { EDGE_MODULES, EDGES, LEAF, OWNERLESS, PRIMITIVES } from "./namespaces";
import { CLASS_GROUPS_OPTIONS, COMMENT_BUDGET_SOURCES, CSS_DIR, DESIGN_SCALE_OPTIONS, ICC_PROFILE_OPTIONS, repoRoot } from "./paths";
import { RULES_CHECK } from "./rules-check";

const EXPORTS = pkg.exports as ExportsMap;

// Prebuilt because node refuses to strip types under `node_modules`.
const bundles = listNodeBundles(repoRoot, pkg as NodeManifest);

const LINT_SOURCES = ["src/", "config/", "scripts/", "warden/", "tests/", "playwright.config.ts"];

const typeAwareLint = createTypeAwareLintStep({ sources: LINT_SOURCES });

const CORPUS_WATCHES = ["**/*.md", "warden/**"];

const RED_PROOF = { root: repoRoot, sources: ["src", "warden/src", ...RED_PROOF_EXCLUDED], exempt: RED_PROOF_EXEMPT };

const STYLESHEET = `${CSS_DIR}/tailwind.css`;

const CONSUMER_TSCONFIG = "tests/fixtures/workers-consumer/tsconfig.json";

const NODE_FENCES_TSCONFIG = "tests/fixtures/workers-consumer/tsconfig.fences.node.json";

// `validate-design` owns the `ui` READMEs, whose `ts` fences the design corpus keeps uncompiled (UI_DESIGN_GUIDANCE.md §4c).
const uiReadmes = resolveSources(repoRoot, ["src/ui"], (name) => name === "README.md");

// Each reaches a Node or Bun module, so its fences compile under forge's own options and node stubs, typed through their sources rather than as `any`.
const NODE_README_FENCES = [
  "src/config/README.md",
  "src/testing/README.md",
  "src/tooling/assets/README.md",
  "src/tooling/cf/README.md",
  "src/tooling/cli/README.md",
  "src/tooling/curate/README.md",
  "src/tooling/db/README.md",
  "src/tooling/gate/README.md",
  "src/tooling/lint/README.md",
  "src/tooling/playwright/README.md",
  "src/tooling/release/README.md",
  "src/tooling/term/README.md",
];

// These are Worker imports as well as node imports, so their fences stay typed.
const WORKER_NODE_SUBPATHS = new Set(["./result", "./storage/db", "./ui/contracts", "./validation"]);
const nodeOnlySubpaths = pkg.forge.node.filter((subpath) => !WORKER_NODE_SUBPATHS.has(subpath));

const readmeFences = resolveSources(
  repoRoot,
  ["README.md", "src", ...[...uiReadmes, ...NODE_README_FENCES].map((path) => `!${path}`)],
  (name) => name === "README.md",
);

// The binding types `forge cf gen env` writes bare, as `wrangler types` declares them, so a generated sample needs no import of forge's same-named type.
const WORKERS_GLOBALS = [
  ...new Set(
    bindingRegistry.map((binding) => binding.tsType).filter((type): type is string => typeof type === "string" && /^[A-Z]\w*$/.test(type)),
  ),
];

const docFences = resolveSources(repoRoot, ["docs"], (name) => name.endsWith(".md"));

const sourceReadmes = resolveSources(repoRoot, ["src"], (name) => name === "README.md");

const workerFences = createDocFencesStep({
  root: repoRoot,
  packageName: pkg.name,
  exports: EXPORTS,
  fencedDocs: [...readmeFences, ...docFences],
  tsconfig: CONSUMER_TSCONFIG,
  langs: ["ts", "tsx"],
  untypedSubpaths: nodeOnlySubpaths,
  runtimeGlobals: WORKERS_GLOBALS,
});

const nodeFences = createDocFencesStep({
  root: repoRoot,
  packageName: pkg.name,
  exports: EXPORTS,
  fencedDocs: NODE_README_FENCES,
  tsconfig: NODE_FENCES_TSCONFIG,
  langs: ["ts", "tsx"],
  runtimeGlobals: WORKERS_GLOBALS,
});

const GRAPH = { primitives: PRIMITIVES, leaf: LEAF, edges: EDGES, modules: EDGE_MODULES };

const dbSteps = createDbSteps({
  root: "tests/fixtures/db-schema",
  forge: ["bun", "run", "src/tooling/root/bin.ts"],
  exercises: ["tooling/db", "auth"],
  graph: GRAPH,
});

const TIERS: StepTiers = {
  static: [
    createTypecheckStep(),
    {
      label: "typecheck:workers-consumer",
      tail: 20,
      cmd: ["bun", "check", "--no-script", "--no-pretty", "-p", "tests/fixtures/workers-consumer/tsconfig.json"],
    },
    {
      label: "typecheck:workers-consumer-node",
      tail: 20,
      cmd: ["bun", "check", "--no-script", "--no-pretty", "-p", "tests/fixtures/workers-consumer/tsconfig.node.json"],
    },
    {
      label: "typecheck:testing-stubs-consumer",
      tail: 20,
      cmd: ["bun", "check", "--no-script", "--no-pretty", "-p", "tests/fixtures/testing-stubs-consumer/tsconfig.json"],
    },
    {
      label: "typecheck:build-time-consumer",
      tail: 20,
      cmd: ["bun", "check", "--no-script", "--no-pretty", "-p", "tests/fixtures/build-time-consumer/tsconfig.config.json"],
    },
    {
      label: "typecheck:service-worker-consumer",
      tail: 20,
      cmd: ["bun", "check", "--no-script", "--no-pretty", "-p", "tests/fixtures/service-worker-consumer/tsconfig.json"],
    },
    { label: "typecheck:tests", tail: 20, cmd: ["bun", "check", "--no-script", "--no-pretty", "-p", "tests/tsconfig.json"] },
    // `bun fmt` ignores `**/*.md`, so this step is what holds markdown to a house layout.
    createMarkdownStep({ root: repoRoot, ...MARKDOWN }),
    // The one lint pass: `type-aware-superset.test.ts` shows it reports all a plain `createLintStep` would, so the plain fixer rides here.
    { ...typeAwareLint, fix: ["bun", "lint", "--no-script", "-c", ".oxlintrc.json", "--fix", ...LINT_SOURCES] },
    createFormatStep({ sources: ["."] }),
    createExportsStep({
      root: repoRoot,
      packageName: pkg.name,
      exports: EXPORTS,
      files: pkg.files,
      browserOnly: BROWSER_ONLY,
      sideEffectOnly: ["./render/jsx/register"],
      assetDirs: [{ dir: CSS_DIR, extension: ".css" }],
    }),
    createNamespaceGraphStep({
      root: repoRoot,
      packageName: pkg.name,
      exports: EXPORTS,
      graph: GRAPH,
      ownerless: OWNERLESS,
      enumerationDoc: "docs/NAMESPACES.md",
    }),
    createBarrelDisciplineStep({ root: repoRoot, packageName: pkg.name, exports: EXPORTS, sources: ["src", "warden/src"] }),
    createJsxStep({ root: repoRoot }),
    createCrossEngineTagsStep({ root: repoRoot }),
    createCoLocationStep({ root: repoRoot, sources: ["src", "warden"], exempt: CO_LOCATION_EXEMPT }),
    createTestImportsStep({ root: repoRoot, sources: ["src", "tests", "warden/src"], exempt: SURFACE_SPECS }),
    createConstantCasingStep({ root: repoRoot, sources: ["src", "tests", "warden/src", "config", "scripts"] }),
    createFakeNamesStep({ root: repoRoot, sources: ["src", "tests", "warden/src"] }),
    createConfigFileStep({ root: repoRoot, markdown: true, nodeSubpaths: pkg.forge.node, workerPrograms: [CONSUMER_TSCONFIG] }),
    createCommentBudgetStep({
      root: repoRoot,
      sources: COMMENT_BUDGET_SOURCES,
      licenses: LICENSE_HEADERS,
      coverTracked: true,
      baseline: "config/comment-budget-baseline.json",
    }),
    createNoBuildStep({ steps: () => flattenStepTiers(TIERS) }),
    createPackagingStep({
      root: repoRoot,
      sources: ["src"],
      files: pkg.files,
      exports: EXPORTS,
      entries: Object.values(pkg.bin),
      required: ["README.md", "CHANGELOG.md"],
      scripts: pkg.scripts,
      packageManager: pkg.packageManager,
      engines: pkg.engines,
      optionalPeers: Object.entries(pkg.peerDependenciesMeta).flatMap(([name, meta]) => (meta.optional ? [name] : [])),
      peerSubpaths: ["./render/markdown/editor/client", "./testing/d1", "./testing/harness", "./tooling/playwright"],
    }),
    createSsrBoundaryStep({
      root: repoRoot,
      clientDirs: [
        "src/ui/client",
        "src/auth/client",
        "src/render/markdown/editor/client",
        "src/render/markdown/editor/textarea/client",
        "src/assets/client",
      ],
      sources: ["src", "!src/tooling"],
      entryPoints: ["client.ts"],
      packageName: pkg.name,
      exports: EXPORTS,
    }),
    createImportBoundaryStep({
      root: repoRoot,
      packageName: pkg.name,
      exports: EXPORTS,
      guarded: ["src/tooling", "src/ui/assets/build", "warden"],
      sources: ["src"],
      crossings: TOOLING_CROSSINGS,
    }),
    createDevBoundaryStep({
      root: repoRoot,
      sources: ["src", ...DEV_BOUNDARY_EXCLUDED],
      workerConfig: null,
      devOnlyDirs: ["src/relax", "src/services/mail/dev", "src/testing"],
    }),
    createSecretsBoundaryStep({
      root: repoRoot,
      sources: ["src", "!src/tooling", "!src/relax", "!src/testing"],
      packageName: pkg.name,
      exports: EXPORTS,
    }),
    createStubGlobalsStep({
      root: repoRoot,
      stubs: [".types"],
      shared: ["ExecutionContext", "SubtleCrypto"],
      sources: ["src", "warden/src", "!src/tooling/dev"],
    }),
    createDeclaredImportsStep({ root: repoRoot, sources: ["src", "tests", "config", "scripts", "warden", ".types", "playwright.config.ts"] }),
    // Forge is a library and keeps its barrels; the app-shaped trees it ships are what this row holds to the apps rule.
    createAppBarrelsStep({ root: repoRoot, sources: ["tests/fixtures"] }),
    createUnusedExportsStep({
      root: repoRoot,
      sources: ["src", "warden/src", "config", "scripts", "tests"],
      exports: EXPORTS,
      packageName: pkg.name,
      baseline: "config/unused-exports-baseline.json",
    }),
    createReachableFilesStep({
      root: repoRoot,
      sources: ["src", "tests", "config", "scripts", "warden", ".types", "playwright.config.ts"],
      appModules: [
        "scripts/gen.ts",
        DEFAULT_STEPS_CONFIG,
        DEFAULT_RELEASE_CONFIG,
        DEFAULT_ASSETS_CONFIG,
        DEFAULT_DB_CONFIG,
        DEFAULT_QUERY_BUDGET_MODULE,
        DB_LAYOUT.types,
        DEFAULT_FEATURE_MANIFEST,
        DEFAULT_COMMANDS_CONFIG,
        SITE_CONFIG_DEFAULT,
        ENV_CONFIG_DEFAULT,
        SECRETS_MODULE_DEFAULT,
        deriveSecretFixturesPath(),
        DEFAULT_RULES_FILE,
        DEFAULT_DETECTOR_EXCLUDES_FILE,
      ],
      loadedDirectories: [relative(repoRoot, rulesCanonRoot)],
    }),
    {
      label: "warden",
      tail: 20,
      cmd: ["bun", "warden/src/bin.ts", "sync", "--check"],
      fix: ["bun", "warden/src/bin.ts", "sync"],
      watches: [".claude/**", "warden/**", "CLAUDE.md", "AGENTS.md"],
    },
    createDocsStep({
      root: repoRoot,
      packageName: pkg.name,
      exports: EXPORTS,
      decisionsDir: "docs",
      kind: "libs",
      extraDirs: [
        { dir: "warden/claude/agents/shared", kind: "shared" },
        { dir: "warden/claude/agents/libs", kind: "libs" },
        { dir: "warden/claude/agents/apps", kind: "apps" },
        { dir: "warden/claude/skills", kind: "shared" },
        { dir: "warden/canon/shared", kind: "shared", numbered: true },
        { dir: "warden/canon/libs", kind: "libs", numbered: true },
        { dir: "warden/canon/apps", kind: "apps", numbered: true },
        { dir: "warden/README.md", kind: "libs" },
        { dir: "src/ui/design", numbered: true },
      ],
      citableDirs: ["warden/canon/shared", "warden/canon/libs", "warden/canon/apps"],
      requiredFrontmatter: [
        { dir: "docs", key: "audience", values: ["consumer", "internal"] },
        { dir: "src", fileName: "README.md", key: "audience", values: ["consumer", "internal"] },
      ],
      documentedNonExports: ["./crypto/primitives"],
      unboundSubpaths: ["./render/jsx/jsx-runtime", "./render/jsx/jsx-dev-runtime"],
    }),
    {
      ...workerFences,
      run: async (gateTier) => {
        const passes = [await workerFences.run(gateTier), await nodeFences.run(gateTier)];
        const misowned = checkFenceOwners(
          sourceReadmes,
          [uiReadmes, NODE_README_FENCES, readmeFences],
          "validate-design owns every `src/ui` README, so drop it from NODE_README_FENCES",
        );
        return createCheckResult([...passes.flatMap((pass) => pass.findings), ...misowned], passes.map((pass) => pass.summary).join(" "));
      },
    },
    createChangelogStep({ root: repoRoot, packageVersion: pkg.version, sectionsFile: "config/changelog-sections.json" }),
    createChangelogCoverageStep({ root: repoRoot, packageName: pkg.name }),
    createDocSymbolsStep({
      root: repoRoot,
      exports: EXPORTS,
      docs: ["docs", ...sourceReadmes],
      sources: ["src", "warden/src", "config"],
      changelog: "CHANGELOG.md",
      releaseTagPrefix: "v",
      documentedNonExports: DOC_SYMBOL_NON_EXPORTS,
    }),
    createDesignStep({
      root: repoRoot,
      packageName: pkg.name,
      exports: EXPORTS,
      designDir: "src/ui/design",
      cssDir: CSS_DIR,
      floor: "floor.md",
      fencedDocs: uiReadmes,
      tsconfig: CONSUMER_TSCONFIG,
    }),
    createRulesStep(
      { ...RULES_CHECK, stepLabels: () => flattenStepTiers(TIERS).map((step) => step.label) },
      {
        watches: [
          ...CORPUS_WATCHES,
          "config/rules.config.ts",
          "config/detector-excludes.config.ts",
          "src/ui/design/rules.ts",
          "src/tooling/lint/**",
          ...RULES_CHECK.oxlintConfigs,
        ],
      },
    ),
    createModernCssStep({ root: repoRoot, sources: ["src/ui", DESIGN_CORPUS_EXCLUDED], deferred: MODERN_CSS_DEFERRED }),
    createClassOrderStep({ root: repoRoot, sources: ["src", ...CN_FIXTURE_SPECS] }),
    createClassTokensStep({ root: repoRoot, sources: ["src/ui", DESIGN_CORPUS_EXCLUDED], stylesheet: STYLESHEET }),
    createClassGroupsStep(CLASS_GROUPS_OPTIONS),
    createDesignScaleStep(DESIGN_SCALE_OPTIONS),
    createIccProfileStep(ICC_PROFILE_OPTIONS),
    createNodeExportsStep({ exports: EXPORTS, node: pkg.forge.node, fixer: BUNDLE_FIXER }),
    ...bundles.map(({ label, entry, bundle, watches }) =>
      createBundleStep(label, { root: repoRoot, entry, bundle, fixer: BUNDLE_FIXER }, { watches }),
    ),
    createBundleShadowStep({ root: repoRoot, sources: ["src"] }),
    createContrastStep(
      {
        root: repoRoot,
        cssDir: CSS_DIR,
        tokenFiles: [`${CSS_DIR}/theme-neutral.css`, `${CSS_DIR}/theme-colors.css`, `${CSS_DIR}/theme-base.css`],
        mappingFile: `${CSS_DIR}/theme-base.css`,
        pairs: CONTRAST_PAIRS,
        criteria: CRITERION,
        // Deferred: resolving at import time would throw before the runner exists to report the step skipped.
        palettePath: () => fileURLToPath(import.meta.resolve("tailwindcss/theme.css")),
        accepted: ACCEPTED_CONTRAST,
      },
      { watches: [`${CSS_DIR}/**`, "src/ui/contracts/theme/**"] },
    ),
    createFadedTextStep({ root: repoRoot, sources: ["src/ui", DESIGN_CORPUS_EXCLUDED], pairs: CONTRAST_PAIRS }),
    createCssSourcesStep({
      root: repoRoot,
      uiDir: "src/ui",
      cssDir: CSS_DIR,
      sourceDir: "src",
      readme: "src/ui/assets/README.md",
      packageName: pkg.name,
      exports: EXPORTS,
      classFree: new Map([
        ["assets", "sprite and glyph data — no markup, no class strings"],
        ["client", "mount controllers; the markup they operate on is the consumer's"],
        ["design", "design corpus — markdown and its rule register, whose samples deliberately quote forbidden classes"],
        ["server", "SSR helpers that delegate to core/ components for all markup"],
      ]),
      quotedClasses: new Map([["src/ui/design/rules.ts", "register entries whose patterns and examples quote the classes a rule forbids"]]),
    }),
    createCssTokensStep({ root: repoRoot, stylesheet: STYLESHEET, cssDir: CSS_DIR }),
    createWardenStep({ root: repoRoot, kind: "libs", catalogue: "warden/CATALOGUE.md", canonHome: true }, { watches: CORPUS_WATCHES }), // warden-allow plain-language-us-spelling-code — names the `warden catalogue` command or its `CATALOGUE.md`
    createDuplicatesStep({ root: repoRoot, kind: "libs", canonHome: true }, { watches: CORPUS_WATCHES }),
    createPatternStep({ root: repoRoot, kind: "libs", trees: ["shared", "libs", "apps"] }),
    createRatchetStep(
      { root: repoRoot, kind: "libs", trees: ["shared", "libs", "apps"], baseline: "config/rules-baseline.json" },
      // `config/rules*` reaches the baseline without naming it, so a first `--fix` runs while the file is still absent.
      { watches: [...CORPUS_WATCHES, "config/rules*", "src/ui/design/rules.ts"] },
    ),
    ...dbSteps.static,
  ],
  unit: [
    createTierRef("static"),
    createTestStep({ sources: ["src/", "warden/src/"], leavesNoTemp: true, parallel: true, timeoutMs: 30_000 }),
    createRedProofStep(RED_PROOF),
  ],
  runtime: [createTierRef("unit"), ...dbSteps.runtime, createQueryBudgetStep({ root: repoRoot })],
  push: [
    createTierRef("runtime"),
    createRedProofStep({ ...RED_PROOF, since: "pushed" }),
    createBrowserStep(),
    createWorkerdStep({ leavesNoTemp: true }),
    createCrossEngineStep(),
  ],
};

export const stepsConfig = defineStepsConfig({
  inputs: ["src/tooling/gate/**", "src/tooling/cli/**", "src/tooling/term/**", "src/tooling/lint/**", "src/result/**", "warden/src/**"],
  tiers: TIERS,
});
