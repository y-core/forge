import { describe, expect, it } from "bun:test";

import { createCheckResult } from "./finding";
import { flattenStepTiers, defineStepsConfig, isStepsConfig, mergeTiers, resolveTiers, createTierRef } from "./tiers";
import type { ResolvedTiers, Step, StepTiers } from "./types";

const row = (label: string): Step => ({ label, run: () => createCheckResult([], label) });

const command = (label: string): Step => ({ label, tail: 10, cmd: [label] });

function resolved(tiers: StepTiers): ResolvedTiers {
  const resolution = resolveTiers(tiers);
  if (!resolution.ok) throw new Error(resolution.error);
  return resolution.data;
}

function refusal(tiers: StepTiers): string {
  const resolution = resolveTiers(tiers);
  return resolution.ok ? "resolved" : resolution.error;
}

function labelsIn(table: ResolvedTiers): Record<string, string[]> {
  return Object.fromEntries(Object.entries(table).map(([key, run]) => [key, run.steps.map((step) => step.label)]));
}

function frozen(tiers: StepTiers): StepTiers {
  for (const entries of Object.values(tiers)) Object.freeze(entries);
  return Object.freeze(tiers);
}

const duplicate = (labels: string, key: string): string =>
  `Duplicate step label in the ${key} tier: ${labels}. A label is the \`--only\` token and the name reported on failure, so it must name exactly one step.`;

const LADDER: StepTiers = {
  static: [row("lint"), row("format")],
  unit: [createTierRef("static"), row("test")],
  runtime: [createTierRef("unit"), command("db:lint")],
  push: [createTierRef("runtime"), command("test:browser")],
};

const LADDER_WITHOUT_PUSH: StepTiers = {
  static: [row("lint")],
  unit: [createTierRef("static"), row("test")],
  runtime: [createTierRef("unit"), command("db:lint")],
};

describe("createTierRef()", () => {
  it("builds a reference naming the tier", () => {
    expect([createTierRef("static"), createTierRef("unit"), createTierRef("runtime"), createTierRef("push")]).toEqual([
      { tier: "static" },
      { tier: "unit" },
      { tier: "runtime" },
      { tier: "push" },
    ]);
  });
});

describe("defineStepsConfig()", () => {
  it("returns the very table it was handed", () => {
    const config = { inputs: ["config/**"], tiers: { static: [row("lint")] } };

    expect(defineStepsConfig(config)).toBe(config);
  });
});

describe("resolveTiers() — expansion", () => {
  it("expands a reference in place, between the rows declared around it", () => {
    expect(labelsIn(resolved({ static: [row("lint")], unit: [row("a"), createTierRef("static"), row("b")] })).unit).toEqual(["a", "lint", "b"]);
  });

  it("expands a ladder of references transitively, each tier a prefix of the one above it in declared order", () => {
    expect(labelsIn(resolved(LADDER))).toEqual({
      static: ["lint", "format"],
      unit: ["lint", "format", "test"],
      runtime: ["lint", "format", "test", "db:lint"],
      push: ["lint", "format", "test", "db:lint", "test:browser"],
    });
  });

  it("keeps a tier's declared order rather than sorting it", () => {
    expect(labelsIn(resolved({ static: [row("format"), row("lint"), row("alpha")] })).static).toEqual(["format", "lint", "alpha"]);
  });

  it("includes the very step objects the lower tier declares", () => {
    const lint = row("lint");

    expect(resolved({ static: [lint], unit: [createTierRef("static")] }).unit?.steps[0]).toBe(lint);
  });

  it("records, for every row a tier reaches, the tier that declares it directly", () => {
    expect(resolved(LADDER).runtime?.home).toEqual({ lint: "static", format: "static", test: "unit", "db:lint": "runtime" });
  });

  it("homes a row reached through two levels of reference in the tier that declares it", () => {
    expect(resolved(LADDER).push?.home).toEqual({ lint: "static", format: "static", test: "unit", "db:lint": "runtime", "test:browser": "push" });
  });

  it("holds only a tier's own rows where it names no reference", () => {
    expect(labelsIn(resolved({ static: [row("lint")], push: [row("browser")] })).push).toEqual(["browser"]);
  });

  it("runs a tier the table does not declare as the nearest declared tier below it, and names that tier", () => {
    const table = resolved({ static: [row("lint")], runtime: [createTierRef("static"), row("db")] });

    expect(labelsIn(table)).toEqual({ static: ["lint"], unit: ["lint"], runtime: ["lint", "db"], push: ["lint", "db"] });
    expect([table.unit?.from, table.runtime?.from, table.push?.from]).toEqual(["static", undefined, "runtime"]);
  });

  it("names the declared tier a fallback runs through two undeclared tiers", () => {
    expect(resolved({ static: [row("lint")] }).push?.from).toBe("static");
  });

  it("homes a fallback tier's rows where the declared tier homes them", () => {
    expect(resolved(LADDER_WITHOUT_PUSH).push?.home).toEqual({ lint: "static", test: "unit", "db:lint": "runtime" });
  });

  it("leaves a tier with no declared tier at or below it out of the result", () => {
    expect(Object.keys(resolved({ unit: [row("test")] }))).toEqual(["unit", "runtime", "push"]);
  });

  it("lets a reference name an undeclared tier that falls back to a declared one", () => {
    expect(labelsIn(resolved({ static: [row("lint")], runtime: [createTierRef("unit"), row("db")] })).runtime).toEqual(["lint", "db"]);
  });

  it("resolves a declared but empty tier to no rows", () => {
    const table = resolved({ static: [], unit: [createTierRef("static")] });

    expect([table.static, table.unit]).toEqual([
      { steps: [], home: {} },
      { steps: [], home: {} },
    ]);
  });

  it("accepts one label in two tiers that do not include each other", () => {
    const table = labelsIn(resolved({ static: [row("lint")], unit: [row("lint")] }));

    expect([table.static, table.unit]).toEqual([["lint"], ["lint"]]);
  });

  it("reads its input without mutating it", () => {
    const input = frozen({ static: [row("lint")], unit: [createTierRef("static"), row("test")] });

    expect(labelsIn(resolved(input)).unit).toEqual(["lint", "test"]);
    expect(input.unit?.map((entry) => ("label" in entry ? entry.label : entry))).toEqual([{ tier: "static" }, "test"]);
  });
});

describe("resolveTiers() — references it refuses", () => {
  it("refuses a reference to a tier neither the table nor any tier below it declares, naming both tiers and the key to add", () => {
    expect(refusal({ unit: [createTierRef("static"), row("test")] })).toBe(
      'The unit tier includes createTierRef("static"), which neither the table nor any tier below it declares — add a `static` key, or drop the reference.',
    );
  });

  it("refuses a reference to the same or a higher tier, which the types forbid and a cast or plain JS does not", () => {
    const self = { static: [row("lint")], unit: [createTierRef("unit") as never] };
    const higher = { static: [row("lint")], unit: [createTierRef("runtime") as never], runtime: [row("db")] };

    expect([refusal(self), refusal(higher)]).toEqual([
      'The unit tier includes createTierRef("unit"), which is not below it — a tier may include only a lower one.',
      'The unit tier includes createTierRef("runtime"), which is not below it — a tier may include only a lower one.',
    ]);
  });

  it("refuses, at compile time and at run time alike, a tier including itself or one above it", () => {
    const tables: StepTiers[] = [
      // @ts-expect-error -- a tier may include only a lower one
      { static: [createTierRef("static")] },
      // @ts-expect-error -- a tier may include only a lower one
      { unit: [createTierRef("unit")] },
      // @ts-expect-error -- a tier may include only a lower one
      { runtime: [createTierRef("push")], push: [] },
    ];

    expect(tables.map(refusal)).toEqual([
      'The static tier includes createTierRef("static"), which is not below it — a tier may include only a lower one.',
      'The unit tier includes createTierRef("unit"), which is not below it — a tier may include only a lower one.',
      'The runtime tier includes createTierRef("push"), which is not below it — a tier may include only a lower one.',
    ]);
  });
});

describe("resolveTiers() — keys that name no tier", () => {
  const KNOWN = "Known tiers: static, unit, runtime, push.";

  const untyped = (tiers: Record<string, unknown>): StepTiers => tiers as StepTiers;

  it("refuses `scheduled`, the former name of `push`, and says to rename it", () => {
    expect(refusal(untyped({ static: [row("lint")], scheduled: [row("browser")] }))).toBe(
      `The step table declares an unknown tier: "scheduled". ${KNOWN} \`scheduled\` is now \`push\` — rename it.`,
    );
  });

  it("refuses any other unknown key by name, offering no rename", () => {
    expect(refusal(untyped({ static: [row("lint")], nightly: [row("browser")] }))).toBe(
      `The step table declares an unknown tier: "nightly". ${KNOWN}`,
    );
  });

  it("names every unknown key at once, before it reports what else is wrong with the table", () => {
    expect(refusal(untyped({ static: [row("lint"), row("lint")], nightly: [], weekly: [] }))).toBe(
      `The step table declares an unknown tier: "nightly", "weekly". ${KNOWN}`,
    );
  });

  it.each([
    ["first", (known: StepTiers, stale: StepTiers) => mergeTiers(stale, known)],
    ["second", (known: StepTiers, stale: StepTiers) => mergeTiers(known, stale)],
  ] as const)("still refuses the key once `mergeTiers` has merged it in from its %s table", (_position, merge) => {
    expect(refusal(merge({ static: [row("lint")] }, untyped({ scheduled: [row("browser")] })))).toBe(
      `The step table declares an unknown tier: "scheduled". ${KNOWN} \`scheduled\` is now \`push\` — rename it.`,
    );
  });
});

describe("resolveTiers() — duplicate labels", () => {
  it("refuses a label one tier declares twice directly, whether the rows are checks or commands", () => {
    expect([refusal({ static: [row("lint"), row("lint")] }), refusal({ static: [command("lint"), command("lint")] })]).toEqual([
      duplicate("lint", "static"),
      duplicate("lint", "static"),
    ]);
  });

  it("refuses a label a tier declares directly and also reaches through a reference, naming the including tier", () => {
    expect(refusal({ static: [row("lint")], unit: [createTierRef("static"), row("lint")] })).toBe(duplicate("lint", "unit"));
  });

  it("names every duplicated label once, however many times each repeats", () => {
    expect(refusal({ static: [row("a"), row("a"), row("a"), row("b"), row("b"), row("c")] })).toBe(duplicate("a, b", "static"));
  });

  it("refuses the whole table for a duplicate in push, so a static run of it is refused too", () => {
    const tiers: StepTiers = { static: [row("lint")], push: [row("browser"), row("browser")] };

    expect(refusal(tiers)).toBe(duplicate("browser", "push"));
  });

  it("refuses a duplicate brought in by including a tier twice", () => {
    expect(refusal({ static: [row("lint")], unit: [createTierRef("static"), createTierRef("static")] })).toBe(duplicate("lint", "unit"));
  });
});

describe("mergeTiers()", () => {
  it("concatenates each tier the first table's rows first, references kept where they stood", () => {
    const [a, b, c] = [row("a"), row("b"), row("c")];

    expect(mergeTiers({ static: [a], unit: [createTierRef("static"), b] }, { unit: [c] })).toEqual({
      static: [a],
      unit: [createTierRef("static"), b, c],
    });
  });

  it("declares a tier either table declares, even an empty one, and no tier neither declares", () => {
    const a = row("a");

    expect(mergeTiers({ static: [] }, { runtime: [a] })).toEqual({ static: [], runtime: [a] });
    expect(Object.keys(mergeTiers({ static: [] }, { runtime: [a] }))).toEqual(["static", "runtime"]);
  });

  it("mutates neither table", () => {
    const left = frozen({ unit: [row("a")] });
    const right = frozen({ unit: [row("b")] });

    expect(mergeTiers(left, right).unit?.map((entry) => ("label" in entry ? entry.label : entry))).toEqual(["a", "b"]);
    expect([left.unit?.length, right.unit?.length]).toEqual([1, 1]);
  });

  it("merges two complete tables into one that resolves to the duplicate-label refusal, since each expands its lower tier", () => {
    const complete = (): StepTiers => ({ static: [row("lint")], unit: [createTierRef("static")] });

    expect(refusal(mergeTiers(complete(), complete()))).toBe(duplicate("lint", "static"));
  });
});

describe("flattenStepTiers()", () => {
  it("lists every step a table declares directly, skipping references", () => {
    const [a, b] = [row("a"), row("b")];

    expect(flattenStepTiers({ static: [a], unit: [createTierRef("static"), b] })).toEqual([a, b]);
  });

  it("walks the tiers in ascending order whatever order the table's keys were written in", () => {
    const [lint, test, db, browser] = [row("lint"), row("test"), row("db"), row("browser")];

    expect(flattenStepTiers({ push: [browser], runtime: [db], unit: [test], static: [lint] })).toEqual([lint, test, db, browser]);
  });

  it("keeps a tier's declared order", () => {
    const [b, a] = [row("b"), row("a")];

    expect(flattenStepTiers({ static: [b, a] })).toEqual([b, a]);
  });

  it("lists nothing for an empty table", () => {
    expect(flattenStepTiers({})).toEqual([]);
  });
});

const LOADED_DEFAULTS: { value: unknown; expected: boolean }[] = [
  { value: { tiers: {} }, expected: true },
  { value: { inputs: ["x"], tiers: { static: [] } }, expected: true },
  { value: [], expected: false },
  { value: null, expected: false },
  { value: undefined, expected: false },
  { value: "config", expected: false },
  { value: {}, expected: false },
  { value: { tiers: [] }, expected: false },
  { value: { tiers: null }, expected: false },
  { value: { tiers: "static" }, expected: false },
];

describe("isStepsConfig()", () => {
  for (const { value, expected } of LOADED_DEFAULTS) {
    it(`answers ${expected} for ${JSON.stringify(value)}`, () => {
      expect(isStepsConfig(value)).toBe(expected);
    });
  }
});
