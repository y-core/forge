// Generated from src/testing/harness.ts by `bun run gen:bundles` — do not edit.

// src/testing/harness.ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirname2, join as join2, resolve as resolve3 } from "node:path";
import process from "node:process";
import { createTestHarness, experimental_readRawConfig } from "wrangler";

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

// src/testing/harness.ts
function deriveHarnessConfig(raw, options = {}) {
  const { local_protocol: _protocol, ...dev } = raw.dev ?? {};
  const { dev: _dev, ...rest } = raw;
  return {
    ...rest,
    ...options.entry === void 0 ? {} : { main: resolve3(options.entry) },
    ...options.compatibilityFlags === void 0 ? {} : { compatibility_flags: [...options.compatibilityFlags] },
    ...options.dev === true ? { define: { ...raw.define, [FORGE_DEV_DEFINE.name]: FORGE_DEV_DEFINE.value } } : {},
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
function resolveConfigPaths(raw, fromDir) {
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
function requiredSecrets(raw) {
  const required = raw["secrets"]?.required;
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
  return { configPath, ...Object.keys(vars).length > 0 ? { vars } : {}, ...worker.secrets ? { secrets: worker.secrets } : {} };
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
async function readWorker(worker) {
  const raw = experimental_readRawConfig({ config: worker.config }).rawConfig;
  const secrets = resolveHarnessSecrets(raw, await loadSecretFixtures(worker.config, worker.secretsModule), worker.secrets);
  return { worker, name: String(raw["name"]), raw, secrets };
}
function writeDerivedConfig(path, raw, config) {
  writeFileSync(path, JSON.stringify(resolveConfigPaths(raw, dirname2(resolve3(config)))));
  return path;
}
async function serveWorker(options) {
  const primary = await readWorker(options);
  const companions = [];
  for (const companion of options.with ?? []) companions.push(await readWorker(companion));
  const dir = mkdtempSync(join2(tmpdir(), "forge-harness-"));
  const derived = writeDerivedConfig(join2(dir, "wrangler.json"), deriveHarnessConfig(primary.raw, options), options.config);
  const input = createHarnessInput(
    {
      ...options,
      secrets: primary.secrets,
      with: companions.map(({ worker, raw, secrets }, index) => ({
        ...worker,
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
  const update = harness.update.bind(harness);
  harness.update = (next) => build(() => update(next));
  const start = async () => {
    const { url } = await harness.listen();
    url.hostname = options.siteHost ?? "127.0.0.1";
    await update(withSiteOrigin(input, url.origin));
    return url.origin;
  };
  try {
    const origin = await build(start);
    const setVars = (vars) => harness.update((current) => withSiteOrigin(withWorkerVars(current, names, vars), origin));
    return { harness, origin, setVars };
  } catch (error) {
    await harness.close();
    throw error;
  }
}
export {
  createHarnessInput,
  deriveCompanionConfig,
  deriveHarnessConfig,
  enqueueStart,
  resolveConfigPaths,
  resolveHarnessSecrets,
  serveWorker,
  withDevConditions,
  withSiteOrigin,
  withWorkerVars
};
