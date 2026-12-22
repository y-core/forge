import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { MODERN_CSS_RULES, getModernCssRule } from "../../lint/modern-css-rules";
import { createCheckResult, createFailure, createEmptyScanResult, createWarning } from "../finding";
import type { CheckResult, Finding } from "../types";
import { findModernCssViolations } from "./modern-css-parse";
import { declaresCrossDocumentTransition, findModernCssSourceViolations } from "./modern-css-source-parse";
import { isTestSource, resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { DeferredFinding } from "./types";
import type { ModernCssFinding } from "./types";
import type { ModernCssCheckOptions } from "./types";

const isScannedSource = (name: string): boolean => /\.(?:css|scss|sass|tsx?)$/.test(name) && !isTestSource(name);

const isPreprocessedSheet = (name: string): boolean => /\.(?:scss|sass)$/.test(name);

function covers(entry: DeferredFinding, finding: ModernCssFinding): boolean {
  return entry.ruleId === finding.ruleId && (finding.file === entry.path || finding.file.startsWith(`${entry.path}/`));
}

/** Run every modern-platform rule over the configured sources. @public */
export function checkModernCss(config: ModernCssCheckOptions): CheckResult {
  const { root, sources } = config;
  const deferrals = config.deferred ?? [];
  const owned = deferrals.filter((entry) => entry.owner.trim() !== "");
  const files = resolveSources(root, sources, isScannedSource);

  if (files.length === 0) return createEmptyScanResult(`\`${sources.join("`, `")}\` matched no stylesheet or source`, "modern-CSS");
  const unresolved = unresolvedSourceEntries(root, sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const sourced = files.map((file) => [file, readFileSync(resolve(root, file), "utf-8")] as const);
  const violations = sourced.filter(([file]) => !isPreprocessedSheet(file)).flatMap(([file, text]) => findModernCssViolations(text, file));
  const context = { crossDocumentTransition: sourced.some(([file, text]) => file.endsWith(".css") && declaresCrossDocumentTransition(text)) };
  const adoption = sourced.flatMap(([file, text]) => findModernCssSourceViolations(text, file, context));
  const judged = [...violations, ...adoption];
  const findings: Finding[] = [];
  let deferred = 0;

  for (const violation of judged) {
    if (owned.some((entry) => covers(entry, violation))) {
      deferred += 1;
      continue;
    }
    const create = getModernCssRule(violation.ruleId).severity === "fail" ? createFailure : createWarning;
    findings.push(create(violation.detail, { file: violation.file, line: violation.line, rule: violation.ruleId }));
  }

  const seen = new Set<string>();
  for (const entry of deferrals) {
    const key = `${entry.path}\0${entry.ruleId}`;
    if (seen.has(key)) {
      findings.push(createFailure(`\`${entry.path}\` defers \`${entry.ruleId}\` twice — delete the duplicate entry`));
      continue;
    }
    seen.add(key);
    if (entry.owner.trim() === "") {
      findings.push(createFailure(`\`${entry.path}\` defers \`${entry.ruleId}\` with no owner — a deferral names the task that closes it`));
      continue;
    }
    if (judged.some((violation) => covers(entry, violation))) continue;
    findings.push(
      createFailure(`\`${entry.path}\` defers \`${entry.ruleId}\`, which it no longer violates — delete the entry, the list only shrinks`),
    );
  }

  return createCheckResult(findings, `${files.length} files scanned against ${Object.keys(MODERN_CSS_RULES).length} rules, ${deferred} deferred.`);
}
