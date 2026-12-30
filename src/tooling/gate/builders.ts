import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, matchesGlob, resolve } from "node:path";

import { importClosure } from "../assets/closure";
import { worktreeCommit, worktreeLatestTag } from "../cli/worktree";
import { checkAppBarrels } from "./checks/app-barrels";
import { checkAssetManifest } from "./checks/asset-manifest";
import { checkAssetRoot } from "./checks/asset-root";
import { checkBarrelDiscipline } from "./checks/barrel-discipline";
import { findBarrelTarget } from "./checks/barrel-parse";
import { checkBundle, checkNodeExports, hasEsbuild } from "./checks/bundle";
import { checkBundleShadows } from "./checks/bundle-shadow";
import { checkChangelogCoverage } from "./checks/changelog-coverage";
import { checkClassGroups } from "./checks/class-groups";
import { checkClassOrder } from "./checks/class-order";
import { checkClassTokens } from "./checks/class-tokens";
import { checkCoLocation } from "./checks/co-location";
import { checkCommentBudget, measureHelperSummaries, readCommentBudgetBaseline, tightenCommentBudgetBaseline } from "./checks/comment-budget";
import { checkCompatibility } from "./checks/compatibility";
import { checkConfigFiles } from "./checks/config-files";
import { checkConstantCasing } from "./checks/constant-casing";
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
import { checkDocSymbols } from "./checks/doc-symbols";
import { checkExports } from "./checks/exports";
import { checkExposure } from "./checks/exposure";
import { checkFadedText } from "./checks/faded-text";
import { checkFakeNames } from "./checks/fake-names";
import { checkIccProfile } from "./checks/icc-profile";
import { checkImportBoundary } from "./checks/import-boundary";
import { checkJsx } from "./checks/jsx";
import { checkMarkdown, fixMarkdown } from "./checks/markdown";
import { checkMenuNaming } from "./checks/menu-naming";
import { checkModernCss } from "./checks/modern-css";
import { checkNamespaceGraph } from "./checks/namespace-graph";
import { checkNoBuild } from "./checks/no-build";
import { checkPackaging } from "./checks/packaging";
import { playwrightServerStatus } from "./checks/playwright-server";
import { checkQueryBudget, DEFAULT_QUERY_BUDGET_MODULE } from "./checks/query-budget";
import { checkReachableFiles } from "./checks/reachable-files";
import { checkSecretsBoundary } from "./checks/secrets-boundary";
import { checkSecretsConfig } from "./checks/secrets-config";
import { checkServiceWorker } from "./checks/service-worker";
import { checkSsrBoundary } from "./checks/ssr-boundary";
import { checkStraySecretFiles } from "./checks/stray-secret-files";
import { checkStubGlobals } from "./checks/stub-globals";
import { checkTestImports } from "./checks/test-imports";
import type { AssetManifestCheckOptions } from "./checks/types";
import type { AssetRootCheckOptions } from "./checks/types";
import type { ChangelogCoverageCheckOptions } from "./checks/types";
import type { ServiceWorkerCheckOptions } from "./checks/types";
import type { BundleCheckOptions, BundleShadowCheckOptions, IccProfileCheckOptions, NodeExportsCheckOptions } from "./checks/types";
import type { ClassGroupsCheckOptions } from "./checks/types";
import type { ClassOrderCheckOptions } from "./checks/types";
import type { ClassTokensCheckOptions } from "./checks/types";
import type { CoLocationCheckOptions } from "./checks/types";
import type { CommentBudgetCheckOptions } from "./checks/types";
import type { ConfigFileCheckOptions } from "./checks/types";
import type { ConsumerCssSourcesCheckOptions } from "./checks/types";
import type { CompatibilityCheckOptions } from "./checks/types";
import type { ContrastCheckOptions } from "./checks/types";
import type { CrossEngineTagsCheckOptions } from "./checks/types";
import type { CssCoverageCheckOptions } from "./checks/types";
import type { CssSourcesCheckOptions } from "./checks/types";
import type { CssTokensCheckOptions } from "./checks/types";
import type { FadedTextCheckOptions } from "./checks/types";
import type { DesignScaleCheckOptions } from "./checks/types";
import type { DeclaredImportsCheckOptions, ReachableFilesCheckOptions, UnusedExportsCheckOptions } from "./checks/types";
import type { AppBarrelsCheckOptions } from "./checks/types";
import type { DeployUnarmedCheckOptions } from "./checks/types";
import type { DevBoundaryCheckOptions } from "./checks/types";
import type { DevBundleCheckOptions } from "./checks/types";
import type { DocSymbolsCheckOptions } from "./checks/types";
import type { BarrelDisciplineCheckOptions, ExportsCheckOptions } from "./checks/types";
import type { ExposureCheckOptions } from "./checks/types";
import type { ImportBoundaryCheckOptions } from "./checks/types";
import type { JsxCheckOptions } from "./checks/types";
import type { MarkdownCheckOptions } from "./checks/types";
import type { MenuNamingCheckOptions } from "./checks/types";
import type { SourceConventionCheckOptions, StubGlobalsCheckOptions, TestImportsCheckOptions } from "./checks/types";
import type { ModernCssCheckOptions } from "./checks/types";
import type { PackagingCheckOptions } from "./checks/types";
import type { NamespaceGraphCheckOptions } from "./checks/types";
import type { QueryBudgetCheckOptions } from "./checks/types";
import type { SsrBoundaryCheckOptions } from "./checks/types";
import type { SecretsBoundaryCheckOptions, SecretsCheckOptions } from "./checks/types";
import type { DeclaredGraph } from "./checks/types";
import { checkUnusedExports, measureUnusedExports, readUnusedExportsBaseline, tightenUnusedExportsBaseline } from "./checks/unused-exports";
import { hasWorkerd } from "./checks/workerd";
import { PLAYWRIGHT_RESULTS } from "./playwright-results";
import { checkRedProof, hasOxcParser } from "./red-proof/check";
import type { RedProofCheckOptions } from "./red-proof/types";
import { digestSecretFiles } from "./secret-file-stamp";
import type { BrowserProbes, CheckStep, CommandStep, EveryRunCheckStep, Step, StepRequirement } from "./types";
import type { PlaywrightStepOptions, SourceStepOptions, StepOptions } from "./types";

function resolveRequires(
  override: StepRequirement | readonly StepRequirement[] | null | undefined,
  fallback?: StepRequirement | readonly StepRequirement[],
): { requires: StepRequirement | readonly StepRequirement[] } | Record<string, never> {
  const resolved = override === undefined ? fallback : (override ?? undefined);
  return resolved === undefined ? {} : { requires: resolved };
}

function resolveWatches(
  override: readonly string[] | null | undefined,
  fallback?: readonly string[],
): { watches: readonly string[] } | Record<string, never> {
  const resolved = override === undefined ? fallback : (override ?? undefined);
  return resolved === undefined ? {} : { watches: resolved };
}

function resolveReleaseCarries(override: boolean | undefined, fallback = false): { releaseCarries: true } | Record<string, never> {
  return (override ?? fallback) ? { releaseCarries: true } : {};
}

function trimEntries(entries: readonly string[]): string[] {
  return entries.filter((entry) => !entry.startsWith("!")).map((entry) => entry.replace(/^\.\//, "").replace(/\/+$/, ""));
}

/** Globs covering each source entry and everything beneath it, `!` exclusions dropped so the list stays a superset. */
export function deriveSourceWatches(entries: readonly string[]): string[] {
  const globs = trimEntries(entries).flatMap((entry) => (entry === "." || entry === "" ? ["**"] : [entry, `${entry}/**`]));
  return [...new Set(globs)];
}

function deriveMarkdownWatches(entries: readonly string[]): string[] {
  const globs = trimEntries(entries).map((entry) => {
    if (entry === "." || entry === "") return "**/*.md";
    return entry.endsWith(".md") ? entry : `${entry}/**/*.md`;
  });
  return [...new Set(globs)];
}

const STYLESHEET_WATCHES = "**/*.css";

const LINT_CONFIG = ".oxlintrc.json";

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
    ...resolveRequires(options.requires, defaults.requires),
    ...resolveWatches(options.watches, defaults.watches),
    ...resolveReleaseCarries(options.releaseCarries),
  };
}

function createEveryRunStep(label: string, run: EveryRunCheckStep["run"], options: StepOptions): EveryRunCheckStep {
  return {
    label,
    run,
    everyRun: true,
    ...resolveRequires(options.requires),
    ...resolveWatches(options.watches),
    ...resolveReleaseCarries(options.releaseCarries),
  };
}

/** `bun check`. @public */
export function createTypecheckStep(options: StepOptions = {}): CommandStep {
  return {
    label: "typecheck",
    tail: 20,
    cmd: ["bun", "check", "--no-script", "--no-pretty"],
    ...resolveWatches(options.watches),
    ...resolveReleaseCarries(options.releaseCarries),
  };
}

/** `bun lint` over `sources` (default `src/`), with `--fix` as its fixer. @public */
export function createLintStep(options: SourceStepOptions = {}): CommandStep {
  const sources = options.sources ?? ["src/"];
  return {
    label: "lint",
    tail: 20,
    // `bun lint` exits 0 on a warning, so without this a green gate would not mean a clean tree.
    cmd: ["bun", "lint", "--no-script", "-c", LINT_CONFIG, "--max-warnings=0", ...sources],
    fix: ["bun", "lint", "--no-script", "-c", LINT_CONFIG, "--fix", ...sources],
    ...resolveWatches(options.watches, [...deriveSourceWatches(sources), ".oxlintrc*", ".eslintignore", ".gitignore"]),
    ...resolveReleaseCarries(options.releaseCarries),
  };
}

/** `bun fmt --check` over `sources` (default `src/`), with a bare `bun fmt` run as its fixer. @public */
export function createFormatStep(options: SourceStepOptions = {}): CommandStep {
  const sources = options.sources ?? ["src/"];
  return {
    label: "format",
    tail: 20,
    cmd: ["bun", "fmt", "--no-script", "--check", ...sources],
    fix: ["bun", "fmt", "--no-script", ...sources],
    ...resolveWatches(options.watches, [...deriveSourceWatches(sources), ".oxfmtrc*", ".prettierignore", ".gitignore"]),
    ...resolveReleaseCarries(options.releaseCarries),
  };
}

/** `bun lint --type-aware` over `sources` (default `src/`). @public */
export function createTypeAwareLintStep(options: SourceStepOptions = {}): CommandStep {
  const sources = options.sources ?? ["src/"];
  return {
    label: "lint:types",
    tail: 40,
    // The unused-directive check rides here, not on `lint`: this run is a superset, so it is the only
    // one that can tell a stale directive from one that only a type-aware rule redeems.
    cmd: [
      "bun",
      "lint",
      "--no-script",
      "-c",
      LINT_CONFIG,
      "--type-aware",
      "--max-warnings=0",
      "--report-unused-disable-directives-severity",
      "error",
      ...sources,
    ],
    ...resolveWatches(options.watches),
    ...resolveReleaseCarries(options.releaseCarries),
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
    ...resolveWatches(options.watches),
    ...resolveReleaseCarries(options.releaseCarries, true),
  };
}

/** Fails an alteration of the code changed since the nearest commit already proved that the nearest `bun test` files do not notice, and warns of some of the code it leaves unproved; altered code runs with this user's rights, and only its `process.kill` is held to its own run, not a `kill` command or a deletion. @public */
export function createRedProofStep(config: RedProofCheckOptions, options: StepOptions = {}): CheckStep {
  // To stderr, because `--json` owns stdout.
  const onProgress = (line: string): void => console.error(`red-proof: ${line}`);
  const marked = { ...options, releaseCarries: options.releaseCarries ?? true };
  const step = createCheckStep("red-proof", () => checkRedProof({ onProgress, ...config }), marked, {
    requires: { tool: "oxc-parser", probe: hasOxcParser, hint: "run `bun add -d oxc-parser`" },
    watches: deriveSourceWatches(config.sources),
  });
  return { ...step, judgesChange: true };
}

function playwrightClientVersion(): string {
  return (createRequire(import.meta.url)("@playwright/test/package.json") as { version: string }).version;
}

type ServerAnswer =
  | { state: "ready" }
  | { state: "unreachable"; reason: string }
  | { state: "mismatch"; server: string; client: string }
  | { state: "no-client"; reason: string }
  | { state: "bad-headers" };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseConnectHeaders(text: string | undefined): Record<string, string> | null {
  if (text === undefined) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  return entries.every(([, header]) => typeof header === "string") ? Object.fromEntries(entries) : null;
}

async function askServer(endpoint: string, probes: Pick<BrowserProbes, "env" | "clientVersion" | "serverStatus">): Promise<ServerAnswer> {
  let client: string;
  try {
    client = probes.clientVersion();
  } catch (error) {
    return { state: "no-client", reason: messageOf(error) };
  }
  const headers = parseConnectHeaders(probes.env.PW_TEST_CONNECT_HEADERS);
  if (headers === null) return { state: "bad-headers" };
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
      if (answer?.state === "bad-headers") {
        return '`PW_TEST_CONNECT_HEADERS` is not a JSON object of header strings; set it to one, such as `{"x-token":"…"}`, or unset it';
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
export function createBrowserRequirement(server: PlaywrightServer, probes: Partial<BrowserProbes> = {}): StepRequirement {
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

/** `playwright test --project=chromium` under node, behind the Playwright server, always run whole. @public */
export function createBrowserStep(options: PlaywrightStepOptions = {}): CommandStep {
  return {
    label: "test:browser",
    tail: 120,
    // The installed binary off `binDir`, never `bunx`, which falls back to installing from the registry.
    // Its shebang is node: under bun a dev server playwright spawns binds where a sandboxed browser cannot reach it.
    cmd: ["playwright", "test", "--project=chromium"],
    // The probe targets the server, not the `playwright` CLI: the CLI is a devDependency and always
    // present, so probing it would pass vacuously and let every spec fail at connect.
    ...resolveRequires(options.requires, options.requires === undefined ? createBrowserRequirement(PRIMARY_SERVER) : undefined),
    results: PLAYWRIGHT_RESULTS,
    ...resolveReleaseCarries(options.releaseCarries, true),
  };
}

/** `playwright test --project=firefox --project=webkit` on the compat server, always run whole. @public */
export function createCrossEngineStep(options: PlaywrightStepOptions = {}): CommandStep {
  return {
    label: "test:browser:cross-engine",
    tail: 120,
    cmd: ["playwright", "test", "--project=firefox", "--project=webkit"],
    ...resolveRequires(options.requires, options.requires === undefined ? createBrowserRequirement(COMPAT_SERVER) : undefined),
    results: PLAYWRIGHT_RESULTS,
    ...resolveReleaseCarries(options.releaseCarries, true),
  };
}

const OWN_BUILDER_PROJECTS = new Set(["chromium", "firefox", "webkit", "workerd"]);

const PROJECT_NAME = /^[a-z][a-z0-9-]*$/i;

const PLAYWRIGHT_TEMP_CACHES = ["playwright-transform-cache-*"];

/** The server requirement a project step answers unless `requires` replaces it; the preset's `integration` row adds an app's own after it. */
export function createProjectServerRequirement(): StepRequirement {
  return createBrowserRequirement(PRIMARY_SERVER);
}

/** `playwright test --project=<project>` under node, behind the Playwright server, always run whole; throws on a project with its own builder or a name that is not a plain identifier. @public */
export function createPlaywrightProjectStep(options: PlaywrightStepOptions & { project: string; label?: string }): CommandStep {
  const { project } = options;
  if (OWN_BUILDER_PROJECTS.has(project.toLowerCase())) {
    throw new Error(`createPlaywrightProjectStep: project "${project}" has its own builder; use it instead`);
  }
  if (!PROJECT_NAME.test(project)) {
    throw new Error(`createPlaywrightProjectStep: project "${project}" is not a plain identifier: a letter, then letters, digits or hyphens`);
  }
  return {
    label: options.label ?? `test:${project}`,
    tail: 120,
    cmd: ["playwright", "test", `--project=${project}`],
    ...resolveRequires(options.requires, options.requires === undefined ? createProjectServerRequirement() : undefined),
    results: PLAYWRIGHT_RESULTS,
    ...resolveReleaseCarries(options.releaseCarries, true),
  };
}

function createWorkerdRequirement(hint = "run `bun install` — `wrangler` brings the workerd runtime with it"): StepRequirement {
  // The probe targets the runtime, not the test runner: the `playwright` CLI is a devDependency and
  // always present, so probing it would pass vacuously and let every spec fail at harness start.
  return { tool: "workerd", probe: hasWorkerd, hint };
}

function createCompatServerRequirement(): StepRequirement {
  return createBrowserRequirement(COMPAT_SERVER);
}

const PROJECT_REQUIREMENTS = new Map<string, () => StepRequirement>([
  ["workerd", () => createWorkerdRequirement()],
  ["firefox", createCompatServerRequirement],
  ["webkit", createCompatServerRequirement],
]);

function createSetRequirements(projects: readonly string[]): StepRequirement[] {
  const builders = new Set(projects.map((project) => PROJECT_REQUIREMENTS.get(project.toLowerCase()) ?? createProjectServerRequirement));
  return [...builders].map((build) => build());
}

function assertProjectSet(projects: readonly string[]): void {
  if (projects.length === 0) throw new Error("createPlaywrightSetStep: `projects` is empty; name each project the row runs");
  const seen = new Set<string>();
  for (const project of projects) {
    if (!PROJECT_NAME.test(project)) {
      throw new Error(`createPlaywrightSetStep: project "${project}" is not a plain identifier: a letter, then letters, digits or hyphens`);
    }
    const name = project.toLowerCase();
    if (seen.has(name)) {
      throw new Error(`createPlaywrightSetStep: project "${project}" is named twice; name it once, since Playwright ignores letter case`);
    }
    seen.add(name);
  }
}

/** One `playwright test` under node over every project in `projects`, behind what each one needs, always run whole; throws on no project, one named twice in any letter case, or a name that is not a plain identifier. @public */
export function createPlaywrightSetStep(
  options: PlaywrightStepOptions & { projects: readonly string[]; label?: string; leavesNoTemp?: boolean },
): CommandStep {
  const { projects } = options;
  assertProjectSet(projects);
  return {
    label: options.label ?? `test:${projects.join("+")}`,
    tail: 120,
    cmd: ["playwright", "test", ...projects.map((project) => `--project=${project}`)],
    ...(options.leavesNoTemp === true ? { leavesNoTemp: true } : {}),
    tempCaches: PLAYWRIGHT_TEMP_CACHES,
    ...resolveRequires(options.requires, createSetRequirements(projects)),
    results: PLAYWRIGHT_RESULTS,
    ...resolveReleaseCarries(options.releaseCarries, true),
  };
}

/** `playwright test --project=workerd` over `sources` (default every spec the project matches), behind the workerd runtime, always run whole. @public */
export function createWorkerdStep(
  options: { hint?: string; leavesNoTemp?: boolean; sources?: readonly string[] } & PlaywrightStepOptions = {},
): CommandStep {
  return {
    label: "test:workerd",
    tail: 120,
    // Node, never bun: under bun `createTestHarness` loses the `cf` blob miniflare's own `undici` carries, and no request is ever answered.
    cmd: ["playwright", "test", "--project=workerd", ...(options.sources ?? [])],
    ...(options.leavesNoTemp === true ? { leavesNoTemp: true } : {}),
    tempCaches: PLAYWRIGHT_TEMP_CACHES,
    ...resolveRequires(options.requires, createWorkerdRequirement(options.hint)),
    ...resolveReleaseCarries(options.releaseCarries, true),
  };
}

/** Globs covering every namespace in `namespaces` and each one they reach through `graph`'s edges, primitives included; throws on a namespace the graph does not declare. */
export function deriveNamespaceWatches(namespaces: readonly string[], graph: DeclaredGraph): string[] {
  const declared = new Set([...Object.keys(graph.edges), ...Object.values(graph.edges).flatMap(Object.keys), ...graph.primitives, ...graph.leaf]);
  const unknown = namespaces.find((namespace) => !declared.has(namespace));
  if (unknown !== undefined) throw new Error(`"${unknown}", which the namespace graph does not declare`);
  const reached = new Set([...namespaces, ...graph.primitives]);
  for (const namespace of reached) for (const target of Object.keys(graph.edges[namespace] ?? {})) reached.add(target);
  return [...reached].sort().map((namespace) => `src/${namespace}/**`);
}

const SOURCE_ENTRY = /\.[cm]?[jt]sx?$/;

// warden-allow forge-peer-file-resolved — looks for the forge installed under the gate's root, as module resolution walks
const FORGE_MANIFEST = "node_modules/@y-core/forge/package.json";

function readInstalledForgeVersion(cwd: string): string | undefined {
  let dir = resolve(cwd);
  // Every ancestor, as module resolution walks, so a workspace that hoists forge still stamps it.
  while (!existsSync(join(dir, FORGE_MANIFEST)) && dirname(dir) !== dir) dir = dirname(dir);
  const path = join(dir, FORGE_MANIFEST);
  if (!existsSync(path)) return undefined;
  const { version } = JSON.parse(readFileSync(path, "utf-8")) as { version?: unknown };
  if (typeof version !== "string") throw new Error(`${FORGE_MANIFEST} names no version`);
  return version;
}

function deriveDbWatches(
  root: string | undefined,
  exercises: readonly string[] | undefined,
  graph: DeclaredGraph | undefined,
): string[] | undefined {
  if (exercises === undefined) return undefined;
  if (graph === undefined) throw new Error("createDbSteps: `exercises` names namespaces, so it needs the `graph` to expand them through");
  let watched: string[];
  try {
    watched = deriveNamespaceWatches(exercises, graph);
  } catch (error) {
    throw new Error(`createDbSteps: \`exercises\` names ${messageOf(error)}`, { cause: error });
  }
  if (root === undefined || isAbsolute(root)) return undefined;
  return [...watched, `${root.replace(/\/+$/, "")}/**`];
}

/** The `forge db` rows: the schema digests as a `static` row, and the lint, schema replay and row-types check as `runtime` rows behind the installed runtime, each stamped by the installed forge version. @public */
export function createDbSteps(
  options: { root?: string; forge?: readonly [string, ...string[]]; hint?: string; exercises?: readonly string[]; graph?: DeclaredGraph } = {},
): { static: [CommandStep]; runtime: [CommandStep, CommandStep, CommandStep] } {
  const forge = options.forge ?? ["forge"];
  const root = options.root === undefined ? [] : ["--root", options.root];
  const watches = resolveWatches(deriveDbWatches(options.root, options.exercises, options.graph));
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
        stamp: readInstalledForgeVersion,
        ...watches,
        ...traced,
      },
    ],
    runtime: [
      { label: "db:lint", tail: 40, cmd: [...forge, "db", "lint", ...root], requires, stamp: readInstalledForgeVersion, ...watches, ...traced },
      {
        label: "db:schema",
        tail: 60,
        cmd: [...forge, "db", "schema", "check", "--replay", ...root],
        requires,
        stamp: readInstalledForgeVersion,
        ...watches,
        ...traced,
      },
      {
        label: "db:types",
        tail: 40,
        cmd: [...forge, "db", "types", "--check", ...root],
        requires,
        stamp: readInstalledForgeVersion,
        ...watches,
        ...traced,
      },
    ],
  };
}

/** `sourceWatches` with the tests, and with the declaration `module` where no other glob covers it. */
export function deriveQueryBudgetWatches(sourceWatches: readonly string[], module: string): string[] {
  const watches = [...new Set([...sourceWatches, "tests/**"])];
  return watches.some((glob) => matchesGlob(module, glob)) ? watches : [...watches, module];
}

/** Measures each operation the declaration module names on a local D1, behind the installed runtime, and fails what breaks its query budget. @public */
export function createQueryBudgetStep(config: QueryBudgetCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("db:queries", () => checkQueryBudget(config), options, {
    requires: { tool: "workerd", probe: hasWorkerd, hint: "run `bun install` — `wrangler` brings the workerd runtime with it" },
    watches: deriveQueryBudgetWatches(["src/**"], config.module ?? DEFAULT_QUERY_BUDGET_MODULE),
  });
}

/** Audits the `exports` map against what is on disk and what is published. @public */
export function createExportsStep(config: ExportsCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-exports", () => checkExports(config), options);
}

/** Fails a `mod.ts` that re-exports outside its own namespace, exports a symbol twice, or is an unpublished barrel its importers skip. @public */
export function createBarrelDisciplineStep(config: BarrelDisciplineCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-barrel-discipline", () => checkBarrelDiscipline(config), options);
}

/** Fails each public name or subpath changed since `HEAD` that the changelog's `[Unreleased]` body does not name. @public */
export function createChangelogCoverageStep(config: ChangelogCoverageCheckOptions, options: StepOptions = {}): CheckStep {
  // No watches: it reads every `exports` target, of any name, and git's HEAD, which no path list bounds.
  return { ...createCheckStep("validate-changelog-coverage", () => checkChangelogCoverage(config), options), judgesChange: true };
}

/** Fails each verb-prefixed identifier a document cites that nothing exports, declares or exempts, stamped under `releaseTagPrefix` by the release tag it reads. @public */
export function createDocSymbolsStep(config: DocSymbolsCheckOptions, options: StepOptions = {}): CheckStep {
  const barrels = Object.values(config.exports).flatMap((entry) => findBarrelTarget(entry)?.replace(/^\.\//, "") ?? []);
  const step = createCheckStep("validate-doc-symbols", () => checkDocSymbols(config), options, {
    watches: [
      ...new Set([
        "package.json",
        ...barrels,
        ...deriveMarkdownWatches(config.docs),
        ...deriveSourceWatches(config.sources ?? []),
        ...(config.changelog === undefined ? [] : [config.changelog]),
      ]),
    ],
  });
  const { root, releaseTagPrefix } = config;
  if (releaseTagPrefix === undefined) return step;
  return {
    ...step,
    stamp: () => {
      const tag = worktreeLatestTag(root, releaseTagPrefix);
      return tag === undefined ? "none" : `${tag} ${worktreeCommit(root, `refs/tags/${tag}`)}`;
    },
  };
}

/** Diffs the observed cross-namespace imports against the declared graph. @public */
export function createNamespaceGraphStep(config: NamespaceGraphCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-namespace-graph", () => checkNamespaceGraph(config), options);
}

/** Diffs the files the assets pipeline writes to the asset root against the `run_worker_first` exclusions. @public */
export function createAssetRootStep(config: AssetRootCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-asset-root", () => checkAssetRoot(config), options);
}

/** Fails on any Worker config key whose default runs toward exposure being unstated, in the top level and every `env.*` block. @public */
export function createExposureStep(config: ExposureCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-exposure", () => checkExposure(config), options, { watches: [config.workerConfig ?? "wrangler.jsonc"] });
}

/** Fails a Worker config whose `compatibility_flags` omits or contradicts the runtime posture, in the top level and every `env.*` block that states a set of its own. @public */
export function createCompatibilityStep(config: CompatibilityCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-compatibility", () => checkCompatibility(config), options, {
    watches: [...(config.workerConfigs ?? ["wrangler.jsonc"])],
  });
}

/** Checks every path the emitted assets manifest maps to exists under the served asset directory, in every run, because git ignores both. @public */
export function createAssetManifestStep(config: AssetManifestCheckOptions, options: StepOptions = {}): EveryRunCheckStep {
  return createEveryRunStep("validate-asset-manifest", (gateTier) => checkAssetManifest(config, gateTier), options);
}

/** Checks the built service worker against the inputs its build recorded, in every run, because git ignores the build. @public */
export function createServiceWorkerStep(config: ServiceWorkerCheckOptions, options: StepOptions = {}): EveryRunCheckStep {
  return createEveryRunStep("validate-service-worker", (gateTier) => checkServiceWorker(config, gateTier), options);
}

/** Checks every CSS entry of the assets config imports the `sources.css` of each library namespace the app's source imports. @public */
export function createConsumerCssSourcesStep(config: ConsumerCssSourcesCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-consumer-css-sources", () => checkConsumerCssSources(config), options);
}

/** Checks every source module has a test beside it. @public */
export function createCoLocationStep(config: CoLocationCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-co-location", () => checkCoLocation(config), options, { watches: deriveSourceWatches(config.sources) });
}

/** Checks every comment against the budget. @public */
export function createCommentBudgetStep(config: CommentBudgetCheckOptions, options: StepOptions = {}): CheckStep {
  // Under `coverTracked` a file anywhere can be the one left out, so no path list bounds the row.
  const watches = config.coverTracked === true ? undefined : deriveSourceWatches(config.sources);
  const { baseline } = config;
  const fix =
    baseline === undefined
      ? undefined
      : (): void => {
          const current = readCommentBudgetBaseline(config.root, baseline);
          if (!current.ok) throw new Error(current.error);
          const { text, risen } = tightenCommentBudgetBaseline(current.data, measureHelperSummaries(config));
          writeFileSync(resolve(config.root, baseline), text, "utf-8");
          if (risen.length > 0) {
            throw new Error(
              `${risen.map((file) => `\`${file}\``).join(", ")} gained a \`//\` helper summary; the baseline only tightens — delete it`,
            );
          }
        };
  return createCheckStep("validate-comment-budget", () => checkCommentBudget(config), options, {
    ...(watches === undefined ? {} : { watches }),
    ...(fix === undefined ? {} : { fix }),
  });
}

/** Fails any row of the table `steps` returns, called when the step runs, that builds the library; it declares no `watches`, so it runs on every change. @public */
export function createNoBuildStep(config: { steps: () => readonly Step[] }, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-no-build", () => checkNoBuild(config.steps()), options);
}

/** Checks that the published tarball carries no module only a test imports. @public */
export function createPackagingStep(config: PackagingCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-packaging", () => checkPackaging(config), options);
}

/** Checks that no server-rendered file imports the browser-only runtime. @public */
export function createSsrBoundaryStep(config: SsrBoundaryCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-ssr-boundary", () => checkSsrBoundary(config), options);
}

/** Checks that nothing outside a guarded tree, save a named crossing, imports it at value. @public */
export function createImportBoundaryStep(config: ImportBoundaryCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-import-boundary", () => checkImportBoundary(config), options);
}

/** Checks that no deployable module names a development entry or a dev-only module. @public */
export function createDevBoundaryStep(config: DevBoundaryCheckOptions, options: StepOptions = {}): CheckStep {
  const workerConfig = config.workerConfig === undefined ? ["wrangler.jsonc"] : config.workerConfig === null ? [] : [config.workerConfig];
  return createCheckStep("validate-dev-boundary", () => checkDevBoundary(config), options, {
    watches: [...deriveSourceWatches(config.sources ?? ["src"]), ...workerConfig, "package.json"],
  });
}

/** Checks that no deploy reads an armed artifact or carries a development setting, stamped by the gitignored `.env*` files, `WRANGLER_BUILD_CONDITIONS` and build output it reads. @public */
export function createDeployUnarmedStep(config: DeployUnarmedCheckOptions, options: StepOptions = {}): CheckStep {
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
export function createDevBundleStep(config: DevBundleCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-dev-bundle", () => checkDevBundle(config), options);
}

/** Holds each wrangler deployment's `secrets.required` and root selector vars to the app's secrets declaration. @public */
export function createSecretsConfigStep(config: SecretsCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-secrets-config", () => checkSecretsConfig(config), options);
}

/** Refuses secret values beside the wrangler config outside `.forge/secrets`, and a `.forge/secrets` file git tracks or does not ignore, stamped by the gitignored files it reads. @public */
export function createStraySecretFilesStep(config: SecretsCheckOptions, options: StepOptions = {}): CheckStep {
  return {
    ...createCheckStep("validate-stray-secret-files", () => checkStraySecretFiles(config), options),
    stamp: (cwd) => digestSecretFiles(resolve(cwd, config.root, dirname(config.workerConfig ?? "wrangler.jsonc"))),
  };
}

/** Refuses Worker-reachable source that imports or requires secret fixtures or tooling by any route, or names `.forge/secrets`. @public */
export function createSecretsBoundaryStep(config: SecretsBoundaryCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-secrets-boundary", () => checkSecretsBoundary(config), options);
}

/** Refuses a `mod` or `index` module in an application's own source, which imports each symbol from the file that declares it. @public */
export function createAppBarrelsStep(config: AppBarrelsCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-app-barrels", () => checkAppBarrels(config), options, { watches: deriveSourceWatches(config.sources) });
}

/** Holds every `config/*.config.ts` to one named export, the call to an imported `define*` helper, named for it. @public */
export function createConfigFileStep(config: ConfigFileCheckOptions, options: StepOptions = {}): CheckStep {
  const scansProgram = (config.workerPrograms ?? (config.baseline === true ? ["tsconfig.json"] : [])).length > 0;
  if (scansProgram) return createCheckStep("validate-config-files", () => checkConfigFiles(config), options);
  const watches = [
    "config/**",
    ...(config.baseline === true
      ? [
          ".oxlintrc.json*",
          ".oxfmtrc.json*",
          "tsconfig.json*",
          "tsconfig.node.json",
          "tsconfig.config.json*",
          ".gitignore",
          "tests/**",
          "scripts/**",
          "playwright.config.ts",
        ]
      : config.markdown === true
        ? [".oxfmtrc.json*"]
        : []),
    ...(config.nodeSubpaths === undefined ? [] : ["playwright.config.ts", "package.json"]),
  ];
  return createCheckStep("validate-config-files", () => checkConfigFiles(config), options, { watches });
}

/** Checks markdown against the house conventions, with a fixer for the mechanical rules. @public */
export function createMarkdownStep(config: MarkdownCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-markdown", () => checkMarkdown(config), options, {
    fix: () => fixMarkdown(config),
    watches: deriveMarkdownWatches(config.sources ?? ["src"]),
  });
}

/** Checks every shipped `.tsx` file carries the runtime pragmas. @public */
export function createJsxStep(config: JsxCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-jsx", () => checkJsx(config), options, { watches: deriveSourceWatches(config.sources ?? ["src"]) });
}

/** Checks every `triggered` menu popup is paired with the trigger it takes its name from. @public */
export function createMenuNamingStep(config: MenuNamingCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-menu-naming", () => checkMenuNaming(config), options, {
    watches: deriveSourceWatches(config.sources ?? ["src"]),
  });
}

/** Checks every top-level browser spec block that reads an engine-computed value carries the `@cross-engine` tag. @public */
export function createCrossEngineTagsStep(config: CrossEngineTagsCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-cross-engine-tags", () => checkCrossEngineTags(config), options, {
    watches: deriveSourceWatches(config.sources ?? ["src"]),
  });
}

/** Checks that no spec imports a barrel other than its own. @public */
export function createTestImportsStep(config: TestImportsCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-test-imports", () => checkTestImports(config), options, { watches: deriveSourceWatches(config.sources) });
}

/** Checks that no module-level SCREAMING_SNAKE `const` holds a function or a value built by a call. @public */
export function createConstantCasingStep(config: SourceConventionCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-constant-casing", () => checkConstantCasing(config), options, { watches: deriveSourceWatches(config.sources) });
}

/** Checks that every fake a spec or fixture makes comes from a `createFake*` factory. @public */
export function createFakeNamesStep(config: SourceConventionCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-fake-names", () => checkFakeNames(config), options, { watches: deriveSourceWatches(config.sources) });
}

/** Checks that no shipped module names a global only the repository's private type stubs declare. @public */
export function createStubGlobalsStep(config: StubGlobalsCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-stub-globals", () => checkStubGlobals(config), options, {
    watches: deriveSourceWatches([...config.stubs, ...config.sources]),
  });
}

/** Fails an import of a package the root `package.json` does not declare. @public */
export function createDeclaredImportsStep(config: DeclaredImportsCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-declared-imports", () => checkDeclaredImports(config), options, {
    watches: [...deriveSourceWatches(config.sources), "package.json", "tsconfig*.json"],
  });
}

/** Fails a source file no declared entry point reaches: the package manifests, worker configs, lint plugins, config loaders, tests, Playwright projects and tsconfig programs. @public */
export function createReachableFilesStep(config: ReachableFilesCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-reachable-files", () => checkReachableFiles(config), options, {
    watches: [
      ...deriveSourceWatches(config.sources),
      "package.json",
      "tsconfig*.json",
      ".oxlintrc.json",
      "wrangler.json*",
      "wrangler.toml",
      ...(config.playwrightConfigs ?? ["playwright.config.ts"]),
    ],
  });
}

/** Fails an export no other scanned module imports, beyond what its baseline holds; its fixer writes every unused export to an absent baseline and only narrows one that exists. @public */
export function createUnusedExportsStep(config: UnusedExportsCheckOptions, options: StepOptions = {}): CheckStep {
  const { baseline } = config;
  const fix =
    baseline === undefined
      ? undefined
      : (): void => {
          const current = readUnusedExportsBaseline(config.root, baseline);
          if (!current.ok) throw new Error(current.error);
          const measured = measureUnusedExports(config);
          if (!measured.ok) throw new Error(measured.error.message);
          const { text, risen } = tightenUnusedExportsBaseline(current.data, measured.data);
          writeFileSync(resolve(config.root, baseline), text, "utf-8");
          const formatted = spawnSync("bun", ["fmt", "--no-script", baseline], { cwd: config.root, encoding: "utf-8" });
          if (formatted.status !== 0)
            throw new Error(`\`bun fmt ${baseline}\` failed after writing the baseline: ${formatted.stderr || formatted.stdout}`);
          if (risen.length > 0) {
            throw new Error(
              `${risen.map((entry) => `\`${entry.file}\` \`${entry.name}\``).join(", ")} became unused exports; the baseline only tightens — use, unexport or delete each`,
            );
          }
        };
  return createCheckStep("validate-unused-exports", () => checkUnusedExports(config), options, {
    watches: [
      ...deriveSourceWatches(config.sources),
      ...(baseline === undefined || !existsSync(resolve(config.root, baseline)) ? [] : [baseline]),
      config.lintConfig ?? ".oxlintrc.json",
      "package.json",
      "tsconfig*.json",
    ],
    ...(fix === undefined ? {} : { fix }),
  });
}

const tailwindRequired = (): StepRequirement => ({ tool: "tailwindcss", probe: hasTailwind, hint: "run `bun add -d tailwindcss`" });

const esbuildRequired = (): StepRequirement => ({ tool: "esbuild", probe: hasEsbuild, hint: "run `bun add -d esbuild`" });

/** Measures every audited foreground/background pair against its contrast criterion. @public */
export function createContrastStep(config: ContrastCheckOptions, options: StepOptions = {}): CheckStep {
  const defaults = config.palettePath === undefined ? {} : { requires: tailwindRequired() };
  return createCheckStep("validate-contrast", () => checkContrast(config), options, defaults);
}

/** Fails an `opacity-*` that fades a class's text below full strength, unless a disabled variant or an audited alpha pair holds it. @public */
export function createFadedTextStep(config: FadedTextCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-faded-text", () => checkFadedText(config), options, { watches: deriveSourceWatches(config.sources) });
}

/** Regenerates `cn`'s conflict table from the design system and fails on any drift from the committed copy. @public */
export function createClassGroupsStep(config: ClassGroupsCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-class-groups", () => checkClassGroups(config), options, {
    requires: tailwindRequired(),
    watches: [STYLESHEET_WATCHES, config.table],
  });
}

/** Regenerates the design-scale data forge's lint plugin reads and fails on any drift from the committed copy. @public */
export function createDesignScaleStep(config: DesignScaleCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-design-scale", () => checkDesignScale(config), options, {
    requires: tailwindRequired(),
    watches: [STYLESHEET_WATCHES, config.table],
  });
}

/** Re-encodes the committed ICC module from the profile beside it and fails on any drift. @internal */
export function createIccProfileStep(config: IccProfileCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-icc-profile", () => checkIccProfile(config), options, { watches: [config.profile, config.module] });
}

/** Rebuilds a committed bundle under `label` and fails on any drift from its TypeScript source. @public */
export function createBundleStep(label: string, config: BundleCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep(label, () => checkBundle(config), options, { requires: esbuildRequired() });
}

/** Checks every `forge.node` export points `import` at a generated `.mjs`, and every `.mjs` export is listed there. @public */
export function createNodeExportsStep(config: NodeExportsCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-node-exports", () => checkNodeExports(config), options, { watches: ["package.json"] });
}

/** Checks no extensionless relative import reaches a `.mjs`, which Bun would load in place of the `.ts` source. @public */
export function createBundleShadowStep(config: BundleShadowCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-bundle-shadows", () => checkBundleShadows(config), options, { watches: deriveSourceWatches(config.sources) });
}

/** Checks every class literal is a fixed point of `cn`. @public */
export function createClassOrderStep(config: ClassOrderCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-class-order", () => checkClassOrder(config), options, { watches: deriveSourceWatches(config.sources) });
}

/** Checks no class token near-misses a declared utility while producing no CSS, and no class fragment ends in a variant. @public */
export function createClassTokensStep(config: ClassTokensCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-class-tokens", () => checkClassTokens(config), options, {
    requires: tailwindRequired(),
    watches: [...deriveSourceWatches(config.sources), STYLESHEET_WATCHES],
  });
}

/** Checks automatic source detection is off and every source file that names a class is covered by an `@source`. @public */
export function createCssCoverageStep(config: CssCoverageCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-css-coverage", () => checkCssCoverage(config), options, {
    requires: tailwindRequired(),
    watches: [...deriveSourceWatches(config.sources), STYLESHEET_WATCHES],
  });
}

/** Checks stylesheets and class literals for patterns the platform now expresses directly. @public */
export function createModernCssStep(config: ModernCssCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-modern-css", () => checkModernCss(config), options, { watches: deriveSourceWatches(config.sources) });
}

/** Checks every class-bearing directory is reached by an `@source` directive. @public */
export function createCssSourcesStep(config: CssSourcesCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-css-sources", () => checkCssSources(config), options, {
    watches: deriveSourceWatches([config.uiDir, config.cssDir, config.sourceDir, config.readme]),
  });
}

/** Checks no `@theme` token is declared in a namespace the utility vocabulary overloads. @public */
export function createCssTokensStep(config: CssTokensCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-css-tokens", () => checkCssTokens(config), options, {
    requires: tailwindRequired(),
    watches: [STYLESHEET_WATCHES],
  });
}
