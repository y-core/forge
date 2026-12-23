import { splitLightDark } from "../../../ui/contracts/theme/theme-contract";
import { createFailure } from "../finding";
import type { Finding } from "../types";
import { maskComments, findLineAtIndex } from "./source-scan";
import type { AcceptedRow, CssRule, Declaration, Mode, ParsedTheme } from "./types";

function describeMeasured(measured: AcceptedRow["measured"]): string {
  return (["light", "dark"] as const)
    .map((mode) => {
      const ratios = Object.entries(measured[mode]).map(([background, ratio]) => `${ratio.toFixed(2)} on ${background}`);
      return `${ratios.join(", ")} in ${mode}`;
    })
    .join("; ");
}

/** Every rule of a comment-masked stylesheet in source order, braces in strings and escapes left uncounted. @internal */
export function scanCssRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const open: CssRule[] = [];
  let prelude = 0;
  for (const token of css.matchAll(/\\[^]|"(?:\\[^]|[^"\\\n])*"?|'(?:\\[^]|[^'\\\n])*'?|[{};]/g)) {
    const next = token.index + 1;
    if (token[0] === "{") {
      const written = css.slice(prelude, token.index);
      const from = prelude + Math.max(0, written.search(/\S/));
      const rule: CssRule = { selector: written.trim(), at: from, start: next, end: css.length, ancestors: [...open] };
      rules.push(rule);
      open.push(rule);
    } else if (token[0] === "}") {
      const closed = open.pop();
      if (closed !== undefined) closed.end = token.index;
    } else if (token[0] !== ";") continue;
    prelude = next;
  }
  return rules;
}

/** The body of `rule` with every rule nested in it blanked space-for-space, so what is left is its own declarations at their own lines. @internal */
export function readOwnDeclarations(css: string, rule: CssRule, rules: readonly CssRule[]): string {
  let body = css.slice(rule.start, rule.end);
  for (const nested of rules) {
    if (nested.ancestors.at(-1) !== rule) continue;
    const from = nested.at - rule.start;
    const to = nested.end + 1 - rule.start;
    body = body.slice(0, from) + body.slice(from, to).replace(/[^\n]/g, " ") + body.slice(to);
  }
  return body;
}

/** Every custom property a top-level `:root` block of a stylesheet declares itself, split per mode. */
export function parseThemeDeclarations(css: string): ParsedTheme {
  const source = maskComments(css);
  const parsed: ParsedTheme = { light: new Map(), dark: new Map() };

  // Only `:root`, and every top-level `:root`: `@theme inline` re-declares these names as `var(--token)` aliases, a block
  // under an at-rule paints only where its condition holds, and a later block overwrites an earlier one, as the cascade does.
  const rules = scanCssRules(source);
  for (const rule of rules) {
    if (rule.selector !== ":root" || rule.ancestors.length > 0) continue;
    const body = readOwnDeclarations(source, rule, rules);
    const lineBase = findLineAtIndex(source, rule.start);
    for (const match of body.matchAll(/(--[a-z0-9]+(?:-[a-z0-9]+)*)\s*:\s*([^;}]+)[;}]?/g)) {
      const property = match[1];
      const raw = match[2];
      if (property === undefined || raw === undefined) continue;
      const value = raw.trim().replace(/\s+/g, " ");
      const line = lineBase + findLineAtIndex(body, match.index) - 1;
      const branches = splitLightDark(value);
      parsed.light.set(property, { value: branches?.[0] ?? value, line });
      if (branches !== undefined) parsed.dark.set(property, { value: branches[1], line });
      else parsed.dark.delete(property);
    }
  }
  return parsed;
}

function finding(file: string, line: number, message: string): Finding {
  return createFailure(message, { file, line });
}

function at(declared: Declaration, fallback: string): string {
  return declared.file ?? fallback;
}

function checkSemanticHop(parsed: ParsedTheme, row: { token: string; step: string }, file: string): Finding[] {
  const findings: Finding[] = [];
  const expected = `var(${row.step})`;
  const declared = parsed.light.get(row.token);

  if (declared === undefined) {
    findings.push(finding(file, 1, `\`${row.token}\` is not declared in \`:root\` — the contract resolves it through \`${expected}\``));
  } else if (declared.value !== expected) {
    findings.push(
      finding(
        at(declared, file),
        declared.line,
        `\`${row.token}\` is \`${declared.value}\` but the contract resolves it through \`${expected}\` — the ratios below were measured against that step, so re-point the token or move the row to the step it now uses`,
      ),
    );
  }

  const twin = parsed.dark.get(row.token);
  if (twin !== undefined) {
    findings.push(
      finding(
        at(twin, file),
        twin.line,
        `\`${row.token}\` is written with \`light-dark()\` — the semantic layer is mode-free, and only a role step may differ by mode. A step means the same thing in both modes, so re-point \`${row.step}\` instead of giving the token two values`,
      ),
    );
  }
  return findings;
}

/** Merges declarations from multiple stylesheets, read in import order, as one cascade. */
export function mergeThemes(parts: readonly { file: string; parsed: ParsedTheme }[]): ParsedTheme {
  const merged: ParsedTheme = { light: new Map(), dark: new Map() };
  for (const part of parts) {
    for (const mode of ["light", "dark"] as const) {
      for (const [property, declared] of part.parsed[mode]) merged[mode].set(property, { ...declared, file: part.file });
    }
    for (const property of part.parsed.light.keys()) if (!part.parsed.dark.has(property)) merged.dark.delete(property);
  }
  return merged;
}

/** What a role step is worth in one mode, following the cascade rather than the file layout. */
export function resolveRoleStepDeclaration(parsed: ParsedTheme, mode: Mode, step: string): Declaration | undefined {
  // Only a per-mode step lands in `dark`, so a step written as one value holds in dark too.
  return parsed[mode].get(step) ?? (mode === "dark" ? parsed.light.get(step) : undefined);
}

/** Whether a custom-property name matches the `--{scale}-{step}` role-step shape. */
export function isRoleStep(property: string): boolean {
  return /^--[a-z]+-(a?\d{1,2}|contrast)$/.test(property);
}

/** Fails every per-mode declaration that is not itself a role step. */
export function validateDarkModeDeclarations(parsed: ParsedTheme, file: string): Finding[] {
  const findings: Finding[] = [];
  for (const [property, declared] of parsed.dark) {
    if (isRoleStep(property)) continue;
    findings.push(
      finding(
        at(declared, file),
        declared.line,
        `\`${property}\` is written with \`light-dark()\`, and only a role step may differ by mode — a step means the same thing in both modes, so the mode difference belongs in the step it resolves through, not here. Give \`${property}\` one value and re-point its step`,
      ),
    );
  }
  return findings;
}

/** Checks the accepted-exemption table against itself and against the parsed theme. */
export function validateAcceptedRows(parsed: ParsedTheme, accepted: readonly AcceptedRow[], file: string): Finding[] {
  const findings: Finding[] = [];

  for (const row of accepted) {
    if (row.reason.trim().length === 0) {
      findings.push(
        finding(file, 1, `\`${row.token}\` is an accepted exemption with an empty reason — an exemption without a stated reason does not hold`),
      );
    }
    findings.push(...checkSemanticHop(parsed, row, file));

    for (const mode of ["light", "dark"] as const) {
      const declared = resolveRoleStepDeclaration(parsed, mode, row.step);
      if (declared === undefined) {
        findings.push(
          finding(
            file,
            1,
            `\`${row.step}\` is an accepted exemption for \`${row.token}\` but is declared nowhere — an exemption must name a real step`,
          ),
        );
        continue;
      }
      if (declared.value !== row.value[mode]) {
        findings.push(
          finding(
            at(declared, file),
            declared.line,
            `\`${row.step}\` (${mode}) is \`${declared.value}\` but the exemption records \`${row.value[mode]}\` for \`${row.token}\` — the exemption states what this measures (${describeMeasured(row.measured)}), so a changed value invalidates it`,
          ),
        );
      }
    }
  }
  return findings;
}
