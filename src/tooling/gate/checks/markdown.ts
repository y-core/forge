import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { createCheckResult, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { parseMarkdown, renderMarkdown, validateMarkdown } from "./markdown-parse";
import { isExcludedBy, resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { MarkdownCheckOptions } from "./types";

const isMarkdownFile = (name: string): boolean => name.endsWith(".md");

/** Every markdown file the config points at, repo-relative, deduped and sorted. @public */
export function resolveMarkdownFiles(config: MarkdownCheckOptions): string[] {
  const sources = config.sources ?? ["src"];
  return resolveSources(config.root, sources, isMarkdownFile).filter((file) => !isExcludedBy(file, config.exclude ?? []));
}

/** Holds every markdown file to the house conventions, writing nothing. @public */
export function checkMarkdown(config: MarkdownCheckOptions): CheckResult {
  const files = resolveMarkdownFiles(config);
  if (files.length === 0) return createEmptyScanResult(`\`${(config.sources ?? ["src"]).join("`, `")}\` matched no markdown file`, "markdown");
  const unresolved = unresolvedSourceEntries(config.root, config.sources ?? ["src"], "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const findings: Finding[] = [];
  for (const file of files) {
    const source = readFileSync(resolve(config.root, file), "utf-8");
    findings.push(...validateMarkdown(file, parseMarkdown(source), config.rules));
  }
  const fixable = findings.filter((finding) => finding.level === "fail").length;
  return createCheckResult(findings, `${files.length} markdown files scanned, ${fixable} findings — \`bun run fix\` applies the mechanical ones.`);
}

/** Apply the mechanical rules in place, writing only the files whose bytes changed. @public */
export function fixMarkdown(config: MarkdownCheckOptions): void {
  for (const file of resolveMarkdownFiles(config)) {
    const path = resolve(config.root, file);
    const source = readFileSync(path, "utf-8");
    const rendered = renderMarkdown(parseMarkdown(source), config.rules);
    if (rendered !== source) writeFileSync(path, rendered, "utf-8");
  }
}
