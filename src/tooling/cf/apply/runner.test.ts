import { describe, expect, it } from "bun:test";

import { CliError } from "../../cli/errors";
import { stylePlain } from "../../term/color";
import { runApply } from "./runner";
import type { ApplyInput, ApplyStep, ApplyStepName, ApplyStepOutcome, ApplyStepReport } from "./types";

const NAMES: ApplyStepName[] = ["secrets", "sync", "zone", "migrate", "deploy"];

const input = (commit: boolean): ApplyInput => ({
  commit,
  root: "/app",
  config: "/app/wrangler.jsonc",
  secrets: undefined,
  site: undefined,
  processEnv: {},
  style: stylePlain,
  ctx: undefined,
});

const done = (title: string): ApplyStepOutcome => ({ kind: "done", sections: [{ title, rows: [] }], report: { title } });
const failing = (reason: string): ApplyStepOutcome => ({ kind: "failing", reason, sections: [{ title: reason, rows: [] }], report: undefined });

type Script = Partial<Record<ApplyStepName, () => Promise<ApplyStepOutcome>>>;

function fakes(script: Script, extra: Partial<Record<ApplyStepName, Partial<ApplyStep>>> = {}): { steps: ApplyStep[]; calls: string[] } {
  const calls: string[] = [];
  const steps = NAMES.map((name): ApplyStep => ({
    name,
    command: `forge ${name}`,
    run: async () => {
      calls.push(name);
      return (script[name] ?? (async () => done(name)))();
    },
    ...extra[name],
  }));
  return { steps, calls };
}

const statuses = (steps: readonly ApplyStepReport[]) => steps.map((step) => step.status);

describe("runApply — under --commit", () => {
  it("runs every step in the ruled order, reporting each as it passes", async () => {
    const { steps, calls } = fakes({});
    const positions: number[] = [];
    const report = await runApply(input(true), steps, (_step, position) => positions.push(position));
    expect([calls, statuses(report.steps), report.stoppedAt, positions]).toEqual([
      NAMES,
      ["passed", "passed", "passed", "passed", "passed"],
      undefined,
      [1, 2, 3, 4, 5],
    ]);
  });

  it("stops at the first failing step and runs none after it", async () => {
    const { steps, calls } = fakes({ sync: async () => failing("would-adopt") });
    const positions: number[] = [];
    const report = await runApply(input(true), steps, (_step, position) => positions.push(position));
    expect([calls, statuses(report.steps), report.stoppedAt, positions]).toEqual([
      ["secrets", "sync"],
      ["passed", "failed", "not-run", "not-run", "not-run"],
      "sync",
      [1, 2],
    ]);
  });

  it("reads a thrown CliError as the step failing, with its message as the detail", async () => {
    const { steps, calls } = fakes({
      secrets: async () => {
        throw new CliError("invalid-args", "no token");
      },
    });
    const report = await runApply(input(true), steps);
    expect([calls, report.steps[0]?.status, report.steps[0]?.detail, report.stoppedAt]).toEqual([["secrets"], "failed", "no token", "secrets"]);
  });

  it("lets any other error propagate, as a defect", async () => {
    const { steps } = fakes({
      zone: async () => {
        throw new Error("bug");
      },
    });
    await expect(runApply(input(true), steps)).rejects.toThrow("bug");
  });

  it("does not stop on a skipped step, carrying its reason as the detail", async () => {
    const { steps, calls } = fakes({ zone: async () => ({ kind: "skipped", reason: "no zone" }) });
    const report = await runApply(input(true), steps);
    expect([calls, report.steps[2]?.status, report.steps[2]?.detail]).toEqual([NAMES, "skipped", "no zone"]);
  });

  it("refuses before any step when a preflight refuses, naming the step and its position", async () => {
    const { steps, calls } = fakes({}, { deploy: { preflight: () => "not in Workers Builds" } });
    const refusal = runApply(input(true), steps);
    await expect(refusal).rejects.toBeInstanceOf(CliError);
    await expect(refusal).rejects.toThrow("at step 5, `forge deploy`: not in Workers Builds");
    expect(calls).toEqual([]);
  });

  it("judges a later step before the migrate step, and a failing judgment migrates nothing", async () => {
    const judged: string[] = [];
    const { steps, calls } = fakes(
      {},
      {
        deploy: {
          judge: async () => {
            judged.push("deploy");
            return failing("refused to deploy: 1 finding above");
          },
        },
      },
    );
    const printed: [ApplyStepName, number][] = [];
    const report = await runApply(input(true), steps, (step, position) => printed.push([step.step, position]));
    expect([calls, judged, statuses(report.steps), report.stoppedAt, report.steps[4]?.detail, printed]).toEqual([
      ["secrets", "sync", "zone"],
      ["deploy"],
      ["passed", "passed", "passed", "not-run", "failed"],
      "deploy",
      "refused to deploy: 1 finding above",
      [
        ["secrets", 1],
        ["sync", 2],
        ["zone", 3],
        ["deploy", 5],
      ],
    ]);
  });

  it("migrates and deploys once the judgment before the migrate step passes", async () => {
    const order: string[] = [];
    const { steps } = fakes(
      {
        migrate: async () => {
          order.push("migrate");
          return done("migrate");
        },
        deploy: async () => {
          order.push("deploy");
          return done("deploy");
        },
      },
      {
        deploy: {
          judge: async () => {
            order.push("judge");
            return done("judged");
          },
        },
      },
    );
    const report = await runApply(input(true), steps);
    expect([order, statuses(report.steps)]).toEqual([
      ["judge", "migrate", "deploy"],
      ["passed", "passed", "passed", "passed", "passed"],
    ]);
  });
});

describe("runApply — releasing what a judgment kept", () => {
  const cases: { name: string; script: Script }[] = [
    { name: "every step passes", script: {} },
    { name: "the migrate step fails", script: { migrate: async () => failing("no") } },
    {
      name: "a step throws a defect",
      script: {
        migrate: async () => {
          throw new Error("bug");
        },
      },
    },
  ];
  for (const { name, script } of cases) {
    it(`releases once, after the last step, when ${name}`, async () => {
      const seen: number[] = [];
      const { steps, calls } = fakes(script, { deploy: { judge: async () => done("judged"), release: () => seen.push(calls.length) } });
      await runApply(input(true), steps).catch(() => undefined);
      expect(seen).toEqual([calls.length]);
    });
  }
});

describe("runApply — the dry run", () => {
  it("runs every step past a blocked one, so the plan is whole", async () => {
    const { steps, calls } = fakes({ sync: async () => failing("no token"), zone: async () => ({ kind: "skipped", reason: "no zone" }) });
    const report = await runApply(input(false), steps);
    expect([calls, statuses(report.steps), report.steps.map((step) => step.sections.map((section) => section.title))]).toEqual([
      NAMES,
      ["ready", "blocked", "skipped", "ready", "ready"],
      [["secrets"], ["no token"], [], ["migrate"], ["deploy"]],
    ]);
    expect([report.committed, report.stoppedAt]).toEqual([false, undefined]);
  });

  it("never consults a preflight or a judgment ahead of the migrate step", async () => {
    let preflights = 0;
    let judgments = 0;
    const { steps, calls } = fakes(
      {},
      {
        deploy: {
          preflight: () => {
            preflights++;
            return "not in Workers Builds";
          },
          judge: async () => {
            judgments++;
            return failing("refused");
          },
        },
      },
    );
    await runApply(input(false), steps);
    expect([preflights, judgments, calls]).toEqual([0, 0, NAMES]);
  });
});
