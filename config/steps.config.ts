/** The single source of truth for what forge's verification gate runs, and each check's config. */

import { fileURLToPath } from "node:url";

import pkg from "../package.json" with { type: "json" };
import { REGISTRY } from "../src/tooling/cf/gen/cf-env-registry";
import { evalCheckStep } from "../src/tooling/dev/eval/step";
import {
  createBrowserStep,
  createBundleShadowStep,
  createBundleStep,
  createClassGroupsStep,
  createClassOrderStep,
  createClassTokensStep,
  createCoLocationStep,
  createCommentBudgetStep,
  createConfigFileStep,
  createContrastStep,
  createCrossEngineStep,
  createCrossEngineTagsStep,
  createCssSourcesStep,
  createCssTokensStep,
  createDbSteps,
  createDesignScaleStep,
  createDeclaredImportsStep,
  createDevBoundaryStep,
  createExportsStep,
  createFadedTextStep,
  createFormatStep,
  createIccProfileStep,
  createImportBoundaryStep,
  createJsxStep,
  createMenuNamingStep,
  createNoBuildStep,
  createMarkdownStep,
  createModernCssStep,
  createNamespaceGraphStep,
  createNodeExportsStep,
  createPackagingStep,
  createSecretsBoundaryStep,
  createSsrBoundaryStep,
  createStubGlobalsStep,
  createTestStep,
  createTypeAwareLintStep,
  createTypecheckStep,
  createWorkerdStep,
} from "../src/tooling/gate/builders";
import { BUNDLE_FIXER, listNodeBundles } from "../src/tooling/gate/checks/bundle";
import { FORGE_STATE_RECIPES } from "../src/tooling/gate/checks/class-groups";
import { resolveSources } from "../src/tooling/gate/checks/source-scan";
import type { ExportsMap, NodeManifest } from "../src/tooling/gate/checks/types";
import { checkResult } from "../src/tooling/gate/finding";
import { flattenStepTiers, defineStepsConfig, createTierRef } from "../src/tooling/gate/tiers";
import type { StepTiers } from "../src/tooling/gate/types";
import { ACCEPTED_CONTRAST } from "../src/ui/contracts/theme/contrast-accepted";
import { CONTRAST_PAIRS, CRITERION } from "../src/ui/contracts/theme/contrast-pairs";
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
  LICENCE_HEADERS,
  SEALED_INTERNAL,
  TOOLING_CROSSINGS,
} from "./exemptions";
import MARKDOWN from "./markdown";
import { EDGE_MODULES, EDGES, LEAF, PRIMITIVES } from "./namespaces";
import { COMMENT_BUDGET_SOURCES, CSS_DIR, ROOT } from "./paths";
import { RULES_CHECK } from "./rules-check";

const EXPORTS = pkg.exports as ExportsMap;

/** Each surface a node process imports, derived from `forge.node` and prebuilt because node refuses to strip types under `node_modules`. */
const BUNDLES = listNodeBundles(ROOT, pkg as NodeManifest);

const LINT_SOURCES = ["src/", "config/", "warden/"];

const CORPUS_WATCHES = ["**/*.md", "warden/**"];

const STYLESHEET = `${CSS_DIR}/tailwind.css`;

const CONSUMER_TSCONFIG = "tests/fixtures/workers-consumer/tsconfig.json";

const NODE_FENCES_TSCONFIG = "tests/fixtures/workers-consumer/tsconfig.fences.node.json";

// `validate-design` owns `src/ui/README.md`, whose `ts` fences the design corpus keeps uncompiled (UI_DESIGN_GUIDANCE.md §4c).
const README_FENCES_OWNED_ELSEWHERE = ["src/ui/README.md"];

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
const WORKER_NODE_SUBPATHS = new Set(["./result", "./storage/db", "./validation"]);
const NODE_ONLY_SUBPATHS = pkg.forge.node.filter((subpath) => !WORKER_NODE_SUBPATHS.has(subpath));

const README_FENCES = resolveSources(
  ROOT,
  ["README.md", "src", ...[...README_FENCES_OWNED_ELSEWHERE, ...NODE_README_FENCES].map((path) => `!${path}`)],
  (name) => name === "README.md",
);

// The binding types `forge cf gen env` writes bare, as `wrangler types` declares them, so a generated sample needs no import of forge's same-named type.
const WORKERS_GLOBALS = [...new Set(REGISTRY.map((binding) => binding.tsType).filter((type) => /^[A-Z]\w*$/.test(type)))];

const DOC_FENCES = resolveSources(ROOT, ["docs"], (name) => name.endsWith(".md"));

const WORKER_FENCES = createDocFencesStep({
  root: ROOT,
  packageName: pkg.name,
  exports: EXPORTS,
  fencedDocs: [...README_FENCES, ...DOC_FENCES],
  tsconfig: CONSUMER_TSCONFIG,
  langs: ["ts", "tsx"],
  untypedSubpaths: NODE_ONLY_SUBPATHS,
  runtimeGlobals: WORKERS_GLOBALS,
});

const NODE_FENCES = createDocFencesStep({
  root: ROOT,
  packageName: pkg.name,
  exports: EXPORTS,
  fencedDocs: NODE_README_FENCES,
  tsconfig: NODE_FENCES_TSCONFIG,
  langs: ["ts", "tsx"],
  runtimeGlobals: WORKERS_GLOBALS,
});

const GRAPH = { primitives: PRIMITIVES, leaf: LEAF, edges: EDGES, modules: EDGE_MODULES };

const DB = createDbSteps({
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
      label: "typecheck:service-worker-consumer",
      tail: 20,
      cmd: ["bun", "check", "--no-script", "--no-pretty", "-p", "tests/fixtures/service-worker-consumer/tsconfig.json"],
    },
    { label: "typecheck:tests", tail: 20, cmd: ["bun", "check", "--no-script", "--no-pretty", "-p", "tests/tsconfig.json"] },
    createFormatStep({ sources: ["."] }),
    // `bun fmt` ignores `**/*.md`, so this step is what holds markdown to a house layout.
    createMarkdownStep({ root: ROOT, ...MARKDOWN }),
    // The one oxlint pass: `type-aware-superset.test.ts` shows it reports all a plain `createLintStep` would, so the plain fixer rides here.
    { ...createTypeAwareLintStep({ sources: LINT_SOURCES }), fix: ["oxlint", "--fix", ...LINT_SOURCES] },
    createExportsStep({
      root: ROOT,
      packageName: pkg.name,
      exports: EXPORTS,
      files: pkg.files,
      browserOnly: BROWSER_ONLY,
      sideEffectOnly: ["./render/jsx/register"],
      sealedInternal: SEALED_INTERNAL,
      assetDirs: [{ dir: CSS_DIR, extension: ".css" }],
    }),
    createNamespaceGraphStep({
      root: ROOT,
      packageName: pkg.name,
      exports: EXPORTS,
      graph: GRAPH,
      sealedInternal: SEALED_INTERNAL,
      enumerationDoc: "docs/NAMESPACES.md",
    }),
    createJsxStep({ root: ROOT }),
    createMenuNamingStep({ root: ROOT }),
    createCrossEngineTagsStep({ root: ROOT }),
    createCoLocationStep({ root: ROOT, sources: ["src", "warden"], exempt: CO_LOCATION_EXEMPT }),
    createConfigFileStep({ root: ROOT, markdown: true, nodeSubpaths: pkg.forge.node, workerPrograms: [CONSUMER_TSCONFIG] }),
    createCommentBudgetStep({ root: ROOT, sources: COMMENT_BUDGET_SOURCES, licences: LICENCE_HEADERS, coverTracked: true }),
    createNoBuildStep({ steps: () => flattenStepTiers(TIERS) }),
    createPackagingStep({
      root: ROOT,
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
      root: ROOT,
      clientDirs: [
        "src/ui/client",
        "src/auth/client",
        "src/render/markdown/editor/client",
        "src/render/markdown/editor/textarea/client",
        "src/assets/client",
      ],
      sources: ["src/ui", "src/auth", "src/render/markdown", "src/assets"],
      entryPoints: ["client.ts"],
      packageName: pkg.name,
      exports: EXPORTS,
    }),
    createImportBoundaryStep({
      root: ROOT,
      packageName: pkg.name,
      exports: EXPORTS,
      guarded: ["src/tooling", "src/ui/assets/build", "warden"],
      sources: ["src"],
      crossings: TOOLING_CROSSINGS,
    }),
    createDevBoundaryStep({ root: ROOT, sources: ["src"], workerConfig: null, devOnlyDirs: ["src/relax", "src/testing"] }),
    createSecretsBoundaryStep({
      root: ROOT,
      sources: ["src", "!src/tooling", "!src/relax", "!src/testing"],
      packageName: pkg.name,
      exports: EXPORTS,
    }),
    createStubGlobalsStep({
      root: ROOT,
      stubs: [".types"],
      shared: ["Buffer", "ExecutionContext", "ImportMeta", "SubtleCrypto", "process"],
      sources: ["src", "warden/src", "!src/tooling/dev"],
    }),
    createDeclaredImportsStep({ root: ROOT, sources: ["src", "tests", "config", "warden", ".types", "playwright.config.ts"] }),
    {
      label: "warden",
      tail: 20,
      cmd: ["bun", "warden/src/bin.ts", "sync", "--check"],
      fix: ["bun", "warden/src/bin.ts", "sync"],
      watches: [".claude/**", "warden/**", "CLAUDE.md", "AGENTS.md"],
    },
    createDocsStep({
      root: ROOT,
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
        { dir: "src/ui/design", numbered: true, openingParagraph: true },
      ],
      citableDirs: ["warden/canon/shared", "warden/canon/libs", "warden/canon/apps"],
      agreementDirs: ["warden/canon", "src/ui/design"],
      requiredFrontmatter: [
        { dir: "docs", key: "audience", values: ["consumer", "internal"] },
        { dir: "src", fileName: "README.md", key: "audience", values: ["consumer", "internal"] },
      ],
      documentedNonExports: ["./crypto/primitives"],
      unboundSubpaths: ["./render/jsx/jsx-runtime", "./render/jsx/jsx-dev-runtime"],
    }),
    {
      ...WORKER_FENCES,
      run: async (gateTier) => {
        const passes = [await WORKER_FENCES.run(gateTier), await NODE_FENCES.run(gateTier)];
        return checkResult(
          passes.flatMap((pass) => pass.findings),
          passes.map((pass) => pass.summary).join(" "),
        );
      },
    },
    createChangelogStep({ root: ROOT, packageVersion: pkg.version }),
    createDesignStep({
      root: ROOT,
      packageName: pkg.name,
      exports: EXPORTS,
      designDir: "src/ui/design",
      cssDir: CSS_DIR,
      floor: "floor.md",
      fencedDocs: ["src/ui/README.md"],
      tsconfig: CONSUMER_TSCONFIG,
    }),
    createRulesStep(
      { ...RULES_CHECK, stepLabels: () => flattenStepTiers(TIERS).map((step) => step.label) },
      { watches: [...CORPUS_WATCHES, "config/rules.config.ts", "src/ui/design/rules.ts", "src/tooling/lint/**", ...RULES_CHECK.oxlintConfigs] },
    ),
    createModernCssStep({ root: ROOT, sources: ["src/ui", DESIGN_CORPUS_EXCLUDED] }),
    createClassOrderStep({ root: ROOT, sources: ["src", ...CN_FIXTURE_SPECS] }),
    createClassTokensStep({ root: ROOT, sources: ["src/ui", DESIGN_CORPUS_EXCLUDED], stylesheet: STYLESHEET }),
    createClassGroupsStep({
      root: ROOT,
      stylesheet: STYLESHEET,
      table: "src/ui/core/utils/class-groups.ts",
      fixer: "bun run gen:class-groups",
      stateRecipes: FORGE_STATE_RECIPES,
    }),
    createDesignScaleStep({
      root: ROOT,
      stylesheet: STYLESHEET,
      table: "src/tooling/lint/data/design-scale.ts",
      fixer: "bun run gen:design-scale",
    }),
    createIccProfileStep({ root: ROOT, profile: "src/render/pdf/sRGB2014.icc", module: "src/render/pdf/icc.ts" }),
    createNodeExportsStep({ exports: EXPORTS, node: pkg.forge.node, fixer: BUNDLE_FIXER }),
    ...BUNDLES.map(({ label, entry, bundle, watches }) => createBundleStep(label, { root: ROOT, entry, bundle, fixer: BUNDLE_FIXER }, { watches })),
    createBundleShadowStep({ root: ROOT, sources: ["src"] }),
    createContrastStep(
      {
        root: ROOT,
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
    createFadedTextStep({ root: ROOT, sources: ["src/ui", DESIGN_CORPUS_EXCLUDED], pairs: CONTRAST_PAIRS }),
    createCssSourcesStep({
      root: ROOT,
      uiDir: "src/ui",
      cssDir: CSS_DIR,
      sourceDir: "src",
      readme: "src/ui/README.md",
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
    createCssTokensStep({ root: ROOT, stylesheet: STYLESHEET, cssDir: CSS_DIR }),
    createWardenStep({ root: ROOT, kind: "libs", catalogue: "warden/CATALOGUE.md", canonHome: true }, { watches: CORPUS_WATCHES }),
    createDuplicatesStep({ root: ROOT, kind: "libs" }, { watches: CORPUS_WATCHES }),
    createPatternStep({ root: ROOT, kind: "libs", trees: ["shared", "libs", "apps"] }),
    createRatchetStep(
      { root: ROOT, kind: "libs", trees: ["shared", "libs", "apps"], baseline: "config/rules-baseline.json" },
      // `config/rules*` reaches the baseline without naming it, so a first `--fix` runs while the file is still absent.
      { watches: [...CORPUS_WATCHES, "config/rules*", "src/ui/design/rules.ts"] },
    ),
    ...DB.static,
  ],
  unit: [createTierRef("static"), createTestStep({ sources: ["src/", "warden/src/"], leavesNoTemp: true, parallel: true, timeoutMs: 30_000 })],
  runtime: [createTierRef("unit"), ...DB.runtime],
  scheduled: [createTierRef("runtime"), createBrowserStep(), createWorkerdStep({ leavesNoTemp: true }), createCrossEngineStep(), evalCheckStep()],
};

export default defineStepsConfig({
  inputs: ["src/tooling/gate/**", "src/tooling/cli/**", "src/tooling/term/**", "src/tooling/lint/**", "src/result/**", "warden/src/**"],
  tiers: TIERS,
});
