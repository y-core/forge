import type { ForgeUiIconName, GlyphSource } from "./types";
/** Every forge UI glyph, grouped by the directory its file sits in. @public */
export const FORGE_UI_SPRITE_FILES = {
  core: ["spinner", "chevron-down", "chevron-left", "chevron-right", "hamburger", "close", "panel-open", "panel-close", "upload"],
  theme: ["sun", "moon", "monitor"],
} as const;

/** All forge UI glyph names — the complete set the `controls/` and `chrome/` components need. @public */
export const forgeUiIconNames: readonly ForgeUiIconName[] = Object.values(FORGE_UI_SPRITE_FILES).flat();

/** Parses a build-generated SVG sprite into a glyph map keyed by name without `prefix`. @public */
export function parseSpriteGlyphs(svgText: string, prefix = "icon-"): GlyphSource {
  if (!svgText) return {};
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const symbolRe = new RegExp(`<symbol\\s+id="${escaped}([^"]+)"\\s+viewBox="([^"]+)">((?:[\\s\\S])*?)</symbol>`, "g");
  const result: GlyphSource = {};
  for (;;) {
    const match = symbolRe.exec(svgText);
    if (match === null) break;
    const [, name, viewBox, markup] = match;
    if (name && viewBox && markup !== undefined) {
      result[name] = { viewBox, markup };
    }
  }
  return result;
}

const spriteGlyphs = new Map<string, GlyphSource>();

const SPRITE_FETCH_TIMEOUT_MS = 5_000;

async function readSprite(url: string, prefix: string): Promise<GlyphSource> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(SPRITE_FETCH_TIMEOUT_MS) });
    if (!res.ok) return {};
    const text = await res.text();
    return parseSpriteGlyphs(text, prefix);
  } catch {
    return {};
  }
}

/** Fetches the sprite from an absolute `url` within 5 s and parses it into a `GlyphSource`, empty on a fetch failure; rejects a relative `url`. @public */
export async function loadSpriteGlyphs(url: string, prefix = "icon-"): Promise<GlyphSource> {
  if (!URL.canParse(url)) throw new TypeError(`loadSpriteGlyphs: \`${url}\` is not an absolute URL, which a Worker's fetch needs`);
  const key = `${prefix}\u0000${url}`;
  const settled = spriteGlyphs.get(key);
  if (settled) return settled;

  const glyphs = await readSprite(url, prefix);
  if (Object.keys(glyphs).length === 0) return glyphs;
  if (!spriteGlyphs.has(key)) spriteGlyphs.set(key, glyphs);
  return spriteGlyphs.get(key) ?? glyphs;
}
