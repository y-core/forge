import process from "node:process";

import { devices } from "@playwright/test";

import { buildDevProfile, describeDevSettingsProblem, readDevSettings } from "../cf/dev/settings";
import type { BrowserProject, CompatConnect, PlaywrightEnv, PlaywrightServers, ProjectFields, ProjectUse, TestServer } from "./types";

export type { BrowserProject, CompatConnect, PlaywrightEnv, PlaywrightServers, ProjectFields, ProjectUse, TestServer } from "./types";

/** The project names `createBrowserStep`, `createCrossEngineStep` and `createWorkerdStep` pass to `--project`. @public */
export const PROJECTS = { chromium: "chromium", firefox: "firefox", webkit: "webkit", workerd: "workerd" } as const;

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function parseHeaders(raw: string): Record<string, string> {
  const parsed = parseJson(raw);
  const valid =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Object.values(parsed).every((value) => typeof value === "string");
  if (!valid) throw new Error("PW_TEST_CONNECT_HEADERS must be a JSON object of header names to string values");
  return parsed as Record<string, string>;
}

/** Reads the primary and compat Playwright servers off `env`, throwing on a setting Playwright could not connect with. @public */
export function readPlaywrightServers(env: PlaywrightEnv): PlaywrightServers {
  if (!env["PW_TEST_CONNECT_WS_ENDPOINT"]) {
    throw new Error("PW_TEST_CONNECT_WS_ENDPOINT is unset; set it to the Playwright container's ws:// URL");
  }
  const maxClients = Number(env["PLAYWRIGHT_SERVER_MAX_CLIENTS"]);
  if (!Number.isInteger(maxClients) || maxClients < 1) {
    throw new Error("PLAYWRIGHT_SERVER_MAX_CLIENTS must be the Playwright container's --max-clients, a positive integer");
  }

  const wsEndpoint = env["PLAYWRIGHT_COMPAT_WS_ENDPOINT"];
  if (!wsEndpoint) return { maxClients, compat: undefined };
  const exposeNetwork = env["PW_TEST_CONNECT_EXPOSE_NETWORK"];
  const headers = env["PW_TEST_CONNECT_HEADERS"];
  const compat: CompatConnect = { wsEndpoint, ...(exposeNetwork ? { exposeNetwork } : {}), ...(headers ? { headers: parseHeaders(headers) } : {}) };
  return { maxClients, compat };
}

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

/** Whether `argv` selects the workerd project and nothing else, reading every value Playwright's variadic `--project` takes. @public */
export function isWorkerdOnlyRun(argv: readonly string[]): boolean {
  const named = argv.flatMap((_arg, index) => readProjectValues(argv, index));
  return named.length > 0 && named.every((name) => name === PROJECTS.workerd);
}

const TEST_SERVER_COMMAND = "forge cf dev --tests";

/** Reads the server `forge cf dev --tests` starts, from forge's tests profile and the `.forge/settings.json` under `root`, throwing on a settings file `forge cf dev` would refuse. @public */
export function readTestServer(root: string = process.cwd()): TestServer {
  const settings = readDevSettings(root);
  if (!settings.ok) throw new Error(describeDevSettingsProblem(settings.error));
  const profile = buildDevProfile("tests", settings.data);
  return { command: TEST_SERVER_COMMAND, port: profile.port, baseURL: profile.origin, ignoreHTTPSErrors: true };
}
