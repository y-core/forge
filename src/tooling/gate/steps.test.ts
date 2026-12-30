import { describe, expect, it } from "bun:test";

import { createCheckResult } from "./finding";
import { DEFAULT_GATE_INPUTS, failsWhenAbsent, holdsPass, isCheckStep, selectStepRuns } from "./steps";
import { flattenStepTiers, resolveTiers, createTierRef } from "./tiers";
import { GATE_TIERS } from "./types";
import type { CheckResult, GateTier, ResolvedTiers, StampReadings, Step, StepPass, StepTiers } from "./types";

function resolved(tiers: StepTiers): ResolvedTiers {
  const result = resolveTiers(tiers);
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

function ladder(rows: { [K in GateTier]?: readonly Step[] }): ResolvedTiers {
  return resolved({
    static: [...(rows.static ?? [])],
    unit: [createTierRef("static"), ...(rows.unit ?? [])],
    runtime: [createTierRef("unit"), ...(rows.runtime ?? [])],
    push: [createTierRef("runtime"), ...(rows.push ?? [])],
  });
}

const FIXTURE_TIERS: StepTiers = {
  static: [
    { label: "alpha", tail: 10, cmd: ["a"] },
    { label: "beta", tail: 10, cmd: ["b"], fix: ["b", "--write"] },
  ],
  unit: [createTierRef("static"), { label: "delta", tail: 10, cmd: ["d"] }],
  runtime: [createTierRef("unit"), { label: "gamma", tail: 10, cmd: ["c"] }],
  push: [createTierRef("runtime")],
};

const fixture = resolved(FIXTURE_TIERS);

function labelsOf(steps: readonly Step[]): string[] {
  return steps.map((step) => step.label);
}

describe("isCheckStep()", () => {
  const check: Step = { label: "in-process", run: () => createCheckResult([], "walked nothing") };

  it("narrows a step carrying a run function", () => {
    expect(isCheckStep(check)).toBe(true);
  });

  it("leaves a command step to the spawning path", () => {
    expect(flattenStepTiers(FIXTURE_TIERS).every((step) => !isCheckStep(step))).toBe(true);
  });

  it("narrows a check carrying a fixer, whose fixer is a function rather than a command", () => {
    const fixing: Step = { ...check, fix: () => undefined };

    expect(isCheckStep(fixing)).toBe(true);
    expect(typeof fixing.fix).toBe("function");
  });

  it("selects check and command steps alike, since the distinction is how they run, not whether", () => {
    const result = selectStepRuns(resolved({ ...FIXTURE_TIERS, static: [...(FIXTURE_TIERS.static ?? []), check] }), { tier: "static" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(labelsOf(result.data.steps)).toEqual(["alpha", "beta", "in-process"]);
  });

  it("holds a check step back to its tier exactly as a command step is", () => {
    const result = selectStepRuns(ladder({ runtime: [check] }), { tier: "static" });

    expect(result.ok).toBe(false);
  });
});

describe("a check that reads its tier", () => {
  it("type-checks only as an `everyRun` step", () => {
    const run = (tier: GateTier): CheckResult => createCheckResult([], tier);
    const everyRun: Step = { label: "tiered", run, everyRun: true };
    // @ts-expect-error a check that may be reused is given no tier to read
    const reusable: Step = { label: "tiered", run };

    expect([everyRun, reusable].map(isCheckStep)).toEqual([true, true]);
  });
});

describe("selectStepRuns() — an `everyRun` step", () => {
  it("runs whole at runtime though no pending change touches it, unlike the row beside it", () => {
    const row = (label: string): Step => ({ label, tail: 1, cmd: [label], watches: ["db/**"] });
    const table = resolved({ static: [], unit: [], runtime: [{ ...row("writes"), everyRun: true }, row("reads")] });
    const reach = [[], ["docs/A.md"]].map((pending) => {
      const selection = selectStepRuns(table, { tier: "runtime", pending });
      return selection.ok ? selection.data.reach : selection.error;
    });

    expect(reach).toEqual([
      { writes: "whole", reads: "untouched" },
      { writes: "whole", reads: "untouched" },
    ]);
  });
});

describe("holdsPass()", () => {
  const BASE = "a".repeat(40);
  const OTHER = "b".repeat(40);
  const plain: Step = { label: "s", tail: 1, cmd: ["s"] };
  const stamped: Step = { ...plain, stamp: () => "unread" };
  const judging: Step = { ...plain, judgesChange: true };
  const readings = (over: Partial<StampReadings> = {}): StampReadings => ({ recorded: {}, stale: new Set(), unreadable: new Set(), ...over });

  const cases: {
    name: string;
    step: Step;
    pass: StepPass | undefined;
    stamps?: Partial<StampReadings>;
    base?: string;
    changed?: boolean;
    expected: boolean;
  }[] = [
    { name: "a pass and nothing to compare", step: plain, pass: {}, expected: true },
    { name: "no pass", step: plain, pass: undefined, expected: false },
    { name: "a pass a release carried", step: plain, pass: { carriedFrom: OTHER }, expected: true },
    { name: "`everyRun` and a pass", step: { ...plain, everyRun: true }, pass: {}, expected: false },
    { name: "an equal stamp", step: stamped, pass: { stamp: "1" }, stamps: { recorded: { s: "1" } }, expected: true },
    {
      name: "an equal stamp that another tree's pass has since replaced",
      step: stamped,
      pass: { stamp: "1" },
      stamps: { recorded: { s: "1" }, stale: new Set(["s"]) },
      expected: true,
    },
    { name: "a different stamp", step: stamped, pass: { stamp: "1" }, stamps: { recorded: { s: "2" } }, expected: false },
    { name: "a stamp the pass never recorded", step: stamped, pass: {}, stamps: { recorded: { s: "1" } }, expected: false },
    { name: "a recorded stamp that no longer names anything", step: stamped, pass: { stamp: "1" }, expected: false },
    { name: "a stamp that names nothing, then and now", step: stamped, pass: {}, expected: true },
    { name: "a stamp that throws, then and now", step: stamped, pass: {}, stamps: { unreadable: new Set(["s"]) }, expected: false },
    { name: "another step's stamp that throws", step: stamped, pass: {}, stamps: { unreadable: new Set(["t"]) }, expected: true },
    { name: "a change judged against the same base", step: judging, pass: { base: BASE }, base: BASE, changed: true, expected: true },
    { name: "a change judged against another base", step: judging, pass: { base: OTHER }, base: BASE, changed: true, expected: false },
    { name: "another base and no change to judge", step: judging, pass: { base: OTHER }, base: BASE, changed: false, expected: true },
    { name: "another base and a change it does not judge", step: plain, pass: { base: OTHER }, base: BASE, changed: true, expected: true },
  ];
  it.each(cases)("is $expected for $name", ({ step, pass, stamps, base, changed = false, expected }) => {
    expect(holdsPass(step, pass, { stamps: readings(stamps), base, changed })).toBe(expected);
  });
});

describe("failsWhenAbsent()", () => {
  it("skips an absent prerequisite below runtime and fails it from runtime up", () => {
    expect(GATE_TIERS.map(failsWhenAbsent)).toEqual([false, false, true, true]);
  });
});

describe("selectStepRuns() — the resolved tier's rows", () => {
  it("runs the resolved tier's rows in that tier's order", () => {
    const table = resolved({
      static: [
        { label: "lint", tail: 10, cmd: ["oxlint"] },
        { label: "format", tail: 10, cmd: ["oxfmt"] },
      ],
      unit: [{ label: "test", tail: 10, cmd: ["bun"] }, createTierRef("static")],
    });
    const result = selectStepRuns(table, { tier: "unit" });

    expect(result.ok && labelsOf(result.data.steps)).toEqual(["test", "lint", "format"]);
  });

  it("counts the tier's own rows as the total, and calls an unfiltered run unscoped", () => {
    const result = selectStepRuns(fixture, { tier: "unit" });

    expect(result.ok && { total: result.data.total, scoped: result.data.scoped }).toEqual({ total: 3, scoped: false });
  });

  it("runs a tier the table does not declare as the nearest declared tier below it", () => {
    const result = selectStepRuns(resolved({ static: [{ label: "alpha", tail: 10, cmd: ["a"] }] }), { tier: "runtime" });

    expect(result.ok && labelsOf(result.data.steps)).toEqual(["alpha"]);
  });

  it("refuses a run at a tier neither the table nor any tier below it declares", () => {
    const result = selectStepRuns(resolved({ runtime: [{ label: "alpha", tail: 10, cmd: ["a"] }] }), { tier: "unit" });

    expect(result.ok ? "" : result.error).toBe(
      "The step table declares neither the unit tier nor any tier below it — add a `unit` key under `tiers`.",
    );
  });
});

describe("selectStepRuns() — --only filtering", () => {
  it("narrows to the named labels and marks the run scoped", () => {
    const result = selectStepRuns(fixture, { tier: "push", only: ["gamma", "alpha"] });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.scoped).toBe(true);
    expect(result.data.total).toBe(4);
  });

  it("preserves table order regardless of the order the labels were given", () => {
    const result = selectStepRuns(fixture, { tier: "push", only: ["gamma", "alpha"] });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(labelsOf(result.data.steps)).toEqual(["alpha", "gamma"]);
  });

  it("tolerates surrounding whitespace and empty entries between labels", () => {
    const result = selectStepRuns(fixture, { tier: "static", only: [" alpha , , beta "] });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(labelsOf(result.data.steps)).toEqual(["alpha", "beta"]);
  });

  it("is not scoped when --only happens to name every step in the tier", () => {
    const result = selectStepRuns(fixture, { tier: "static", only: ["alpha", "beta"] });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.scoped).toBe(false);
  });
});

describe("selectStepRuns() — refusals", () => {
  it("rejects an unknown label and names every label the tier knows", () => {
    const result = selectStepRuns(fixture, { tier: "static", only: ["nope"] });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('Unknown --only label: "nope". Known labels for a static run: alpha, beta');
  });

  it("rejects a higher-tier label in a static run, pointing at what a static run does hold", () => {
    const result = selectStepRuns(fixture, { tier: "static", only: ["gamma"] });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('Unknown --only label: "gamma". Known labels for a static run: alpha, beta');
  });

  it("rejects an --only list that names nothing at all", () => {
    const result = selectStepRuns(fixture, { tier: "static", only: [" , "] });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('No steps selected for a static run from --only " , " — refusing to report a green gate that ran nothing.');
  });

  it("rejects a tier with no steps rather than reporting an empty run green", () => {
    const result = selectStepRuns(resolved({ static: [] }), { tier: "static" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("No steps selected for a static run — refusing to report a green gate that ran nothing.");
  });

  it("names the unit tier in its refusal, so the message says which run was resolved", () => {
    const result = selectStepRuns(resolved({ unit: [] }), { tier: "unit" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("No steps selected for a unit run — refusing to report a green gate that ran nothing.");
  });

  it("names the push tier in its refusal too", () => {
    const result = selectStepRuns(resolved({ push: [] }), { tier: "push" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("No steps selected for a push run — refusing to report a green gate that ran nothing.");
  });
});

describe("selectStepRuns() — table validity", () => {
  it("selects a step carrying a dependency in a static run, where an absent one is skipped rather than failed", () => {
    const table = resolved({
      static: [{ label: "class-groups", run: () => createCheckResult([], ""), requires: { tool: "tailwindcss", hint: "install it" } }],
    });
    const result = selectStepRuns(table, { tier: "static" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(labelsOf(result.data.steps)).toEqual(["class-groups"]);
  });

  it("allows a dependency on a runtime step too, since the tier decides what its absence means", () => {
    const table = ladder({
      static: [{ label: "unit", tail: 10, cmd: ["bun"] }],
      runtime: [{ label: "browser", tail: 10, cmd: ["playwright"], requires: { tool: "chromium", hint: "install it" } }],
    });

    expect(selectStepRuns(table, { tier: "push" }).ok).toBe(true);
  });

  it("calls no probe, so selection stays pure and a machine cannot change which steps were chosen", () => {
    const table = resolved({
      static: [
        {
          label: "browser",
          tail: 10,
          cmd: ["playwright"],
          requires: {
            tool: "chromium",
            probe: () => {
              throw new Error("the probe belongs to the runner, not the selection");
            },
            hint: "install it",
          },
        },
      ],
    });

    expect(selectStepRuns(table, { tier: "static" }).ok).toBe(true);
  });

  it("refuses a malformed row a lower tier never selects, whichever tier was asked for", () => {
    const table = ladder({ static: [{ label: "lint", tail: 10, cmd: ["l"] }], push: [{ label: "browser", tail: 10, cmd: ["b"], watches: [] }] });

    expect(selectStepRuns(table, { tier: "static" }).ok).toBe(false);
  });
});

describe("selectStepRuns() — the repeatable --only", () => {
  it("takes the array a repeated flag produces", () => {
    const result = selectStepRuns(fixture, { tier: "static", only: ["alpha", "beta"] });
    expect(result.ok && result.data.steps.map((s) => s.label)).toEqual(["alpha", "beta"]);
  });

  it("splits a comma-joined element of that array, so both spellings name the same steps", () => {
    const result = selectStepRuns(fixture, { tier: "static", only: ["alpha,beta"] });
    expect(result.ok && result.data.steps.map((s) => s.label)).toEqual(["alpha", "beta"]);
  });

  it("reads an empty array as the flag's absence, not as a request for nothing", () => {
    const result = selectStepRuns(fixture, { tier: "static", only: [] });
    expect(result.ok && result.data.scoped).toBe(false);
  });
});

describe("selectStepRuns() — the paths a change touches", () => {
  const UI: Step = { label: "ui", tail: 10, cmd: ["u"], watches: ["src/ui/**"] };
  const DOCS: Step = { label: "docs", tail: 10, cmd: ["d"], watches: ["docs/**/*.md", "README.md"] };
  const BROWSER: Step = { label: "browser", tail: 10, cmd: ["b"], watches: ["src/**"] };
  const WATCHED = ladder({ static: [UI, DOCS, { label: "everything", tail: 10, cmd: ["e"] }], runtime: [BROWSER] });

  function affected(
    changed: readonly string[],
    extra: { tier?: "static" | "push"; gateInputs?: readonly string[]; only?: readonly string[] } = {},
  ): string[] {
    const result = selectStepRuns(WATCHED, { tier: extra.tier ?? "push", changed, ...extra });
    return result.ok ? labelsOf(result.data.steps) : [`refused: ${result.error}`];
  }

  it("selects a step whose glob matches a changed path, keeps an undeclared one, and drops the rest", () => {
    expect(affected(["src/ui/button.tsx"])).toEqual(["ui", "everything", "browser"]);
    expect(affected(["docs/NAMESPACES.md"])).toEqual(["docs", "everything"]);
  });

  it("keeps an undeclared step when the only change is a config the root tsconfig extends from outside every gate input", () => {
    expect(affected(["shared/ts/base.json"])).toEqual(["everything"]);
  });

  it("publishes the default gate-wide inputs", () => {
    expect([...DEFAULT_GATE_INPUTS]).toEqual(["package.json", "bun.lock", "bunfig.toml", "tsconfig*.json", "config/**", "../**"]);
  });

  it("selects every step when a default gate-wide input changes", () => {
    for (const path of ["package.json", "bun.lock", "bunfig.toml", "tsconfig.build.json", "config/x.ts", "../bun.lock"]) {
      expect(affected([path])).toEqual(["ui", "docs", "everything", "browser"]);
    }
  });

  it("selects every step when a path matches a gateInputs extension", () => {
    expect(affected(["tools/gen.ts"], { gateInputs: ["tools/**"] })).toEqual(["ui", "docs", "everything", "browser"]);
  });

  it("selects nothing, and refuses nothing, for an empty change list", () => {
    const result = selectStepRuns(WATCHED, { tier: "push", changed: [] });

    expect(result).toEqual({ ok: true, data: { steps: [], reach: {}, total: 4, scoped: true } });
  });

  it("gives an empty selection when no declared glob matches and every step declares one", () => {
    const declared = ladder({ static: [UI, DOCS], runtime: [BROWSER] });
    const result = selectStepRuns(declared, { tier: "push", changed: ["scripts/x.sh"] });

    expect(result.ok && labelsOf(result.data.steps)).toEqual([]);
  });

  it("still refuses an unknown --only label under a change list", () => {
    expect(affected(["src/ui/a.tsx"], { only: ["nope"] })[0]).toStartWith('refused: Unknown --only label: "nope".');
  });

  it("intersects --only with the change list", () => {
    expect(affected(["src/ui/a.tsx"], { only: ["docs", "ui"] })).toEqual(["ui"]);
  });

  it("refuses an empty watches list, which would silently skip the step", () => {
    const result = selectStepRuns(resolved({ static: [{ label: "lint", tail: 10, cmd: ["x"], watches: [] }] }), { tier: "static" });

    expect(result.ok ? "" : result.error).toBe('Step "lint" declares an empty `watches` — omit it to run the step on every change.');
  });

  it("refuses a negated watches entry, since a declaration only widens", () => {
    const result = selectStepRuns(resolved({ static: [{ label: "lint", tail: 10, cmd: ["x"], watches: ["src/**", "!src/gen/**"] }] }), {
      tier: "static",
    });

    expect(result.ok ? "" : result.error).toBe(
      'Step "lint" declares `watches` entry "!src/gen/**" — a declaration only widens, so `!` exclusions are refused.',
    );
  });

  it("refuses a nested watches glob that matches no file, naming the row, the field and the glob", () => {
    const files = ["src/ui/a.ts", "README.md"];
    const refusal = (step: Step): string => {
      const result = selectStepRuns(resolved({ push: [step] }), { tier: "push", files });
      return result.ok ? "" : result.error;
    };

    expect(refusal({ label: "ui", tail: 10, cmd: ["x"], watches: ["src/ui/**", "src/css/**"] })).toBe(
      'Step "ui" declares `watches` glob "src/css/**", which matches no file in the work tree — a renamed path no longer reaches the step, so update the glob.',
    );
  });

  it("accepts a glob whose literal directory exists but holds no matching file yet, and refuses one whose directory is gone", () => {
    const files = ["src/a.ts", "config/steps.ts", "README.md"];
    const refusal = (watches: string[]): string => {
      const result = selectStepRuns(resolved({ static: [{ label: "md", tail: 10, cmd: ["x"], watches }] }), { tier: "static", files });
      return result.ok ? "" : result.error;
    };

    expect(refusal(["src/**/*.md", "config/**/*.md", "**/*.md"])).toBe("");
    expect(refusal(["src/**/*.md", "docs/**/*.md"])).toBe(
      'Step "md" declares `watches` glob "docs/**/*.md", which matches no file in the work tree — a renamed path no longer reaches the step, so update the glob.',
    );
  });

  it("accepts a root-level name, a path above the root, and either half of a file-or-directory pair that matches", () => {
    const step: Step = { label: "lint", tail: 10, cmd: ["x"], watches: [".oxlintignore", "../shared/**", "src", "src/**", "README.md/**"] };

    expect(selectStepRuns(resolved({ static: [step] }), { tier: "static", files: ["src/a.ts", "README.md"] }).ok).toBe(true);
  });

  it("pairs a nested path with the tree beneath it, so a directory named without `/**` is not dead", () => {
    const step: Step = { label: "lint", tail: 10, cmd: ["x"], watches: ["src/ui"] };

    expect(selectStepRuns(resolved({ static: [step] }), { tier: "static", files: ["src/ui/a.ts"] }).ok).toBe(true);
  });

  it("refuses a nested path that names neither a file nor a directory in the work tree", () => {
    const cases: { watches: string[]; dead: string }[] = [
      { watches: ["src/gone.ts"], dead: "src/gone.ts" },
      { watches: ["src/ui/**", "src/u"], dead: "src/u" },
      { watches: ["./src/**"], dead: "./src/**" },
    ];

    for (const { watches, dead } of cases) {
      const result = selectStepRuns(resolved({ static: [{ label: "lint", tail: 10, cmd: ["x"], watches }] }), {
        tier: "static",
        files: ["src/ui/a.ts"],
      });
      expect(result.ok ? "" : result.error).toStartWith(`Step "lint" declares \`watches\` glob "${dead}", which matches no file`);
    }
  });

  it("refuses a dead glob on a row the run's tier and --only leave out, since the table is malformed for every run", () => {
    const table = ladder({
      static: [{ label: "lint", tail: 10, cmd: ["l"] }],
      push: [{ label: "webkit", tail: 10, cmd: ["w"], watches: ["src/gone/**"] }],
    });
    const result = selectStepRuns(table, { tier: "static", only: ["lint"], files: ["src/ui/a.ts"] });

    expect(result.ok ? "" : result.error).toStartWith('Step "webkit" declares `watches` glob "src/gone/**"');
  });

  it("checks no glob against the work tree when no file list is given", () => {
    expect(selectStepRuns(resolved({ static: [{ label: "lint", tail: 10, cmd: ["x"], watches: ["gone/**"] }] }), { tier: "static" }).ok).toBe(true);
  });

  it("keeps the tier order under a change list", () => {
    const table = resolved({ static: [{ label: "lint", tail: 10, cmd: ["l"], watches: ["src/**"] }], push: [BROWSER, createTierRef("static")] });
    const result = selectStepRuns(table, { tier: "push", changed: ["src/a.ts"] });

    expect(result.ok && labelsOf(result.data.steps)).toEqual(["browser", "lint"]);
  });

  it("marks the run scoped under a change list even when every step is selected", () => {
    const result = selectStepRuns(WATCHED, { tier: "push", changed: ["package.json"] });

    expect(result.ok && result.data.scoped).toBe(true);
  });

  it("matches a dotfile and a path above the root", () => {
    const table = resolved({ static: [{ label: "lint", tail: 10, cmd: ["l"], watches: [".oxlintrc*"] }] });

    expect(selectStepRuns(table, { tier: "static", changed: [".oxlintrc.json"] })).toMatchObject({
      ok: true,
      data: { steps: [{ label: "lint" }] },
    });
    expect(affected(["../other/x.ts"], { tier: "static" })).toEqual(["ui", "docs", "everything"]);
  });
});

describe("selectStepRuns() — how each step reaches the pending changes", () => {
  const RUNTIME = ladder({
    static: [{ label: "lint", tail: 10, cmd: ["l"], watches: ["src/**"] }],
    unit: [{ label: "test", tail: 10, cmd: ["t"] }],
    runtime: [
      { label: "browser", tail: 10, cmd: ["b"], watches: ["src/**"] },
      { label: "db", tail: 10, cmd: ["d"], watches: ["db/**"] },
    ],
    push: [{ label: "webkit", tail: 10, cmd: ["w"], watches: ["src/**"] }],
  });

  function reachAt(runTier: GateTier, pending: readonly string[] | undefined, gateInputs?: readonly string[]): Record<string, string> {
    const result = selectStepRuns(RUNTIME, {
      tier: runTier,
      ...(pending === undefined ? {} : { pending }),
      ...(gateInputs === undefined ? {} : { gateInputs }),
    });
    return result.ok ? { ...result.data.reach } : { refused: result.error };
  }

  it("runs a runtime row whose watches a pending change touches whole, and leaves one it misses untouched", () => {
    expect(reachAt("runtime", ["src/ui/a.ts"])).toEqual({ lint: "whole", test: "whole", browser: "whole", db: "untouched" });
  });

  it("leaves every runtime row untouched on a clean tree, and the rows below it whole", () => {
    expect(reachAt("runtime", [])).toEqual({ lint: "whole", test: "whole", browser: "untouched", db: "untouched" });
  });

  it("runs every runtime row whole when a pending change matches a default gate input", () => {
    expect(reachAt("runtime", ["package.json"])).toMatchObject({ browser: "whole", db: "whole" });
  });

  it("runs every runtime row whole when a pending change matches a declared gate input", () => {
    expect(reachAt("runtime", ["tools/gen.ts"], ["tools/**"])).toMatchObject({ browser: "whole", db: "whole" });
  });

  it("runs every row whole below `runtime` and at `push`, whatever is pending", () => {
    const pending = ["src/ui/a.ts"];

    expect(GATE_TIERS.filter((runTier) => runTier !== "runtime").map((runTier) => reachAt(runTier, pending))).toEqual([
      { lint: "whole" },
      { lint: "whole", test: "whole" },
      { lint: "whole", test: "whole", browser: "whole", db: "whole", webkit: "whole" },
    ]);
  });

  it("runs every row whole at `runtime` when no pending list could be read", () => {
    expect(Object.values(reachAt("runtime", undefined)).every((reach) => reach === "whole")).toBe(true);
  });

  it("runs a row --only names whole on a clean tree, so naming an untouched row forces it", () => {
    const result = selectStepRuns(RUNTIME, { tier: "runtime", only: ["db"], pending: [] });

    expect(result.ok && result.data.reach).toEqual({ db: "whole" });
  });

  it("forces only the rows --only names, leaving the others it selects to the pending changes", () => {
    const result = selectStepRuns(RUNTIME, { tier: "runtime", only: ["browser,db"], pending: ["docs/A.md"] });

    expect(result.ok && result.data.reach).toEqual({ browser: "whole", db: "whole" });
    expect(selectStepRuns(RUNTIME, { tier: "runtime", only: ["browser"], pending: [] })).toMatchObject({ data: { reach: { browser: "whole" } } });
  });

  it("keeps an untouched row in the selection and leaves the run unscoped, since the narrowing is the tier's own", () => {
    const result = selectStepRuns(RUNTIME, { tier: "runtime", pending: [] });

    expect(result.ok && { labels: labelsOf(result.data.steps), scoped: result.data.scoped }).toEqual({
      labels: ["lint", "test", "browser", "db"],
      scoped: false,
    });
  });
});

describe("selectStepRuns() — narrowing keys on a row's home tier", () => {
  const DB: Step = { label: "db", tail: 10, cmd: ["d"], watches: ["db/**"] };

  function reachIn(table: ResolvedTiers): Readonly<Record<string, string>> {
    const result = selectStepRuns(table, { tier: "runtime", pending: ["src/ui/a.ts"] });
    return result.ok ? result.data.reach : { refused: result.error };
  }

  it("leaves a runtime-home row whose watches miss the pending changes untouched", () => {
    expect(reachIn(ladder({ runtime: [DB] }))).toEqual({ db: "untouched" });
  });

  it('runs the same row whole when it is declared in static and reached through createTierRef("static")', () => {
    expect(reachIn(ladder({ static: [DB] }))).toEqual({ db: "whole" });
  });
});
