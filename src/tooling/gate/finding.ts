import { stylePlain } from "../term/color";
import type { Colorize } from "../term/types";
import type { CheckResult, Finding } from "./types";

/** Builds a `CheckResult`, deriving `ok` from the findings. @public */
export function createCheckResult(findings: readonly Finding[], summary: string): CheckResult {
  return { ok: !findings.some((finding) => finding.level === "fail"), findings, summary };
}

/** A `fail` finding. */
export function createFailure(message: string, extra: Omit<Finding, "level" | "message"> = {}): Finding {
  return { level: "fail", message, ...extra };
}

/** A `warn` finding. */
export function createWarning(message: string, extra: Omit<Finding, "level" | "message"> = {}): Finding {
  return { level: "warn", message, ...extra };
}

/** The refusal a check returns when its scan set is empty. @public */
export function createEmptyScanResult(what: string, gate: string, verb = "scanned"): CheckResult {
  return createCheckResult([createFailure(`${what} — refusing to report a green ${gate} gate that ${verb} nothing`)], "");
}

/** Renders one finding as a level tag, its location, and its message with evidence indented. */
export function formatFinding(finding: Finding, style: Colorize = stylePlain): string {
  const tag = finding.level === "fail" ? style.red("FAIL") : style.yellow("warn");
  const at = finding.file === undefined ? "" : ` ${finding.file}${finding.line === undefined ? "" : `:${finding.line}`}`;
  const rule = finding.rule === undefined ? "" : `[${finding.rule}] `;
  const head = `${tag}${at}: ${rule}${finding.message}`;
  const detail = (finding.detail ?? []).map((line) => `    ${line}`);
  return [head, ...detail].join("\n");
}

/** Renders a whole result: every finding, then the summary when the check passed. */
export function formatCheckResult(result: CheckResult, style: Colorize = stylePlain): string {
  const lines = result.findings.map((finding) => formatFinding(finding, style));
  if (result.ok) lines.push(`  ${style.green("ok")} ${result.summary}`);
  return lines.join("\n");
}

/** Prints a result and returns the exit code a standalone binding should exit with. @public */
export function reportCheck(result: CheckResult): number {
  const rendered = formatCheckResult(result);
  if (rendered !== "") console[result.ok ? "log" : "error"](rendered);
  return result.ok ? 0 : 1;
}
