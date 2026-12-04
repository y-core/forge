import { rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

import { createTestHarness, experimental_readRawConfig } from "wrangler";
import type { TestHarness, TestHarnessOptions } from "wrangler";

import { appendForgeDev, FORGE_DEV_DEFINE } from "../tooling/cf/dev/conditions";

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
  secrets?: Record<string, string>;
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
export function derivedConfig(raw: RawConfig, options: Pick<ServeWorkerOptions, "entry" | "dev" | "compatibilityFlags"> = {}): RawConfig {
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

/** `start` run with `forge-dev` among `WRANGLER_BUILD_CONDITIONS`, the variable put back as it was however `start` ends. @internal */
export async function withDevConditions<T>(start: () => Promise<T>): Promise<T> {
  const previous = process.env.WRANGLER_BUILD_CONDITIONS;
  process.env.WRANGLER_BUILD_CONDITIONS = appendForgeDev(previous);
  try {
    return await start();
  } finally {
    if (previous === undefined) delete process.env.WRANGLER_BUILD_CONDITIONS;
    else process.env.WRANGLER_BUILD_CONDITIONS = previous;
  }
}

// Wrangler reads the build conditions from the shared process env on every bundle, so a strict start overlapping a dev one would
// bundle armed; starts therefore run one at a time.
let startQueue: Promise<unknown> = Promise.resolve();

/** `start` run once every start queued before it has settled. @internal */
export function queueStart<T>(start: () => Promise<T>): Promise<T> {
  const run = startQueue.then(start, start);
  startQueue = run.catch(() => undefined);
  return run;
}

/** The harness input serving the config file at `configPath`, the caller's vars and secrets bound over its own. @internal */
export function harnessInput(options: ServeWorkerOptions, configPath: string): TestHarnessOptions {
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
  // Beside the original, so every relative path and `.dev.vars` resolve as they do for it. Served by path rather than inline,
  // because only a path input takes vars and secrets that bind over `.dev.vars`.
  const derived = join(dirname(resolve(options.config)), `.wrangler-harness-${crypto.randomUUID()}.json`);
  const raw = experimental_readRawConfig({ config: options.config }).rawConfig as RawConfig;
  writeFileSync(derived, JSON.stringify(derivedConfig(raw, options)));
  const input = harnessInput(options, derived);
  const harness = createTestHarness(input);
  const close = harness.close.bind(harness);
  harness.close = async () => {
    try {
      await close();
    } finally {
      rmSync(derived, { force: true });
    }
  };
  const start = async (): Promise<string> => {
    const { url } = await harness.listen();
    url.hostname = options.siteHost ?? "127.0.0.1";
    await harness.update(withSiteOrigin(input, url.origin));
    return url.origin;
  };
  try {
    return { harness, origin: await queueStart(options.dev === true ? () => withDevConditions(start) : start) };
  } catch (error) {
    await harness.close();
    throw error;
  }
}
