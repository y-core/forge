// Generated from src/tooling/playwright/config.ts by `bun run gen:bundles` — do not edit.

// src/tooling/playwright/config.ts
import { join as join3, resolve } from "node:path";
import process3 from "node:process";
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

// src/tooling/cf/config/environment.ts
var ENVIRONMENT_INHERITANCE = {
  name: "suffixed",
  account_id: "inherited",
  compatibility_date: "inherited",
  compatibility_flags: "inherited",
  main: "inherited",
  assets: "inherited",
  workers_dev: "inherited",
  preview_urls: "inherited",
  route: "inherited",
  routes: "inherited",
  build: "inherited",
  rules: "inherited",
  alias: "top-level",
  define: "not-inherited",
  d1_databases: "not-inherited",
  r2_buckets: "not-inherited",
  workflows: "not-inherited",
  vars: "not-inherited",
  secrets: "not-inherited"
};
var deploymentKeys = Object.keys(ENVIRONMENT_INHERITANCE);
var DEV_ENVIRONMENT = "dev";
var TEST_ENVIRONMENT = "test";

// src/tooling/cf/dev/settings.ts
var DEV_SETTINGS_FILE = ".forge/settings.json";
var LOCAL_PROTOCOL = "https";
var BINDING_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
var IPV4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
var ANY_ADDRESS = "0.0.0.0";
var LOOPBACK = "127.0.0.1";
var MAX_PORT = 65535;
var DEFAULTS = {
  dev: { env: DEV_ENVIRONMENT, ip: LOOPBACK, port: 8787, liveReload: true, interactive: true, persistTo: ".wrangler/state", clearState: false },
  tests: {
    env: TEST_ENVIRONMENT,
    ip: LOOPBACK,
    port: 8788,
    liveReload: false,
    interactive: false,
    persistTo: ".wrangler/test-state",
    clearState: true
  }
};
function isServableIp(ip) {
  return ip === "localhost" || IPV4.test(ip);
}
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
var ProfileSectionShape = {
  port: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_PORT))),
  ip: v.optional(v.pipe(v.string(), v.check(isServableIp))),
  liveReload: v.optional(v.boolean()),
  persistTo: v.optional(v.pipe(v.string(), v.check(isStateDirectory))),
  with: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
  origin: v.optional(
    v.pipe(
      v.string(),
      v.check(isHttpsOrigin),
      v.transform((origin) => new URL(origin).origin)
    )
  )
};
var DevSectionSchema = notArray(
  v.strictObject({
    ...ProfileSectionShape,
    env: v.optional(v.pipe(v.string(), v.minLength(1))),
    vars: v.optional(notArray(v.record(v.pipe(v.string(), v.regex(BINDING_NAME)), v.string())))
  })
);
var TestsSectionSchema = notArray(v.strictObject(ProfileSectionShape));
var DevSettingsSchema = notArray(
  v.strictObject({ dev: v.optional(DevSectionSchema), tests: v.optional(TestsSectionSchema) })
);
var DEV_ONLY_KEYS = /* @__PURE__ */ new Map([
  [
    "env",
    "`tests.env` is not a setting: `forge cf dev --tests` serves `env.test` alone, so declare what a test run needs there in the wrangler config"
  ],
  [
    "vars",
    "`tests.vars` is not a setting: declare each var a test run needs under `env.test.vars` in the wrangler config, where every checkout and CI reads it"
  ]
]);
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
  if (path.at(-1)?.origin === "key") {
    const devOnly = keys.length === 2 && keys[0] === "tests" ? DEV_ONLY_KEYS.get(keys[1] ?? "") : void 0;
    if (devOnly !== void 0) return devOnly;
    return issue.type === "strict_object" ? `${at} is not a setting forge cf dev reads` : `${at} is not a binding name`;
  }
  if (keys.length === 0) return "the file must be a JSON object whose keys are `dev` and `tests`";
  if (keys.length === 1) return `${at} must be an object of settings`;
  if (keys[1] === "vars" && keys.length === 3) return `${at} must be a string`;
  return `${at} ${PHRASES[keys[1] ?? ""] ?? "is not valid"}`;
}
function readSettingsFile(configDir) {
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
function resolvePort(name, settings, flagPorts) {
  const flag = flagPorts[name];
  if (flag !== void 0) return { port: flag, source: "flag" };
  const file = settings[name]?.port;
  if (file !== void 0) return { port: file, source: "file" };
  return { port: DEFAULTS[name].port, source: "default" };
}
function readDevSettings(configDir, flagPorts = {}) {
  const settings = readSettingsFile(configDir);
  if (!settings.ok) return settings;
  const dev = resolvePort("dev", settings.data, flagPorts);
  const tests = resolvePort("tests", settings.data, flagPorts);
  if (dev.port === tests.port) return err({ kind: "port-clash", port: dev.port, dev: dev.source, tests: tests.source });
  return settings;
}
var PORT_SOURCE_LABELS = {
  flag: "`--port`",
  file: `\`${DEV_SETTINGS_FILE}\``,
  default: "forge's default"
};
function describeDevSettingsProblem(problem) {
  if (problem.kind === "unreadable") return `\`${DEV_SETTINGS_FILE}\` cannot be read as JSON: fix it, or delete it to serve forge's defaults`;
  if (problem.kind === "port-clash") {
    const { port, dev, tests } = problem;
    return `\`dev\` and \`tests\` would both serve port ${port} (\`dev\` from ${PORT_SOURCE_LABELS[dev]}, \`tests\` from ${PORT_SOURCE_LABELS[tests]}): give one of them another port, so \`forge cf dev\` and \`forge cf dev --tests\` can run side by side`;
  }
  return [
    `\`${DEV_SETTINGS_FILE}\` holds settings forge cf dev cannot use:`,
    ...problem.issues.map((issue) => `  ${issue}`),
    "fix them, or delete the file to serve forge's defaults"
  ].join("\n");
}
function composeDevProfile(name, settings, override = {}) {
  const section = settings[name] ?? {};
  const base = DEFAULTS[name];
  const ip = override.ip ?? section.ip ?? base.ip;
  const port = override.port ?? section.port ?? base.port;
  return {
    name,
    env: name === "dev" ? settings.dev?.env ?? base.env : base.env,
    ip,
    port,
    liveReload: section.liveReload ?? base.liveReload,
    interactive: base.interactive,
    persistTo: section.persistTo ?? base.persistTo,
    clearState: base.clearState,
    with: section.with ?? [],
    vars: name === "dev" ? settings.dev?.vars ?? {} : {},
    origin: override.origin ?? section.origin ?? `${LOCAL_PROTOCOL}://${ip === ANY_ADDRESS ? LOOPBACK : ip}:${port}`
  };
}

// src/tooling/cli/proc.ts
function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

// src/tooling/playwright/node-domain.ts
import { createRequire } from "node:module";
function preloadNodeDomain(load = createRequire(import.meta.url)) {
  load("node:domain");
}

// src/tooling/playwright/local-origins.ts
import process2 from "node:process";

// src/tooling/playwright/loopback.ts
import dns from "node:dns";
var installedMarker = /* @__PURE__ */ Symbol.for("forge.loopback-lookup");
function isLoopbackName(hostname) {
  const name = hostname.toLowerCase();
  return name === "localhost" || name.endsWith(".localhost");
}
function installLoopbackLookup(host = dns) {
  const promises = host.promises;
  if (promises[installedMarker] === true) return;
  const original = promises.lookup.bind(promises);
  const lookup = (hostname, options) => original(isLoopbackName(hostname) ? "localhost" : hostname, options);
  Object.defineProperty(promises, "lookup", { value: lookup, writable: true, configurable: true, enumerable: true });
  Object.defineProperty(promises, installedMarker, { value: true });
}

// src/tooling/playwright/probe.ts
var PLAYWRIGHT_PROBE_VAR = "FORGE_PLAYWRIGHT_PROBE";
var PROBE_WS_ENDPOINT = "ws://playwright-probe.invalid/";
var PROBE_SERVERS = { maxClients: 1, compat: { wsEndpoint: PROBE_WS_ENDPOINT } };
function isPlaywrightProbe(env) {
  return env[PLAYWRIGHT_PROBE_VAR] === "1";
}

// src/tooling/playwright/registry.ts
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as join2 } from "node:path";
var RUN_REGISTRY_VAR = "FORGE_PLAYWRIGHT_REGISTRY";
function createRegistryDir() {
  return mkdtempSync(join2(tmpdir(), "forge-registry-"));
}
function claimRunRegistry(env, make, onExit) {
  const named = env[RUN_REGISTRY_VAR];
  if (named !== void 0 && named !== "") return named;
  const dir = make();
  env[RUN_REGISTRY_VAR] = dir;
  onExit(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// src/tooling/playwright/servers.ts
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
function readWsEndpoint(env) {
  const wsEndpoint = env["PW_TEST_CONNECT_WS_ENDPOINT"];
  if (!wsEndpoint) throw new Error("PW_TEST_CONNECT_WS_ENDPOINT is unset; set it to the Playwright container's ws:// URL");
  return wsEndpoint;
}
function readPlaywrightServers(env) {
  if (isPlaywrightProbe(env)) return PROBE_SERVERS;
  readWsEndpoint(env);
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

// src/tooling/playwright/local-origins.ts
var LOOPBACK_PATTERN = "<loopback>";
function withLoopback(pattern) {
  if (pattern === void 0 || pattern === "") return LOOPBACK_PATTERN;
  const tokens = pattern.split(",").map((token) => token.trim());
  if (tokens.includes(LOOPBACK_PATTERN) || tokens.includes("*")) return pattern;
  return `${pattern},${LOOPBACK_PATTERN}`;
}
function isLocalSubdomain(hostname) {
  return hostname.endsWith(".localhost") && hostname.length > ".localhost".length;
}
function readLocalOrigin(value) {
  const url = URL.canParse(value) ? new URL(value) : void 0;
  const local = url !== void 0 && url.protocol === "https:" && url.origin === value && isLocalSubdomain(url.hostname) && url.port !== "";
  if (!local) {
    throw new Error(`\`${value}\` is not a local origin: name a serialized https origin on a \`*.localhost\` host, with its port`);
  }
  return url;
}
function buildLocalWebServers(origins) {
  const hosts = /* @__PURE__ */ new Set();
  const ports = /* @__PURE__ */ new Set();
  return origins.map(({ origin, command, cwd, env: serverEnv }) => {
    const url = readLocalOrigin(origin);
    if (hosts.has(url.hostname)) throw new Error(`\`${origin}\` repeats the host \`${url.hostname}\`: give each Worker its own host`);
    if (ports.has(url.port)) throw new Error(`\`${origin}\` repeats the port ${url.port}: give each Worker its own port`);
    hosts.add(url.hostname);
    ports.add(url.port);
    return { command, port: Number(url.port), ...cwd === void 0 ? {} : { cwd }, ...serverEnv === void 0 ? {} : { env: serverEnv } };
  });
}
function withRunRegistry(origins, servers, claim) {
  if (servers.length === 0) return servers;
  const conflicting = origins.find((origin) => Object.hasOwn(origin.env ?? {}, "WRANGLER_REGISTRY_PATH"));
  if (conflicting !== void 0) {
    throw new Error(`\`${conflicting.origin}\` sets WRANGLER_REGISTRY_PATH in its \`env\`, which \`registry\` sets for every server: drop one`);
  }
  const path = claim();
  return servers.map((server) => ({ ...server, env: { ...server.env, WRANGLER_REGISTRY_PATH: path } }));
}
function enableProbeOrigins(origins) {
  const connect = { wsEndpoint: PROBE_WS_ENDPOINT, exposeNetwork: LOOPBACK_PATTERN };
  return { connectOptions: { ...connect }, compat: { ...connect }, webServer: buildLocalWebServers(origins) };
}
function enableLocalOriginsWith(env, origins, options, effects) {
  if (isPlaywrightProbe(env)) return enableProbeOrigins(origins);
  const { compat } = readPlaywrightServers(env);
  const headers = env["PW_TEST_CONNECT_HEADERS"];
  const connectOptions = {
    wsEndpoint: readWsEndpoint(env),
    exposeNetwork: withLoopback(env["PW_TEST_CONNECT_EXPOSE_NETWORK"]),
    ...headers ? { headers: parseHeaders(headers) } : {}
  };
  const servers = buildLocalWebServers(origins);
  const webServer = options.registry === true ? withRunRegistry(origins, servers, effects.claimRegistry) : servers;
  effects.install();
  return { connectOptions, compat: compat === void 0 ? void 0 : { ...compat, exposeNetwork: withLoopback(compat.exposeNetwork) }, webServer };
}
function enableLocalOrigins(env, origins = [], options = {}) {
  return enableLocalOriginsWith(env, origins, options, {
    install: installLoopbackLookup,
    claimRegistry: () => claimRunRegistry(process2.env, createRegistryDir, (remove) => process2.once("exit", remove))
  });
}

// src/tooling/playwright/config.ts
preloadNodeDomain();
var PROJECTS = { chromium: "chromium", firefox: "firefox", webkit: "webkit", workerd: "workerd" };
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
function selectsOnly(value, project) {
  const name = value.toLocaleLowerCase();
  return !name.includes("*") && name === project.toLocaleLowerCase();
}
function isProjectOnlyRun(argv, project) {
  const named = argv.flatMap((_arg, index) => readProjectValues(argv, index));
  return named.length > 0 && named.every((name) => selectsOnly(name, project));
}
function isWorkerdOnlyRun(argv) {
  return isProjectOnlyRun(argv, PROJECTS.workerd);
}
var TEST_SERVER_ARGS = "cf dev --tests";
function readTestServer(root = process3.cwd()) {
  const settings = readDevSettings(root);
  if (!settings.ok) throw new Error(describeDevSettingsProblem(settings.error));
  const profile = composeDevProfile("tests", settings.data);
  return {
    command: `${shellQuote(join3(resolve(root), "node_modules", ".bin", "forge"))} ${TEST_SERVER_ARGS}`,
    port: profile.port,
    baseURL: profile.origin,
    ignoreHTTPSErrors: true
  };
}
export {
  PROJECTS,
  createChromiumProject,
  createCrossEngineProjects,
  createWorkerdProject,
  enableLocalOrigins,
  isPlaywrightProbe,
  isProjectOnlyRun,
  isWorkerdOnlyRun,
  readPlaywrightServers,
  readTestServer
};
