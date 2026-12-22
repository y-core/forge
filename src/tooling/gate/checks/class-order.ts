import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cn } from "../../../ui/core/utils/cn";
import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { findClassLiterals, findSkippedClassPositions } from "./design-parse";
import { isTestSource, resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { ClassOrderCheckOptions } from "./types";

const isScannedSource = (name: string): boolean => /\.tsx?$/.test(name);

/** The token `cn` drops from `literal`, or `null` when the literal is already a fixed point. */
export function findDroppedToken(literal: string): string | null {
  const resolved = cn(literal);
  if (resolved === literal) return null;
  const kept = resolved.split(/\s+/).filter(Boolean);
  const tokens = literal.split(/\s+/).filter(Boolean);
  let cursor = 0;
  for (const token of tokens) {
    if (token === kept[cursor]) cursor += 1;
    else return token;
  }
  return null;
}

const BARE_STRING_CONST = /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)(?:\s*:[^=\n]+)?\s*=\s*(?:"[^"\n]*"|'[^'\n]*'|`[^`$\n]*`);?$/gm;

/** Each module-level string `const` that `source` hands straight to `cn`, a `class` attribute or a `class:` property, a literal no class position reads. @public */
export function findBareClassConstants(source: string): { name: string; line: number }[] {
  return Array.from(source.matchAll(BARE_STRING_CONST), (match) => ({ name: match[1] ?? "", index: match.index }))
    .filter(({ name }) => new RegExp(String.raw`(?:\bcn\([^;)]*|\bclass(?:Name)?(?:=\{|\s*:\s*))\b${name}\b`).test(source))
    .map(({ name, index }) => ({ name, line: source.slice(0, index).split("\n").length }));
}

/** Judges every class literal in one file against the fixed-point invariant. @public */
export function validateClassOrder(file: string, source: string): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();

  for (const { name, line } of isTestSource(file) ? [] : findBareClassConstants(source)) {
    findings.push(
      createFailure("class constant is a bare string, so no class position reads it", {
        file,
        line,
        detail: [`\`${name}\``, `wrap its value in \`cn("…")\` so the sorter and this gate read it (forge-class-const-wrapped)`],
      }),
    );
  }

  for (const skipped of findSkippedClassPositions(source)) {
    findings.push(
      createFailure("class position could not be read — refusing to report a green class-order gate that skipped it", {
        file,
        line: skipped.line,
        detail: [`\`${skipped.text}\``, "the span never closes, so every class literal in it went unjudged"],
      }),
    );
  }

  for (const literal of findClassLiterals(source)) {
    const dropped = findDroppedToken(literal.text);
    if (dropped === null) continue;
    const key = `${literal.line}:${literal.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push(
      createFailure("class literal is not a fixed point of `cn`", {
        file,
        line: literal.line,
        detail: [
          `\`${literal.text}\``,
          `\`${dropped}\` is dropped — two tokens claim one conflict group, so sorting the literal would change what it renders`,
        ],
      }),
    );
  }
  return findings;
}

/** Walks the configured sources and reports every self-conflicting class literal. @public */
export function checkClassOrder(config: ClassOrderCheckOptions): CheckResult {
  const { root, sources } = config;
  const files = resolveSources(root, sources, isScannedSource);

  if (files.length === 0) return createEmptyScanResult(`\`${sources.join("`, `")}\` matched no source`, "class-order");
  const unresolved = unresolvedSourceEntries(root, sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const findings = files.flatMap((file) => validateClassOrder(file, readFileSync(resolve(root, file), "utf-8")));
  return createCheckResult(findings, `${files.length} files: every class literal is a fixed point of \`cn\``);
}
