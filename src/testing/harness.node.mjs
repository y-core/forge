// Generated from src/testing/harness.ts by `bun run gen:bundles` — do not edit.

// src/testing/harness.ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirname2, join as join2, resolve as resolve3 } from "node:path";
import process from "node:process";
import { createTestHarness, experimental_readRawConfig } from "wrangler";

// src/result/result.ts
function ok(data) {
  return { ok: true, data };
}
function err(error) {
  return { ok: false, error };
}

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
function suffixName(value, env) {
  return typeof value === "string" && value !== "" ? `${value}-${env}` : void 0;
}
function carryKey(key, config, stated, env) {
  switch (ENVIRONMENT_INHERITANCE[key]) {
    case "inherited":
      return stated[key] ?? config[key];
    case "not-inherited":
      return stated[key];
    case "suffixed":
      return stated[key] ?? suffixName(config[key], env);
    case "top-level":
      return config[key];
  }
}
function buildDeployment(value) {
  return Object.fromEntries(
    deploymentKeys.flatMap((key) => {
      const carried = value(key);
      return carried === void 0 ? [] : [[key, carried]];
    })
  );
}
function readTopLevel(config) {
  return { env: null, prefix: "", stated: config, effective: buildDeployment((key) => config[key]), inherited: /* @__PURE__ */ new Set() };
}
function readDeployment(config, env) {
  if (env === null) return ok(readTopLevel(config));
  const prefix = `env.${env}.`;
  const envs = config.env;
  if (envs === void 0) {
    const effective = buildDeployment((key) => ENVIRONMENT_INHERITANCE[key] === "suffixed" ? suffixName(config[key], env) : config[key]);
    return ok({ env, prefix, stated: {}, effective, inherited: new Set(deploymentKeys) });
  }
  if (!Object.hasOwn(envs, env)) return err("undeclared-environment");
  const stated = envs[env] ?? {};
  const inherited = deploymentKeys.filter((key) => {
    const rule = ENVIRONMENT_INHERITANCE[key];
    return rule === "top-level" || rule !== "not-inherited" && stated[key] === void 0;
  });
  return ok({ env, prefix, stated, effective: buildDeployment((key) => carryKey(key, config, stated, env)), inherited: new Set(inherited) });
}
var TEST_ENVIRONMENT = "test";
function declaresEnvironment(config, env) {
  return config.env !== void 0 && Object.hasOwn(config.env, env);
}
function readTestDeployment(config) {
  const test = declaresEnvironment(config, TEST_ENVIRONMENT) ? readDeployment(config, TEST_ENVIRONMENT) : void 0;
  return test?.ok === true ? test.data : readTopLevel(config);
}

// src/tooling/cf/dev/conditions.ts
var WRANGLER_CONDITIONS = ["workerd", "worker", "browser"];
var DEV_CONDITION = "forge-dev";
function appendForgeDev(current) {
  const listed = current === void 0 ? [...WRANGLER_CONDITIONS] : current.split(",").map((condition) => condition.trim());
  const kept = listed.filter((condition) => condition.length > 0 && condition !== DEV_CONDITION);
  return [...kept, DEV_CONDITION].join(",");
}
var FORGE_DEV_DEFINE = { name: "__FORGE_DEV__", value: "true" };
var FORGE_DEV_DEFINE_ARG = `${FORGE_DEV_DEFINE.name}:${FORGE_DEV_DEFINE.value}`;

// src/tooling/cf/secrets/fixtures.ts
import { dirname, join, resolve as resolve2 } from "node:path";

// src/tooling/cli/config-module.ts
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
async function loadConfigModule(request) {
  const { root, path, explicit, what, exportName, option = "--config" } = request;
  const resolved = resolve(root, path);
  if (!existsSync(resolved)) {
    if (explicit) throw new Error(`No ${what} at \`${path}\` \u2014 ${option} names a module that does not exist.`);
    return void 0;
  }
  delete createRequire(import.meta.url).cache[resolved];
  const module = await import(pathToFileURL(resolved).href);
  const value = module[exportName];
  if (value === void 0) {
    throw new Error(`\`${path}\` has no \`${exportName}\` export \u2014 a ${what} module must export the value it holds as \`${exportName}\`.`);
  }
  return { value };
}

// src/tooling/cf/secrets/fixtures.ts
var SECRETS_MODULE_DEFAULT = "src/app/secrets.ts";
var FIXTURES_FILE = "secrets.fixtures.ts";
function asFixtures(value, path) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`\`${path}\` does not export an object of fixture values as \`fixtures\`.`);
  }
  const notString = Object.entries(value).find(([, fixture]) => typeof fixture !== "string");
  if (notString !== void 0) throw new Error(`\`${path}\` holds a fixture for \`${notString[0]}\` that is not a string.`);
  return value;
}
function deriveSecretFixturesPath(module = SECRETS_MODULE_DEFAULT) {
  return join(dirname(module), FIXTURES_FILE);
}
async function loadSecretFixtures(configPath, module) {
  const path = deriveSecretFixturesPath(module);
  const loaded = await loadConfigModule({
    root: dirname(resolve2(configPath)),
    path,
    explicit: false,
    what: "secrets fixtures",
    exportName: "fixtures",
    option: "--secrets"
  });
  return loaded === void 0 ? void 0 : asFixtures(loaded.value, path);
}

// src/testing/harness-generation.ts
var HARNESS_GENERATION_VAR = "FORGE_HARNESS_GENERATION";
function refuseGenerationVar(vars, source) {
  if (vars !== null && typeof vars === "object" && Object.hasOwn(vars, HARNESS_GENERATION_VAR)) {
    throw new Error(`serveWorker: ${source} sets \`${HARNESS_GENERATION_VAR}\`, a var the harness reserves for itself`);
  }
}
function withGeneration(input, generation) {
  return {
    ...input,
    workers: input.workers.map(
      (worker) => "config" in worker ? worker : { ...worker, vars: { ...worker.vars, [HARNESS_GENERATION_VAR]: String(generation) } }
    )
  };
}
function filterStampedNames(workers, names) {
  return names.filter((_, index) => {
    const worker = workers[index];
    return worker !== void 0 && !("config" in worker);
  });
}
var sleepFor = (ms) => new Promise((settle) => setTimeout(settle, ms));
async function isServing(target, name, expected) {
  const env = await target.getWorker(name).getEnv();
  return env[HARNESS_GENERATION_VAR] === expected;
}
async function waitForGeneration(target, names, generation, { timeoutMs = 1e4, intervalMs = 25, now = Date.now, sleep = sleepFor } = {}) {
  const expected = String(generation);
  const deadline = now() + timeoutMs;
  let stale = [...names];
  for (; ; ) {
    const serving = await Promise.all(stale.map((name) => isServing(target, name, expected).catch(() => false)));
    stale = stale.filter((_, index) => !serving[index]);
    if (stale.length === 0) return;
    if (now() >= deadline) break;
    await sleep(intervalMs);
  }
  const listed = stale.map((name) => `\`${name}\``).join(", ");
  throw new Error(`serveWorker: update ${expected} did not reach ${listed} within ${timeoutMs} ms`);
}
function createStampedUpdate(update, target, names, nextGeneration, probe = {}) {
  return async (next) => {
    const generation = nextGeneration();
    let stamped;
    await update((current) => {
      stamped = withGeneration(typeof next === "function" ? next(current) : next, generation);
      return stamped;
    });
    await waitForGeneration(target, filterStampedNames(stamped?.workers ?? [], names), generation, probe);
  };
}

// src/testing/harness.ts
function servedDeployment(raw) {
  return readTestDeployment(raw);
}
function servedEnvironment(raw) {
  return servedDeployment(raw).env ?? void 0;
}
function overrideDeployment(block, options) {
  return {
    ...block,
    ...options.entry === void 0 ? {} : { main: resolve3(options.entry) },
    ...options.compatibilityFlags === void 0 ? {} : { compatibility_flags: [...options.compatibilityFlags] },
    ...options.dev === true ? { define: { ...block.define, [FORGE_DEV_DEFINE.name]: FORGE_DEV_DEFINE.value } } : {}
  };
}
function deriveHarnessConfig(raw, options = {}) {
  const { local_protocol: _protocol, ...dev } = raw.dev ?? {};
  const { dev: _dev, ...rest } = raw;
  const env = servedEnvironment(raw);
  return {
    ...overrideDeployment(rest, options),
    ...env === void 0 || raw.env === void 0 ? {} : { env: { ...raw.env, [env]: overrideDeployment(raw.env[env] ?? {}, options) } },
    ...options.protocol === "https" ? { dev: { ...dev, local_protocol: "https" } } : Object.keys(dev).length > 0 ? { dev } : {}
  };
}
function deriveCompanionConfig(raw, primary) {
  return deriveHarnessConfig(raw, primary.protocol === void 0 ? {} : { protocol: primary.protocol });
}
function relocatePath(value, fromDir) {
  return typeof value === "string" ? resolve3(fromDir, value) : value;
}
function relocateMap(map, fromDir, relocates = () => true) {
  if (map === null || typeof map !== "object") return map;
  return Object.fromEntries(
    Object.entries(map).map(([key, value]) => [key, typeof value === "string" && relocates(value) ? resolve3(fromDir, value) : value])
  );
}
function relocateBlock(block, fromDir, keys) {
  if (block === null || typeof block !== "object") return block;
  const relocated = { ...block };
  for (const key of keys) {
    const value = relocated[key];
    if (value !== void 0)
      relocated[key] = Array.isArray(value) ? value.map((item) => relocatePath(item, fromDir)) : relocatePath(value, fromDir);
  }
  return relocated;
}
function relocateD1(databases, fromDir) {
  if (!Array.isArray(databases)) return databases;
  return databases.map((database) => {
    if (database === null || typeof database !== "object") return database;
    const { migrations_dir: dir = "migrations" } = database;
    return { ...database, migrations_dir: relocatePath(dir, fromDir) };
  });
}
var isRelative = (value) => value.startsWith("./") || value.startsWith("../");
function relocateDeployment(raw, fromDir) {
  const relocated = { ...raw };
  for (const key of ["main", "base_dir", "tsconfig"]) if (relocated[key] !== void 0) relocated[key] = relocatePath(relocated[key], fromDir);
  for (const key of ["wasm_modules", "text_blobs", "data_blobs"])
    if (relocated[key] !== void 0) relocated[key] = relocateMap(relocated[key], fromDir);
  if (relocated["alias"] !== void 0) relocated["alias"] = relocateMap(relocated["alias"], fromDir, isRelative);
  if (relocated["assets"] !== void 0) relocated["assets"] = relocateBlock(relocated["assets"], fromDir, ["directory"]);
  if (relocated["site"] !== void 0) relocated["site"] = relocateBlock(relocated["site"], fromDir, ["bucket"]);
  if (relocated["build"] !== void 0) relocated["build"] = relocateBlock(relocated["build"], fromDir, ["cwd", "watch_dir"]);
  if (relocated["d1_databases"] !== void 0) relocated["d1_databases"] = relocateD1(relocated["d1_databases"], fromDir);
  return relocated;
}
function resolveConfigPaths(raw, fromDir) {
  const relocated = relocateDeployment(raw, fromDir);
  if (raw.env === void 0) return relocated;
  return { ...relocated, env: Object.fromEntries(Object.entries(raw.env).map(([name, block]) => [name, relocateDeployment(block, fromDir)])) };
}
function requiredSecrets(raw) {
  const required = servedDeployment(raw).effective.secrets?.required;
  return Array.isArray(required) ? required.filter((name) => typeof name === "string") : [];
}
function resolveHarnessSecrets(raw, fixtures, given) {
  const secrets = { ...fixtures, ...given };
  const unset = requiredSecrets(raw).find((name) => !Object.hasOwn(secrets, name));
  if (unset !== void 0) {
    throw new Error(
      `serveWorker: \`${unset}\` is in \`secrets.required\`, and neither \`secrets.fixtures.ts\` nor the \`secrets\` option supplies it`
    );
  }
  return secrets;
}
async function withEnvVariable(name, value, start) {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    return await start();
  } finally {
    if (previous === void 0) delete process.env[name];
    else process.env[name] = previous;
  }
}
function withDevConditions(start) {
  return withEnvVariable("WRANGLER_BUILD_CONDITIONS", appendForgeDev(process.env.WRANGLER_BUILD_CONDITIONS), start);
}
function withoutShellBindings(start) {
  return withEnvVariable("CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV", "false", start);
}
var startQueue = Promise.resolve();
function enqueueStart(start) {
  const run = startQueue.then(start, start);
  startQueue = run.catch(() => void 0);
  return run;
}
function createWorkerInput(worker, configPath) {
  const vars = worker.vars ?? {};
  return {
    configPath,
    ...worker.env === void 0 ? {} : { env: worker.env },
    ...Object.keys(vars).length > 0 ? { vars } : {},
    ...worker.secrets ? { secrets: worker.secrets } : {}
  };
}
function createHarnessInput(options, configPath) {
  return {
    workers: [createWorkerInput(options, configPath), ...(options.with ?? []).map((companion) => createWorkerInput(companion, companion.config))]
  };
}
function withSiteOrigin(input, origin) {
  const [primary, ...rest] = input.workers;
  if (primary === void 0 || "config" in primary) return input;
  return { ...input, workers: [{ ...primary, vars: { ...primary.vars, SITE_ORIGIN: origin } }, ...rest] };
}
function withWorkerVars(input, names, vars) {
  const unserved = Object.keys(vars).find((name) => !names.includes(name));
  if (unserved !== void 0) throw new Error(`serveWorker: \`setVars\` names \`${unserved}\`, which is not a Worker this harness serves`);
  return {
    ...input,
    workers: input.workers.map((worker, index) => {
      const next = vars[names[index] ?? ""];
      return next === void 0 || "config" in worker ? worker : { ...worker, vars: { ...worker.vars, ...next } };
    })
  };
}
function resolveWorkerRequest(names, origin, name, input) {
  if (!names.includes(name)) throw new Error(`serveWorker: \`fetchWorker\` names \`${name}\`, which is not a Worker this harness serves`);
  return new URL(input, origin);
}
function detachResponseBody(response) {
  if (response.body === null) return response;
  const reader = response.body.getReader();
  const body = new ReadableStream({
    async pull(controller) {
      const chunk = await reader.read();
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    cancel: (reason) => reader.cancel(reason)
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
var harnessGeneration = 0;
function issueHarnessGeneration() {
  harnessGeneration += 1;
  return harnessGeneration;
}
function refuseConfigGenerationVar(raw, config) {
  refuseGenerationVar(raw["vars"], `\`${config}\`'s \`vars\``);
  const env = servedEnvironment(raw);
  if (env !== void 0) refuseGenerationVar(raw.env?.[env]?.["vars"], `\`${config}\`'s \`env.${env}.vars\``);
}
async function readWorker(worker) {
  const raw = experimental_readRawConfig({ config: worker.config }).rawConfig;
  refuseConfigGenerationVar(raw, worker.config);
  const secrets = resolveHarnessSecrets(raw, await loadSecretFixtures(worker.config, worker.secretsModule), worker.secrets);
  refuseGenerationVar(secrets, `a secret of \`${worker.config}\``);
  return { worker, name: String(servedDeployment(raw).effective.name), raw, secrets };
}
function environmentOf(raw) {
  const env = servedEnvironment(raw);
  return env === void 0 ? {} : { env };
}
function writeDerivedConfig(path, raw, config) {
  writeFileSync(path, JSON.stringify(resolveConfigPaths(raw, dirname2(resolve3(config)))));
  return path;
}
async function serveWorker(options) {
  refuseGenerationVar(options.vars, "`vars`");
  for (const companion of options.with ?? []) refuseGenerationVar(companion.vars, `companion \`${companion.config}\`'s \`vars\``);
  const primary = await readWorker(options);
  const companions = [];
  for (const companion of options.with ?? []) companions.push(await readWorker(companion));
  const dir = mkdtempSync(join2(tmpdir(), "forge-harness-"));
  const derived = writeDerivedConfig(join2(dir, "wrangler.json"), deriveHarnessConfig(primary.raw, options), options.config);
  const input = createHarnessInput(
    {
      ...options,
      ...environmentOf(primary.raw),
      secrets: primary.secrets,
      with: companions.map(({ worker, raw, secrets }, index) => ({
        ...worker,
        ...environmentOf(raw),
        secrets,
        config: writeDerivedConfig(join2(dir, `${index + 1}.wrangler.json`), deriveCompanionConfig(raw, options), worker.config)
      }))
    },
    derived
  );
  const names = [primary.name, ...companions.map((companion) => companion.name)];
  const harness = createTestHarness(input);
  const close = harness.close.bind(harness);
  harness.close = async () => {
    try {
      await close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const build = (run) => enqueueStart(() => withoutShellBindings(options.dev === true ? () => withDevConditions(run) : run));
  const stampedUpdate = createStampedUpdate(harness.update.bind(harness), harness, names, issueHarnessGeneration);
  harness.update = (next) => build(() => stampedUpdate(next));
  const start = async () => {
    const { url } = await harness.listen();
    url.hostname = options.siteHost ?? "127.0.0.1";
    await stampedUpdate(withSiteOrigin(input, url.origin));
    return url.origin;
  };
  try {
    const origin = await build(start);
    const setVars = async (vars) => {
      for (const [name, next] of Object.entries(vars)) refuseGenerationVar(next, `\`setVars\` for \`${name}\``);
      await harness.update((current) => withSiteOrigin(withWorkerVars(current, names, vars), origin));
    };
    const fetchWorker = async (name, target, init) => {
      const url = resolveWorkerRequest(names, origin, name, target);
      return detachResponseBody(await harness.getWorker(name).fetch(url.href, init));
    };
    return { harness, origin, setVars, fetchWorker };
  } catch (error) {
    await harness.close();
    throw error;
  }
}
export {
  createHarnessInput,
  deriveCompanionConfig,
  deriveHarnessConfig,
  detachResponseBody,
  enqueueStart,
  resolveConfigPaths,
  resolveHarnessSecrets,
  resolveWorkerRequest,
  serveWorker,
  withDevConditions,
  withSiteOrigin,
  withWorkerVars
};
