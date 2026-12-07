import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { CursorsConfig } from "../../../tooling/assets/types";
import { splitLightDark } from "../../contracts/theme/theme-contract";
import { parseColor, convertRgbToHex } from "./color";
import { readThemeTokens, resolveToken } from "./css-tokens";
import { extractRootAttrs, splitSvgRoot, wrapRootAttrs } from "./svg-symbols";

const MAX_COLOR_HOPS = 20;

/** A cursor hotspot as CSS takes it: two non-negative integers, x then y. */
const CURSOR_HOTSPOT = /^\s*(\d+)\s+(\d+)\s*$/;

interface CursorMeta {
  viewBox: string;
  markup: string;
  [key: string]: string;
}

function parseCursorSvg(content: string): CursorMeta | null {
  const split = splitSvgRoot(content);
  if (split === null) return null;

  const { rootTag } = split;
  const viewBoxMatch = rootTag.match(/viewBox="([^"]+)"/i);
  const viewBox = viewBoxMatch?.[1] ?? "0 0 24 24";

  const meta: CursorMeta = { viewBox, markup: "" };
  const dataRegex = /data-cursor-([a-zA-Z0-9-]+)="([^"]*)"/g;
  let dataMatch = dataRegex.exec(rootTag);
  while (dataMatch !== null) {
    if (dataMatch[1]) meta[dataMatch[1]] = dataMatch[2] ?? "";
    dataMatch = dataRegex.exec(rootTag);
  }

  const markup = wrapRootAttrs(split.inner.trim(), extractRootAttrs(rootTag));
  // The template's own root may not bind `xlink`, and an unbound prefix makes the baked data URI fail to parse as XML.
  meta.markup = markup.includes(" xlink:href=") ? `<g xmlns:xlink="http://www.w3.org/1999/xlink">${markup}</g>` : markup;
  return meta;
}

function substitute(template: string, replacements: Record<string, string>, meta: CursorMeta): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (whole, key: string) => {
    if (key in replacements) return replacements[key] ?? "";
    if (key in meta) return meta[key] ?? "";
    return whole;
  });
}

/** Resolves a token to its color literal for one mode, taking the matching branch of each `light-dark()` on the way. */
function resolveColor(name: string, tokens: Map<string, string>, dark: boolean): string | null {
  let value = resolveToken(name, tokens);
  for (let hops = 0; value !== null && hops < MAX_COLOR_HOPS; hops++) {
    const branches = splitLightDark(value);
    const picked = branches === undefined ? value : branches[dark ? 1 : 0];
    const ref = picked.match(/^var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,\s*([\s\S]+))?\)$/);
    if (!ref?.[1]) return picked;
    value = tokens.has(ref[1]) ? resolveToken(ref[1], tokens) : (ref[2]?.trim() ?? null);
  }
  return null;
}

function resolveCssVars(svg: string, tokens: Map<string, string>, dark: boolean, key: string): string {
  return svg.replace(/cssvar\(\s*(--[a-zA-Z0-9-]+)\s*\)/g, (_w, name: string) => {
    const raw = resolveColor(name, tokens, dark);
    if (raw === null) throw new Error(`[forge-assets] cursor "${key}" references missing token "${name}" via cssvar()`);
    const rgb = parseColor(raw);
    if (!rgb) throw new Error(`[forge-assets] cursor "${key}" token "${name}" resolved to an unparseable color: ${raw}`);
    return convertRgbToHex(rgb);
  });
}

/** Bakes each cursor × theme into a CSS `cursor` value with an inline data-URI SVG. @public */
export function buildCursors(config: CursorsConfig, cssText: string): Record<string, Record<string, string>> {
  const themeTokens = readThemeTokens(cssText, config.themes);

  for (const [varName, varValue] of Object.entries(config.vars ?? {})) {
    if (typeof varValue === "string") {
      for (const map of Object.values(themeTokens)) {
        map.set(varName, varValue);
      }
    } else {
      for (const [theme, map] of Object.entries(themeTokens)) {
        const value = varValue[theme];
        if (value !== undefined) map.set(varName, value);
      }
    }
  }

  const templateCache = new Map<string, string>();
  const loadTemplate = (t: { path: string; file: string }): string => {
    const p = join(t.path, t.file);
    let c = templateCache.get(p);
    if (c === undefined) {
      c = readFileSync(p, "utf-8");
      templateCache.set(p, c);
    }
    return c;
  };

  const result: Record<string, Record<string, string>> = {};

  for (const source of config.sources) {
    const templateContent = loadTemplate(source.template);

    for (const rawEntry of source.files) {
      const entry = typeof rawEntry === "string" ? { key: rawEntry.replace(/\.svg$/, ""), file: rawEntry } : rawEntry;
      const cursorContent = readFileSync(join(source.path, entry.file), "utf-8");
      const meta = parseCursorSvg(cursorContent);
      if (!meta) continue;
      const hotspot = (meta.hotspot ?? "0 0").match(CURSOR_HOTSPOT);
      if (!hotspot) {
        throw new Error(
          `[forge-assets] cursor "${entry.key}" (${entry.file}) has an invalid data-cursor-hotspot "${meta.hotspot}": expected two non-negative integers, "<x> <y>"`,
        );
      }
      const [, hx, hy] = hotspot;

      const perTheme: Record<string, string> = {};

      for (const [theme, tokens] of Object.entries(themeTokens)) {
        const dark = /^(only\s+)?dark$/.test(tokens.get("color-scheme") ?? "");
        const signalToken = meta.token;
        let signal = "#000000";
        if (signalToken !== undefined) {
          const signalRaw = resolveColor(signalToken, tokens, dark);
          if (signalRaw === null) {
            throw new Error(`[forge-assets] cursor "${entry.key}" references missing CSS token "${signalToken}" for theme "${theme}"`);
          }
          const signalRgb = parseColor(signalRaw);
          if (!signalRgb) {
            throw new Error(`[forge-assets] cursor "${entry.key}" token "${signalToken}" resolved to an unparseable color: ${signalRaw}`);
          }
          signal = convertRgbToHex(signalRgb);
        }

        const svg = substitute(templateContent, { viewBox: meta.viewBox, markup: meta.markup, signal }, meta);
        // A `--` inside an SVG comment is ill-formed XML and browsers silently drop the cursor.
        const uncommented = svg.replace(/<!--[\s\S]*?-->/g, "");
        const resolved = resolveCssVars(uncommented, tokens, dark, entry.key);
        const encoded = encodeURIComponent(resolved);

        perTheme[theme] = `url("data:image/svg+xml,${encoded}") ${hx} ${hy}, auto`;
      }

      result[entry.key] = perTheme;
    }
  }

  return result;
}
