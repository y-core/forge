import { CliError } from "../../cli/errors";
import type { ApplyInput, ApplyReport, ApplyStep, ApplyStepName, ApplyStepOutcome, ApplyStepReport, ApplyStepStatus } from "./types";

const JUDGED_BEFORE: ApplyStepName = "migrate";

type OnStep = (report: ApplyStepReport, position: number) => void;

interface Stop {
  readonly index: number;
  readonly report: ApplyStepReport;
}

function refuseByPreflight(input: ApplyInput, steps: readonly ApplyStep[]): void {
  for (const [index, step] of steps.entries()) {
    const refusal = step.preflight?.(input) ?? null;
    if (refusal === null) continue;
    throw new CliError("invalid-args", `forge cf apply --commit refused before any step, at step ${index + 1}, \`${step.command}\`: ${refusal}`);
  }
}

async function settle(run: () => Promise<ApplyStepOutcome>): Promise<ApplyStepOutcome> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { kind: "failing", reason: error.message, sections: [], report: undefined };
  }
}

function statusOf(outcome: ApplyStepOutcome, commit: boolean): ApplyStepStatus {
  if (outcome.kind === "skipped") return "skipped";
  if (outcome.kind === "done") return commit ? "passed" : "ready";
  return commit ? "failed" : "blocked";
}

function toReport(step: ApplyStep, outcome: ApplyStepOutcome, commit: boolean): ApplyStepReport {
  const base = { step: step.name, command: step.command, status: statusOf(outcome, commit) };
  if (outcome.kind === "skipped") return { ...base, detail: outcome.reason, sections: [] };
  const report = outcome.report === undefined ? {} : { report: outcome.report };
  return outcome.kind === "failing"
    ? { ...base, detail: outcome.reason, sections: outcome.sections, ...report }
    : { ...base, sections: outcome.sections, ...report };
}

const notRun = (step: ApplyStep): ApplyStepReport => ({ step: step.name, command: step.command, status: "not-run", sections: [] });

async function judgeAhead(input: ApplyInput, steps: readonly ApplyStep[], from: number, onStep: OnStep | undefined): Promise<Stop | undefined> {
  for (let index = from + 1; index < steps.length; index++) {
    const step = steps[index];
    const judge = step?.judge;
    if (step === undefined || judge === undefined) continue;
    const outcome = await settle(() => judge(input));
    if (outcome.kind !== "failing") continue;
    const report = toReport(step, outcome, true);
    onStep?.(report, index + 1);
    return { index, report };
  }
  return undefined;
}

async function runSteps(input: ApplyInput, steps: readonly ApplyStep[], onStep: OnStep | undefined): Promise<ApplyReport> {
  const reports: ApplyStepReport[] = [];
  let stopped: Stop | undefined;
  for (const [index, step] of steps.entries()) {
    if (stopped !== undefined) {
      reports.push(index === stopped.index ? stopped.report : notRun(step));
      continue;
    }
    if (input.commit && step.name === JUDGED_BEFORE) {
      stopped = await judgeAhead(input, steps, index, onStep);
      if (stopped !== undefined) {
        reports.push(notRun(step));
        continue;
      }
    }
    const report = toReport(step, await settle(() => step.run(input)), input.commit);
    reports.push(report);
    onStep?.(report, index + 1);
    if (report.status === "failed") stopped = { index, report };
  }
  return { committed: input.commit, steps: reports, ...(stopped === undefined ? {} : { stoppedAt: stopped.report.step }) };
}

/** Runs the apply steps in order, judging the bundle ahead of migrate, marking every step after a failure as not run, and always releasing what a judgment kept. @internal */
export async function runApply(input: ApplyInput, steps: readonly ApplyStep[], onStep?: OnStep): Promise<ApplyReport> {
  if (input.commit) refuseByPreflight(input, steps);
  try {
    return await runSteps(input, steps, onStep);
  } finally {
    for (const step of steps) step.release?.();
  }
}
