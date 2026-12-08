import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

import { createTestHarness, experimental_readRawConfig } from "wrangler";
import type { TestHarness, TestHarnessOptions } from "wrangler";

import { appendForgeDev, FORGE_DEV_DEFINE } from "../tooling/cf/dev/conditions";
import { loadSecretFixtures } from "../tooling/cf/secrets/fixtures";

/** The Worker a test serves, and what it is told that its wrangler config does not say. @public */
export interface ServeWorkerOptions {
  /** Path to the `wrangler.jsonc` whose bindings and compatibility settings the Worker runs under. */
  config: string;
  /** A test-only module served in place of the config's `main`, under the same bindings. */
  entry?: string;
  /** Serve the Worker as `forge cf dev` builds it, every `#relax/*` import resolved to its development module and armed. */
  dev?: boolean;
  /** The compatibility flags the Worker runs under, in place of the config's `compatibility_flags`; the config's own where unset. */
  compatibilityFlags?: readonly string[];
  /** `localhost` for a WebAuthn journey, which refuses an IP address as an RP ID; `127.0.0.1` where unset. */
  siteHost?: "127.0.0.1" | "localhost";
  /** `http` where unset; `https` serves on miniflare's own `localhost` certificate, which node's `fetch` refuses and a browser takes only with `ignoreHTTPSErrors`. */
  protocol?: "http" | "https";
  /** Bound over the committed fixtures, key by key; between them they shall supply every name in `secrets.required`. */
  secrets?: Record<string, string>;
  /** The secrets declaration whose `secrets.fixtures.ts` the Worker is served with, resolved from the config's directory; `src/app/secrets.ts` where unset. */
  secretsModule?: string;
  /** Merged over the config's own `vars`, and under `SITE_ORIGIN`, which is always the served origin. */
  vars?: Record<string, string>;
  /** Workers served beside this one in the same harness, so a service binding naming one by its config `name` reaches it. */
  with?: readonly CompanionWorkerOptions[];
}

/** A Worker served beside the primary, from its own config as it stands, reached through `harness.getWorker(name)`. @public */
export interface CompanionWorkerOptions {
  config: string;
  /** Bound over the companion's committed fixtures, key by key; between them they shall supply every name in its `secrets.required`. */
  secrets?: Record<string, string>;
  /** The secrets declaration whose `secrets.fixtures.ts` the companion is served with, resolved from its config's directory; `src/app/secrets.ts` where unset. */
  secretsModule?: string;
  /** Merged over the companion config's own `vars`. */
  vars?: Record<string, string>;
}

/** A started harness and the origin a test reaches it on. @public */
export interface ServedWorker {
  harness: TestHarness;
  origin: string;
  /** Binds each named Worker's vars over its current ones and reloads every Worker on the storage it holds, so a binding read before it is stale. */
  setVars(vars: Readonly<Record<string, Readonly<Record<string, string>>>>): Promise<void>;
}

type RawConfig = Record<string, unknown> & { dev?: Record<string, unknown>; define?: Record<string, string> };

/** `raw` as the harness serves it: `main` replaced by `entry` and `compatibility_flags` by `compatibilityFlags` where given, `__FORGE_DEV__` defined under `dev`, and over `protocol`, plain http where unset. @internal */
export function deriveHarnessConfig(
  raw: RawConfig,
  options: Pick<ServeWorkerOptions, "entry" | "dev" | "compatibilityFlags" | "protocol"> = {},
): RawConfig {
  const { local_protocol: _protocol, ...dev } = raw.dev ?? {};
  const { dev: _dev, ...rest } = raw;
  return {
    ...rest,
    ...(options.entry === undefined ? {} : { main: resolve(options.entry) }),
    ...(options.compatibilityFlags === undefined ? {} : { compatibility_flags: [...options.compatibilityFlags] }),
    ...(options.dev === true ? { define: { ...raw.define, [FORGE_DEV_DEFINE.name]: FORGE_DEV_DEFINE.value } } : {}),
    ...(options.protocol === "https" ? { dev: { ...dev, local_protocol: "https" } } : Object.keys(dev).length > 0 ? { dev } : {}),
  };
}

type PathMap = Readonly<Record<string, unknown>>;

function relocatePath(value: unknown, fromDir: string): unknown {
  return typeof value === "string" ? resolve(fromDir, value) : value;
}

function relocateMap(map: unknown, fromDir: string, relocates: (value: string) => boolean = () => true): unknown {
  if (map === null || typeof map !== "object") return map;
  return Object.fromEntries(
    Object.entries(map as PathMap).map(([key, value]) => [key, typeof value === "string" && relocates(value) ? resolve(fromDir, value) : value]),
  );
}

function relocateBlock(block: unknown, fromDir: string, keys: readonly string[]): unknown {
  if (block === null || typeof block !== "object") return block;
  const relocated: Record<string, unknown> = { ...(block as PathMap) };
  for (const key of keys) {
    const value = relocated[key];
    if (value !== undefined)
      relocated[key] = Array.isArray(value) ? value.map((item) => relocatePath(item, fromDir)) : relocatePath(value, fromDir);
  }
  return relocated;
}

function relocateD1(databases: unknown, fromDir: string): unknown {
  if (!Array.isArray(databases)) return databases;
  return databases.map((database: unknown) => {
    if (database === null || typeof database !== "object") return database;
    const { migrations_dir: dir = "migrations" } = database as { migrations_dir?: unknown };
    return { ...database, migrations_dir: relocatePath(dir, fromDir) };
  });
}

const isRelative = (value: string): boolean => value.startsWith("./") || value.startsWith("../");

/** `raw` with every path wrangler resolves against the config's directory made absolute from `fromDir`, so it serves the same from anywhere. @internal */
export function resolveConfigPaths(raw: RawConfig, fromDir: string): RawConfig {
  const relocated: RawConfig = { ...raw };
  for (const key of ["main", "base_dir", "tsconfig"]) if (relocated[key] !== undefined) relocated[key] = relocatePath(relocated[key], fromDir);
  for (const key of ["wasm_modules", "text_blobs", "data_blobs"])
    if (relocated[key] !== undefined) relocated[key] = relocateMap(relocated[key], fromDir);
  if (relocated["alias"] !== undefined) relocated["alias"] = relocateMap(relocated["alias"], fromDir, isRelative);
  if (relocated["assets"] !== undefined) relocated["assets"] = relocateBlock(relocated["assets"], fromDir, ["directory"]);
  if (relocated["site"] !== undefined) relocated["site"] = relocateBlock(relocated["site"], fromDir, ["bucket"]);
  if (relocated["build"] !== undefined) relocated["build"] = relocateBlock(relocated["build"], fromDir, ["cwd", "watch_dir"]);
  if (relocated["d1_databases"] !== undefined) relocated["d1_databases"] = relocateD1(relocated["d1_databases"], fromDir);
  return relocated;
}

function requiredSecrets(raw: RawConfig): string[] {
  const required = (raw["secrets"] as { required?: unknown } | undefined)?.required;
  return Array.isArray(required) ? required.filter((name): name is string => typeof name === "string") : [];
}

/** The secrets a served Worker is bound with: the fixtures, each overlaid by `given`; throws naming the first `secrets.required` name neither supplies. @internal */
export function resolveHarnessSecrets(
  raw: RawConfig,
  fixtures: Readonly<Record<string, string>> | undefined,
  given?: Record<string, string>,
): Record<string, string> {
  const secrets = { ...fixtures, ...given };
  const unset = requiredSecrets(raw).find((name) => !Object.hasOwn(secrets, name));
  if (unset !== undefined) {
    throw new Error(
      `serveWorker: \`${unset}\` is in \`secrets.required\`, and neither \`secrets.fixtures.ts\` nor the \`secrets\` option supplies it`,
    );
  }
  return secrets;
}

async function withEnvVariable<T>(name: string, value: string, start: () => Promise<T>): Promise<T> {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    return await start();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

/** `start` run with `forge-dev` among `WRANGLER_BUILD_CONDITIONS`, the variable put back as it was however `start` ends. @internal */
export function withDevConditions<T>(start: () => Promise<T>): Promise<T> {
  return withEnvVariable("WRANGLER_BUILD_CONDITIONS", appendForgeDev(process.env.WRANGLER_BUILD_CONDITIONS), start);
}

function withoutShellBindings<T>(start: () => Promise<T>): Promise<T> {
  return withEnvVariable("CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV", "false", start);
}

// Wrangler reads the build conditions and its dot-env switch from the shared process env, so a strict start overlapping a dev one would
// bundle armed and one start's restore could reopen another's shell bindings; starts therefore run one at a time.
let startQueue: Promise<unknown> = Promise.resolve();

/** `start` run once every start queued before it has settled. @internal */
export function enqueueStart<T>(start: () => Promise<T>): Promise<T> {
  const run = startQueue.then(start, start);
  startQueue = run.catch(() => undefined);
  return run;
}

type HarnessWorkerInput = TestHarnessOptions["workers"][number];

function createWorkerInput(worker: Pick<CompanionWorkerOptions, "vars" | "secrets">, configPath: string): HarnessWorkerInput {
  const vars = worker.vars ?? {};
  return { configPath, ...(Object.keys(vars).length > 0 ? { vars } : {}), ...(worker.secrets ? { secrets: worker.secrets } : {}) };
}

/** The harness input serving the config file at `configPath`, then each companion's `config` after it, the caller's vars and secrets bound over each one's own. @internal */
export function createHarnessInput(options: ServeWorkerOptions, configPath: string): TestHarnessOptions {
  return {
    workers: [createWorkerInput(options, configPath), ...(options.with ?? []).map((companion) => createWorkerInput(companion, companion.config))],
  };
}

/** `input` with `SITE_ORIGIN` set to `origin` on its primary Worker, over every other var. @internal */
export function withSiteOrigin(input: TestHarnessOptions, origin: string): TestHarnessOptions {
  const [primary, ...rest] = input.workers;
  if (primary === undefined || "config" in primary) return input;
  return { ...input, workers: [{ ...primary, vars: { ...primary.vars, SITE_ORIGIN: origin } }, ...rest] };
}

/** `input` with each Worker `vars` names bound over its current vars, `names` holding the Workers' config names in input order; throws naming a Worker it does not serve. @internal */
export function withWorkerVars(
  input: TestHarnessOptions,
  names: readonly string[],
  vars: Readonly<Record<string, Readonly<Record<string, string>>>>,
): TestHarnessOptions {
  const unserved = Object.keys(vars).find((name) => !names.includes(name));
  if (unserved !== undefined) throw new Error(`serveWorker: \`setVars\` names \`${unserved}\`, which is not a Worker this harness serves`);
  return {
    ...input,
    workers: input.workers.map((worker, index) => {
      const next = vars[names[index] ?? ""];
      return next === undefined || "config" in worker ? worker : { ...worker, vars: { ...worker.vars, ...next } };
    }),
  };
}

interface ReadWorker {
  worker: CompanionWorkerOptions;
  name: string;
  raw: RawConfig;
  secrets: Record<string, string>;
}

async function readWorker(worker: CompanionWorkerOptions): Promise<ReadWorker> {
  const raw = experimental_readRawConfig({ config: worker.config }).rawConfig as RawConfig;
  const secrets = resolveHarnessSecrets(raw, await loadSecretFixtures(worker.config, worker.secretsModule), worker.secrets);
  return { worker, name: String(raw["name"]), raw, secrets };
}

function writeDerivedConfig(path: string, raw: RawConfig, config: string): string {
  writeFileSync(path, JSON.stringify(resolveConfigPaths(raw, dirname(resolve(config)))));
  return path;
}

/** Starts a Worker under wrangler's `createTestHarness`, its origin known to it as `SITE_ORIGIN`, and resolves once it answers. @public */
export async function serveWorker(options: ServeWorkerOptions): Promise<ServedWorker> {
  const primary = await readWorker(options);
  const companions: ReadWorker[] = [];
  for (const companion of options.with ?? []) companions.push(await readWorker(companion));
  // In a directory of its own, so no `.dev.vars` beside the config is read; its paths are made absolute to resolve as the original's do.
  const dir = mkdtempSync(join(tmpdir(), "forge-harness-"));
  const derived = writeDerivedConfig(join(dir, "wrangler.json"), deriveHarnessConfig(primary.raw, options), options.config);
  const input = createHarnessInput(
    {
      ...options,
      secrets: primary.secrets,
      with: companions.map(({ worker, raw, secrets }, index) => ({
        ...worker,
        secrets,
        config: writeDerivedConfig(join(dir, `${index + 1}.wrangler.json`), deriveHarnessConfig(raw), worker.config),
      })),
    },
    derived,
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
  const build = <T>(run: () => Promise<T>): Promise<T> =>
    enqueueStart(() => withoutShellBindings(options.dev === true ? () => withDevConditions(run) : run));
  const update = harness.update.bind(harness);
  harness.update = (next) => build(() => update(next));
  const start = async (): Promise<string> => {
    const { url } = await harness.listen();
    url.hostname = options.siteHost ?? "127.0.0.1";
    await update(withSiteOrigin(input, url.origin));
    return url.origin;
  };
  try {
    const origin = await build(start);
    const setVars = (vars: Readonly<Record<string, Readonly<Record<string, string>>>>): Promise<void> =>
      harness.update((current) => withSiteOrigin(withWorkerVars(current, names, vars), origin));
    return { harness, origin, setVars };
  } catch (error) {
    await harness.close();
    throw error;
  }
}
