import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { utilityOf } from "../../../ui/core/utils/cn";
import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { loadDesignSystem } from "./design-system";
import {
  blankSourceLiterals,
  extractPlacedStringLiterals,
  extractStringLiterals,
  isTestSource,
  resolveSources,
  unresolvedSourceEntries,
} from "./source-scan";
import type { ClassTokensCheckOptions } from "./types";

const isScannedSource = (name: string): boolean => /\.tsx?$/.test(name) && !isTestSource(name);

function longestOverlap(utility: string, declared: ReadonlySet<string>): string | undefined {
  let best: string | undefined;
  for (const candidate of declared) {
    if (!utility.startsWith(candidate) && !candidate.startsWith(utility)) continue;
    const shared = Math.min(utility.length, candidate.length);
    if (shared * 2 < utility.length) continue;
    if (best === undefined || candidate.length > best.length) best = candidate;
  }
  return best;
}

function nearMiss(utility: string, declared: ReadonlySet<string>): string | undefined {
  for (let i = utility.length - 1; i > 0; i -= 1) {
    if (utility[i] !== "-") continue;
    const prefix = utility.slice(0, i);
    if (declared.has(prefix)) return prefix;
  }
  return longestOverlap(utility, declared);
}

/** What an unrecognized token has to look like for the literal holding it to still read as a class string. @internal */
export const CLASS_SHAPED = /[-/[\]:@()]/;

const CLASS_ATTRIBUTE = /\bclass(?:Name)?\s*=\s*\{?\s*$/;

function inClassPosition(code: string, start: number): boolean {
  const before = code.slice(0, Math.max(0, start - 1));
  if (CLASS_ATTRIBUTE.test(before)) return true;
  let depth = 0;
  for (let at = before.length - 1; at >= 0; at -= 1) {
    const char = before[at];
    if (char === ")" || char === "]" || char === "}") depth += 1;
    else if (char === "(" || char === "[" || char === "{") {
      if (depth === 0) return char === "(" && /(?<![\w$.])cn\s*$/.test(before.slice(0, at));
      depth -= 1;
    }
  }
  return false;
}

const MARKERS: ReadonlySet<string> = new Set(["group", "peer"]);

/** Reports each class token in one file that produces no CSS and near-misses a utility the design system declares; a token near no declared utility is not reported. @public */
export function validateUnknownTokens(file: string, source: string, known: (token: string) => boolean, declared: ReadonlySet<string>): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  let code: string | undefined;

  for (const literal of extractPlacedStringLiterals(source)) {
    const tokens = literal.text.split(/\s+/).filter(Boolean);
    const suspect = tokens
      .filter((token) => !known(token) && !MARKERS.has(token))
      .map((token) => [token, nearMiss(utilityOf(token), declared)] as const);

    if (suspect.some(([token]) => !CLASS_SHAPED.test(token))) continue;
    if (suspect.length === tokens.length && !inClassPosition((code ??= blankSourceLiterals(source)), literal.start)) continue;

    for (const [token, near] of suspect) {
      if (near === undefined) continue;
      const key = `${literal.line}:${token}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(
        createFailure("class token matches no utility the design system produces CSS for", {
          file,
          line: literal.line,
          detail: [`\`${token}\``, `\`${near}\` is a utility this design system declares — \`${token}\` is not, so it renders nothing`],
        }),
      );
    }
  }
  return findings;
}

/** Reports every class fragment ending in a variant prefix, which only an interpolation completes. @public */
export function validateDanglingVariants(file: string, source: string, isVariantPrefix: (token: string) => boolean): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();

  for (const literal of extractStringLiterals(source)) {
    for (const token of literal.text.split(/\s+/)) {
      const key = `${literal.line}:${token}`;
      if (!token.endsWith(":") || seen.has(key) || !isVariantPrefix(token)) continue;
      seen.add(key);
      findings.push(
        createFailure("class fragment ends in a variant — Tailwind scans source text and never sees the composed class", {
          file,
          line: literal.line,
          detail: [`\`${token}\``],
        }),
      );
    }
  }
  return findings;
}

/** Walks the configured sources and reports each class token that produces no CSS yet near-misses a declared utility, and each class fragment ending in a variant. @public */
export async function checkClassTokens(config: ClassTokensCheckOptions): Promise<CheckResult> {
  const { root, sources } = config;
  const files = resolveSources(root, sources, isScannedSource);

  if (files.length === 0) return createEmptyScanResult(`\`${sources.join("`, `")}\` matched no source`, "class-token");
  const unresolved = unresolvedSourceEntries(root, sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const contents = new Map(files.map((file) => [file, readFileSync(resolve(root, file), "utf-8")]));
  const ds = await loadDesignSystem(resolve(root, config.stylesheet));
  const declared = new Set([...ds.utilities.keys("static"), ...ds.utilities.keys("functional")]);

  const candidates = [
    ...new Set([...contents.values()].flatMap((source) => extractStringLiterals(source).flatMap((literal) => literal.text.split(/\s+/)))),
  ].filter(Boolean);
  const probes = candidates.filter((token) => token.endsWith(":")).map((token) => `${token}block`);
  const batch = [...candidates, ...probes];
  const parsed = ds.candidatesToAst(batch);
  const known = new Set(batch.filter((_, i) => (parsed[i]?.length ?? 0) > 0));

  const findings = files.flatMap((file) => {
    const source = contents.get(file) as string;
    return [
      ...validateDanglingVariants(file, source, (token) => known.has(`${token}block`)),
      ...validateUnknownTokens(file, source, (token) => known.has(token), declared),
    ];
  });
  return createCheckResult(
    findings,
    `${candidates.length} distinct tokens over ${files.length} files: no class token near-misses a real utility or ends in a variant`,
  );
}
