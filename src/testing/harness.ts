import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

import { createTestHarness, experimental_readRawConfig } from "wrangler";
import type { TestHarness, TestHarnessOptions } from "wrangler";

import { readTestDeployment } from "../tooling/cf/config/environment";
import type { ResolvedDeployment } from "../tooling/cf/config/types";
import { appendForgeDev, FORGE_DEV_DEFINE } from "../tooling/cf/dev/conditions";
import { loadSecretFixtures } from "../tooling/cf/secrets/fixtures";
import type { WranglerConfig } from "../tooling/cf/types";
import { createStampedUpdate, refuseGenerationVar } from "./harness-generation";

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
  /** Bound over the committed fixtures, key by key; between them they shall supply every name in the served block's `secrets.required`. */
  secrets?: Record<string, string>;
  /** The secrets declaration whose `secrets.fixtures.ts` the Worker is served with, resolved from the config's directory; `src/app/secrets.ts` where unset. */
  secretsModule?: string;
  /** Merged over the config's own `vars`, and under `SITE_ORIGIN`, which is always the served origin. */
  vars?: Record<string, string>;
  /** Workers served beside this one in the same harness, each reachable by its served name. */
  with?: readonly CompanionWorkerOptions[];
}

/** A Worker served beside the primary, from its own config as it stands, reached through `harness.getWorker(name)` by its served name. @public */
export interface CompanionWorkerOptions {
  config: string;
  /** Bound over the companion's committed fixtures, key by key; between them they shall supply every name in its served block's `secrets.required`. */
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
  /** Binds each Worker's vars, keyed by its served name, over its current ones and resolves once every served Worker runs the reload. */
  setVars(vars: Readonly<Record<string, Readonly<Record<string, string>>>>): Promise<void>;
  /** Dispatches to the Worker served as `name`, a path resolved against `origin`; throws naming a Worker the harness does not serve. */
  fetchWorker(name: string, input: string | URL, init?: RequestInit): Promise<Response>;
}

type RawConfig = Record<string, unknown> & { dev?: Record<string, unknown>; define?: Record<string, string>; env?: Record<string, RawConfig> };

type DeploymentOptions = Pick<ServeWorkerOptions, "entry" | "dev" | "compatibilityFlags">;

function servedDeployment(raw: RawConfig): ResolvedDeployment {
  return readTestDeployment(raw as WranglerConfig);
}

function servedEnvironment(raw: RawConfig): string | undefined {
  return servedDeployment(raw).env ?? undefined;
}

function overrideDeployment(block: RawConfig, options: DeploymentOptions): RawConfig {
  return {
    ...block,
    ...(options.entry === undefined ? {} : { main: resolve(options.entry) }),
    ...(options.compatibilityFlags === undefined ? {} : { compatibility_flags: [...options.compatibilityFlags] }),
    ...(options.dev === true ? { define: { ...block.define, [FORGE_DEV_DEFINE.name]: FORGE_DEV_DEFINE.value } } : {}),
  };
}

/** `raw` as the harness serves it: `main` replaced by `entry` and `compatibility_flags` by `compatibilityFlags` where given, `__FORGE_DEV__` defined under `dev`, each in the served `env.test` block too, and over `protocol`, plain http where unset. @internal */
export function deriveHarnessConfig(raw: RawConfig, options: DeploymentOptions & Pick<ServeWorkerOptions, "protocol"> = {}): RawConfig {
  const { local_protocol: _protocol, ...dev } = raw.dev ?? {};
  const { dev: _dev, ...rest } = raw;
  const env = servedEnvironment(raw);
  return {
    ...overrideDeployment(rest, options),
    ...(env === undefined || raw.env === undefined ? {} : { env: { ...raw.env, [env]: overrideDeployment(raw.env[env] ?? {}, options) } }),
    ...(options.protocol === "https" ? { dev: { ...dev, local_protocol: "https" } } : Object.keys(dev).length > 0 ? { dev } : {}),
  };
}

/** A companion's `raw` as the harness serves it: its own `main` and flags, on the `protocol` the primary is served over, so every Worker of one harness sees one scheme. @internal */
export function deriveCompanionConfig(raw: RawConfig, primary: Pick<ServeWorkerOptions, "protocol">): RawConfig {
  return deriveHarnessConfig(raw, primary.protocol === undefined ? {} : { protocol: primary.protocol });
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

function relocateDeployment(raw: RawConfig, fromDir: string): RawConfig {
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

/** `raw` with every path wrangler resolves against the config's directory made absolute from `fromDir`, at the top level and in each `env` block. @internal */
export function resolveConfigPaths(raw: RawConfig, fromDir: string): RawConfig {
  const relocated = relocateDeployment(raw, fromDir);
  if (raw.env === undefined) return relocated;
  return { ...relocated, env: Object.fromEntries(Object.entries(raw.env).map(([name, block]) => [name, relocateDeployment(block, fromDir)])) };
}

function requiredSecrets(raw: RawConfig): string[] {
  const required = (servedDeployment(raw).effective.secrets as { required?: unknown } | undefined)?.required;
  return Array.isArray(required) ? required.filter((name): name is string => typeof name === "string") : [];
}

/** The secrets a served Worker is bound with: the fixtures, each overlaid by `given`; throws naming the first name the served block's `secrets.required` lists and neither supplies. @internal */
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

let startQueue: Promise<unknown> = Promise.resolve();

/** `start` run once every start queued before it has settled. @internal */
export function enqueueStart<T>(start: () => Promise<T>): Promise<T> {
  const run = startQueue.then(start, start);
  startQueue = run.catch(() => undefined);
  return run;
}

type HarnessWorkerInput = TestHarnessOptions["workers"][number];

interface ServedEnvironment {
  env?: string;
}

type HarnessInputOptions = Omit<ServeWorkerOptions, "with"> &
  ServedEnvironment & { with?: readonly (CompanionWorkerOptions & ServedEnvironment)[] };

function createWorkerInput(worker: Pick<CompanionWorkerOptions, "vars" | "secrets"> & ServedEnvironment, configPath: string): HarnessWorkerInput {
  const vars = worker.vars ?? {};
  return {
    configPath,
    ...(worker.env === undefined ? {} : { env: worker.env }),
    ...(Object.keys(vars).length > 0 ? { vars } : {}),
    ...(worker.secrets ? { secrets: worker.secrets } : {}),
  };
}

/** The harness input serving the config file at `configPath`, then each companion's `config` after it, each from its `env` where set, the caller's vars and secrets bound over each one's own. @internal */
export function createHarnessInput(options: HarnessInputOptions, configPath: string): TestHarnessOptions {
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

/** `input` with each Worker `vars` names bound over its current vars, `names` holding the Workers' served names in input order; throws naming a Worker it does not serve. @internal */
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

/** `input` resolved against `origin` for the Worker served as `name`, `names` holding the served names; throws naming a Worker it does not serve. @internal */
export function resolveWorkerRequest(names: readonly string[], origin: string, name: string, input: string | URL): URL {
  if (!names.includes(name)) throw new Error(`serveWorker: \`fetchWorker\` names \`${name}\`, which is not a Worker this harness serves`);
  return new URL(input, origin);
}

/** `response` with its body read through a reader taken at once, chunk by chunk until read or canceled; a bodiless response as it is. @internal */
export function detachResponseBody(response: Response): Response {
  if (response.body === null) return response;
  // Miniflare shares this stream with an undici Response nothing holds, whose collection cancels the stream unless it is locked.
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await reader.read();
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

let harnessGeneration = 0;

function issueHarnessGeneration(): number {
  harnessGeneration += 1;
  return harnessGeneration;
}

interface ReadWorker {
  worker: CompanionWorkerOptions;
  name: string;
  raw: RawConfig;
  secrets: Record<string, string>;
}

function refuseConfigGenerationVar(raw: RawConfig, config: string): void {
  refuseGenerationVar(raw["vars"], `\`${config}\`'s \`vars\``);
  const env = servedEnvironment(raw);
  if (env !== undefined) refuseGenerationVar(raw.env?.[env]?.["vars"], `\`${config}\`'s \`env.${env}.vars\``);
}

async function readWorker(worker: CompanionWorkerOptions): Promise<ReadWorker> {
  const raw = experimental_readRawConfig({ config: worker.config }).rawConfig as RawConfig;
  refuseConfigGenerationVar(raw, worker.config);
  const secrets = resolveHarnessSecrets(raw, await loadSecretFixtures(worker.config, worker.secretsModule), worker.secrets);
  refuseGenerationVar(secrets, `a secret of \`${worker.config}\``);
  return { worker, name: String(servedDeployment(raw).effective.name), raw, secrets };
}

function environmentOf(raw: RawConfig): ServedEnvironment {
  const env = servedEnvironment(raw);
  return env === undefined ? {} : { env };
}

function writeDerivedConfig(path: string, raw: RawConfig, config: string): string {
  writeFileSync(path, JSON.stringify(resolveConfigPaths(raw, dirname(resolve(config)))));
  return path;
}

/** Starts a Worker and its companions under wrangler's `createTestHarness`, its origin known to it as `SITE_ORIGIN`, and resolves once every served Worker runs the start's build. @public */
export async function serveWorker(options: ServeWorkerOptions): Promise<ServedWorker> {
  refuseGenerationVar(options.vars, "`vars`");
  for (const companion of options.with ?? []) refuseGenerationVar(companion.vars, `companion \`${companion.config}\`'s \`vars\``);
  const primary = await readWorker(options);
  const companions: ReadWorker[] = [];
  for (const companion of options.with ?? []) companions.push(await readWorker(companion));
  const dir = mkdtempSync(join(tmpdir(), "forge-harness-"));
  const derived = writeDerivedConfig(join(dir, "wrangler.json"), deriveHarnessConfig(primary.raw, options), options.config);
  const input = createHarnessInput(
    {
      ...options,
      ...environmentOf(primary.raw),
      secrets: primary.secrets,
      with: companions.map(({ worker, raw, secrets }, index) => ({
        ...worker,
        ...environmentOf(raw),
        secrets,
        config: writeDerivedConfig(join(dir, `${index + 1}.wrangler.json`), deriveCompanionConfig(raw, options), worker.config),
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
  const stampedUpdate = createStampedUpdate(harness.update.bind(harness), harness, names, issueHarnessGeneration);
  harness.update = (next) => build(() => stampedUpdate(next));
  const start = async (): Promise<string> => {
    const { url } = await harness.listen();
    url.hostname = options.siteHost ?? "127.0.0.1";
    await stampedUpdate(withSiteOrigin(input, url.origin));
    return url.origin;
  };
  try {
    const origin = await build(start);
    const setVars = async (vars: Readonly<Record<string, Readonly<Record<string, string>>>>): Promise<void> => {
      for (const [name, next] of Object.entries(vars)) refuseGenerationVar(next, `\`setVars\` for \`${name}\``);
      await harness.update((current) => withSiteOrigin(withWorkerVars(current, names, vars), origin));
    };
    const fetchWorker = async (name: string, target: string | URL, init?: RequestInit): Promise<Response> => {
      const url = resolveWorkerRequest(names, origin, name, target);
      return detachResponseBody((await harness.getWorker(name).fetch(url.href, init as never)) as unknown as Response);
    };
    return { harness, origin, setVars, fetchWorker };
  } catch (error) {
    await harness.close();
    throw error;
  }
}
