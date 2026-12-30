import type { RedProofExemption } from "../src/tooling/gate/red-proof/types";

/** The design corpus, excluded from every check that judges class literals. */
export const DESIGN_CORPUS_EXCLUDED = "!src/ui/design";

/** Specs whose fixtures must stay self-conflicting, excluded from the class-order check. */
export const CN_FIXTURE_SPECS: readonly string[] = [
  "!src/tooling/gate/checks/class-order.test.ts",
  "!src/tooling/gate/checks/design-parse.test.ts",
  "!src/tooling/gate/checks/source-scan.test.ts",
  "!src/ui/core/form.test.tsx",
];

/** Sources outside `src/tooling` allowed to import it at value, each mapped to why it stays off every Worker path. */
export const TOOLING_CROSSINGS: ReadonlyMap<string, string> = new Map([
  ["src/testing/d1/bun.ts", "loads the host config and splits migrations as `forge db` does"],
  ["src/testing/d1/migrations.ts", "loads the host config and splits migrations as `forge db` does"],
  ["src/testing/d1/statements.ts", "splits and scans SQL as `forge db` does"],
  ["src/testing/harness.ts", "arms a build as `forge cf dev` does and loads the app's secret fixtures"],
  ["src/testing/harness-config.ts", "derives the harness's wrangler config and secrets as `forge cf dev` does"],
]);

/** Specs whose subject is a whole published surface, each mapped to why it reads the barrels. */
export const SURFACE_SPECS: ReadonlyMap<string, string> = new Map([
  ["src/component-arity.test.ts", "holds every component the UI and auth barrels publish to one call arity"],
  ["src/ui/conformance.test.tsx", "renders every component the `ui/core` and `ui/controls` barrels publish"],
  ["src/ui/design/catalog.test.ts", "holds the design catalog to what the component barrels publish"],
  ["src/ui/hit-target.browser.ts", "measures the hit target of every control the component barrels publish"],
  ["src/ui/client/disposer.browser.ts", "exposes the published client runtime to the page and walks every controller it carries"],
  ["src/tooling/gate/checks/bundle.test.ts", "compares the `ui/contracts` node bundle against the barrel's own names and values"],
  [
    "src/testing/coverage/components.test.ts",
    "holds the named component list to every component the chrome, controls, core and server barrels publish",
  ],
]);

/** Subpaths withheld from the runtime import beyond the ones the `client` segment derives. */
export const BROWSER_ONLY: readonly string[] = [];

/** Modules whose leading `//` run is an upstream license notice, each mapped to the attribution it carries. */
export const LICENSE_HEADERS: ReadonlyMap<string, string> = new Map([
  ["src/tooling/term/codes.ts", "color-convert (MIT)"],
  ["src/render/markdown/entities.ts", "character-entities 2.0.2 (MIT)"],
  ["src/render/pdf/icc.ts", "sRGB2014.icc — International Color Consortium, redistributable without restriction"],
]);

/** Modules exempt from needing a co-located test, each mapped to why. */
export const CO_LOCATION_EXEMPT: ReadonlyMap<string, string> = new Map([
  ["src/ui/design/rules.ts", "declared register entries — `validate-rules` holds each one to its marker, and sweeps its rg examples"],
  ["src/ui/contracts/alert-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/ui/contracts/announcer-contract.ts", "declared contract constants — the markup and the controller that use them are tested"],
  ["src/ui/contracts/carousel-contract.ts", "declared contract constants — the markup and the controller that use them are tested"],
  ["src/ui/contracts/composite-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/ui/contracts/copy-button-contract.ts", "declared contract constants — the markup and the controller that use them are tested"],
  ["src/ui/contracts/download-button-contract.ts", "declared contract constants — the markup and the controller that use them are tested"],
  ["src/ui/contracts/filter-contract.ts", "declared contract constants — the markup and the controller that use them are tested"],
  ["src/ui/contracts/htmx-contract.ts", "declared contract constants — the extension and the browser spec that use them are tested"],
  ["src/ui/contracts/island-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/ui/contracts/navbar-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/ui/contracts/number-field-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/ui/contracts/otp-input-contract.ts", "declared contract constants — the markup and the controller that use them are tested"],
  ["src/ui/contracts/print-button-contract.ts", "declared contract constants — the markup and the controller that use them are tested"],
  ["src/ui/contracts/scope-events.ts", "declared event names — the controllers that dispatch them are tested"],
  ["src/ui/contracts/slider-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/ui/contracts/tabs-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/ui/contracts/theme/contrast-pairs.ts", "a declared table of pairs and criteria, read by the contrast check"],
  ["src/ui/contracts/toast-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/ui/contracts/toggle-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/ui/contracts/toolbar-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/ui/contracts/tooltip-contract.ts", "declared contract constants — the markup and the controller that use them are tested"],
  ["src/ui/contracts/turnstile-contract.ts", "declared contract constants — the markup that uses them is tested"],
  ["src/tooling/lint/data/design-scale.ts", "generated from the stylesheet, and `createDesignScaleStep` holds it against the source"],
  ["src/form/constants.ts", "declared data — the parsers that read the constants are tested"],
  ["src/render/markdown/trusted-types.ts", "a declared policy name — the viewport's writes through it are tested in `html.browser.ts`"],
  ["warden/src/cli/flags.ts", "declared flag tables — the command tree that shares them is dispatched in `commands.test.ts`"],
  ["warden/src/rules/canon/shared/CODE_RULES.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/shared/PLAIN_LANGUAGE.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/libs/TESTING.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/apps/APP_ARCHITECTURE.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/apps/CODE_REVIEW.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/apps/BOUNDARIES.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/apps/CONFIG_BASELINE.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/apps/ERROR_HANDLING.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/apps/FORGE_CONSUMPTION.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/apps/TESTING.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/apps/WORKERS_PLATFORM.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/libs/BOUNDARIES.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/libs/ERROR_HANDLING.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/libs/LIBRARY_ARCHITECTURE.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/libs/NAMESPACE_DESIGN.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/shared/AGENT_GUIDE.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  ["warden/src/rules/canon/shared/AGENT_WORKFLOW.ts", "declared register entries — `validate-rules` holds each to its marker and detectors"],
  [
    "src/render/markdown/editor/client/theme.ts",
    "a declared CodeMirror theme — the classes it styles are drawn and asserted by `decorations.test.ts` and `mount.browser.ts`",
  ],
  [
    "src/testing/node.d.ts",
    "a declaration file — `typecheck:workers-consumer-node` holds it against `snapshot.ts`, `d1.ts` and `harness.ts`, and `typecheck:testing-stubs-consumer` against the apps' calls",
  ],
  [
    "src/tooling/config/build-time.d.ts",
    "a declaration file — forge's own program and `typecheck:build-time-consumer` hold it against the tooling's calls",
  ],
  ["src/tooling/config/types/node/index.d.ts", "an empty declaration file — `bases.test.ts` holds it empty and compiles a program through it"],
  [
    "src/tooling/config/types/@y-core/forge/tooling/build-time/index.d.ts",
    "a declaration file — `build-time.test.ts` compiles an installed app's config program through it",
  ],
  ["src/testing/bun.d.ts", "a declaration file — `typecheck:testing-stubs-consumer` holds it against the apps' `bun:test` and `bun:sqlite` calls"],
]);

/** Verb-prefixed names a document cites though nothing in forge exports or declares them, each mapped to why the citation is right. */
export const DOC_SYMBOL_NON_EXPORTS: ReadonlyMap<string, string> = new Map([
  ["checkX", "the placeholder `BUILD_TOOLING.md` §2i uses for any check's verb pair"],
  ["createD1UserStore", "the counter-example `NAMESPACES.md` names as the adapter name forge never uses"],
  ["createDurableChallengeStore", "the counter-example `NAMESPACES.md` names as the adapter name forge never uses"],
  ["createTestHarness", "wrangler's API, which the runtime suites and `testing/harness` run on"],
]);

/** Sources that import a dev-only module and that no Worker reaches: the gate check measures D1 through `testing/d1`, and `validate-import-boundary` keeps `src/tooling` out of a Worker. */
export const DEV_BOUNDARY_EXCLUDED: readonly string[] = ["!src/tooling/gate/checks/query-budget.ts"];

/** Sources the in-memory red proof cannot judge: assertions kept outside a `.test.ts` file, and the plugin that serves the alterations, loaded before it could alter itself. */
export const RED_PROOF_EXCLUDED: readonly string[] = ["!src/testing/auth-stores-rules.ts", "!src/tooling/gate/red-proof/preload.ts"];

/** Changed code the red proof lets no test notice, each entry quoting it exactly and saying why nothing observable changes. */
export const RED_PROOF_EXEMPT: readonly RedProofExemption[] = [
  {
    file: "src/tooling/assets/font-emit.ts",
    code: `const HEADER = [FACES_HEADER, "// Each face carries its own subset bytes, so a Worker embeds a document's faces without a fetch."].join("\\n");`,
    reason: "it moved the first line into a shared constant, so the header it prints is the same text",
  },
  {
    file: "src/tooling/assets/pipeline.ts",
    code: "const typesOnly = isTypesOnlyAssetModule(module);",
    reason: "it moved the comparison into a shared function, which gives the same answer",
  },
  {
    file: "src/tooling/cli/worktree.ts",
    code: "!diff.ok",
    reason: "git fails here only where the repository breaks between two calls, because the calls before it answered",
  },
  {
    file: "src/tooling/gate/builders.ts",
    code: "tempCaches: PLAYWRIGHT_TEMP_CACHES,\n    ...resolveRequires(options.requires, createWorkerdRequirement(options.hint)),",
    reason: "it moved the cache list and the workerd requirement into shared code, so the row it builds is the same",
  },
  {
    file: "src/tooling/gate/carry.ts",
    code: "isForgePackage(cwd)",
    reason: "its test runs a copy of forge read from disk, which holds the unaltered source",
  },
  {
    file: "src/tooling/gate/carry.ts",
    code: "tree === undefined",
    reason: "where HEAD names no tree, `committed` is undefined too, so this only tells the type",
  },
  { file: "src/tooling/gate/carry.ts", code: "pass === undefined", reason: "`holdsPass` refuses a missing pass too, so this only tells the type" },
  {
    file: "src/tooling/gate/command.ts",
    code: `const clash = [flags.fix === true && "fix", flags.list === true && "list", flags.affected === true && "affected"].find(
          (name) => name !== false,
        );`,
    reason: "the old text differs only in reading the deleted `--reuse` flag, which the parser now refuses",
  },
  {
    file: "src/tooling/gate/presets.ts",
    code: "const redProof = { root, sources: [...new Set([...sources, ...testSources])], ...options.redProof };",
    reason: "the old text only took out `since`, an option that is gone",
  },
  {
    file: "src/tooling/gate/red-proof/alterations.ts",
    code: 'edits.push({ ...dropOf(operands, index), text: "", change: `dropped from its \\`${node.operator}\\``, quoted: operand });',
    reason: "it moved the offsets into a shared function, which gives the same answer",
  },
  { file: "src/tooling/gate/red-proof/checkpoint.ts", code: "return undefined;", reason: "without it the function still returns `undefined`" },
  {
    file: "src/tooling/gate/red-proof/scratch.ts",
    code: "return false;",
    reason: "without it the function returns `undefined`, which its one caller negates to the same answer",
  },
  {
    file: "src/tooling/gate/red-proof/scratch.ts",
    code: '!existsSync("/proc")',
    reason: "it tells apart only systems with and without `/proc`, and the tests run on one of them",
  },
  {
    file: "src/tooling/gate/red-proof/scratch.ts",
    code: "!/^\\d+$/.test(pid)",
    reason: "the other names under `/proc` are no process id, so the kill it skips throws and is caught",
  },
];
