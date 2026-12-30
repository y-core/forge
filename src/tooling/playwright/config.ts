import { dirname, join, resolve } from "node:path";
import process from "node:process";

import { devices } from "@playwright/test";

import { readDevOverride, readServedConfig, resolveDevProfile } from "../cf/dev/settings";
import { shellQuote } from "../cli/proc";
import { preloadNodeDomain } from "./node-domain";
import type { BrowserProject, CompatConnect, ProjectFields, ProjectUse, TestServer, TestServerOverride } from "./types";

export { enableLocalOrigins } from "./local-origins";
export { isPlaywrightProbe } from "./probe";
export { readPlaywrightServers } from "./servers";

export type {
  BrowserProject,
  CompatConnect,
  LocalOrigin,
  LocalOriginNetwork,
  LocalOriginsOptions,
  LocalWebServer,
  PlaywrightEnv,
  PlaywrightServers,
  ProjectFields,
  ProjectUse,
  TestServer,
  TestServerOverride,
} from "./types";

// Playwright loads the config in every worker before its browser connects. Loaded later, as wrangler loads it, node:domain's patched emit
// reads `domain` off Playwright's socks channel Proxy, gets a method stub, throws, and the tunnel's first request closes the browser.
preloadNodeDomain();

/** The project names `createBrowserStep`, `createCrossEngineStep` and `createWorkerdStep` pass to `--project`, and `createPlaywrightSetStep` accepts. @public */
export const PROJECTS = { chromium: "chromium", firefox: "firefox", webkit: "webkit", workerd: "workerd" } as const;

/** The Chromium project: `Desktop Chrome` on the full browser. @public */
export function createChromiumProject(use: ProjectUse = {}, fields: ProjectFields = {}): BrowserProject {
  return { name: PROJECTS.chromium, ...fields, use: { ...devices["Desktop Chrome"], channel: "chromium", ...use } };
}

/** The Firefox and WebKit projects on the compat server, or none when no compat server is named. @public */
export function createCrossEngineProjects(compat: CompatConnect | undefined, use: ProjectUse = {}, fields: ProjectFields = {}): BrowserProject[] {
  if (compat === undefined) return [];
  return [
    { name: PROJECTS.firefox, ...fields, use: { ...devices["Desktop Firefox"], ...use, connectOptions: compat } },
    { name: PROJECTS.webkit, ...fields, use: { ...devices["Desktop Safari"], ...use, connectOptions: compat } },
  ];
}

/** The workerd project over `tests/workerd/**\/*.workerd.ts`: a file's tests run one at a time in one worker and share its Worker, and files run side by side. @public */
export function createWorkerdProject(fields: ProjectFields = {}): BrowserProject {
  return { name: PROJECTS.workerd, testDir: "tests/workerd", testMatch: "**/*.workerd.ts", fullyParallel: false, ...fields };
}

function readProjectValues(argv: readonly string[], index: number): string[] {
  const arg = argv[index] ?? "";
  if (arg.startsWith("--project=")) return [arg.slice("--project=".length)];
  if (arg !== "--project") return [];
  const end = argv.findIndex((next, at) => at > index && next.startsWith("-"));
  const values = argv.slice(index + 1, end === -1 ? argv.length : end);
  return values.length === 0 ? [""] : values;
}

function selectsOnly(value: string, project: string): boolean {
  const name = value.toLocaleLowerCase();
  return !name.includes("*") && name === project.toLocaleLowerCase();
}

/** Whether `argv` selects the project named `project` and nothing else, reading every value Playwright's variadic `--project` takes and matching it as Playwright does; a `*` pattern answers false. @public */
export function isProjectOnlyRun(argv: readonly string[], project: string): boolean {
  const named = argv.flatMap((_arg, index) => readProjectValues(argv, index));
  return named.length > 0 && named.every((name) => selectsOnly(name, project));
}

/** Whether `argv` selects the workerd project and nothing else, reading every value Playwright's variadic `--project` takes. @public */
export function isWorkerdOnlyRun(argv: readonly string[]): boolean {
  return isProjectOnlyRun(argv, PROJECTS.workerd);
}

const TEST_SERVER_ARGS = "cf dev --tests";

/** Reads the server `forge cf dev --tests` starts, run by the `forge` that `flags.forgeRoot`, or else `root`, installs in its `node_modules/.bin`, from forge's tests profile, the `.forge/settings.json` under `root`, the wrangler config beside it and `flags`, which `command` passes as `--origin` and `--port`, throwing where `forge cf dev --tests` with those flags would refuse a flag, its config, settings, `dev` block, port or `env.test`. @public */
export function readTestServer(root: string = process.cwd(), flags: TestServerOverride = {}): TestServer {
  const checked = readDevOverride({ ip: undefined, port: flags.port === undefined ? undefined : String(flags.port), origin: flags.origin });
  if (!checked.ok) throw new Error(checked.error.join("\n"));
  const override = checked.data;
  const served = readServedConfig(root);
  if (!served.ok) throw new Error(served.error);
  const resolved = resolveDevProfile(dirname(served.data.path), served.data.config, "tests", override);
  if (!resolved.ok) throw new Error(resolved.error);
  const profile = resolved.data;
  const passed = [
    ...(override.origin === undefined ? [] : ["--origin", shellQuote(override.origin)]),
    ...(override.port === undefined ? [] : ["--port", String(override.port)]),
  ];
  return {
    command: [shellQuote(join(resolve(flags.forgeRoot ?? root), "node_modules", ".bin", "forge")), TEST_SERVER_ARGS, ...passed].join(" "),
    port: profile.port,
    baseURL: profile.origin,
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
  };
}
