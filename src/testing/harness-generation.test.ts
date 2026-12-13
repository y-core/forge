import { describe, expect, it } from "bun:test";

import type { TestHarness, TestHarnessOptions } from "wrangler";

import { createStampedUpdate, filterStampedNames, refuseGenerationVar, waitForGeneration, withGeneration } from "./harness-generation";
import type { GenerationProbeTarget } from "./types";

describe("withGeneration", () => {
  const INPUT = {
    root: "/app",
    workers: [
      { configPath: "/tmp/wrangler.json", vars: { SITE_ORIGIN: "http://127.0.0.1:1", FORGE_HARNESS_GENERATION: "1" } },
      { configPath: "/tmp/1.wrangler.json", env: "test", secrets: { KEY: "k" } },
      { config: { name: "inline", main: "worker.js", vars: { MODE: "inline" } } },
    ],
  };

  it("sets FORGE_HARNESS_GENERATION on the primary and each companion over the var of that name, keeping every other var and key", () => {
    expect(withGeneration(INPUT, 2)).toEqual({
      root: "/app",
      workers: [
        { configPath: "/tmp/wrangler.json", vars: { SITE_ORIGIN: "http://127.0.0.1:1", FORGE_HARNESS_GENERATION: "2" } },
        { configPath: "/tmp/1.wrangler.json", env: "test", secrets: { KEY: "k" }, vars: { FORGE_HARNESS_GENERATION: "2" } },
        INPUT.workers[2],
      ],
    });
  });

  it("leaves an inline config entry as it was", () => {
    expect(withGeneration(INPUT, 2).workers[2]).toBe(INPUT.workers[2]);
  });

  it("stamps the later of two successive generations over the earlier on every config-path Worker", () => {
    const vars = withGeneration(withGeneration(INPUT, 7), 8).workers.map((worker) => ("config" in worker ? null : worker.vars));

    expect(vars).toEqual([{ SITE_ORIGIN: "http://127.0.0.1:1", FORGE_HARNESS_GENERATION: "8" }, { FORGE_HARNESS_GENERATION: "8" }, null]);
  });

  it("returns a new input and leaves the one it was given alone", () => {
    const before = structuredClone(INPUT);
    withGeneration(INPUT, 2);

    expect(INPUT).toEqual(before);
  });
});

describe("filterStampedNames", () => {
  it("keeps each config-path Worker's served name, in input order, and skips each inline config entry", () => {
    const workers = [
      { config: { name: "inline-first" } },
      { configPath: "/tmp/wrangler.json" },
      { config: { name: "inline-middle" } },
      { configPath: "/tmp/2.wrangler.json" },
      { configPath: "/tmp/1.wrangler.json" },
    ];

    expect(filterStampedNames(workers, ["a", "issuer", "b", "books", "notes"])).toEqual(["issuer", "books", "notes"]);
  });

  it("skips a name past the last Worker", () => {
    expect(filterStampedNames([{ configPath: "/tmp/wrangler.json" }], ["issuer", "notes"])).toEqual(["issuer"]);
  });
});

type Answer = string | Error;

function createFakeProbeTarget(script: Record<string, readonly Answer[]>): { target: GenerationProbeTarget; reads: Record<string, number> } {
  const reads: Record<string, number> = Object.fromEntries(Object.keys(script).map((name) => [name, 0]));
  const target = {
    getWorker: (name: string) => ({
      getEnv: async (): Promise<Record<string, unknown>> => {
        const answers = script[name] ?? [];
        const answer = answers[Math.min(reads[name] ?? 0, answers.length - 1)];
        reads[name] = (reads[name] ?? 0) + 1;
        if (answer instanceof Error) throw answer;
        return { MODE: "test", ...(answer === undefined ? {} : { FORGE_HARNESS_GENERATION: answer }) };
      },
    }),
  };
  return { target, reads };
}

function createFakeClock(): { now: () => number; sleep: (ms: number) => Promise<void>; slept: number[] } {
  let at = 0;
  const slept: number[] = [];
  return {
    now: () => at,
    sleep: async (ms) => {
      slept.push(ms);
      at += ms;
    },
    slept,
  };
}

function createFakeGatedClock(): { now: () => number; sleep: (ms: number) => Promise<void>; release: () => void } {
  let at = 0;
  const waiting: (() => void)[] = [];
  return {
    now: () => at,
    sleep: (ms) =>
      new Promise((settle) => {
        waiting.push(() => {
          at += ms;
          settle();
        });
      }),
    release: () => waiting.shift()?.(),
  };
}

const flush = (): Promise<void> => new Promise((settle) => setTimeout(settle, 0));

describe("waitForGeneration", () => {
  it("resolves once a Worker that first answers an earlier generation answers this one", async () => {
    const { target, reads } = createFakeProbeTarget({ issuer: ["4", "4", "5"] });
    const clock = createFakeClock();

    await waitForGeneration(target, ["issuer"], 5, { intervalMs: 25, ...clock });

    expect([reads, clock.slept]).toEqual([{ issuer: 3 }, [25, 25]]);
  });

  it("counts a Worker with no generation var as stale until it carries one", async () => {
    const { target, reads } = createFakeProbeTarget({ issuer: ["", "5"] });

    await waitForGeneration(target, ["issuer"], 5, createFakeClock());

    expect(reads).toEqual({ issuer: 2 });
  });

  it("counts an env read that rejects as stale and resolves once a later read answers the generation", async () => {
    const { target, reads } = createFakeProbeTarget({ issuer: [new Error("other side closed"), "5"] });

    await waitForGeneration(target, ["issuer"], 5, createFakeClock());

    expect(reads).toEqual({ issuer: 2 });
  });

  it("waits for a late Worker without reading again the one that answered the generation at once", async () => {
    const { target, reads } = createFakeProbeTarget({ issuer: ["5"], notes: ["4", "4", "4", "5"] });

    await waitForGeneration(target, ["issuer", "notes"], 5, createFakeClock());

    expect(reads).toEqual({ issuer: 1, notes: 4 });
  });

  it("resolves without a read or a wait when no Worker is named", async () => {
    const { target, reads } = createFakeProbeTarget({ issuer: ["4"] });
    const clock = createFakeClock();

    await waitForGeneration(target, [], 5, clock);

    expect([reads, clock.slept]).toEqual([{ issuer: 0 }, []]);
  });

  it("reads each stale Worker every intervalMs and throws at the first read past timeoutMs, naming only the Workers still stale, in the order given", async () => {
    const { target, reads } = createFakeProbeTarget({ issuer: ["5"], notes: ["4"], books: [new Error("other side closed")] });
    const clock = createFakeClock();

    const error = await waitForGeneration(target, ["notes", "issuer", "books"], 5, { timeoutMs: 100, intervalMs: 40, ...clock }).catch(
      (thrown: unknown) => thrown,
    );

    expect([error, reads, clock.slept]).toEqual([
      new Error("serveWorker: update 5 did not reach `notes`, `books` within 100 ms"),
      { issuer: 1, notes: 4, books: 4 },
      [40, 40, 40],
    ]);
  });

  it("throws at a read landing on the deadline itself, without waiting another interval", async () => {
    const { target, reads } = createFakeProbeTarget({ issuer: ["4"] });
    const clock = createFakeClock();

    const error = await waitForGeneration(target, ["issuer"], 5, { timeoutMs: 80, intervalMs: 40, ...clock }).catch((thrown: unknown) => thrown);

    expect([error, reads, clock.slept]).toEqual([new Error("serveWorker: update 5 did not reach `issuer` within 80 ms"), { issuer: 3 }, [40, 40]]);
  });

  it("waits 10,000 ms in steps of 25 ms where no timeoutMs or intervalMs is given", async () => {
    const { target, reads } = createFakeProbeTarget({ issuer: ["4"] });
    const clock = createFakeClock();

    const error = await waitForGeneration(target, ["issuer"], 5, clock).catch((thrown: unknown) => thrown);

    expect([error, reads, clock.slept.length, new Set(clock.slept)]).toEqual([
      new Error("serveWorker: update 5 did not reach `issuer` within 10000 ms"),
      { issuer: 401 },
      400,
      new Set([25]),
    ]);
  });
});

describe("createStampedUpdate", () => {
  const PRIMARY = { configPath: "/tmp/wrangler.json", vars: { MODE: "test" } };
  const COMPANION = { configPath: "/tmp/1.wrangler.json" };
  const NAMES = ["issuer", "notes"];

  function varsOf(input: TestHarnessOptions, index: number): Record<string, unknown> {
    const worker = input.workers[index];
    if (worker === undefined) return {};
    return ("config" in worker ? worker.config.vars : worker.vars) ?? {};
  }

  function createFakeHarness(
    initial: TestHarnessOptions,
    names: readonly string[],
    staleReads: Record<string, number> = {},
  ): { update: TestHarness["update"]; target: GenerationProbeTarget; applied: TestHarnessOptions[]; reads: Record<string, number> } {
    let previous = initial;
    let current = initial;
    let behind: Record<string, number> = {};
    const applied: TestHarnessOptions[] = [];
    const reads: Record<string, number> = Object.fromEntries(names.map((name) => [name, 0]));
    const update: TestHarness["update"] = async (next) => {
      previous = current;
      current = typeof next === "function" ? next(current) : next;
      applied.push(current);
      behind = { ...staleReads };
    };
    const target = {
      getWorker: (name: string) => ({
        getEnv: async (): Promise<Record<string, unknown>> => {
          reads[name] = (reads[name] ?? 0) + 1;
          const lagging = (behind[name] ?? 0) > 0;
          if (lagging) behind[name] = (behind[name] ?? 0) - 1;
          return varsOf(lagging ? previous : current, names.indexOf(name));
        },
      }),
    };
    return { update, target, applied, reads };
  }

  it("stamps an input with the generation nextGeneration issues, on every Worker, and resolves once each reports it", async () => {
    const fake = createFakeHarness({ workers: [PRIMARY, COMPANION] }, NAMES);

    await createStampedUpdate(fake.update, fake.target, NAMES, () => 41, createFakeClock())({ workers: [PRIMARY, COMPANION] });

    expect([fake.applied, fake.reads]).toEqual([
      [
        {
          workers: [
            { configPath: "/tmp/wrangler.json", vars: { MODE: "test", FORGE_HARNESS_GENERATION: "41" } },
            { configPath: "/tmp/1.wrangler.json", vars: { FORGE_HARNESS_GENERATION: "41" } },
          ],
        },
      ],
      { issuer: 1, notes: 1 },
    ]);
  });

  it("stamps what a (current) => input function makes of the current input", async () => {
    const fake = createFakeHarness({ workers: [PRIMARY, COMPANION] }, NAMES);
    const stamped = createStampedUpdate(fake.update, fake.target, NAMES, () => 41, createFakeClock());

    await stamped((current) => ({ ...current, workers: current.workers.map((worker) => ({ ...worker, vars: { ROUND: "1" } })) }));

    expect(fake.applied).toEqual([
      {
        workers: [
          { configPath: "/tmp/wrangler.json", vars: { ROUND: "1", FORGE_HARNESS_GENERATION: "41" } },
          { configPath: "/tmp/1.wrangler.json", vars: { ROUND: "1", FORGE_HARNESS_GENERATION: "41" } },
        ],
      },
    ]);
  });

  it("stays pending while a Worker answers its env from before the update, and resolves at its first read of the update", async () => {
    const fake = createFakeHarness({ workers: [PRIMARY, COMPANION] }, NAMES, { notes: 2 });
    const clock = createFakeGatedClock();
    let settled = false;
    const done = createStampedUpdate(
      fake.update,
      fake.target,
      NAMES,
      () => 41,
      clock,
    )({ workers: [PRIMARY, COMPANION] }).then(() => {
      settled = true;
    });
    const seen: unknown[] = [];
    for (let round = 0; round < 3; round += 1) {
      await flush();
      seen.push({ settled, reads: { ...fake.reads } });
      clock.release();
    }
    await done;

    expect(seen).toEqual([
      { settled: false, reads: { issuer: 1, notes: 1 } },
      { settled: false, reads: { issuer: 1, notes: 2 } },
      { settled: true, reads: { issuer: 1, notes: 3 } },
    ]);
  });

  it("waits on no inline config entry, which carries no generation", async () => {
    const inline = { config: { name: "inline", main: "worker.js", vars: { MODE: "inline" } } };
    const fake = createFakeHarness({ workers: [PRIMARY, inline] }, ["issuer", "inline"]);

    await createStampedUpdate(fake.update, fake.target, ["issuer", "inline"], () => 41, { timeoutMs: 50, ...createFakeClock() })({
      workers: [PRIMARY, inline],
    });

    expect(fake.reads).toEqual({ issuer: 1, inline: 0 });
  });

  it("stamps two successive calls with successive generations from nextGeneration", async () => {
    const fake = createFakeHarness({ workers: [PRIMARY, COMPANION] }, NAMES);
    let issued = 40;
    const stamped = createStampedUpdate(fake.update, fake.target, NAMES, () => (issued += 1), createFakeClock());

    await stamped({ workers: [PRIMARY, COMPANION] });
    await stamped((current) => current);

    expect(fake.applied.map(({ workers }) => workers.map((worker) => ("config" in worker ? null : worker.vars)))).toEqual([
      [{ MODE: "test", FORGE_HARNESS_GENERATION: "41" }, { FORGE_HARNESS_GENERATION: "41" }],
      [{ MODE: "test", FORGE_HARNESS_GENERATION: "42" }, { FORGE_HARNESS_GENERATION: "42" }],
    ]);
  });

  it("rejects naming the Worker that never reports the update, on the probe options it was given", async () => {
    const fake = createFakeHarness({ workers: [PRIMARY, COMPANION] }, NAMES, { notes: Number.POSITIVE_INFINITY });
    const clock = createFakeClock();

    const error = await createStampedUpdate(fake.update, fake.target, NAMES, () => 41, { timeoutMs: 50, intervalMs: 25, ...clock })({
      workers: [PRIMARY, COMPANION],
    }).catch((thrown: unknown) => thrown);

    expect([error, fake.reads, clock.slept]).toEqual([
      new Error("serveWorker: update 41 did not reach `notes` within 50 ms"),
      { issuer: 1, notes: 3 },
      [25, 25],
    ]);
  });
});

describe("refuseGenerationVar", () => {
  const refused = [
    { vars: { FORGE_HARNESS_GENERATION: "1" }, source: "`vars`" },
    { vars: { MODE: "test", FORGE_HARNESS_GENERATION: "" }, source: "`setVars` for `notes`" },
    { vars: { FORGE_HARNESS_GENERATION: 7 }, source: "`/app/wrangler.jsonc`'s `env.test.vars`" },
  ];

  for (const { vars, source } of refused) {
    it(`refuses ${JSON.stringify(vars)}, naming ${source} as what sets it`, () => {
      expect(() => refuseGenerationVar(vars, source)).toThrow(
        new Error(`serveWorker: ${source} sets \`FORGE_HARNESS_GENERATION\`, a var the harness reserves for itself`),
      );
    });
  }

  const accepted = [
    { name: "vars without the name", vars: { MODE: "test", FORGE_HARNESS_GENERATIONS: "1" } },
    { name: "empty vars", vars: {} },
    { name: "the name only inherited", vars: Object.create({ FORGE_HARNESS_GENERATION: "1" }) as object },
    { name: "an array holding the name", vars: ["FORGE_HARNESS_GENERATION"] },
    { name: "undefined", vars: undefined },
    { name: "null", vars: null },
    { name: "the name as a string", vars: "FORGE_HARNESS_GENERATION" },
  ];

  for (const { name, vars } of accepted) {
    it(`accepts ${name}`, () => {
      expect(refuseGenerationVar(vars, "`vars`")).toBeUndefined();
    });
  }
});
