import { stylePlain } from "../term/color";
import type { Colorize } from "../term/types";
import { formatFinding } from "./finding";
import { failsWhenAbsent, listRequirements } from "./steps";
import type { Finding, GateFailure } from "./types";
import type { GateReceipt, GateTier, Step, StepReach } from "./types";
import type { SummaryInput } from "./types";

/** Formats a duration for a step line, rendering sub-50ms as `<0.1s`. */
export function formatDuration(ms: number): string {
  return ms < 50 ? "<0.1s" : `${(ms / 1000).toFixed(1)}s`;
}

/** Formats one per-step result line, as `✓ lint (0.7s)`. */
export function formatStepLine(label: string, ok: boolean, ms: number, style: Colorize = stylePlain): string {
  return `${ok ? style.green("✓") : style.red("✗")} ${label} (${formatDuration(ms)})`;
}

/** Formats a failing step's last `tail` lines of content, indented, ignoring trailing blanks. */
export function formatFailureExcerpt(output: string, tail: number): string {
  const lines = output.split("\n");
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") lines.pop();
  if (lines.length === 0) return "    (no output)";
  return lines
    .slice(-tail)
    .map((line) => `    ${line}`)
    .join("\n");
}

const TSC_ERROR = /^(\S+?)\((\d+),\d+\): error (TS\d+: .*)$/;

const LOCATED_ERROR = /^(\S+?):(\d+):\d+: (?:error )?(.*)$/;

const TEST_FAILURE = /^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/;

/** A failed command step's output as `--json` failures: each located compiler, linter or test error, else the output's tail. @internal */
export function parseCommandFailures(step: string, output: string, tail: number): GateFailure[] {
  const found: GateFailure[] = [];
  for (const raw of output.split("\n")) {
    const line = raw.trim();
    const located = TSC_ERROR.exec(line) ?? LOCATED_ERROR.exec(line);
    if (located !== null) found.push({ step, file: located[1] ?? "", line: Number(located[2]), message: located[3] ?? "" });
    const test = TEST_FAILURE.exec(line);
    if (test !== null) found.push({ step, message: `test failed: ${test[1] ?? ""}` });
  }
  return found.length > 0 ? found : [{ step, message: formatFailureExcerpt(output, tail).replace(/^ {4}/gm, "") }];
}

/** A failed check step's `fail` findings as `--json` failures. @internal */
export function mapFindingFailures(step: string, findings: readonly Finding[]): GateFailure[] {
  return findings
    .filter((finding) => finding.level === "fail")
    .map((finding) => ({
      step,
      ...(finding.rule === undefined ? {} : { rule: finding.rule }),
      ...(finding.file === undefined ? {} : { file: finding.file }),
      ...(finding.line === undefined ? {} : { line: finding.line }),
      message: finding.message,
    }));
}

/** Formats a check step's findings, indented to match a command step's failure excerpt. */
export function formatFindingBlock(findings: readonly Finding[], style: Colorize = stylePlain): string {
  return findings
    .flatMap((finding) => formatFinding(finding, style).split("\n"))
    .map((line) => `    ${line}`)
    .join("\n");
}

/** Formats the scoped-run warning appended to a summary line. */
export function formatScopedBanner(selected: number, total: number, style: Colorize = stylePlain): string {
  return `${style.yellow("⚠")} scoped run (${selected} of ${total} steps) — not the gate`;
}

/** Formats the single closing line, naming the failing step when there is one. */
export function formatSummary(input: SummaryInput, style: Colorize = stylePlain): string {
  const scoped = input.scoped ? ` ${formatScopedBanner(input.selected, input.total, style)}` : "";
  const skipped = input.skipped === 0 ? "" : `, ${input.skipped} skipped`;
  if (input.failedAt !== undefined) {
    const progress = `step ${input.failedAt.at} of ${input.selected}${skipped}`;
    return `${style.red("✗")} ${input.gate} — failed at \`${input.failedAt.label}\` (${progress}, ${formatDuration(input.ms)})${scoped}`;
  }
  if (input.passed === 0 && (input.untouched ?? 0) > 0 && input.skipped === 0) {
    return `${style.green("✓")} ${input.gate} — every step untouched by the pending changes (0 of ${input.selected} ran, ${formatDuration(input.ms)})${scoped}`;
  }
  if (input.passed === 0) {
    return `${style.red("✗")} ${input.gate} — every step skipped (0 of ${input.selected} ran, ${formatDuration(input.ms)}) — refusing to report a green gate that ran nothing${scoped}`;
  }
  const plural = input.passed === 1 ? "step" : "steps";
  if (input.skipped > 0) {
    const which = input.skipped === 1 ? "step" : "steps";
    const head = `${input.passed} ${plural} passed, ${input.skipped} ${which} skipped (${formatDuration(input.ms)})`;
    return `${style.yellow("○")} ${input.gate} — ${head} — not green: ${input.skipped} ${which} never ran; install what each skip line above names${scoped}`;
  }
  return `${style.green("✓")} ${input.gate} — ${input.passed} ${plural} passed (${formatDuration(input.ms)})${scoped}`;
}

/** Formats the `--list` output: the resolved selection, one label per line. */
export function formatList(
  gate: string,
  labels: readonly string[],
  selection: { total: number; scoped: boolean },
  style: Colorize = stylePlain,
): string {
  const scoped = selection.scoped ? `\n${formatScopedBanner(labels.length, selection.total, style)}` : "";
  const plural = labels.length === 1 ? "step" : "steps";
  return [`${gate} — ${labels.length} ${plural}`, ...labels.map((label) => `  ${label}`)].join("\n") + scoped;
}

/** The `--list` label of a step: its own, with how it reaches pending changes and the dependency it is conditional on below the `runtime` tier. */
export function listLabel(step: Step, tier: GateTier, reach: StepReach = "whole"): string {
  const label = reach === "whole" ? step.label : `${step.label} (untouched)`;
  const tools = listRequirements(step)
    .map((required) => required.tool)
    .join(", ");
  if (tools === "") return label;
  return failsWhenAbsent(tier) ? `${label} (requires ${tools})` : `${label} (conditional — ${tools} required)`;
}

/** Formats the line shown for a step no pending change touches, which the `runtime` tier runs nothing for. */
export function formatUntouched(label: string, changes: number, style: Colorize = stylePlain): string {
  return `${style.yellow("○")} ${label} — untouched by ${changes} change${changes === 1 ? "" : "s"}`;
}

/** Formats the `--fix` closing line, which always points at the run that confirms it. */
export function formatFixSummary(input: { gate: string; fixed: number; unfixable: number; skipped: number }): string {
  const detail = input.unfixable === 0 ? "" : `, ${input.unfixable} without a fixer`;
  if (input.skipped > 0) {
    const which = input.skipped === 1 ? "step" : "steps";
    return `${input.fixed} fixed${detail}, ${input.skipped} ${which} skipped — that ${which === "step" ? "step was" : "steps were"} not fixed; install what each skip line above names, then re-run \`bun run ${input.gate}\`.`;
  }
  return `${input.fixed} fixed${detail} — re-run \`bun run ${input.gate}\` to confirm.`;
}

/** Formats the line shown when a step's dependency is absent: skipped below the `runtime` tier, failed from it up. */
export function formatMissingRequirement(label: string, tool: string, hint: string, tier: GateTier, style: Colorize = stylePlain): string {
  const detail = `${tool} not found; ${hint}`;
  return failsWhenAbsent(tier) ? `${style.red("✗")} ${label} — ${detail}` : `${style.yellow("○")} ${label} — skipped (${detail})`;
}

/** Formats the pointer to a failing step's untruncated output, indented to match the excerpt. */
export function formatFullLogPath(path: string): string {
  return `    full log at ${path}`;
}

/** Formats the entries a step left in its TMPDIR, appended to its output so the excerpt carries them. */
export function formatLeftInTemp(entries: readonly string[]): string {
  return `left in its TMPDIR: ${entries.join(", ")}`;
}

/** Formats the verdict of a `--reuse` run answered by a recorded receipt, naming the tier and tree it stands on. */
export function formatReused(gate: string, receipt: GateReceipt, style: Colorize = stylePlain): string {
  return `${style.green("✓")} ${gate} — reused the passing ${receipt.tier} run of tree ${receipt.tree}; no step ran`;
}

/** Formats the line a `--reuse` run prints before running the gate, saying why no receipt answered it. */
export function formatReuseMiss(miss: { tree: string | undefined; tier: GateTier; recorded?: boolean }, style: Colorize = stylePlain): string {
  if (miss.tree === undefined) return `${style.yellow("○")} not a git work tree — no receipt to reuse; running the gate`;
  if (miss.recorded === false) return `${style.yellow("○")} this step table keeps no receipt — no receipt to reuse; running the gate`;
  return `${style.yellow("○")} no passing run of tree ${miss.tree} on record at ${miss.tier} or above; running the gate`;
}

/** Formats the line shown when the tree changed during a green run, so no receipt was written. */
export function formatReceiptWithheld(style: Colorize = stylePlain): string {
  return `${style.yellow("○")} the tree changed during the run — no receipt written`;
}

/** Formats the line a red run prints when the receipt an earlier green run recorded could not be withdrawn. */
export function formatReceiptStuck(path: string, style: Colorize = stylePlain): string {
  return `${style.red("✗")} the receipt could not be withdrawn — \`--reuse\` may answer from an earlier green run until \`${path}\` is removed`;
}

/** Formats the line naming the commit a `scheduled` pass cleared for the `production` branch. */
export function formatCommitCleared(commit: string, style: Colorize = stylePlain): string {
  return `${style.green("✓")} ${commit} may be pushed to production`;
}

/** Formats the line a `scheduled` pass over uncommitted changes prints, since no commit holds what it judged. */
export function formatCommitUncleared(style: Colorize = stylePlain): string {
  return `${style.yellow("○")} this run judged uncommitted changes, so it cleared no commit for production`;
}

/** Formats the line shown when a commit passed and its record could not be written. */
export function formatCommitUnrecorded(commit: string, style: Colorize = stylePlain): string {
  return `${style.red("✗")} ${commit} passed, but its record could not be written, so a push of it to production is refused`;
}

/** Formats the line `forge release` prints when its own gate did not judge exactly the commit it tagged, whole, at `scheduled`. */
export function formatReleaseUncleared(commit: string, style: Colorize = stylePlain): string {
  return `${style.yellow("○")} this release did not clear ${commit}, because its gate did not pass at \`--tier scheduled\` on exactly what that commit holds — run \`bun run verify:push\` on a clean checkout of it before you push`;
}

/** Formats the line a red run prints when its commit stays cleared for production because the record could not be removed. */
export function formatCommitStuck(commit: string, style: Colorize = stylePlain): string {
  return `${style.red("✗")} ${commit} failed, but its record could not be removed — do not push it to production`;
}

/** Formats the line an `--affected` run prints when its changes touch no step, which is neither green nor the gate. */
export function formatNothingAffected(gate: string, input: { changed: number; total: number }, style: Colorize = stylePlain): string {
  const banner = formatScopedBanner(0, input.total, style);
  if (input.changed === 0) return `${style.yellow("○")} ${gate} — no change against HEAD; nothing ran ${banner}`;
  const one = input.changed === 1;
  return `${style.yellow("○")} ${gate} — ${input.changed} changed path${one ? "" : "s"} touch${one ? "es" : ""} no step; nothing ran ${banner}`;
}
