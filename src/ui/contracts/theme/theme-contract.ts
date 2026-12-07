import { ACCENT_RAMP, computeContrastRatio, GRAY_RAMP, formatOklchCss, convertOklchToHex, schemeOklch, convertToSrgbGamut } from "./color";
import { ACCENT_CONTRAST, CRITERION, listScalePairs, resolveSideStep } from "./contrast-pairs";
import type { Mode, Ramp, Scale, ScaleFamily } from "./types";

export type { ScaleFamily } from "./types";
import type { CopyTarget, Dial, DialValues, GeneratedTheme, LiveRatio, SchemePreset } from "./types";

/** Resumable-scope name a customiser's lever panel stamps. @public */
export const CUSTOMISE_SCOPE = "customise";

// A second scope rather than a wider one: `runAction` walks to the nearest `[data-scope]`, so a
// copy button outside `CUSTOMISE_SCOPE` would fire nothing.
/** Resumable-scope name a customiser's output block stamps, so a copy button has a scope to act in. @public */
export const COPY_SCOPE = "customise-copy";

/** The `data-on-click` action every copy button fires. @public */
export const COPY_ACTION = "copy";

/** The attribute a copy button carries, valued with its target's id. @public */
export const COPY_TARGET_ATTR = "data-copy-target";

/** The attribute on the span holding a copy button's swappable text. @public */
export const COPY_LABEL_ATTR = "data-copy-label";

/** How long a copy button reads "Copied" before its own label returns. @public */
export const COPY_CONFIRM_MS = 2000;

/** What a customiser hands you, and the control beside each. @public */
export const COPY_TARGETS: readonly CopyTarget[] = [
  {
    id: "url",
    source: "[data-share-url]",
    label: "Copy link",
    copied: "Copied",
    announce: "Share link copied to the clipboard",
    failed: "This browser will not let the page copy; select the link and copy it instead",
  },
  {
    id: "css",
    source: "[data-scheme-output] code",
    label: "Copy CSS",
    copied: "Copied",
    announce: "Scheme CSS copied to the clipboard",
    failed: "This browser will not let the page copy; select the CSS and copy it instead",
  },
];

/** The levers, in the order they are rendered; chroma is carried in thousandths. @public */
export const DIALS: readonly Dial[] = [
  { field: "accentHue", param: "ah", label: "Accent hue", group: "Accent", short: "hue", min: 0, max: 360, step: 1, fallback: 267, unit: "°" },
  {
    field: "accentChroma",
    param: "ac",
    label: "Accent chroma",
    group: "Accent",
    short: "chroma",
    min: 0,
    max: 200,
    step: 1,
    fallback: 115,
    unit: "",
  },
  { field: "grayHue", param: "gh", label: "Gray hue", group: "Gray", short: "hue", min: 0, max: 360, step: 1, fallback: 0, unit: "°" },
  { field: "grayChroma", param: "gc", label: "Gray tint", group: "Gray", short: "tint", min: 0, max: 100, step: 1, fallback: 0, unit: "" },
  { field: "radius", param: "r", label: "Corner radius", group: null, short: "Corner radius", min: 0, max: 24, step: 1, fallback: 10, unit: "px" },
  { field: "radiusField", param: "rf", label: "Field radius", group: "Shape", short: "field", min: 0, max: 24, step: 1, fallback: 10, unit: "px" },
  { field: "radiusBox", param: "rb", label: "Box radius", group: "Shape", short: "box", min: 0, max: 32, step: 1, fallback: 16, unit: "px" },
  { field: "controlH", param: "ch", label: "Control height", group: "Shape", short: "height", min: 28, max: 56, step: 2, fallback: 40, unit: "px" },
];

/** Groups `DIALS` into rows: consecutive dials sharing a `group` ride one row. @public */
export function listLeverRows(dials: readonly Dial[] = DIALS): readonly (readonly Dial[])[] {
  const rows: Dial[][] = [];
  for (const dial of dials) {
    const last = rows[rows.length - 1];
    if (dial.group !== null && last !== undefined && last[0]?.group === dial.group) last.push(dial);
    else rows.push([dial]);
  }
  return rows;
}

/** The dials as a query string. @public */
export function formatDialQuery(dials: DialValues): string {
  // `??` passes a NaN straight through, and `?ah=NaN` is a URL that reproduces nothing.
  return DIALS.map((dial) => {
    const value = dials[dial.field];
    return `${dial.param}=${value !== undefined && Number.isFinite(value) ? value : dial.fallback}`;
  }).join("&");
}

/** The input-only query parameter a preset travels under; an explicit `gh`/`gc` beside it wins. @public */
export const PRESET_PARAM = "p";

/** The scope action a pick fires; picking is a command that writes the dials, never a field binding. @public */
export const PRESET_ACTION = "applyPreset";

/** The option value standing for "no shipped scheme reproduces these dials". @public */
export const PRESET_CUSTOM = "";

// Fitted, not transcribed: only `neutral` is byte-exact; the rest land within 3/255 per channel,
// and `color.test.ts` re-derives the fit against the real CSS files.
/** The shipped schemes, as dial positions, with `grayChroma` in the dial's thousandths. @public */
export const SCHEME_PRESETS: readonly SchemePreset[] = [
  { id: "neutral", file: "theme-neutral.css", character: "achromatic", grayHue: 0, grayChroma: 0 },
  { id: "stone", file: "theme-stone.css", character: "warm", grayHue: 43, grayChroma: 11 },
  { id: "gray", file: "theme-gray.css", character: "cool", grayHue: 252, grayChroma: 23 },
  { id: "slate", file: "theme-slate.css", character: "strongly cool", grayHue: 258, grayChroma: 42 },
];

/** The shipped scheme a set of dials reproduces, or `undefined` when they sit between presets. @public */
export function matchPreset(dials: DialValues): SchemePreset | undefined {
  return SCHEME_PRESETS.find((preset) => dials.grayHue === preset.grayHue && dials.grayChroma === preset.grayChroma);
}

/** The gray dials a preset sets, and the only fields the picker drives. @public */
export const PRESET_FIELDS = ["grayHue", "grayChroma"] as const;

/** The `--radius` token, which a customiser drives directly rather than through a scale. @public */
export const RADIUS_PROPERTY = "--radius";

/** The other shape tokens a customiser writes, in the order both writers emit them. @public */
export const SHAPE_PROPERTIES = ["--radius-field", "--radius-box", "--control-h-sm", "--control-h-md", "--control-h-lg"] as const;

function rem(px: number): string {
  return `${px / 16}rem`;
}

function fromRadius(px: number, radius: number): string {
  const offset = px - radius;
  return offset === 0 ? `var(${RADIUS_PROPERTY})` : `calc(var(${RADIUS_PROPERTY}) ${offset > 0 ? "+" : "-"} ${rem(Math.abs(offset))})`;
}

// One spelling of the ±8px step, so the painter and the emitted file cannot disagree about what
// `sm` and `lg` are either side of the dialled `md`.
/** Each of {@link SHAPE_PROPERTIES} as a `[property, value]` pair at these dials, in theme-base's units. @public */
export function listShapeVars(dials: DialValues): readonly (readonly [string, string])[] {
  const control = dials.controlH ?? 40;
  const radius = dials.radius ?? 10;
  const [field, box, small, medium, large] = SHAPE_PROPERTIES;
  return [
    [field, fromRadius(dials.radiusField ?? 10, radius)],
    [box, fromRadius(dials.radiusBox ?? 16, radius)],
    [small, rem(control - 8)],
    [medium, rem(control)],
    [large, rem(control + 8)],
  ];
}

// `--radius` rides along because the radii are written relative to it: without it, a field radius
// would follow the consuming app's `--radius` rather than the one the customiser previewed.
function shapeBlock(dials: DialValues): readonly (readonly [string, string])[] {
  const declare = (values: DialValues) => [[RADIUS_PROPERTY, rem(values.radius ?? 10)] as const, ...listShapeVars(values)];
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

// Depth-aware on the top-level comma alone: an argument is routinely `var(--x)` and may be
// `rgba(0, 0, 0, 0.4)`, whose own commas must not split the value.
/** The branches of a `light-dark(a, b)` value, or `undefined` when the value is not one. @public */
export function splitLightDark(value: string): readonly [string, string] | undefined {
  const trimmed = value.trim();
  if (!/^light-dark\s*\(/i.test(trimmed) || !trimmed.endsWith(")")) return undefined;

  const inner = trimmed.slice(trimmed.indexOf("(") + 1, -1);
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) return [inner.slice(0, i).trim(), inner.slice(i + 1).trim()];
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
    gray: buildFamily(GRAY_RAMP, dials.grayHue ?? 0, (dials.grayChroma ?? 0) / 1000),
    accent: buildFamily(ACCENT_RAMP, dials.accentHue ?? 0, (dials.accentChroma ?? 0) / 1000),
  };
}

// Derived rather than written out, so the emitted declaration is provably the same two steps the
// live measurement reads through `ACCENT_CONTRAST`.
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

/** The `data-` attribute marking a preview row, valued with the row's id. @public */
export const SCALE_ROW_ATTR = "data-scale-row";

/** The `data-` attribute marking a printed hex, valued with the 0-indexed step. @public */
export const HEX_ATTR = "data-hex";

/** The rows of the preview: each generated scale, drawn on the surface it belongs to. @public */
export const SCALE_ROWS: readonly { readonly id: string; readonly family: ScaleFamily; readonly mode: Mode; readonly label: string }[] = [
  { id: "accent-light", family: "accent", mode: "light", label: "Accent scale, light surface" },
  { id: "accent-dark", family: "accent", mode: "dark", label: "Accent scale, dark surface" },
  { id: "gray-light", family: "gray", mode: "light", label: "Gray scale, light surface" },
  { id: "gray-dark", family: "gray", mode: "dark", label: "Gray scale, dark surface" },
];

/** The bands a scale's steps are drawn under; `span` must total twelve. @public */
export const STEP_SEGMENTS: readonly { readonly label: string; readonly span: number }[] = [
  { label: "Surfaces", span: 2 },
  { label: "Interactive", span: 3 },
  { label: "Decorative edges", span: 3 },
  { label: "Solid fills", span: 2 },
  { label: "Text and focus", span: 2 },
];

// The background is part of the key: `--input` is audited against two backgrounds, and a
// token-only key collapses those two rows onto one another in the lookup map.
/** The `data-ratio` value one cell carries. @public */
export function deriveRatioKey(token: string, background: string, mode: Mode): string {
  return `${token}|${background}:${mode}`;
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
        text: `${value.toFixed(2)}:1 ${value >= floor ? "✓" : "✗"}`,
      });
    }
  }
  return out;
}
