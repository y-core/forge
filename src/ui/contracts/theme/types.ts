/** The blocks a scheme file declares. @public */
export type Mode = "light" | "dark";

/** A twelve-position scale. @public */
export type Scale<T> = readonly [T, T, T, T, T, T, T, T, T, T, T, T];

/** A color in OKLCh: lightness 0–1, chroma (0–0.4 in practice), hue in degrees. @public */
export interface Oklch {
  l: number;
  c: number;
  h: number;
}

/** The fixed half of a scale: per-step lightness, and per-step chroma as weights in 0–1. @public */
export interface Ramp {
  readonly lightness: Scale<number>;
  readonly chroma: Scale<number>;
}

/** The scales a generated scheme declares. @public */
export type ScaleFamily = "gray" | "accent";

/** One contrast pair exempted from the audit, with what it measures and why no criterion binds. @public */
export interface AcceptedContrastRow {
  token: string;
  /** The role step it resolves through. */
  step: string;
  /** The value the step is pinned at, per mode. */
  value: Readonly<Record<Mode, string>>;
  /** The ratio to two places on each background it is measured against, per mode. */
  measured: Readonly<Record<Mode, Readonly<Record<string, number>>>>;
  /** Why no criterion binds; never empty. */
  reason: string;
}

/** The WCAG success criterion a pair is bound by. @public */
export type Criterion = "1.4.3" | "1.4.11";

/** A step on a generated scale: one index, or one per mode where the token re-points. @public */
export type SideStep = number | Readonly<Record<Mode, number>>;

/** One side of an audited pair: a step on a generated scale, or a fixed token. @public */
export type ContrastSide =
  | { readonly kind: "scale"; readonly token: string; readonly family: ScaleFamily; readonly step: SideStep; readonly alpha?: number }
  | { readonly kind: "fixed"; readonly token: string; readonly alpha?: number };

/** A side both the audit and the live measurement resolve on a generated scale. @public */
export type ScaleSide = Extract<ContrastSide, { kind: "scale" }>;

/** One foreground/background pair the contrast audit measures, with the criterion that binds it. @public */
export interface ContrastPair {
  readonly token: string;
  readonly role: string;
  readonly step: string;
  readonly foreground: ContrastSide;
  readonly background: ContrastSide;
  readonly against: Readonly<Record<"light" | "dark", string>>;
  readonly criterion: Criterion;
}

/** A pair whose sides are both steps on a generated scale. @public */
export type ScalePair = ContrastPair & { foreground: ScaleSide; background: ScaleSide };

/** One lever: what it writes, what it is called, and where it may travel. @public */
export interface Dial {
  /** The `SignalRecord` field, the `data-field` the slider stamps, and the state key. */
  readonly field: string;
  /** Key the dial's value travels under in `formatDialQuery`'s output. */
  readonly param: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** The value the shipped default scheme sits at, and what an absent parameter means. */
  readonly fallback: number;
  /** The unit the number is in, for the readout. */
  readonly unit: string;
}

/** Every dial's value, keyed by field. @public */
export type DialValues = Record<string, number>;

/** A shipped scheme, and the gray dials that reproduce it. @public */
export interface SchemePreset {
  /** Matches the scheme file's name without its prefix — `stone` for `theme-stone.css`. */
  readonly id: string;
  readonly file: string;
  /** How the scheme reads, in one word. */
  readonly character: string;
  readonly grayHue: number;
  readonly grayChroma: number;
}

/** Both families, both modes — everything a scheme declares. @public */
export interface GeneratedTheme {
  readonly gray: Readonly<Record<Mode, { solid: Scale<string>; oklch: Scale<string> }>>;
  readonly accent: Readonly<Record<Mode, { solid: Scale<string>; oklch: Scale<string> }>>;
}

/** One computed cell: its handle, its number, and the exact text both writers print. @public */
export interface LiveRatio {
  readonly key: string;
  readonly token: string;
  readonly mode: Mode;
  readonly value: number;
  readonly floor: number;
  /** `"5.19:1 ✓"` — the exact text both the Worker and the browser print. */
  readonly text: string;
}
