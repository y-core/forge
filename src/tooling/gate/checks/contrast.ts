import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { computeContrastRatio } from "../../../ui/contracts/theme/color";
import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { computeCompositeColor, convertOklchToPaintedHex, parseOklch } from "./color";
import { mergeThemes, parseThemeDeclarations, validateAcceptedRows, validateDarkModeDeclarations } from "./contrast-parse";
import { maskComments, findLineAtIndex, listFiles } from "./source-scan";
import type { Mode, ParsedTheme } from "./types";
import type { ContrastCheckOptions, ContrastCriterion, ContrastPairInput, ContrastSideInput, Measurement, Unresolved } from "./types";

/** Reads `--color-*` declarations out of an upstream palette stylesheet. @public */
export function parsePalette(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of maskComments(css).matchAll(/(--color-[a-z0-9]+(?:-[a-z0-9]+)*)\s*:\s*([^;}]+)[;}]/g)) {
    const property = match[1];
    const value = match[2];
    if (property !== undefined && value !== undefined) out.set(property, value.trim().replace(/\s+/g, " "));
  }
  return out;
}

/** Follows `var(--x)` from a token down to the `#rrggbb` a browser paints. @public */
export function resolveColor(token: string, mode: Mode, theme: ParsedTheme, palette: ReadonlyMap<string, string>): string | Unresolved {
  let current = token;
  // A `var()` loop resolves to nothing in CSS rather than hanging, so this refuses rather than spins.
  for (let hop = 0; hop < 8; hop++) {
    const declared = theme[mode].get(current) ?? theme.light.get(current) ?? palette.get(current);
    if (declared === undefined) {
      return {
        token,
        at: current,
        reason: current === token ? "is declared in no stylesheet" : `resolves through \`${current}\`, which is declared in no stylesheet`,
      };
    }
    const value = typeof declared === "string" ? declared : declared.value;

    if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(value)) {
      const [, r = "", g = "", b = ""] = /^#(.)(.)(.)$/.exec(value) ?? [];
      return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
    }

    const oklch = parseOklch(value);
    if (oklch !== null) return convertOklchToPaintedHex(oklch.l, oklch.c, oklch.h);

    const indirect = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(value);
    if (indirect === null) {
      return { token, at: current, reason: `resolves to \`${value}\`, which is neither a hex literal, an \`oklch()\` nor a single \`var()\`` };
    }
    current = indirect[1] ?? "";
  }
  return { token, at: current, reason: "resolves through more than eight indirections — the chain is cyclic" };
}

function alphaRefusal(side: ContrastSideInput, role: "foreground" | "background"): Unresolved | undefined {
  const { alpha } = side;
  if (alpha === undefined) return undefined;
  if (role === "background") {
    return {
      token: side.token,
      at: side.token,
      reason: "carries an alpha — a translucent background has no single color without the surface beneath it",
    };
  }
  if (Number.isFinite(alpha) && alpha >= 0 && alpha <= 1) return undefined;
  return { token: side.token, at: side.token, reason: `carries alpha ${alpha}, outside 0–1` };
}

/** Measures every pair in both modes. @public */
export function measurePairs(
  pairs: readonly ContrastPairInput[],
  criteria: Readonly<Record<string, ContrastCriterion>>,
  theme: ParsedTheme,
  palette: ReadonlyMap<string, string>,
): Measurement[] {
  const out: Measurement[] = [];
  for (const pair of pairs) {
    for (const mode of ["light", "dark"] as const) {
      const foreground = alphaRefusal(pair.foreground, "foreground") ?? resolveColor(pair.foreground.token, mode, theme, palette);
      const background = alphaRefusal(pair.background, "background") ?? resolveColor(pair.background.token, mode, theme, palette);
      const { alpha } = pair.foreground;
      const base: Measurement = {
        token: pair.token,
        mode,
        criterion: pair.criterion,
        floor: criteria[pair.criterion]?.floor ?? Number.POSITIVE_INFINITY,
        foreground,
        background,
        ...(alpha === undefined ? {} : { alpha }),
      };
      if (typeof foreground !== "string" || typeof background !== "string") {
        out.push(base);
        continue;
      }
      const painted = alpha === undefined ? foreground : computeCompositeColor(foreground, background, alpha);
      out.push({ ...base, ratio: computeContrastRatio(painted, background) });
    }
  }
  return out;
}

const DARK_SELECTOR = /\.dark(?![\w-])|\[data-[\w-]*theme[\w-]*\s*[~|^$*]?=\s*["']?dark["']?\s*\]|@media[^{]*prefers-color-scheme\s*:\s*dark/;

function directBody(block: string): string {
  let out = "";
  let depth = 0;
  for (const ch of block) {
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (depth === 0) out += ch;
  }
  return out;
}

function checkDeclarationSites(root: string, cssDir: string, themed: ReadonlySet<string>): Finding[] {
  const findings: Finding[] = [];
  const files = listFiles(resolve(root, cssDir), (name) => name.endsWith(".css"));

  for (const name of files) {
    const source = maskComments(readFileSync(resolve(root, cssDir, name), "utf-8"));
    for (const match of source.matchAll(/([^;{}]*)\{/g)) {
      const selector = (match[1] ?? "").trim();
      const dark = DARK_SELECTOR.test(selector);
      if (!dark && (selector === ":root" || selector.startsWith("@"))) continue;
      const block = blockAt(source, match.index + match[0].length);
      const properties = [...(dark ? block : directBody(block)).matchAll(/(--[a-z0-9]+(?:-[a-z0-9]+)*)\s*:/g)].map((property) => property[1] ?? "");
      const declared = dark ? properties : properties.filter((property) => themed.has(property));
      if (declared.length === 0) continue;
      const line = findLineAtIndex(source, match.index + Math.max(0, (match[1] ?? "").search(/\S/)));
      findings.push(
        createFailure(
          dark
            ? `declares ${declared.join(", ")} under \`${selector}\` — every step is declared once, in \`:root\`, and one that differs by mode is written with \`light-dark()\`. A second block cannot be supplied safely: it weighs the same 0-1-0 as \`:root\`, so a consumer's scheme replaces one half and silently keeps forge's other one`
            : `declares ${declared.join(", ")} under \`${selector}\`, which the audit never measures — declare a theme token only in \`:root\``,
          { file: `${cssDir}/${name}`, line },
        ),
      );
    }
  }
  return findings;
}

function blockAt(css: string, start: number): string {
  let depth = 1;
  for (let i = start; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(start, i);
  }
  return css.slice(start);
}

/** Measures the audit, then applies the structural rules measurement does not subsume. @public */
export function checkContrast(config: ContrastCheckOptions): CheckResult {
  const { root, cssDir, pairs, criteria } = config;
  const accepted = config.accepted ?? [];
  const findings: Finding[] = [];

  if (pairs.length === 0) return createEmptyScanResult("no audited pairs", "contrast", "measured");

  for (const file of config.tokenFiles) {
    if (existsSync(resolve(root, file))) continue;
    return createCheckResult(
      [createFailure("a token file is missing — the audit reads the whole layer, so a gap in it is not something to work around", { file })],
      "",
    );
  }

  const sheets = config.tokenFiles.map((file) => ({ file, parsed: parseThemeDeclarations(readFileSync(resolve(root, file), "utf-8")) }));
  const theme = mergeThemes(sheets);
  const palette = config.palettePath === undefined ? new Map<string, string>() : parsePalette(readFileSync(config.palettePath(), "utf-8"));

  for (const mode of ["light", "dark"] as const) {
    if (theme[mode].size === 0) {
      findings.push(
        createFailure(`no ${mode} values parsed from any \`:root\` block — a scheme declares its per-mode steps with \`light-dark()\``, {
          file: cssDir,
        }),
      );
    }
  }
  findings.push(...checkDeclarationSites(root, cssDir, new Set(theme.light.keys())));
  if (findings.length > 0) return createCheckResult(findings, "");

  const measurements = measurePairs(pairs, criteria, theme, palette);
  for (const measurement of measurements) {
    for (const [side, resolved] of [
      ["foreground", measurement.foreground],
      ["background", measurement.background],
    ] as const) {
      if (typeof resolved === "string") continue;
      findings.push(
        createFailure(`${measurement.token} (${measurement.mode}): ${side} \`${resolved.token}\` ${resolved.reason}`, { file: cssDir }),
      );
    }
    if (measurement.ratio === undefined) continue;
    // Unrounded, so the gate and a customizer, which compares the raw value, cannot disagree about a pair within 0.005 of its floor.
    if (measurement.ratio >= measurement.floor) continue;
    const fg = typeof measurement.foreground === "string" ? measurement.foreground : "?";
    const bg = typeof measurement.background === "string" ? measurement.background : "?";
    findings.push(
      createFailure(
        `${measurement.token} (${measurement.mode}) measures ${measurement.ratio.toFixed(2)}:1 against a ${measurement.floor}:1 floor — ${criteria[measurement.criterion]?.name ?? measurement.criterion}. ${fg}${measurement.alpha === undefined ? "" : ` at ${Math.round(measurement.alpha * 100)}%`} on ${bg}`,
        { file: cssDir },
      ),
    );
  }

  findings.push(...validateDarkModeDeclarations(theme, config.mappingFile));
  if (accepted.length > 0) findings.push(...validateAcceptedRows(theme, accepted, config.mappingFile));

  const mapping = sheets.find((sheet) => sheet.file === config.mappingFile);
  if (mapping !== undefined && mapping.parsed.dark.size > 0) {
    findings.push(
      createFailure(
        `declares ${mapping.parsed.dark.size} propert${mapping.parsed.dark.size === 1 ? "y" : "ies"} with \`light-dark()\` — the mapping layer is mode-free by construction, and a mode-varying value belongs in a scheme file`,
        { file: config.mappingFile },
      ),
    );
  }

  const audited = new Set([
    ...pairs.flatMap((pair) => [pair.token, pair.foreground.token, pair.background.token]),
    ...accepted.flatMap((row) => [row.token, row.step]),
  ]);
  const schemes = listFiles(
    resolve(root, cssDir),
    (name) => name.startsWith("theme-") && name.endsWith(".css") && !config.tokenFiles.includes(`${cssDir}/${name}`),
  );

  for (const name of schemes) {
    const scheme = parseThemeDeclarations(readFileSync(resolve(root, cssDir, name), "utf-8"));
    const overrides = new Set<string>();
    for (const mode of ["light", "dark"] as const) {
      for (const token of scheme[mode].keys()) if (audited.has(token)) overrides.add(token);
    }
    const tokens = [...overrides].filter((token) => !token.startsWith("--gray-"));
    if (tokens.length > 0) {
      findings.push(
        createFailure(`overrides audited tokens beyond the scale (${tokens.join(", ")}) — re-measure against this scheme's values`, {
          file: `${cssDir}/${name}`,
        }),
      );
    }
  }

  return createCheckResult(
    findings,
    `${measurements.length} measurements over ${pairs.length} pairs, ${accepted.length} exemptions, ${schemes.length} schemes.`,
  );
}
