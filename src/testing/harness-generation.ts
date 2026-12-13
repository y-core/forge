import type { TestHarness, TestHarnessOptions } from "wrangler";

import type { GenerationProbeOptions, GenerationProbeTarget } from "./types";

const HARNESS_GENERATION_VAR = "FORGE_HARNESS_GENERATION";

/** Throws naming `source` when `vars` sets the harness's reserved `FORGE_HARNESS_GENERATION`. @internal */
export function refuseGenerationVar(vars: unknown, source: string): void {
  if (vars !== null && typeof vars === "object" && Object.hasOwn(vars, HARNESS_GENERATION_VAR)) {
    throw new Error(`serveWorker: ${source} sets \`${HARNESS_GENERATION_VAR}\`, a var the harness reserves for itself`);
  }
}

/** `input` with `FORGE_HARNESS_GENERATION` set to `generation` on every Worker it serves from a config path, over every other var. @internal */
export function withGeneration(input: TestHarnessOptions, generation: number): TestHarnessOptions {
  return {
    ...input,
    workers: input.workers.map((worker) =>
      "config" in worker ? worker : { ...worker, vars: { ...worker.vars, [HARNESS_GENERATION_VAR]: String(generation) } },
    ),
  };
}

/** The served names, in input order, of the Workers {@link withGeneration} stamps, skipping each inline `config` entry. @internal */
export function filterStampedNames(workers: TestHarnessOptions["workers"], names: readonly string[]): string[] {
  return names.filter((_, index) => {
    const worker = workers[index];
    return worker !== undefined && !("config" in worker);
  });
}

const sleepFor = (ms: number): Promise<void> => new Promise((settle) => setTimeout(settle, ms));

async function isServing(target: GenerationProbeTarget, name: string, expected: string): Promise<boolean> {
  const env = await target.getWorker(name).getEnv();
  return env[HARNESS_GENERATION_VAR] === expected;
}

/** Resolves once every Worker in `names` reports `generation` as its `FORGE_HARNESS_GENERATION`, read again each `intervalMs`; throws naming the Workers still stale after `timeoutMs`. @internal */
export async function waitForGeneration(
  target: GenerationProbeTarget,
  names: readonly string[],
  generation: number,
  { timeoutMs = 10_000, intervalMs = 25, now = Date.now, sleep = sleepFor }: GenerationProbeOptions = {},
): Promise<void> {
  const expected = String(generation);
  const deadline = now() + timeoutMs;
  let stale = [...names];
  for (;;) {
    const serving = await Promise.all(stale.map((name) => isServing(target, name, expected).catch(() => false)));
    stale = stale.filter((_, index) => !serving[index]);
    if (stale.length === 0) return;
    if (now() >= deadline) break;
    await sleep(intervalMs);
  }
  const listed = stale.map((name) => `\`${name}\``).join(", ");
  throw new Error(`serveWorker: update ${expected} did not reach ${listed} within ${timeoutMs} ms`);
}

/** An update that stamps the next input with a generation from `nextGeneration`, runs wrangler's own `update` on it, then waits until every stamped Worker in `names` reports that generation. @internal */
export function createStampedUpdate(
  update: TestHarness["update"],
  target: GenerationProbeTarget,
  names: readonly string[],
  nextGeneration: () => number,
  probe: GenerationProbeOptions = {},
): (next: Parameters<TestHarness["update"]>[0]) => Promise<void> {
  return async (next) => {
    const generation = nextGeneration();
    let stamped: TestHarnessOptions | undefined;
    await update((current) => {
      stamped = withGeneration(typeof next === "function" ? next(current) : next, generation);
      return stamped;
    });
    await waitForGeneration(target, filterStampedNames(stamped?.workers ?? [], names), generation, probe);
  };
}
