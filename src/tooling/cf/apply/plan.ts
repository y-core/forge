import { stylePlain } from "../../term/color";
import { renderSections } from "../../term/table";
import type { TableOptions } from "../../term/types";
import type { ApplyJson, ApplyReport, ApplyStepReport, ApplyStepStatus } from "./types";

const APPLY_WRAP = ["Action", "Detail", "Rule", "Next", "Finding"] as const;

const STEP_STATUS_LABELS: Record<ApplyStepStatus, string> = {
  ready: "ready",
  blocked: "--commit stops here",
  passed: "passed",
  failed: "failed",
  skipped: "skipped",
  "not-run": "not run",
};

/** Renders one apply step as a numbered heading with its status and detail, above its tables. @internal */
export function renderApplyStep(step: ApplyStepReport, position: number, options: TableOptions = {}): string {
  const style = options.style ?? stylePlain;
  const parts = [style.bold(`${position}. ${step.command} — ${STEP_STATUS_LABELS[step.status]}`)];
  if (step.detail !== undefined) parts.push(`  ${style.gray(step.detail)}`);
  const sections = renderSections(step.sections, { ...options, style, wrap: APPLY_WRAP });
  if (sections !== "") parts.push(sections);
  return parts.join("\n");
}

/** Closes an apply run with how many steps passed, or with the step a plan's `--commit` would stop at. @internal */
export function summarizeApply(report: ApplyReport): string {
  if (!report.committed) {
    const blocked = report.steps.findIndex((step) => step.status === "blocked");
    const first = report.steps[blocked];
    if (first === undefined) return "(plan only — nothing was written. Re-run with --commit to apply.)";
    return `(plan only — nothing was written. --commit would stop at step ${blocked + 1}, \`${first.command}\`.)`;
  }
  const passed = report.steps.filter((step) => step.status === "passed").length;
  const skipped = report.steps.filter((step) => step.status === "skipped").length;
  return `applied: ${passed} step${passed === 1 ? "" : "s"} passed${skipped > 0 ? `, ${skipped} skipped` : ""}`;
}

/** Renders every apply step in order, followed by the run's summary line. @internal */
export function renderApplyReport(report: ApplyReport, options: TableOptions = {}): string {
  const steps = report.steps.map((step, index) => renderApplyStep(step, index + 1, options));
  return `${steps.join("\n\n")}\n\n${summarizeApply(report)}`;
}

/** Reduces an apply report to what `--json` prints, dropping each step's rendered tables. @internal */
export function toApplyJson(report: ApplyReport): ApplyJson {
  return {
    ...report,
    steps: report.steps.map(({ step, command, status, detail, report: stepReport }) => ({
      step,
      command,
      status,
      ...(detail === undefined ? {} : { detail }),
      ...(stepReport === undefined ? {} : { report: stepReport }),
    })),
  };
}
