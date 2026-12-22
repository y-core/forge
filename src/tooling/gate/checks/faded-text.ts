import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { classGroup } from "../../../ui/core/utils/class-groups";
import { utilityOf } from "../../../ui/core/utils/cn";
import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import {
  maskComments,
  endOfCssString,
  isTestSource,
  findLineAtIndex,
  resolveSources,
  extractStringLiterals,
  unresolvedSourceEntries,
} from "./source-scan";
import type { ContrastPairInput, FadedTextCheckOptions, FadedTextScan, FadeSite, FadeSyntax } from "./types";

const isScannedSource = (name: string): boolean => (/\.tsx?$/.test(name) || name.endsWith(".css")) && !isTestSource(name);

const TEXT_COLOR = /^text-(?:\((--[a-z0-9-]+)\)|([a-z][a-z0-9-]*))$/;

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function variantsOf(token: string, utility: string): string[] {
  return splitTopLevel(token.slice(0, token.lastIndexOf(utility)), ":")
    .map((segment) => segment.replace(/^!/, ""))
    .filter(Boolean);
}

function alphaOf(value: string): number | "unmeasurable" {
  if (/^\d+$/.test(value)) return Number(value) / 100;
  const percent = /^\[(\d+(?:\.\d+)?)%\]$/.exec(value);
  if (percent) return Number(percent[1]) / 100;
  const decimal = /^\[(\d*\.?\d+)\]$/.exec(value);
  if (decimal) return Number(decimal[1]);
  return "unmeasurable";
}

function strengthOf(utility: string): number | "unmeasurable" | undefined {
  if (!utility.startsWith("opacity-")) return undefined;
  return alphaOf(utility.slice("opacity-".length));
}

function modifierOf(token: string, utility: string): number | "unmeasurable" | undefined {
  if (!utility.startsWith("text-") || classGroup(utility) !== "color") return undefined;
  const tail = token.slice(token.lastIndexOf(utility) + utility.length).replace(/!$/, "");
  return tail.startsWith("/") ? alphaOf(tail.slice(1)) : undefined;
}

const DISABLED_STATE = /^(?:(?:group|peer)-)?(?:disabled|aria-disabled|data-disabled|aria-\[disabled=true\]|data-\[disabled(?:=true)?\])$/;
const GROUP_NAME = /^((?:group|peer)-.+)\/[\w-]+$/;

function exemptChain(variants: readonly string[]): boolean {
  return variants.some((segment) => DISABLED_STATE.test(segment.replace(GROUP_NAME, "$1")));
}

function colorOf(utility: string): string | undefined {
  const match = TEXT_COLOR.exec(utility);
  if (!match || classGroup(utility) !== "color") return undefined;
  return match[1] ?? `--${match[2]}`;
}

function heldBy(tokens: readonly string[], chain: string, strength: number, pairs: readonly ContrastPairInput[]): boolean {
  return tokens.some((token) => {
    const utility = utilityOf(token);
    const color = colorOf(utility);
    if (color === undefined || variantsOf(token, utility).join(":") !== chain) return false;
    return pairs.some((pair) => pair.foreground.token === color && pair.foreground.alpha === strength);
  });
}

function strengthAt(token: string): Pick<FadeSite, "strength" | "opacity"> | undefined {
  const utility = utilityOf(token);
  const opacity = strengthOf(utility);
  const strength = opacity ?? modifierOf(token, utility);
  if (strength === undefined || strength === 0 || strength === 1) return undefined;
  return { strength, opacity: opacity !== undefined };
}

function sitesIn(line: number, classes: readonly string[], preludes: readonly string[]): FadeSite[] {
  return classes.flatMap((token) => {
    const fade = strengthAt(token);
    return fade === undefined ? [] : [{ line, token, classes, preludes, ...fade }];
  });
}

function judgeSite(file: string, site: FadeSite, pairs: readonly ContrastPairInput[]): Finding | undefined {
  const { line, token, classes, strength } = site;
  const utility = utilityOf(token);
  const chain = variantsOf(token, utility);
  if (exemptChain(chain) || site.preludes.some(paintsOnlyDisabled)) return undefined;

  if (strength === "unmeasurable") {
    return createFailure(
      `\`${token}\` fades what this class paints by an amount the contrast audit cannot measure — write it as a number, or drop it`,
      { file, line },
    );
  }

  const percent = Math.round(strength * 100);
  if (site.opacity) {
    if (heldBy(classes, chain.join(":"), strength, pairs)) return undefined;
    return createFailure(
      `\`${token}\` paints at ${percent}% strength, which the contrast audit measures at 100% — drop it, or name the color beside it and audit a pair whose foreground carries \`alpha: ${strength}\``,
      { file, line },
    );
  }

  const color = colorOf(utility);
  if (pairs.some((pair) => pair.foreground.token === color && pair.foreground.alpha === strength)) return undefined;
  return createFailure(
    `\`${token}\` paints its color at ${percent}% strength, which the contrast audit measures at 100% — drop the modifier, or audit a pair whose foreground carries this color at \`alpha: ${strength}\``,
    { file, line },
  );
}

const DISABLED_SELECTOR = /:disabled\b|\[(?:aria|data)-disabled(?:="?true"?)?\]/;

function groupEnd(selector: string, open: number): number {
  let depth = 0;
  for (let j = open; j < selector.length; j += 1) {
    if (selector[j] === "(") depth += 1;
    else if (selector[j] === ")" && --depth === 0) return j;
  }
  return selector.length;
}

function namesDisabledState(selector: string): boolean {
  let reduced = "";
  let i = 0;
  while (i < selector.length) {
    const group = /^:(not|is|where)\(/.exec(selector.slice(i));
    if (group === null) {
      reduced += selector[i];
      i += 1;
      continue;
    }
    const open = i + group[0].length - 1;
    const close = groupEnd(selector, open);
    if (group[1] !== "not" && splitTopLevel(selector.slice(open + 1, close), ",").every(namesDisabledState)) reduced += ":disabled";
    i = close + 1;
  }
  return DISABLED_SELECTOR.test(reduced);
}

function paintsOnlyDisabled(prelude: string): boolean {
  if (prelude.startsWith("@")) return false;
  return splitTopLevel(prelude, ",").every(namesDisabledState);
}

function appliedFades(source: string): FadedTextScan {
  const css = maskComments(source);
  const preludes: string[] = [];
  const sites: FadeSite[] = [];
  let start = 0;
  for (let i = 0; i < css.length; i += 1) {
    const char = css[i];
    if (char === '"' || char === "'") {
      const end = endOfCssString(css, i);
      if (end === -1) return { sites, unclosed: { quote: char, line: findLineAtIndex(css, i) } };
      i = end - 1;
      continue;
    }
    if (char !== "{" && char !== "}" && char !== ";") continue;
    const statementStart = start;
    const statement = css.slice(statementStart, i);
    start = i + 1;
    if (char === "{") {
      preludes.push(statement.trim());
      continue;
    }
    if (statement.trim().startsWith("@apply")) {
      const line = findLineAtIndex(css, statementStart + statement.indexOf("@apply"));
      const classes = statement.trim().slice("@apply".length).split(/\s+/).filter(Boolean);
      sites.push(...sitesIn(line, classes, [...preludes]));
    }
    if (char === "}") preludes.pop();
  }
  return { sites };
}

/** Every fade below full strength in one file's text — class strings in a script, or `@apply` in a stylesheet — judged by nothing. @public */
export function findFadedText(source: string, syntax: FadeSyntax): FadedTextScan {
  if (syntax === "stylesheet") return appliedFades(source);
  const sites = extractStringLiterals(source).flatMap((literal) => sitesIn(literal.line, literal.text.split(/\s+/).filter(Boolean), []));
  return { sites };
}

/** Fails every fade in `scan` that no disabled state or audited alpha pair holds, and a stylesheet string left open. @public */
export function validateFadedText(file: string, scan: FadedTextScan, pairs: readonly ContrastPairInput[]): Finding[] {
  const seen = new Set<string>();
  const findings: Finding[] = [];
  for (const site of scan.sites) {
    const key = `${site.line}:${site.token}`;
    const finding = seen.has(key) ? undefined : judgeSite(file, site, pairs);
    if (finding === undefined) continue;
    seen.add(key);
    findings.push(finding);
  }
  if (scan.unclosed !== undefined) {
    const { quote, line } = scan.unclosed;
    findings.push(
      createFailure(`a \`${quote}\` string opened on line ${line} never closes, so the rest of this stylesheet goes unjudged — close it`, {
        file,
        line,
      }),
    );
  }
  return findings;
}

/** Walks the configured sources and fails every fade below full strength that nothing holds. @public */
export function checkFadedText(config: FadedTextCheckOptions): CheckResult {
  const { root, sources, pairs } = config;
  const unresolved = unresolvedSourceEntries(root, sources);
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const files = resolveSources(root, sources, isScannedSource);
  if (files.length === 0) return createEmptyScanResult(`\`${sources.join("`, `")}\` matched no source`, "faded-text");

  const findings = files.flatMap((file) =>
    validateFadedText(file, findFadedText(readFileSync(resolve(root, file), "utf-8"), file.endsWith(".css") ? "stylesheet" : "script"), pairs),
  );
  return createCheckResult(findings, `${files.length} files scanned.`);
}
