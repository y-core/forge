import type { FORGE_UI_SPRITE_FILES } from "./glyphs";

/** Union of forge UI glyph names. @public */
export type ForgeUiIconName = (typeof FORGE_UI_SPRITE_FILES)[keyof typeof FORGE_UI_SPRITE_FILES][number];

/** One parsed sprite glyph: the symbol's viewBox and its inner markup. @public */
export interface GlyphEntry {
  viewBox: string;
  markup: string;
}

/** The parsed glyph map keyed by name (the part after the prefix). @public */
export type GlyphSource = Record<string, GlyphEntry>;

/** One attribute of a lexed SVG tag. @internal */
export interface SvgAttr {
  name: string;
  value: string;
}

/** One token of lexed SVG markup: text, a start tag or an end tag. @internal */
export type SvgToken =
  | { kind: "text"; text: string }
  | { kind: "start"; name: string; attrs: readonly SvgAttr[]; selfClosing: boolean; duplicated: boolean }
  | { kind: "end"; name: string };

/** The storage the sanitizer's element stacks are built on. @internal */
export interface SvgStackStore {
  list<T>(): T[];
  map<K, V>(): Map<K, V>;
}

/** A tally of tokens admitted and admit-loop steps taken, and the stack store whose reads add to it. @internal */
export interface SvgSanitizeProbe {
  readonly store: SvgStackStore;
  readonly tally: { tokens: number; steps: number };
}
