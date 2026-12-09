// Generated from src/tooling/playwright/config.ts by `bun run gen:bundles` — do not edit.

// src/tooling/playwright/config.ts
import process from "node:process";
import { devices } from "@playwright/test";

// src/tooling/cf/dev/settings.ts
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

// src/result/result.ts
function ok(data) {
  return { ok: true, data };
}
function err(error) {
  return { ok: false, error };
}

// src/validation/validation.ts
import * as v from "valibot";

// src/tooling/cf/dev/settings.ts
var DEV_SETTINGS_FILE = ".forge/settings.json";
var LOCAL_PROTOCOL = "https";
var BINDING_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
var IPV4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
var ANY_ADDRESS = "0.0.0.0";
var LOOPBACK = "127.0.0.1";
var DEFAULTS = {
  dev: { env: "dev", ip: LOOPBACK, port: 8787, liveReload: true, interactive: true, persistTo: ".wrangler/state", clearState: false },
  tests: { env: "dev", ip: LOOPBACK, port: 8788, liveReload: false, interactive: false, persistTo: ".wrangler/test-state", clearState: true }
};
function isHttpsOrigin(value) {
  if (/[?#]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === `${LOCAL_PROTOCOL}:` && url.username === "" && url.password === "" && url.pathname === "/";
}
function pathSegments(path) {
  return normalize(path).split(/[\\/]/).filter((part) => part !== "" && part !== ".");
}
function isStateDirectory(path) {
  if (isAbsolute(path)) return false;
  const parts = pathSegments(path);
  return parts.length >= 2 && parts[0] === ".wrangler" && !parts.includes("..");
}
function sharesDirectory(a, b) {
  const [shorter, longer] = [pathSegments(a), pathSegments(b)].sort((x, y) => x.length - y.length);
  return shorter.every((part, at) => longer[at] === part);
}
var notArray = (schema) => v.pipe(
  v.unknown(),
  v.check((value) => !Array.isArray(value)),
  schema
);
var SectionSchema = notArray(
  v.strictObject({
    env: v.optional(v.pipe(v.string(), v.minLength(1))),
    port: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535))),
    ip: v.optional(
      v.pipe(
        v.string(),
        v.check((ip) => ip === "localhost" || IPV4.test(ip))
      )
    ),
    liveReload: v.optional(v.boolean()),
    persistTo: v.optional(v.pipe(v.string(), v.check(isStateDirectory))),
    with: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
    vars: v.optional(notArray(v.record(v.pipe(v.string(), v.regex(BINDING_NAME)), v.string()))),
    origin: v.optional(
      v.pipe(
        v.string(),
        v.check(isHttpsOrigin),
        v.transform((origin) => new URL(origin).origin)
      )
    )
  })
);
var DevSettingsSchema = notArray(
  v.strictObject({ dev: v.optional(SectionSchema), tests: v.optional(SectionSchema) })
);
var PHRASES = {
  env: "must be a non-empty string naming a wrangler environment",
  port: "must be a whole number from 1 to 65535",
  ip: "must be an IPv4 address or `localhost`",
  liveReload: "must be `true` or `false`",
  persistTo: "must be a relative path inside `.wrangler/`",
  with: "must be a list of paths to wrangler configs",
  vars: "must be an object of var names to string values",
  origin: "must be an https origin, with no path, query, fragment or userinfo"
};
function describeIssue(issue) {
  const path = issue.path ?? [];
  const keys = path.map((item) => String(item.key));
  const at = `\`${keys.join(".")}\``;
  if (path.at(-1)?.origin === "key")
    return issue.type === "strict_object" ? `${at} is not a setting forge cf dev reads` : `${at} is not a binding name`;
  if (keys.length === 0) return "the file must be a JSON object whose keys are `dev` and `tests`";
  if (keys.length === 1) return `${at} must be an object of settings`;
  if (keys[1] === "vars" && keys.length === 3) return `${at} must be a string`;
  return `${at} ${PHRASES[keys[1] ?? ""] ?? "is not valid"}`;
}
function readDevSettings(configDir) {
  const path = join(configDir, DEV_SETTINGS_FILE);
  if (!existsSync(path)) return ok({});
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return err({ kind: "unreadable" });
  }
  const result = v.safeParse(DevSettingsSchema, parsed);
  if (!result.success) return err({ kind: "invalid", issues: result.issues.map(describeIssue) });
  const devState = result.output.dev?.persistTo ?? DEFAULTS.dev.persistTo;
  const testsState = result.output.tests?.persistTo ?? DEFAULTS.tests.persistTo;
  if (sharesDirectory(devState, testsState)) {
    return err({
      kind: "invalid",
      issues: ["`tests.persistTo` shares a directory with `dev`'s state, which `forge cf dev --tests` clears at start"]
    });
  }
  return ok(result.output);
}
function describeDevSettingsProblem(problem) {
  if (problem.kind === "unreadable") return `\`${DEV_SETTINGS_FILE}\` cannot be read as JSON: fix it, or delete it to serve forge's defaults`;
  return [
    `\`${DEV_SETTINGS_FILE}\` holds settings forge cf dev cannot use:`,
    ...problem.issues.map((issue) => `  ${issue}`),
    "fix them, or delete the file to serve forge's defaults"
  ].join("\n");
}
function buildDevProfile(name, settings) {
  const section = settings[name] ?? {};
  const base = DEFAULTS[name];
  const ip = section.ip ?? base.ip;
  const port = section.port ?? base.port;
  return {
    name,
    env: section.env ?? base.env,
    ip,
    port,
    liveReload: section.liveReload ?? base.liveReload,
    interactive: base.interactive,
    persistTo: section.persistTo ?? base.persistTo,
    clearState: base.clearState,
    with: section.with ?? [],
    vars: section.vars ?? {},
    origin: section.origin ?? `${LOCAL_PROTOCOL}://${ip === ANY_ADDRESS ? LOOPBACK : ip}:${port}`
  };
}

// src/tooling/playwright/config.ts
var PROJECTS = { chromium: "chromium", firefox: "firefox", webkit: "webkit", workerd: "workerd" };
function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return void 0;
  }
}
function parseHeaders(raw) {
  const parsed = parseJson(raw);
  const valid = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Object.values(parsed).every((value) => typeof value === "string");
  if (!valid) throw new Error("PW_TEST_CONNECT_HEADERS must be a JSON object of header names to string values");
  return parsed;
}
function readPlaywrightServers(env) {
  if (!env["PW_TEST_CONNECT_WS_ENDPOINT"]) {
    throw new Error("PW_TEST_CONNECT_WS_ENDPOINT is unset; set it to the Playwright container's ws:// URL");
  }
  const maxClients = Number(env["PLAYWRIGHT_SERVER_MAX_CLIENTS"]);
  if (!Number.isInteger(maxClients) || maxClients < 1) {
    throw new Error("PLAYWRIGHT_SERVER_MAX_CLIENTS must be the Playwright container's --max-clients, a positive integer");
  }
  const wsEndpoint = env["PLAYWRIGHT_COMPAT_WS_ENDPOINT"];
  if (!wsEndpoint) return { maxClients, compat: void 0 };
  const exposeNetwork = env["PW_TEST_CONNECT_EXPOSE_NETWORK"];
  const headers = env["PW_TEST_CONNECT_HEADERS"];
  const compat = { wsEndpoint, ...exposeNetwork ? { exposeNetwork } : {}, ...headers ? { headers: parseHeaders(headers) } : {} };
  return { maxClients, compat };
}
function createChromiumProject(use = {}, fields = {}) {
  return { name: PROJECTS.chromium, ...fields, use: { ...devices["Desktop Chrome"], channel: "chromium", ...use } };
}
function createCrossEngineProjects(compat, use = {}, fields = {}) {
  if (compat === void 0) return [];
  return [
    { name: PROJECTS.firefox, ...fields, use: { ...devices["Desktop Firefox"], ...use, connectOptions: compat } },
    { name: PROJECTS.webkit, ...fields, use: { ...devices["Desktop Safari"], ...use, connectOptions: compat } }
  ];
}
function createWorkerdProject(fields = {}) {
  return { name: PROJECTS.workerd, testDir: "tests/workerd", testMatch: "**/*.workerd.ts", fullyParallel: false, ...fields };
}
function readProjectValues(argv, index) {
  const arg = argv[index] ?? "";
  if (arg.startsWith("--project=")) return [arg.slice("--project=".length)];
  if (arg !== "--project") return [];
  const end = argv.findIndex((next, at) => at > index && next.startsWith("-"));
  const values = argv.slice(index + 1, end === -1 ? argv.length : end);
  return values.length === 0 ? [""] : values;
}
function isWorkerdOnlyRun(argv) {
  const named = argv.flatMap((_arg, index) => readProjectValues(argv, index));
  return named.length > 0 && named.every((name) => name === PROJECTS.workerd);
}
var TEST_SERVER_COMMAND = "forge cf dev --tests";
function readTestServer(root = process.cwd()) {
  const settings = readDevSettings(root);
  if (!settings.ok) throw new Error(describeDevSettingsProblem(settings.error));
  const profile = buildDevProfile("tests", settings.data);
  return { command: TEST_SERVER_COMMAND, port: profile.port, baseURL: profile.origin, ignoreHTTPSErrors: true };
}
export {
  PROJECTS,
  createChromiumProject,
  createCrossEngineProjects,
  createWorkerdProject,
  isWorkerdOnlyRun,
  readPlaywrightServers,
  readTestServer
};
