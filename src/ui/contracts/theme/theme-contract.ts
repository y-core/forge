import { ACCENT_RAMP, computeContrastRatio, GRAY_RAMP, formatOklchCss, convertOklchToHex, schemeOklch, convertToSrgbGamut } from "./color";
import { ACCENT_CONTRAST, CRITERION, listScalePairs, resolveSideStep } from "./contrast-pairs";
import type { Dial, DialValues, GeneratedTheme, LiveRatio, Mode, Ramp, Scale, ScaleFamily, SchemePreset } from "./types";

/** The levers, in the order they are rendered; chroma is carried in thousandths. @public */
export const DIALS: readonly Dial[] = [
  { field: "accentHue", param: "ah", min: 0, max: 360, step: 1, fallback: 267, unit: "°" },
  { field: "accentChroma", param: "ac", min: 0, max: 200, step: 1, fallback: 115, unit: "" },
  { field: "grayHue", param: "gh", min: 0, max: 360, step: 1, fallback: 0, unit: "°" },
  { field: "grayChroma", param: "gc", min: 0, max: 100, step: 1, fallback: 0, unit: "" },
  { field: "radius", param: "r", min: 0, max: 24, step: 1, fallback: 10, unit: "px" },
  { field: "radiusField", param: "rf", min: 0, max: 24, step: 1, fallback: 10, unit: "px" },
  { field: "radiusBox", param: "rb", min: 0, max: 32, step: 1, fallback: 16, unit: "px" },
  { field: "controlH", param: "ch", min: 28, max: 56, step: 2, fallback: 40, unit: "px" },
];

function resolveDial(dials: DialValues, field: string): number {
  const value = dials[field];
  if (value !== undefined && Number.isFinite(value)) return value;
  const dial = DIALS.find((each) => each.field === field);
  if (dial === undefined) throw new Error(`resolveDial: no dial is named "${field}"`);
  return dial.fallback;
}

/** The dials as a query string. @public */
export function formatDialQuery(dials: DialValues): string {
  return DIALS.map((dial) => `${dial.param}=${resolveDial(dials, dial.field)}`).join("&");
}

/** The shipped schemes, as dial positions, with `grayChroma` in the dial's thousandths. @public */
export const SCHEME_PRESETS: readonly SchemePreset[] = [
  { id: "neutral", file: "theme-neutral.css", character: "achromatic", grayHue: 0, grayChroma: 0 },
  { id: "stone", file: "theme-stone.css", character: "warm", grayHue: 43, grayChroma: 11 },
  { id: "gray", file: "theme-gray.css", character: "cool", grayHue: 252, grayChroma: 23 },
  { id: "slate", file: "theme-slate.css", character: "strongly cool", grayHue: 258, grayChroma: 42 },
];

/** The `--radius` token, which a customizer drives directly rather than through a scale. @public */
export const RADIUS_PROPERTY = "--radius";

/** The other shape tokens a customizer writes, in the order both writers emit them. @public */
export const SHAPE_PROPERTIES = ["--radius-field", "--radius-box", "--control-h-sm", "--control-h-md", "--control-h-lg"] as const;

function rem(px: number): string {
  return `${px / 16}rem`;
}

function fromRadius(px: number, radius: number): string {
  const offset = px - radius;
  return offset === 0 ? `var(${RADIUS_PROPERTY})` : `calc(var(${RADIUS_PROPERTY}) ${offset > 0 ? "+" : "-"} ${rem(Math.abs(offset))})`;
}

/** Each of {@link SHAPE_PROPERTIES} as a `[property, value]` pair at these dials, in theme-base's units. @public */
export function listShapeVars(dials: DialValues): readonly (readonly [string, string])[] {
  const control = resolveDial(dials, "controlH");
  const radius = resolveDial(dials, "radius");
  const [field, box, small, medium, large] = SHAPE_PROPERTIES;
  return [
    [field, fromRadius(resolveDial(dials, "radiusField"), radius)],
    [box, fromRadius(resolveDial(dials, "radiusBox"), radius)],
    [small, rem(control - 8)],
    [medium, rem(control)],
    [large, rem(control + 8)],
  ];
}

function shapeBlock(dials: DialValues): readonly (readonly [string, string])[] {
  // `--radius` rides along because the radii are written relative to it: without it, a field radius
  // would follow the consuming app's `--radius` rather than the one the customizer previewed.
  const declare = (values: DialValues) => [[RADIUS_PROPERTY, rem(resolveDial(values, "radius"))] as const, ...listShapeVars(values)];
  const shape = declare(dials);
  const shipped = declare({});
  return shape.some(([, value], i) => value !== shipped[i]?.[1]) ? shape : [];
}

/** The custom property a 0-indexed step is declared under — `--gray-11`. @public */
export function deriveStepProperty(family: ScaleFamily, step: number): string {
  return `--${family}-${step + 1}`;
}

/** One value covering both modes, collapsed to a bare value where light and dark agree. @public */
export function formatLightDark(light: string, dark: string): string {
  return light === dark ? light : `light-dark(${light}, ${dark})`;
}

/** The branches of a `light-dark(a, b)` value, or `undefined` when the value is not exactly one such call. @public */
export function splitLightDark(value: string): readonly [string, string] | undefined {
  const trimmed = value.trim();
  const open = /^light-dark\s*\(/i.exec(trimmed);
  if (open === null) return undefined;

  let depth = 1;
  let comma = -1;
  for (let i = open[0].length; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 1 && comma === -1) comma = i;
    if (depth === 0) {
      if (i !== trimmed.length - 1 || comma === -1) return undefined;
      return [trimmed.slice(open[0].length, comma).trim(), trimmed.slice(comma + 1, i).trim()];
    }
  }
  return undefined;
}

/** One family's twelve declarations as `[property, value]` pairs, each already mode-complete. @public */
export function listScaleVars(family: ScaleFamily, scales: GeneratedTheme[ScaleFamily]): readonly (readonly [string, string])[] {
  const pairs: (readonly [string, string])[] = [];
  for (let step = 0; step < 12; step++) {
    pairs.push([deriveStepProperty(family, step), formatLightDark(scales.light.oklch[step] ?? "", scales.dark.oklch[step] ?? "")]);
  }
  return pairs;
}

type ScaleStep = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;

function buildFamily(ramp: Readonly<Record<Mode, Ramp>>, hue: number, chroma: number): GeneratedTheme[ScaleFamily] {
  const build = (mode: Mode) => {
    const point = (step: ScaleStep) => schemeOklch(convertToSrgbGamut(ramp[mode].lightness[step], ramp[mode].chroma[step] * chroma, hue));
    const hex = (step: ScaleStep) => {
      const { l, c, h } = point(step);
      return convertOklchToHex(l, c, h);
    };
    const css = (step: ScaleStep) => formatOklchCss(point(step));
    const solid: Scale<string> = [hex(0), hex(1), hex(2), hex(3), hex(4), hex(5), hex(6), hex(7), hex(8), hex(9), hex(10), hex(11)];
    const oklch: Scale<string> = [css(0), css(1), css(2), css(3), css(4), css(5), css(6), css(7), css(8), css(9), css(10), css(11)];
    return { solid, oklch };
  };
  return { light: build("light"), dark: build("dark") };
}

/** The whole scheme, from the dials; chroma arrives in {@link DIALS}' thousandths. @public */
export function buildTheme(dials: DialValues): GeneratedTheme {
  return {
    gray: buildFamily(GRAY_RAMP, resolveDial(dials, "grayHue"), resolveDial(dials, "grayChroma") / 1000),
    accent: buildFamily(ACCENT_RAMP, resolveDial(dials, "accentHue"), resolveDial(dials, "accentChroma") / 1000),
  };
}

function contrastVar(mode: Mode): string {
  return `var(${deriveStepProperty(ACCENT_CONTRAST.family, resolveSideStep(ACCENT_CONTRAST, mode))})`;
}

/** The scheme as a `theme-*.css` file, ready to paste. @public */
export function formatSchemeCss(theme: GeneratedTheme, dials: DialValues): string {
  const declare = ([name, value]: readonly [string, string]) => `  ${name}: ${value};`;
  const shape = shapeBlock(dials);

  return [
    // Line 1, not line 2: `findMissingLayer` reports at line 1 and a waiver only suppresses the
    // finding's own line or the one above it, so a scheme file must carry this first.
    "/* modern-css-allow: forge-ui-platform-layer — an unlayered rule beats every layered one, so layering forge's sheets while the consuming app's own rules stay unlayered would invert the order forge relies on; the layer belongs to the app that owns the whole cascade. */",
    "",
    ":root {",
    ...listScaleVars("gray", theme.gray).map(declare),
    "",
    ...listScaleVars("accent", theme.accent).map(declare),
    "",
    `  --accent-contrast: ${formatLightDark(contrastVar("light"), contrastVar("dark"))};`,
    "}",
    "",
    ...(shape.length === 0
      ? []
      : ["/* Shape — save as shape-custom.css beside the scheme, or fold into it */", ":root {", ...shape.map(declare), "}", ""]),
  ].join("\n");
}

// The background is part of the key: `--input` is audited against two backgrounds, and a
// token-only key collapses those two rows onto one another in the lookup map.
/** The `key` one live ratio carries: the token, the background it is read on, and the mode. @internal */
export function deriveRatioKey(token: string, background: string, mode: Mode): string {
  return `${token}|${background}:${mode}`;
}

/** Spells a ratio and its verdict, truncated to two places so the printed number never reads as meeting a floor it fails. @internal */
export function spellRatio(value: number, floor: number): string {
  return `${(Math.floor(value * 100) / 100).toFixed(2)}:1 ${value >= floor ? "✓" : "✗"}`;
}

/** Every audited pair a generated scheme can actually be measured on, in both modes. @public */
export function listLiveRatios(theme: GeneratedTheme): readonly LiveRatio[] {
  const out: LiveRatio[] = [];
  for (const pair of listScalePairs()) {
    const { floor } = CRITERION[pair.criterion];
    for (const mode of ["light", "dark"] as const) {
      const read = (side: typeof pair.foreground) => theme[side.family][mode].solid[resolveSideStep(side, mode)] ?? "";
      const value = computeContrastRatio(read(pair.foreground), read(pair.background));
      out.push({
        key: deriveRatioKey(pair.token, pair.background.token, mode),
        token: pair.token,
        mode,
        value,
        floor,
        text: spellRatio(value, floor),
      });
    }
  }
  return out;
}
