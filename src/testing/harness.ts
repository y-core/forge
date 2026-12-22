import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { createTestHarness, experimental_readRawConfig } from "wrangler";
import type { TestHarness } from "wrangler";

import { loadSecretFixtures } from "../tooling/cf/secrets/fixtures";
import {
  createHarnessInput,
  deriveCompanionConfig,
  deriveHarnessConfig,
  detachResponseBody,
  enqueueStart,
  resolveConfigPaths,
  resolveHarnessSecrets,
  resolveWorkerRequest,
  servedDeployment,
  servedEnvironment,
  withDevConditions,
  withoutShellBindings,
  withSiteOrigin,
  withWorkerVars,
} from "./harness-config";
import { createStampedUpdate, refuseGenerationVar } from "./harness-generation";
import type { RawConfig, ServedEnvironment } from "./types";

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
  /** Bound over the committed fixtures, key by key; between them they supply every name in the served block's `secrets.required`, or `serveWorker` throws naming the first one missing. */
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
  /** Bound over the companion's committed fixtures, key by key; between them they supply every name in its served block's `secrets.required`, or `serveWorker` throws naming the first one missing. */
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
