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
  /** Bound over the committed fixtures, key by key; between them they shall supply every name in `secrets.required`. */
  secrets?: Record<string, string>;
  /** The secrets declaration whose `secrets.fixtures.ts` the Worker is served with, resolved from the config's directory; `src/app/secrets.ts` where unset. */
  secretsModule?: string;
  /** Merged over the config's own `vars`, and under `SITE_ORIGIN`, which is always the served origin. */
  vars?: Record<string, string>;
}

/** A started harness and the origin a test reaches it on. @public */
export interface ServedWorker {
  harness: TestHarness;
  origin: string;
}

type RawConfig = Record<string, unknown> & { dev?: Record<string, unknown>; define?: Record<string, string> };

/** `raw` as the harness serves it: `main` replaced by `entry` and `compatibility_flags` by `compatibilityFlags` where given, `__FORGE_DEV__` defined under `dev`, and over plain http. @internal */
export function deriveHarnessConfig(raw: RawConfig, options: Pick<ServeWorkerOptions, "entry" | "dev" | "compatibilityFlags"> = {}): RawConfig {
  // A test reaches the origin with a plain `fetch`, which refuses the self-signed certificate wrangler serves https on.
  const { local_protocol: _protocol, ...dev } = raw.dev ?? {};
  const { dev: _dev, ...rest } = raw;
  return {
    ...rest,
    ...(options.entry === undefined ? {} : { main: resolve(options.entry) }),
    ...(options.compatibilityFlags === undefined ? {} : { compatibility_flags: [...options.compatibilityFlags] }),
    ...(options.dev === true ? { define: { ...raw.define, [FORGE_DEV_DEFINE.name]: FORGE_DEV_DEFINE.value } } : {}),
    ...(Object.keys(dev).length > 0 ? { dev } : {}),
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

/** `start` run with the process env's `name` set to `value`, the variable put back as it was however `start` ends. */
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

/** `start` run with wrangler reading neither `.env` files nor the shell for bindings, which under a `secrets` block it binds over the config's `vars`. */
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

/** The harness input serving the config file at `configPath`, the caller's vars and secrets bound over its own. @internal */
export function createHarnessInput(options: ServeWorkerOptions, configPath: string): TestHarnessOptions {
  const vars = options.vars ?? {};
  return { workers: [{ configPath, ...(Object.keys(vars).length > 0 ? { vars } : {}), ...(options.secrets ? { secrets: options.secrets } : {}) }] };
}

/** `input` with `SITE_ORIGIN` set to `origin` on its primary Worker, over every other var. @internal */
export function withSiteOrigin(input: TestHarnessOptions, origin: string): TestHarnessOptions {
  const [primary, ...rest] = input.workers;
  if (primary === undefined || "config" in primary) return input;
  return { ...input, workers: [{ ...primary, vars: { ...primary.vars, SITE_ORIGIN: origin } }, ...rest] };
}

/** Starts a Worker under wrangler's `createTestHarness`, its origin known to it as `SITE_ORIGIN`, and resolves once it answers. @public */
export async function serveWorker(options: ServeWorkerOptions): Promise<ServedWorker> {
  const raw = experimental_readRawConfig({ config: options.config }).rawConfig as RawConfig;
  const secrets = resolveHarnessSecrets(raw, await loadSecretFixtures(options.config, options.secretsModule), options.secrets);
  // In a directory of its own, so no `.dev.vars` beside the config is read; its paths are made absolute to resolve as the original's do.
  const dir = mkdtempSync(join(tmpdir(), "forge-harness-"));
  const derived = join(dir, "wrangler.json");
  writeFileSync(derived, JSON.stringify(resolveConfigPaths(deriveHarnessConfig(raw, options), dirname(resolve(options.config)))));
  const input = createHarnessInput({ ...options, secrets }, derived);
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
    return { harness, origin: await build(start) };
  } catch (error) {
    await harness.close();
    throw error;
  }
}
