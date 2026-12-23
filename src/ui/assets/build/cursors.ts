import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { CursorsConfig } from "../../../tooling/assets/types";
import { splitLightDark } from "../../contracts/theme/theme-contract";
import { parseColor, convertRgbToHex } from "./color";
import { readThemeTokens, resolveToken, resolveValue } from "./css-tokens";
import { extractRootAttrs, splitSvgRoot, wrapRootAttrs } from "./svg-symbols";

const MAX_COLOR_HOPS = 20;

const CURSOR_HOTSPOT = /^\s*(\d+)\s+(\d+)\s*$/;

interface CursorMeta {
  viewBox: string;
  markup: string;
  token: string | undefined;
  hotspot: string | undefined;
}

function parseCursorSvg(content: string): CursorMeta | null {
  const split = splitSvgRoot(content);
  if (split === null) return null;

  const { rootTag } = split;
  const viewBoxMatch = rootTag.match(/viewBox="([^"]+)"/i);
  const viewBox = viewBoxMatch?.[1] ?? "0 0 24 24";

  const token = rootTag.match(/data-cursor-token="([^"]*)"/)?.[1];
  const hotspot = rootTag.match(/data-cursor-hotspot="([^"]*)"/)?.[1];
  const markup = wrapRootAttrs(split.inner.trim(), extractRootAttrs(rootTag));
  // The template's own root may not bind `xlink`, and an unbound prefix makes the baked data URI fail to parse as XML.
  const bound = markup.includes(" xlink:href=") ? `<g xmlns:xlink="http://www.w3.org/1999/xlink">${markup}</g>` : markup;
  return { viewBox, markup: bound, token, hotspot };
}

function substitute(template: string, replacements: ReadonlyMap<string, string | undefined>, cursor: string): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (whole, key: string) => {
    const value = replacements.get(key);
    if (value === undefined) throw new Error(`[forge-assets] cursor "${cursor}" uses a template placeholder "${whole}" that nothing fills`);
    return value;
  });
}

function resolveColor(name: string, tokens: Map<string, string>, dark: boolean): string | null {
  let value = resolveToken(name, tokens);
  for (let hops = 0; value !== null && hops < MAX_COLOR_HOPS; hops++) {
    const branches = splitLightDark(value);
    if (branches === undefined) return value;
    value = resolveValue(branches[dark ? 1 : 0], tokens);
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
      if (!meta) throw new Error(`[forge-assets] cursor "${entry.key}" (${entry.file}) has no root <svg>`);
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
        // warden-allow libs-boundaries-fail-closed — a CSS color token, not a credential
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

        // A `--` inside an SVG comment is ill-formed XML and browsers silently drop the cursor.
        const uncommented = templateContent.replace(/<!--[\s\S]*?-->/g, "");
        const svg = substitute(uncommented, new Map([...Object.entries(meta), ["signal", signal]]), entry.key);
        const resolved = resolveCssVars(svg, tokens, dark, entry.key);
        const encoded = encodeURIComponent(resolved);

        perTheme[theme] = `url("data:image/svg+xml,${encoded}") ${hx} ${hy}, auto`;
      }

      result[entry.key] = perTheme;
    }
  }

  return result;
}
