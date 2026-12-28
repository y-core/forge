// Generated from src/tooling/playwright/config.ts by `bun run gen:bundles` — do not edit.

// src/tooling/playwright/config.ts
import { dirname as dirname2, join as join5, resolve as resolve4 } from "node:path";
import process3 from "node:process";
import { devices } from "@playwright/test";

// src/tooling/cf/dev/settings.ts
import { existsSync as existsSync3, readFileSync as readFileSync2 } from "node:fs";
import { isAbsolute, join as join3, normalize, resolve as resolve3 } from "node:path";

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
  base_dir: "inherited",
  find_additional_modules: "inherited",
  upload_source_maps: "inherited",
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
function declaresEnvironment(config, env) {
  return config.env !== void 0 && Object.hasOwn(config.env, env);
}

// src/tooling/cf/dev/unarmed.ts
import { existsSync as existsSync2 } from "node:fs";
import { dirname, join as join2, relative, resolve as resolve2 } from "node:path";

// src/tooling/cf/config/locate.ts
import { existsSync } from "node:fs";
import { join } from "node:path";
var WRANGLER_CONFIG_NAMES = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"];
function findWranglerConfig(root, named) {
  return named ?? WRANGLER_CONFIG_NAMES.find((name) => existsSync(join(root, name))) ?? null;
}

// src/tooling/cf/config/parse.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// src/tooling/cli/jsonc.ts
function formatPath(path) {
  return path.reduce((acc, seg) => typeof seg === "number" ? `${acc}[${seg}]` : acc ? `${acc}.${seg}` : String(seg), "");
}
var isWs = (c) => c === " " || c === "	" || c === "\n" || c === "\r";
function skipTrivia(src, i) {
  const len = src.length;
  while (i < len) {
    if (isWs(src[i])) {
      i++;
      continue;
    }
    const afterComment = scanComment(src, i);
    if (afterComment === void 0) break;
    i = afterComment;
  }
  return i;
}
function scanComment(src, i) {
  const len = src.length;
  if (src[i] !== "/") return void 0;
  if (src[i + 1] === "/") {
    let j = i + 2;
    while (j < len && src[j] !== "\n") j++;
    return j;
  }
  if (src[i + 1] === "*") {
    let j = i + 2;
    while (j < len) {
      if (src[j] === "*" && src[j + 1] === "/") return j + 2;
      j++;
    }
    return j;
  }
  return void 0;
}
function scanString(src, i) {
  const len = src.length;
  i++;
  while (i < len) {
    const c = src[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === '"') return i + 1;
    i++;
  }
  return i;
}
function isTrailingComma(src, i) {
  const next = src[skipTrivia(src, i + 1)];
  return next === "}" || next === "]";
}
function stripJsonc(src) {
  let out = "";
  let i = 0;
  const len = src.length;
  while (i < len) {
    const ch = src[i];
    if (ch === '"') {
      const end = scanString(src, i);
      out += src.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "/" && (src[i + 1] === "/" || src[i + 1] === "*")) {
      i = skipTrivia(src, i);
      continue;
    }
    if (ch === "," && isTrailingComma(src, i)) {
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

// src/tooling/cf/schema.ts
function jsonTable(schema, message = "must be an object") {
  return v.pipe(
    v.unknown(),
    v.check((value) => !Array.isArray(value), message),
    schema
  );
}

// src/tooling/cf/config/parse.ts
var MISSING_NAME_MESSAGE = 'wrangler config must define a string "name"';
var D1DatabaseSchema = v.looseObject({
  binding: v.string(),
  database_name: v.optional(v.string()),
  database_id: v.optional(v.string()),
  preview_database_id: v.optional(v.string()),
  migrations_dir: v.optional(v.string()),
  migrations_pattern: v.optional(v.string()),
  migrations_table: v.optional(v.string())
});
var WranglerRouteSchema = v.union(
  [
    v.string(),
    jsonTable(
      v.looseObject({
        pattern: v.string(),
        zone_id: v.optional(v.string()),
        zone_name: v.optional(v.string()),
        custom_domain: v.optional(v.boolean())
      })
    )
  ],
  "must be a route pattern or a route table"
);
var ENVIRONMENT_ENTRIES = {
  r2_buckets: v.optional(v.array(v.looseObject({ binding: v.string() }))),
  workflows: v.optional(
    v.array(v.looseObject({ name: v.string(), binding: v.string(), class_name: v.string(), script_name: v.optional(v.string()) }))
  ),
  name: v.optional(v.string()),
  main: v.optional(v.string()),
  compatibility_date: v.optional(v.string()),
  compatibility_flags: v.optional(v.array(v.string())),
  account_id: v.optional(v.string()),
  assets: v.optional(
    jsonTable(
      v.looseObject({
        directory: v.optional(v.string()),
        binding: v.optional(v.string()),
        run_worker_first: v.optional(v.union([v.boolean(), v.array(v.string())]))
      }),
      "must be a table"
    )
  ),
  workers_dev: v.optional(v.boolean()),
  preview_urls: v.optional(v.boolean()),
  routes: v.optional(v.array(WranglerRouteSchema)),
  route: v.optional(WranglerRouteSchema),
  d1_databases: v.optional(v.array(D1DatabaseSchema)),
  ratelimits: v.optional(v.array(v.looseObject({ name: v.string(), namespace_id: v.optional(v.string()) }))),
  vars: v.optional(v.record(v.string(), v.unknown()))
};
function hasOwnProto(value) {
  return typeof value === "object" && value !== null && Object.hasOwn(value, "__proto__");
}
var EnvironmentSchema = jsonTable(v.looseObject(ENVIRONMENT_ENTRIES), "must be an environment table");
var WranglerConfigSchema = v.looseObject(
  {
    ...ENVIRONMENT_ENTRIES,
    name: v.string(MISSING_NAME_MESSAGE),
    pages_build_output_dir: v.optional(v.string()),
    env: v.optional(
      v.pipe(
        v.unknown(),
        v.check((envs) => !Array.isArray(envs) && !hasOwnProto(envs), "must be a table of named environments"),
        v.record(v.string(), EnvironmentSchema)
      )
    ),
    kv_namespaces: v.optional(v.array(v.looseObject({ binding: v.string() }))),
    queues: v.optional(
      v.looseObject({
        producers: v.optional(v.array(v.looseObject({ binding: v.string() }))),
        consumers: v.optional(v.array(v.looseObject({ queue: v.string() })))
      })
    )
  },
  (issue) => issue.expected === '"name"' ? MISSING_NAME_MESSAGE : issue.message
);
function describeIssues(issues) {
  return issues.map((issue) => {
    const keys = (issue.path ?? []).map((item) => item.key);
    return `${formatPath(keys) || "(root)"}: ${issue.message}`;
  }).join("; ");
}
function decodeWranglerSource(source, origin) {
  try {
    return JSON.parse(stripJsonc(source));
  } catch (thrown) {
    throw new Error(`malformed wrangler config at ${origin}: invalid JSON \u2014 ${thrown.message}`, { cause: thrown });
  }
}
function validateWranglerConfig(tree, origin) {
  const result = v.safeParse(WranglerConfigSchema, tree);
  if (!result.success) throw new Error(`malformed wrangler config at ${origin}: ${describeIssues(result.issues)}`);
  return tree;
}
function loadWranglerConfig(configPath) {
  const abs = resolve(configPath);
  const source = readFileSync(abs, "utf-8");
  return { path: abs, source, config: validateWranglerConfig(decodeWranglerSource(source, abs), abs) };
}

// src/tooling/cf/dev/unarmed.ts
var UNARMED_DETAIL = "no deploy may carry a development setting or an armed artifact, and no option permits one";
var ARMED_RULE = "forge-cf-armed-never-deployed";
var hazard = (message, detail = [UNARMED_DETAIL]) => ({ message, detail, rule: ARMED_RULE });
function locateWorkerConfig(root, named) {
  if (existsSync2(join2(root, ".wrangler", "deploy", "config.json"))) {
    return hazard("`.wrangler/deploy/config.json` redirects wrangler to a config a build tool generated, which forge cf deploy does not judge", [
      "delete it, or deploy the Worker's own config"
    ]);
  }
  const file = findWranglerConfig(root, named);
  if (file === null) {
    return hazard("no `wrangler.json`, `wrangler.jsonc` or `wrangler.toml` here, so there is no deploy config to judge", [
      "run it from the Worker's directory, or name the config with `--config <path>` where the command takes one"
    ]);
  }
  if (!existsSync2(resolve2(root, file))) return hazard(`\`${file}\` not found`, []);
  if (file.endsWith(".toml")) {
    return hazard(`\`${file}\` is a TOML config, which forge does not read`, ["convert it to `wrangler.jsonc`, which every forge command reads"]);
  }
  try {
    return { file, config: loadWranglerConfig(resolve2(root, file)).config };
  } catch (error) {
    return hazard(`\`${file}\` is not parseable: ${error instanceof Error ? error.message : String(error)}`, []);
  }
}

// src/tooling/cf/dev/settings.ts
var DEV_SETTINGS_FILE = ".forge/settings.json";
var LOCAL_PROTOCOL = "https";
var BINDING_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
var IPV4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
var ANY_ADDRESS = "0.0.0.0";
var LOOPBACK = "127.0.0.1";
var PORT_FLAG = /^[1-9]\d{0,4}$/;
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
  const folded = (path) => pathSegments(path).map((part) => part.toLowerCase());
  const [shorter, longer] = [folded(a), folded(b)].sort((x, y) => x.length - y.length);
  return shorter.every((part, at) => longer[at] === part);
}
var notArray = (schema) => v.pipe(
  v.unknown(),
  v.check((value) => !Array.isArray(value)),
  schema
);
var PortSchema = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_PORT));
var IpSchema = v.pipe(v.string(), v.check(isServableIp));
var ProfileSectionShape = {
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
var TestsSectionSchema = notArray(v.strictObject({ port: v.optional(PortSchema), ip: v.optional(IpSchema), ...ProfileSectionShape }));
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
var BLOCK_KEYS = new Map(
  ["port", "ip"].map((key) => [
    key,
    `\`dev.${key}\` is not a setting: set \`${key}\` in the wrangler config's \`dev\` block, which devctl routes by`
  ])
);
function describeIssue(issue) {
  const path = issue.path ?? [];
  const keys = path.map((item) => String(item.key));
  const at = `\`${keys.join(".")}\``;
  if (path.at(-1)?.origin === "key") {
    const moved = keys.length === 2 ? (keys[0] === "tests" ? DEV_ONLY_KEYS : BLOCK_KEYS).get(keys[1] ?? "") : void 0;
    if (moved !== void 0) return moved;
    return issue.type === "strict_object" ? `${at} is not a setting forge cf dev reads` : `${at} is not a binding name`;
  }
  if (keys.length === 0) return "the file must be a JSON object whose keys are `dev` and `tests`";
  if (keys.length === 1) return `${at} must be an object of settings`;
  if (keys[1] === "vars" && keys.length === 3) return `${at} must be a string`;
  return `${at} ${PHRASES[keys[1] ?? ""] ?? "is not valid"}`;
}
function describeFlagIssue(key) {
  return `\`--${key}\` ${PHRASES[key] ?? "is not valid"}`;
}
function readDevOverride(flags) {
  const issues = [];
  const override = {};
  if (flags.ip !== void 0) {
    if (isServableIp(flags.ip)) override.ip = flags.ip;
    else issues.push(describeFlagIssue("ip"));
  }
  if (flags.port !== void 0) {
    if (PORT_FLAG.test(flags.port) && Number(flags.port) <= MAX_PORT) override.port = Number(flags.port);
    else issues.push(describeFlagIssue("port"));
  }
  if (flags.origin !== void 0) {
    if (isHttpsOrigin(flags.origin)) override.origin = new URL(flags.origin).origin;
    else issues.push(describeFlagIssue("origin"));
  }
  return issues.length === 0 ? ok(override) : err(issues);
}
function readDevBlock(config) {
  const block = config.dev;
  if (block === void 0) return ok({});
  if (block === null || typeof block !== "object" || Array.isArray(block)) return err(["the wrangler config's `dev` must be an object"]);
  const { ip, port, local_protocol: protocol } = block;
  const issues = [];
  const read = {};
  if (ip !== void 0) {
    if (typeof ip === "string" && isServableIp(ip)) read.ip = ip;
    else issues.push(`the wrangler config's \`dev.ip\` ${PHRASES.ip}`);
  }
  if (port !== void 0) {
    if (v.is(PortSchema, port)) read.port = port;
    else issues.push(`the wrangler config's \`dev.port\` ${PHRASES.port}`);
  }
  if (protocol !== LOCAL_PROTOCOL) {
    issues.push(
      `the wrangler config's \`dev.local_protocol\` must be \`"${LOCAL_PROTOCOL}"\`: forge cf dev serves only https, and devctl dials the scheme the block names`
    );
  }
  return issues.length === 0 ? ok(read) : err(issues);
}
function readDevSettings(configDir) {
  const path = join3(configDir, DEV_SETTINGS_FILE);
  if (!existsSync3(path)) return ok({});
  let parsed;
  try {
    parsed = JSON.parse(readFileSync2(path, "utf-8"));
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
function devPort(block) {
  return block.port === void 0 ? { port: DEFAULTS.dev.port, source: "default" } : { port: block.port, source: "block" };
}
function testsPort(settings) {
  const file = settings.tests?.port;
  return file === void 0 ? { port: DEFAULTS.tests.port, source: "default" } : { port: file, source: "file" };
}
function findPortClash(name, settings, block, override = {}) {
  const flag = override.port === void 0 ? void 0 : { port: override.port, source: "flag" };
  const dev = (name === "dev" ? flag : void 0) ?? devPort(block);
  const tests = (name === "tests" ? flag : void 0) ?? testsPort(settings);
  return dev.port === tests.port ? { port: dev.port, dev: dev.source, tests: tests.source } : void 0;
}
var PORT_SOURCE_LABELS = {
  flag: "`--port`",
  block: "the wrangler config's `dev` block",
  file: `\`${DEV_SETTINGS_FILE}\``,
  default: "forge's default"
};
function describePortClash({ port, dev, tests }) {
  return `\`dev\` and \`tests\` would both serve port ${port} (\`dev\` from ${PORT_SOURCE_LABELS[dev]}, \`tests\` from ${PORT_SOURCE_LABELS[tests]}): give one of them another port, so \`forge cf dev\` and \`forge cf dev --tests\` can run side by side`;
}
function describeDevSettingsProblem(problem) {
  if (problem.kind === "unreadable") return `\`${DEV_SETTINGS_FILE}\` cannot be read as JSON: fix it, or delete it to serve forge's defaults`;
  return [
    `\`${DEV_SETTINGS_FILE}\` holds settings forge cf dev cannot use:`,
    ...problem.issues.map((issue) => `  ${issue}`),
    "fix them, or delete the file to serve forge's defaults"
  ].join("\n");
}
function composeDevProfile(name, settings, override = {}, block = {}) {
  const section = settings[name] ?? {};
  const address = name === "dev" ? block : settings.tests ?? {};
  const base = DEFAULTS[name];
  const ip = override.ip ?? address.ip ?? base.ip;
  const port = override.port ?? address.port ?? base.port;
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
var MISSING_TEST_ENVIRONMENT = "`forge cf dev --tests` serves `env.test`, which the wrangler config does not declare: declare `env.test` with the bindings and `vars` a test run needs, each root's selector among them, and a `secrets.required` listing every declared secret, the optional ones included";
function resolveDevProfile(configDir, config, name, override = {}) {
  const settings = readDevSettings(configDir);
  if (!settings.ok) return err(describeDevSettingsProblem(settings.error));
  const block = readDevBlock(config);
  if (!block.ok) return err(block.error.join("\n"));
  const clash = findPortClash(name, settings.data, block.data, override);
  if (clash !== void 0) return err(describePortClash(clash));
  if (name === "tests" && !declaresEnvironment(config, TEST_ENVIRONMENT)) return err(MISSING_TEST_ENVIRONMENT);
  return ok(composeDevProfile(name, settings.data, override, block.data));
}
function readServedConfig(root, named) {
  const located = locateWorkerConfig(root, named);
  if ("message" in located) return err([located.message, ...located.detail].join("\n"));
  return ok({ path: resolve3(root, located.file), config: located.config });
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
import { join as join4 } from "node:path";
var RUN_REGISTRY_VAR = "FORGE_PLAYWRIGHT_REGISTRY";
function createRegistryDir() {
  return mkdtempSync(join4(tmpdir(), "forge-registry-"));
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
function readTestServer(root = process3.cwd(), flags = {}) {
  const checked = readDevOverride({ ip: void 0, port: flags.port === void 0 ? void 0 : String(flags.port), origin: flags.origin });
  if (!checked.ok) throw new Error(checked.error.join("\n"));
  const override = checked.data;
  const served = readServedConfig(root);
  if (!served.ok) throw new Error(served.error);
  const resolved = resolveDevProfile(dirname2(served.data.path), served.data.config, "tests", override);
  if (!resolved.ok) throw new Error(resolved.error);
  const profile = resolved.data;
  const passed = [
    ...override.origin === void 0 ? [] : ["--origin", shellQuote(override.origin)],
    ...override.port === void 0 ? [] : ["--port", String(override.port)]
  ];
  return {
    command: [shellQuote(join5(resolve4(flags.forgeRoot ?? root), "node_modules", ".bin", "forge")), TEST_SERVER_ARGS, ...passed].join(" "),
    port: profile.port,
    baseURL: profile.origin,
    ignoreHTTPSErrors: true,
    reuseExistingServer: false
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
