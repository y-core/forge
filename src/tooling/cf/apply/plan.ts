import { PLAIN } from "../../term/color";
import { renderSections } from "../table";
import type { TableOptions } from "../types";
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

export function renderApplyStep(step: ApplyStepReport, position: number, options: TableOptions = {}): string {
  const style = options.style ?? PLAIN;
  const parts = [style.bold(`${position}. ${step.command} — ${STEP_STATUS_LABELS[step.status]}`)];
  if (step.detail !== undefined) parts.push(`  ${style.gray(step.detail)}`);
  const sections = renderSections(step.sections, { ...options, style, wrap: APPLY_WRAP });
  if (sections !== "") parts.push(sections);
  return parts.join("\n");
}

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

export function renderApplyReport(report: ApplyReport, options: TableOptions = {}): string {
  const steps = report.steps.map((step, index) => renderApplyStep(step, index + 1, options));
  return `${steps.join("\n\n")}\n\n${summarizeApply(report)}`;
}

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
