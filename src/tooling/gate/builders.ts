import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { importClosure } from "../assets/closure";
import { checkAssetManifest } from "./checks/asset-manifest";
import { checkAssetRoot } from "./checks/asset-root";
import { checkBundle, checkNodeExports, hasEsbuild } from "./checks/bundle";
import { checkBundleShadows } from "./checks/bundle-shadow";
import { checkClassGroups } from "./checks/class-groups";
import { checkClassOrder } from "./checks/class-order";
import { checkClassTokens } from "./checks/class-tokens";
import { checkCoLocation } from "./checks/co-location";
import { checkCommentBudget } from "./checks/comment-budget";
import { checkCompatibility } from "./checks/compatibility";
import { checkConfigFiles } from "./checks/config-files";
import { checkConsumerCssSources } from "./checks/consumer-css-sources";
import { checkContrast } from "./checks/contrast";
import { checkCrossEngineTags } from "./checks/cross-engine-tags";
import { checkCssCoverage } from "./checks/css-coverage";
import { checkCssSources } from "./checks/css-sources";
import { checkCssTokens } from "./checks/css-tokens";
import { checkDeclaredImports } from "./checks/declared-imports";
import { checkDeployUnarmed } from "./checks/deploy-unarmed";
import { checkDesignScale } from "./checks/design-scale";
import { hasTailwind } from "./checks/design-system";
import { checkDevBoundary } from "./checks/dev-boundary";
import { checkDevBundle } from "./checks/dev-bundle";
import { checkExports } from "./checks/exports";
import { checkExposure } from "./checks/exposure";
import { checkFadedText } from "./checks/faded-text";
import { checkIccProfile } from "./checks/icc-profile";
import { checkImportBoundary } from "./checks/import-boundary";
import { checkJsx } from "./checks/jsx";
import { checkMarkdown, repairMarkdown } from "./checks/markdown";
import { checkMenuNaming } from "./checks/menu-naming";
import { checkModernCss } from "./checks/modern-css";
import { checkNamespaceGraph } from "./checks/namespace-graph";
import { checkNoBuild } from "./checks/no-build";
import { checkPackaging } from "./checks/packaging";
import { playwrightServerStatus } from "./checks/playwright-server";
import { checkSecretsBoundary } from "./checks/secrets-boundary";
import { checkSecretsConfig } from "./checks/secrets-config";
import { checkServiceWorker } from "./checks/service-worker";
import { checkSsrBoundary } from "./checks/ssr-boundary";
import { checkStraySecretFiles } from "./checks/stray-secret-files";
import { checkStubGlobals } from "./checks/stub-globals";
import type { AssetManifestCheckConfig } from "./checks/types";
import type { AssetRootCheckConfig } from "./checks/types";
import type { ServiceWorkerCheckConfig } from "./checks/types";
import type { BundleCheckConfig, BundleShadowCheckConfig, IccProfileCheckConfig, NodeExportsCheckConfig } from "./checks/types";
import type { ClassGroupsCheckConfig } from "./checks/types";
import type { ClassOrderCheckConfig } from "./checks/types";
import type { ClassTokensCheckConfig } from "./checks/types";
import type { CoLocationCheckConfig } from "./checks/types";
import type { CommentBudgetCheckConfig } from "./checks/types";
import type { ConfigFileCheckConfig } from "./checks/types";
import type { ConsumerCssSourcesCheckConfig } from "./checks/types";
import type { CompatibilityCheckConfig } from "./checks/types";
import type { ContrastCheckConfig } from "./checks/types";
import type { CrossEngineTagsCheckConfig } from "./checks/types";
import type { CssCoverageCheckConfig } from "./checks/types";
import type { CssSourcesCheckConfig } from "./checks/types";
import type { CssTokensCheckConfig } from "./checks/types";
import type { FadedTextCheckConfig } from "./checks/types";
import type { DesignScaleCheckConfig } from "./checks/types";
import type { DeclaredImportsCheckConfig } from "./checks/types";
import type { DeployUnarmedCheckConfig } from "./checks/types";
import type { DevBoundaryCheckConfig } from "./checks/types";
import type { DevBundleCheckConfig } from "./checks/types";
import type { ExportsCheckConfig } from "./checks/types";
import type { ExposureCheckConfig } from "./checks/types";
import type { ImportBoundaryCheckConfig } from "./checks/types";
import type { JsxCheckConfig } from "./checks/types";
import type { MarkdownCheckConfig } from "./checks/types";
import type { MenuNamingCheckConfig } from "./checks/types";
import type { StubGlobalsCheckConfig } from "./checks/types";
import type { ModernCssCheckConfig } from "./checks/types";
import type { PackagingCheckConfig } from "./checks/types";
import type { NamespaceGraphCheckConfig } from "./checks/types";
import type { SsrBoundaryCheckConfig } from "./checks/types";
import type { SecretsBoundaryCheckConfig, SecretsCheckConfig } from "./checks/types";
import type { DeclaredGraph } from "./checks/types";
import { hasWorkerd } from "./checks/workerd";
import { PLAYWRIGHT_RESULTS } from "./playwright-results";
import { digestSecretFiles } from "./secret-file-stamp";
import type { BrowserProbes, CheckStep, CommandStep, Step, StepRequirement } from "./types";
import type { PlaywrightStepOptions, SourceStepOptions, StepOptions } from "./types";

function prerequisite(
  override: StepRequirement | readonly StepRequirement[] | null | undefined,
  fallback?: StepRequirement | readonly StepRequirement[],
): { requires: StepRequirement | readonly StepRequirement[] } | Record<string, never> {
  const resolved = override === undefined ? fallback : (override ?? undefined);
  return resolved === undefined ? {} : { requires: resolved };
}

function watching(
  override: readonly string[] | null | undefined,
  fallback?: readonly string[],
): { watches: readonly string[] } | Record<string, never> {
  const resolved = override === undefined ? fallback : (override ?? undefined);
  return resolved === undefined ? {} : { watches: resolved };
}

function trimEntries(entries: readonly string[]): string[] {
  return entries.filter((entry) => !entry.startsWith("!")).map((entry) => entry.replace(/^\.\//, "").replace(/\/+$/, ""));
}

/** Globs covering each source entry and everything beneath it, `!` exclusions dropped so the list stays a superset. */
export function sourceWatches(entries: readonly string[]): string[] {
  const globs = trimEntries(entries).flatMap((entry) => (entry === "." || entry === "" ? ["**"] : [entry, `${entry}/**`]));
  return [...new Set(globs)];
}

function markdownWatches(entries: readonly string[]): string[] {
  const globs = trimEntries(entries).map((entry) => {
    if (entry === "." || entry === "") return "**/*.md";
    return entry.endsWith(".md") ? entry : `${entry}/**/*.md`;
  });
  return [...new Set(globs)];
}

const STYLESHEET_WATCHES = "**/*.css";

/** Wraps a check function as a step, applying the prerequisite and watches an option table overrides. @public */
export function createCheckStep(
  label: string,
  run: CheckStep["run"],
  options: StepOptions,
  defaults: { requires?: StepRequirement | readonly StepRequirement[]; fix?: CheckStep["fix"]; watches?: readonly string[] } = {},
): CheckStep {
  return {
    label,
    run,
    ...(defaults.fix === undefined ? {} : { fix: defaults.fix }),
    ...prerequisite(options.requires, defaults.requires),
    ...watching(options.watches, defaults.watches),
  };
}

/** `bun check`. Belongs first in a table: a type failure cascades into misleading lint and test failures. @public */
export function createTypecheckStep(options: StepOptions = {}): CommandStep {
  return { label: "typecheck", tail: 20, cmd: ["bun", "check", "--no-script", "--no-pretty"], ...watching(options.watches) };
}

/** `oxlint` over `sources` (default `src/`), with `--fix` as its fixer. @public */
export function createLintStep(options: SourceStepOptions = {}): CommandStep {
  const sources = options.sources ?? ["src/"];
  return {
    label: "lint",
    tail: 20,
    // oxlint exits 0 on `warn`, so without this a green gate would not mean a clean tree.
    cmd: ["oxlint", "--deny-warnings", ...sources],
    fix: ["oxlint", "--fix", ...sources],
    ...watching(options.watches, [...sourceWatches(sources), ".oxlintrc*", ".oxlintignore", ".gitignore"]),
  };
}

/** `bun fmt --check` over `sources` (default `src/`), with a bare `bun fmt` run as its fixer. Ordered after `createLintStep` so the formatter owns the final byte layout. @public */
export function createFormatStep(options: SourceStepOptions = {}): CommandStep {
  const sources = options.sources ?? ["src/"];
  return {
    label: "format",
    tail: 20,
    cmd: ["bun", "fmt", "--no-script", "--check", ...sources],
    fix: ["bun", "fmt", "--no-script", ...sources],
    ...watching(options.watches, [...sourceWatches(sources), ".oxfmtrc*", ".prettierignore", ".gitignore"]),
  };
}

/** `oxlint --type-aware` over `sources` (default `src/`), the slowest row of the `static` tier at a few seconds. @public */
export function createTypeAwareLintStep(options: SourceStepOptions = {}): CommandStep {
  const sources = options.sources ?? ["src/"];
  return {
    label: "lint:types",
    tail: 40,
    // The unused-directive check rides here, not on `lint`: this run is a superset, so it is the only
    // one that can tell a stale directive from one that only a type-aware rule redeems.
    cmd: ["oxlint", "--type-aware", "--deny-warnings", "--report-unused-disable-directives-severity", "error", ...sources],
    ...watching(options.watches),
  };
}

/** `bun test` over `sources`, or the whole project when none are named, in a random order so a test leaning on another's leftovers fails; `parallel` spreads the files over one worker per core. @public */
export function createTestStep(
  options: SourceStepOptions & { label?: string; leavesNoTemp?: boolean; parallel?: boolean; timeoutMs?: number } = {},
): CommandStep {
  if (options.timeoutMs !== undefined && (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1))
    throw new Error(`createTestStep: timeoutMs is ${options.timeoutMs}, and needs a positive whole number of milliseconds`);
  return {
    label: options.label ?? "test",
    tail: 120,
    cmd: [
      "bun",
      "test",
      "--randomize",
      ...(options.parallel === true ? ["--parallel"] : []),
      ...(options.timeoutMs === undefined ? [] : ["--timeout", String(options.timeoutMs)]),
      ...(options.sources ?? []),
    ],
    ...(options.leavesNoTemp === true ? { leavesNoTemp: true } : {}),
    ...watching(options.watches),
  };
}

function playwrightClientVersion(): string {
  return (createRequire(import.meta.url)("@playwright/test/package.json") as { version: string }).version;
}

type ServerAnswer =
  | { state: "ready" }
  | { state: "unreachable"; reason: string }
  | { state: "mismatch"; server: string; client: string }
  | { state: "no-client"; reason: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function askServer(endpoint: string, probes: Pick<BrowserProbes, "env" | "clientVersion" | "serverStatus">): Promise<ServerAnswer> {
  let client: string;
  try {
    client = probes.clientVersion();
  } catch (error) {
    return { state: "no-client", reason: messageOf(error) };
  }
  let headers: Record<string, string>;
  try {
    headers = probes.env.PW_TEST_CONNECT_HEADERS === undefined ? {} : (JSON.parse(probes.env.PW_TEST_CONNECT_HEADERS) as Record<string, string>);
  } catch (error) {
    return { state: "unreachable", reason: `PW_TEST_CONNECT_HEADERS: ${messageOf(error)}` };
  }
  const status = await probes.serverStatus(endpoint, client, headers);
  return status.state === "mismatch" ? { ...status, client } : status;
}

interface PlaywrightServer {
  variable: string;
  tool: string;
  unset: string;
  running: string;
}

/** The server Chromium runs on. @internal */
export const PRIMARY_SERVER: PlaywrightServer = {
  variable: "PW_TEST_CONNECT_WS_ENDPOINT",
  tool: "Playwright server",
  unset: "set it to the Playwright container's ws:// URL",
  running: "check the Playwright sidecar is running",
};

/** The server Firefox and WebKit run on. @internal */
export const COMPAT_SERVER: PlaywrightServer = {
  variable: "PLAYWRIGHT_COMPAT_WS_ENDPOINT",
  tool: "Playwright compat server",
  unset:
    "Firefox and WebKit run on the playwright-compat server — start it with `devctl infra up playwright-compat` and set the variable to its ws:// URL",
  running: "check the playwright-compat server is up (`devctl infra up playwright-compat`)",
};

// Every browser step under one endpoint names the same tool, and the gate probes a tool once, so the
// answer is kept per endpoint: a step whose own probe never ran still prints what the server said.
const serverAnswers = new Map<string, ServerAnswer>();

function playwrightServerRequired(
  server: PlaywrightServer,
  endpoint: string,
  probes: Pick<BrowserProbes, "env" | "clientVersion" | "serverStatus">,
): StepRequirement {
  return {
    tool: `${server.tool} at ${endpoint}`,
    probe: async () => {
      const answer = await askServer(endpoint, probes);
      serverAnswers.set(endpoint, answer);
      return answer.state === "ready";
    },
    get hint() {
      const answer = serverAnswers.get(endpoint);
      if (answer?.state === "no-client") {
        return `\`@playwright/test\` cannot be resolved (${answer.reason}); add it as a devDependency at the server's Playwright version`;
      }
      if (answer?.state === "mismatch") {
        return `the server runs Playwright ${answer.server} and \`@playwright/test\` is ${answer.client}; pin \`@playwright/test\` to ${answer.server}`;
      }
      const host = URL.parse(endpoint)?.hostname ?? endpoint;
      const reason = answer?.state === "unreachable" ? ` (${answer.reason})` : "";
      return `nothing answered at ${endpoint}${reason}; ${server.running} and that NO_PROXY includes \`${host}\``;
    },
  };
}

/** A browser row's requirement: the Playwright server `server.variable` names, failing when it names none. @internal */
export function browserRequired(server: PlaywrightServer, probes: Partial<BrowserProbes> = {}): StepRequirement {
  const env = probes.env ?? process.env;
  const endpoint = env[server.variable];
  if (endpoint === undefined || endpoint === "") {
    return { tool: server.tool, probe: () => false, hint: `\`${server.variable}\` is unset; ${server.unset}` };
  }
  return playwrightServerRequired(server, endpoint, {
    env,
    clientVersion: probes.clientVersion ?? playwrightClientVersion,
    serverStatus: probes.serverStatus ?? playwrightServerStatus,
  });
}

/** `playwright test --project=chromium` under node, behind the Playwright server. Always run whole. @public */
export function createBrowserStep(options: PlaywrightStepOptions = {}): CommandStep {
  return {
    label: "test:browser",
    tail: 120,
    // The installed binary off `binDir`, never `bunx`, which falls back to installing from the registry.
    // Its shebang is node: under bun a dev server playwright spawns binds where a sandboxed browser cannot reach it.
    cmd: ["playwright", "test", "--project=chromium"],
    // The probe targets the server, not the `playwright` CLI: the CLI is a devDependency and always
    // present, so probing it would pass vacuously and let every spec fail at connect.
    ...prerequisite(options.requires, options.requires === undefined ? browserRequired(PRIMARY_SERVER) : undefined),
    results: PLAYWRIGHT_RESULTS,
  };
}

/** `playwright test --project=firefox --project=webkit` on the compat server. Always run whole. @public */
export function createCrossEngineStep(options: PlaywrightStepOptions = {}): CommandStep {
  return {
    label: "test:browser:cross-engine",
    tail: 120,
    cmd: ["playwright", "test", "--project=firefox", "--project=webkit"],
    ...prerequisite(options.requires, options.requires === undefined ? browserRequired(COMPAT_SERVER) : undefined),
    results: PLAYWRIGHT_RESULTS,
  };
}

/** `playwright test --project=workerd` over `sources` (default every spec the project matches), behind the workerd runtime. Always run whole. @public */
export function createWorkerdStep(
  options: { hint?: string; leavesNoTemp?: boolean; sources?: readonly string[] } & PlaywrightStepOptions = {},
): CommandStep {
  return {
    label: "test:workerd",
    tail: 120,
    // Node, never bun: under bun `createTestHarness` loses the `cf` blob miniflare's own `undici` carries, and no request is ever answered.
    cmd: ["playwright", "test", "--project=workerd", ...(options.sources ?? [])],
    ...(options.leavesNoTemp === true ? { leavesNoTemp: true } : {}),
    tempCaches: ["playwright-transform-cache-*"],
    // The probe targets the runtime, not the test runner: the `playwright` CLI is a devDependency and
    // always present, so probing it would pass vacuously and let every spec fail at harness start.
    ...prerequisite(options.requires, {
      tool: "workerd",
      probe: hasWorkerd,
      hint: options.hint ?? "run `bun install` — `wrangler` brings the workerd runtime with it",
    }),
  };
}

/** Globs covering every namespace in `namespaces` and each one they reach through `graph`'s edges, primitives included; throws on a namespace the graph does not declare. */
export function namespaceWatches(namespaces: readonly string[], graph: DeclaredGraph): string[] {
  const declared = new Set([...Object.keys(graph.edges), ...Object.values(graph.edges).flatMap(Object.keys), ...graph.primitives, ...graph.leaf]);
  const unknown = namespaces.find((namespace) => !declared.has(namespace));
  if (unknown !== undefined) throw new Error(`"${unknown}", which the namespace graph does not declare`);
  const reached = new Set([...namespaces, ...graph.primitives]);
  for (const namespace of reached) for (const target of Object.keys(graph.edges[namespace] ?? {})) reached.add(target);
  return [...reached].sort().map((namespace) => `src/${namespace}/**`);
}

const SOURCE_ENTRY = /\.[cm]?[jt]sx?$/;

const FORGE_MANIFEST = "node_modules/@y-core/forge/package.json";

// Looked up through every ancestor's `node_modules`, as module resolution does, so a workspace that hoists forge still stamps it.
function installedForgeVersion(cwd: string): string | undefined {
  let dir = resolve(cwd);
  while (!existsSync(join(dir, FORGE_MANIFEST)) && dirname(dir) !== dir) dir = dirname(dir);
  const path = join(dir, FORGE_MANIFEST);
  if (!existsSync(path)) return undefined;
  const { version } = JSON.parse(readFileSync(path, "utf-8")) as { version?: unknown };
  if (typeof version !== "string") throw new Error(`${FORGE_MANIFEST} names no version`);
  return version;
}

function dbWatches(root: string | undefined, exercises: readonly string[] | undefined, graph: DeclaredGraph | undefined): string[] | undefined {
  if (exercises === undefined) return undefined;
  if (graph === undefined) throw new Error("createDbSteps: `exercises` names namespaces, so it needs the `graph` to expand them through");
  let watched: string[];
  try {
    watched = namespaceWatches(exercises, graph);
  } catch (error) {
    throw new Error(`createDbSteps: \`exercises\` names ${messageOf(error)}`, { cause: error });
  }
  if (root === undefined || isAbsolute(root)) return undefined;
  return [...watched, `${root.replace(/\/+$/, "")}/**`];
}

/** The `forge db` rows: the schema digests as `static` rows; the lint, which reads the local database, the schema replay and the row-types check as `runtime` rows, behind the installed runtime. `forge` is the command that runs the CLI, `["forge"]` by default. Watching a relative `root` and every namespace `exercises` reaches through `graph`, else every change; a source file in `forge` runs them whole when its import closure changes. @public */
export function createDbSteps(
  options: { root?: string; forge?: readonly [string, ...string[]]; hint?: string; exercises?: readonly string[]; graph?: DeclaredGraph } = {},
): { static: [CommandStep]; runtime: [CommandStep, CommandStep, CommandStep] } {
  const forge = options.forge ?? ["forge"];
  const root = options.root === undefined ? [] : ["--root", options.root];
  const watches = watching(dbWatches(options.root, options.exercises, options.graph));
  const entries = forge.filter((arg) => SOURCE_ENTRY.test(arg)).map((arg) => `./${arg.replace(/^\.\//, "")}`);
  const traced = entries.length === 0 ? {} : { widen: (cwd: string) => importClosure(cwd, entries) };
  const requires = {
    tool: "workerd",
    probe: hasWorkerd,
    hint: options.hint ?? "run `bun install` — `wrangler` brings the workerd runtime with it",
  };
  return {
    static: [
      {
        label: "db:schema:digests",
        tail: 40,
        cmd: [...forge, "db", "schema", "check", ...root],
        stamp: installedForgeVersion,
        ...watches,
        ...traced,
      },
    ],
    runtime: [
      { label: "db:lint", tail: 40, cmd: [...forge, "db", "lint", ...root], requires, stamp: installedForgeVersion, ...watches, ...traced },
      {
        label: "db:schema",
        tail: 60,
        cmd: [...forge, "db", "schema", "check", "--replay", ...root],
        requires,
        stamp: installedForgeVersion,
        ...watches,
        ...traced,
      },
      {
        label: "db:types",
        tail: 40,
        cmd: [...forge, "db", "types", "--check", ...root],
        requires,
        stamp: installedForgeVersion,
        ...watches,
        ...traced,
      },
    ],
  };
}

/** Audits the `exports` map against what is on disk and what is published. @public */
export function createExportsStep(config: ExportsCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-exports", () => checkExports(config), options);
}

/** Diffs the observed cross-namespace imports against the declared graph. @public */
export function createNamespaceGraphStep(config: NamespaceGraphCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-namespace-graph", () => checkNamespaceGraph(config), options);
}

/** Diffs the files the assets pipeline writes to the asset root against the `run_worker_first` exclusions. @public */
export function createAssetRootStep(config: AssetRootCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-asset-root", () => checkAssetRoot(config), options);
}

/** Fails on any Worker config key whose default runs toward exposure being unstated, in the top level and every `env.*` block; requiring a *value* rather than statedness is opt-in via `require`. @public */
export function createExposureStep(config: ExposureCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-exposure", () => checkExposure(config), options, { watches: [config.workerConfig ?? "wrangler.jsonc"] });
}

/** Fails a Worker config whose `compatibility_flags` omits or contradicts the runtime posture, in the top level and every `env.*` block that states a set of its own. @public */
export function createCompatibilityStep(config: CompatibilityCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-compatibility", () => checkCompatibility(config), options, {
    watches: [...(config.workerConfigs ?? ["wrangler.jsonc"])],
  });
}

/** Checks every path the emitted assets manifest maps to exists under the served asset directory. @public */
export function createAssetManifestStep(config: AssetManifestCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-asset-manifest", (gateTier) => checkAssetManifest(config, gateTier), options);
}

/** Checks the built service worker against the inputs its build recorded, so a worker behind its sources fails before a test reads it. @public */
export function createServiceWorkerStep(config: ServiceWorkerCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-service-worker", (gateTier) => checkServiceWorker(config, gateTier), options);
}

/** Checks every CSS entry of the assets config imports the `sources.css` of each library namespace the app's source imports. @public */
export function createConsumerCssSourcesStep(config: ConsumerCssSourcesCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-consumer-css-sources", () => checkConsumerCssSources(config), options);
}

/** Checks every source module has a test beside it, so deleting one is loud rather than silent. @public */
export function createCoLocationStep(config: CoLocationCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-co-location", () => checkCoLocation(config), options, { watches: sourceWatches(config.sources) });
}

/** Checks every comment against the budget, so prose the code already states cannot accumulate unseen. @public */
export function createCommentBudgetStep(config: CommentBudgetCheckConfig, options: StepOptions = {}): CheckStep {
  // Under `coverTracked` a file anywhere can be the one left out, so no path list bounds the row.
  const watches = config.coverTracked === true ? undefined : sourceWatches(config.sources);
  return createCheckStep("validate-comment-budget", () => checkCommentBudget(config), options, watches === undefined ? {} : { watches });
}

/** Fails any row of the table `steps` returns that builds the library; called when the step runs, so the table declaring it can pass its own rows. @public */
export function createNoBuildStep(config: { steps: () => readonly Step[] }, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-no-build", () => checkNoBuild(config.steps()), options, {
    watches: ["config/steps.config.ts", "src/tooling/gate/**"],
  });
}

/** Checks that the published tarball carries no module only a test imports. @public */
export function createPackagingStep(config: PackagingCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-packaging", () => checkPackaging(config), options);
}

/** Checks that no server-rendered file imports the browser-only runtime. It declares no `watches`, since the tsconfig `extends` chain it reads has no bounding path list, so it runs on every change. @public */
export function createSsrBoundaryStep(config: SsrBoundaryCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-ssr-boundary", () => checkSsrBoundary(config), options);
}

/** Checks that nothing outside a guarded tree, save a named crossing, imports it at value. It declares no `watches`, since the tsconfig `extends` chain it reads has no bounding path list, so it runs on every change. @public */
export function createImportBoundaryStep(config: ImportBoundaryCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-import-boundary", () => checkImportBoundary(config), options);
}

/** Checks that no deployable module names a development entry or a dev-only module. @public */
export function createDevBoundaryStep(config: DevBoundaryCheckConfig, options: StepOptions = {}): CheckStep {
  const workerConfig = config.workerConfig === undefined ? ["wrangler.jsonc"] : config.workerConfig === null ? [] : [config.workerConfig];
  return createCheckStep("validate-dev-boundary", () => checkDevBoundary(config), options, {
    watches: [...sourceWatches(config.sources ?? ["src"]), ...workerConfig, "package.json"],
  });
}

/** Checks that no deploy reads an armed artifact or carries a development setting. It declares no `watches`, so it runs on every change; its `stamp` covers the gitignored `.env*` files, `WRANGLER_BUILD_CONDITIONS` and the build output it reads. @public */
export function createDeployUnarmedStep(config: DeployUnarmedCheckConfig, options: StepOptions = {}): CheckStep {
  return {
    ...createCheckStep("validate-deploy-unarmed", () => checkDeployUnarmed(config), options),
    stamp: (cwd) => {
      const root = resolve(cwd, config.root);
      // The armed marker and banner sit in gitignored build output that no tree hash sees, and which
      // paths the check reads is the config's answer, so the verdict itself is what the stamp records.
      const verdict = checkDeployUnarmed({ ...config, root }).findings;
      const secrets = digestSecretFiles(root, config.env ?? process.env);
      return createHash("sha256").update(JSON.stringify({ secrets, verdict })).digest("hex");
    },
  };
}

/** Bundles the deployed `main` and checks that no module in it is development code. @public */
export function createDevBundleStep(config: DevBundleCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-dev-bundle", () => checkDevBundle(config), options);
}

/** Holds each wrangler deployment's `secrets.required` and root selector vars to the app's secrets declaration. It declares no `watches`, so it runs on every change. @public */
export function createSecretsConfigStep(config: SecretsCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-secrets-config", () => checkSecretsConfig(config), options);
}

/** Refuses a file beside the wrangler config that holds secret values outside `.forge/secrets`, and a `.forge/secrets` file git tracks or does not ignore. Its `stamp` covers the gitignored files it reads there. @public */
export function createStraySecretFilesStep(config: SecretsCheckConfig, options: StepOptions = {}): CheckStep {
  return {
    ...createCheckStep("validate-stray-secret-files", () => checkStraySecretFiles(config), options),
    stamp: (cwd) => digestSecretFiles(resolve(cwd, config.root, dirname(config.workerConfig ?? "wrangler.jsonc"))),
  };
}

/** Refuses Worker-reachable source that imports or requires secret fixtures or tooling, directly, through `#imports` or tsconfig `paths`, or by package name, or names `.forge/secrets`. It declares no `watches`, so it runs on every change. @public */
export function createSecretsBoundaryStep(config: SecretsBoundaryCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-secrets-boundary", () => checkSecretsBoundary(config), options);
}

/** Holds every `config/*.config.ts` to one default export that calls an imported `define*` helper. @public */
export function createConfigFileStep(config: ConfigFileCheckConfig, options: StepOptions = {}): CheckStep {
  const scansProgram = (config.workerPrograms ?? (config.baseline === true ? ["tsconfig.json"] : [])).length > 0;
  if (scansProgram) return createCheckStep("validate-config-files", () => checkConfigFiles(config), options);
  const watches = [
    "config/**",
    ...(config.baseline === true
      ? [".oxlintrc.json*", ".oxfmtrc.json*", "tsconfig.json*", "tsconfig.node.json", ".gitignore", "tests/**", "playwright.config.ts"]
      : config.markdown === true
        ? [".oxfmtrc.json*"]
        : []),
    ...(config.nodeSubpaths === undefined ? [] : ["playwright.config.ts", "package.json"]),
  ];
  return createCheckStep("validate-config-files", () => checkConfigFiles(config), options, { watches });
}

/** Checks markdown against the house conventions, with a fixer for the mechanical rules. @public */
export function createMarkdownStep(config: MarkdownCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-markdown", () => checkMarkdown(config), options, {
    fix: () => repairMarkdown(config),
    watches: markdownWatches(config.sources ?? ["src"]),
  });
}

/** Checks every shipped `.tsx` file carries the runtime pragmas. @public */
export function createJsxStep(config: JsxCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-jsx", () => checkJsx(config), options, { watches: sourceWatches(config.sources ?? ["src"]) });
}

/** Checks every `triggered` menu popup is paired with the trigger it takes its name from. @public */
export function createMenuNamingStep(config: MenuNamingCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-menu-naming", () => checkMenuNaming(config), options, { watches: sourceWatches(config.sources ?? ["src"]) });
}

/** Checks every top-level browser spec block that reads an engine-computed value carries the `@cross-engine` tag. @public */
export function createCrossEngineTagsStep(config: CrossEngineTagsCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-cross-engine-tags", () => checkCrossEngineTags(config), options, {
    watches: sourceWatches(config.sources ?? ["src"]),
  });
}

/** Checks that no shipped module names a global only the repository's private type stubs declare. @public */
export function createStubGlobalsStep(config: StubGlobalsCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-stub-globals", () => checkStubGlobals(config), options, {
    watches: sourceWatches([...config.stubs, ...config.sources]),
  });
}

/** Fails an import of a package the root `package.json` does not declare. @public */
export function createDeclaredImportsStep(config: DeclaredImportsCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-declared-imports", () => checkDeclaredImports(config), options, {
    watches: [...sourceWatches(config.sources), "package.json", "tsconfig*.json"],
  });
}

const tailwindRequired = (): StepRequirement => ({ tool: "tailwindcss", probe: hasTailwind, hint: "run `bun add -d tailwindcss`" });

const esbuildRequired = (): StepRequirement => ({ tool: "esbuild", probe: hasEsbuild, hint: "run `bun add -d esbuild`" });

/** Measures every audited foreground/background pair against its contrast criterion. @public */
export function createContrastStep(config: ContrastCheckConfig, options: StepOptions = {}): CheckStep {
  const defaults = config.palettePath === undefined ? {} : { requires: tailwindRequired() };
  return createCheckStep("validate-contrast", () => checkContrast(config), options, defaults);
}

/** Fails an `opacity-*` that fades a class's text below full strength, unless a disabled variant or an audited alpha pair holds it. @public */
export function createFadedTextStep(config: FadedTextCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-faded-text", () => checkFadedText(config), options, { watches: sourceWatches(config.sources) });
}

/** Regenerates `cn`'s conflict table from the design system and fails on any drift from the committed copy. @public */
export function createClassGroupsStep(config: ClassGroupsCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-class-groups", () => checkClassGroups(config), options, {
    requires: tailwindRequired(),
    watches: [STYLESHEET_WATCHES, config.table],
  });
}

/** Regenerates the design-scale data forge's oxlint plugin reads and fails on any drift from the committed copy. @public */
export function createDesignScaleStep(config: DesignScaleCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-design-scale", () => checkDesignScale(config), options, {
    requires: tailwindRequired(),
    watches: [STYLESHEET_WATCHES, config.table],
  });
}

/** Re-encodes the committed ICC module from the profile beside it and fails on any drift. @public */
export function createIccProfileStep(config: IccProfileCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-icc-profile", () => checkIccProfile(config), options, { watches: [config.profile, config.module] });
}

/** Rebuilds a committed bundle under `label` and fails on any drift from its TypeScript source. @public */
export function createBundleStep(label: string, config: BundleCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep(label, () => checkBundle(config), options, { requires: esbuildRequired() });
}

/** Checks every `forge.node` export points `import` at a generated `.mjs`, and every `.mjs` export is listed there. @public */
export function createNodeExportsStep(config: NodeExportsCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-node-exports", () => checkNodeExports(config), options, { watches: ["package.json"] });
}

/** Checks no extensionless relative import reaches a `.mjs`, which Bun would load in place of the `.ts` source. @public */
export function createBundleShadowStep(config: BundleShadowCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-bundle-shadows", () => checkBundleShadows(config), options, { watches: sourceWatches(config.sources) });
}

/** Checks every class literal is a fixed point of `cn`, so sorting one cannot change what it renders. @public */
export function createClassOrderStep(config: ClassOrderCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-class-order", () => checkClassOrder(config), options, { watches: sourceWatches(config.sources) });
}

/** Checks every class token resolves to CSS, so a misspelled utility fails rather than rendering nothing. @public */
export function createClassTokensStep(config: ClassTokensCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-class-tokens", () => checkClassTokens(config), options, {
    requires: tailwindRequired(),
    watches: [...sourceWatches(config.sources), STYLESHEET_WATCHES],
  });
}

/** Checks automatic source detection is off and every class-declaring source file is named by an `@source`. @public */
export function createCssCoverageStep(config: CssCoverageCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-css-coverage", () => checkCssCoverage(config), options, {
    requires: tailwindRequired(),
    watches: [...sourceWatches(config.sources), STYLESHEET_WATCHES],
  });
}

/** Checks stylesheets and class literals for patterns the platform now expresses directly. @public */
export function createModernCssStep(config: ModernCssCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-modern-css", () => checkModernCss(config), options, { watches: sourceWatches(config.sources) });
}

/** Checks every class-bearing directory is reached by an `@source` directive. @public */
export function createCssSourcesStep(config: CssSourcesCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-css-sources", () => checkCssSources(config), options, {
    watches: sourceWatches([config.uiDir, config.cssDir, config.sourceDir, config.readme]),
  });
}

/** Checks no `@theme` token is declared in a namespace the utility vocabulary overloads. @public */
export function createCssTokensStep(config: CssTokensCheckConfig, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-css-tokens", () => checkCssTokens(config), options, {
    requires: tailwindRequired(),
    watches: [STYLESHEET_WATCHES],
  });
}
