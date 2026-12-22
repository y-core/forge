import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { convertRgbToHex } from "../../assets/build/color";
import {
  CHROMA_MAX,
  computeContrastRatio,
  convertHexToOklch,
  formatOklchCss,
  convertOklchToHex,
  convertOklchToSrgb,
  computeRelativeLuminance,
  schemeOklch,
  convertToSrgbGamut,
} from "./color";
import { ACCENT_CONTRAST, CONTRAST_PAIRS, listScalePairs, resolveSideStep } from "./contrast-pairs";
import { buildTheme, DIALS, listLiveRatios, deriveRatioKey, SCHEME_PRESETS } from "./theme-contract";
import type { GeneratedTheme, LiveRatio, Mode, Scale, ScaleFamily } from "./types";

function fallback(field: string): number {
  const dial = DIALS.find((row) => row.field === field);
  if (dial === undefined) throw new Error(`no dial named ${field}`);
  return dial.fallback;
}

function solidScale(family: ScaleFamily, mode: Mode, hue: number, chroma: number): Scale<string> {
  const dials = family === "gray" ? { grayHue: hue, grayChroma: chroma } : { accentHue: hue, accentChroma: chroma };
  return buildTheme(dials)[family][mode].solid;
}

function grayRatios(theme: GeneratedTheme): readonly LiveRatio[] {
  const keys = new Set(
    listScalePairs()
      .filter((pair) => pair.foreground.family === "gray" && pair.background.family === "gray")
      .flatMap((pair) => (["light", "dark"] as const).map((mode) => deriveRatioKey(pair.token, pair.background.token, mode))),
  );
  return listLiveRatios(theme).filter((row) => keys.has(row.key));
}

const NEUTRAL: Readonly<Record<Mode, Scale<string>>> = {
  light: ["#f9f9f9", "#fcfcfc", "#f0f0f0", "#e8e8e8", "#e0e0e0", "#d9d9d9", "#cecece", "#bbbbbb", "#8d8d8d", "#838383", "#646464", "#202020"],
  dark: ["#111111", "#191919", "#222222", "#2a2a2a", "#313131", "#3a3a3a", "#484848", "#606060", "#6e6e6e", "#7b7b7b", "#b4b4b4", "#eeeeee"],
};

function declaredHex(value: string): string {
  const parsed = /^oklch\(([0-9.]+)% ([0-9.]+) ([0-9.]+)\)$/.exec(value.trim());
  if (parsed === null) throw new Error(`not an oklch() literal: ${value}`);
  return convertOklchToHex(Number(parsed[1]) / 100, Number(parsed[2]), Number(parsed[3]));
}

function shippedScale(file: string, family: ScaleFamily = "gray"): Record<Mode, readonly string[]> {
  const text = readFileSync(new URL(`../../assets/css/${file}`, import.meta.url).pathname, "utf-8");
  const start = text.indexOf(":root {");
  if (start === -1) throw new Error(`${file}: no :root block`);
  const chunk = text.slice(start, text.indexOf("}", start));

  const scale: Record<Mode, string[]> = { light: [], dark: [] };
  for (let i = 0; i < 12; i++) {
    const declared = chunk.match(new RegExp(`--${family}-${i + 1}:\\s*([^;]+);`))?.[1];
    if (declared === undefined) throw new Error(`${file}: no --${family}-${i + 1} in :root`);
    const branches = /^light-dark\((.+?), (.+)\)$/.exec(declared.trim());
    scale.light.push(declaredHex(branches?.[1] ?? declared));
    scale.dark.push(declaredHex(branches?.[2] ?? declared));
  }
  return scale;
}

function channelDistance(a: string, b: string): number {
  let worst = 0;
  for (let i = 1; i < 7; i += 2) {
    worst = Math.max(worst, Math.abs(Number.parseInt(a.slice(i, i + 2), 16) - Number.parseInt(b.slice(i, i + 2), 16)));
  }
  return worst;
}

function sample(): { l: number; c: number; h: number }[] {
  const points: { l: number; c: number; h: number }[] = [];
  for (let l = 0; l <= 1.0001; l += 0.1) {
    for (let c = 0; c <= 0.3001; c += 0.05) {
      for (let h = 0; h < 360; h += 30) points.push({ l, c, h });
    }
  }
  return points;
}

describe("agreement with src/ui/assets/build/color.ts", () => {
  it("produces the identical hex for every point of an oklch grid", () => {
    const disagreements = sample()
      .map((p) => ({ p, mine: convertOklchToHex(p.l, p.c, p.h), theirs: convertRgbToHex(convertOklchToSrgb(p.l, p.c, p.h)) }))
      .filter(({ mine, theirs }) => mine !== theirs);

    expect(disagreements.map(({ p, mine, theirs }) => `oklch(${p.l} ${p.c} ${p.h}) — contracts ${mine}, build ${theirs}`)).toEqual([]);
  });

  it("agrees on the out-of-gamut colors, where the two gamut mappings could diverge", () => {
    for (const h of [0, 60, 120, 180, 240, 300]) {
      expect(convertOklchToHex(0.5, 0.4, h)).toBe(convertRgbToHex(convertOklchToSrgb(0.5, 0.4, h)));
    }
  });
});

describe("convertOklchToHex", () => {
  it("converts the achromatic ends exactly", () => {
    expect(convertOklchToHex(0, 0, 0)).toBe("#000000");
    expect(convertOklchToHex(1, 0, 0)).toBe("#ffffff");
  });

  it("stays in `#rrggbb` shape for a color far outside sRGB", () => {
    expect(convertOklchToHex(0.7, 0.4, 150)).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("holds the hue while reducing chroma, rather than clipping channels", () => {
    const mapped = convertHexToOklch(convertOklchToHex(0.7, 0.4, 150));
    expect(mapped.h).toBeCloseTo(150, 0);
    expect(mapped.c).toBeLessThan(0.4);
  });
});

describe("formatOklchCss", () => {
  it("prints the hue when the color carries chroma", () => {
    expect(formatOklchCss({ l: 0.52, c: 0.195, h: 267 })).toBe("oklch(52.00% 0.1950 267.0)");
  });

  it("drops the hue at zero chroma, so identical greys print identically whatever hue they carry", () => {
    const printed = [0, 90, 217, 359].map((h) => formatOklchCss({ l: 0.5032, c: 0.00004, h }));
    expect(new Set(printed)).toEqual(new Set(["oklch(50.32% 0 0)"]));
  });
});

describe("schemeOklch", () => {
  it("cuts chroma toward zero to the printed places, where rounding would print it higher", () => {
    const mapped = convertToSrgbGamut(0.5075, 0.171, 37);
    expect(formatOklchCss(mapped)).toBe("oklch(50.75% 0.1701 37.0)");
    expect(formatOklchCss(schemeOklch(mapped))).toBe("oklch(50.75% 0.1700 37.0)");
  });

  it("leaves the printed coordinate inside the gamut it was mapped to, where the rounded one leaves it", () => {
    const mapped = convertToSrgbGamut(0.5075, 0.171, 37);
    const cut = schemeOklch(mapped);
    const rounded = { ...mapped, c: Number(mapped.c.toFixed(4)) };
    expect(convertToSrgbGamut(cut.l, cut.c, cut.h)).toEqual(cut);
    expect(convertToSrgbGamut(rounded.l, rounded.c, rounded.h).c).toBeLessThan(rounded.c);
  });

  it("keeps a chroma already at the printed places, and the lightness and hue untouched", () => {
    expect(schemeOklch({ l: 0.52, c: 0.115, h: 267 })).toEqual({ l: 0.52, c: 0.115, h: 267 });
  });

  it("cuts a chroma below the printed places to zero, which prints as a gray", () => {
    expect(formatOklchCss(schemeOklch({ l: 0.5032, c: 0.00004, h: 90 }))).toBe("oklch(50.32% 0 0)");
  });
});

describe("convertHexToOklch", () => {
  it("round-trips every step of the shipped neutral scheme", () => {
    for (const mode of ["light", "dark"] as const) {
      for (const hex of NEUTRAL[mode]) {
        const { l, c, h } = convertHexToOklch(hex);
        expect(convertOklchToHex(l, c, h)).toBe(hex);
      }
    }
  });

  it("reports zero chroma for a gray", () => {
    expect(convertHexToOklch("#808080").c).toBeCloseTo(0, 4);
  });

  it("rejects anything that is not a `#rrggbb` literal", () => {
    expect(() => convertHexToOklch("#fff")).toThrow("not a #rrggbb color: #fff");
    expect(() => convertHexToOklch("rgb(0 0 0)")).toThrow();
    expect(() => convertHexToOklch("#00000000")).toThrow();
  });
});

describe("computeRelativeLuminance / computeContrastRatio", () => {
  it("puts black and white at the ends of the WCAG range", () => {
    expect(computeRelativeLuminance("#000000")).toBe(0);
    expect(computeRelativeLuminance("#ffffff")).toBe(1);
    expect(computeContrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
  });

  it("is 1 for a color against itself", () => {
    expect(computeContrastRatio("#646464", "#646464")).toBeCloseTo(1, 10);
  });

  it("uses WCAG's transfer function, so mid-grey has its stated luminance", () => {
    expect(computeRelativeLuminance("#808080")).toBeCloseTo(0.21586, 4);
  });

  it("is order-independent", () => {
    expect(computeContrastRatio("#646464", "#f0f0f0")).toBeCloseTo(computeContrastRatio("#f0f0f0", "#646464"), 10);
  });

  it("reproduces the ratios TOKEN_CONTRACT pins for --muted-foreground", () => {
    expect(computeContrastRatio("#646464", "#f0f0f0")).toBeCloseTo(5.19, 2);
    expect(computeContrastRatio("#b4b4b4", "#222222")).toBeCloseTo(7.67, 2);
  });
});

describe("buildTheme's solid scale", () => {
  it("reproduces theme-neutral.css byte for byte at chroma 0", () => {
    for (const mode of ["light", "dark"] as const) {
      expect(solidScale("gray", mode, 0, 0)).toEqual(NEUTRAL[mode]);
    }
  });

  it("reconstructs every shipped scheme from its preset's two dials", () => {
    const drift: string[] = [];
    for (const preset of SCHEME_PRESETS) {
      const declared = shippedScale(preset.file);
      for (const mode of ["light", "dark"] as const) {
        const generated = solidScale("gray", mode, preset.grayHue, preset.grayChroma);
        generated.forEach((hex, step) => {
          const target = declared[mode][step] ?? "";
          const bytes = channelDistance(hex, target);
          const allowed = preset.id === "neutral" ? 0 : 3;
          if (bytes > allowed) drift.push(`${preset.file} ${mode} step ${step + 1}: declared ${target}, generated ${hex} (${bytes} > ${allowed})`);
          const dLightness = Math.abs(convertHexToOklch(hex).l - convertHexToOklch(target).l);
          if (dLightness > 0.005) drift.push(`${preset.file} ${mode} step ${step + 1}: lightness off by ${dLightness.toFixed(4)}`);
        });
      }
    }
    expect(drift).toEqual([]);
  });

  it("ladders the shipped schemes' gray tint strictly upward from neutral through stone and gray to slate", () => {
    const ladder = ["neutral", "stone", "gray", "slate"].map((id) => SCHEME_PRESETS.find((preset) => preset.id === id)?.grayChroma ?? Number.NaN);
    const rises = ladder.slice(1).map((chroma, step) => chroma > (ladder[step] ?? Number.NaN));
    expect(rises).toEqual([true, true, true]);
  });

  it("reconstructs theme-neutral.css's accent block from ACCENT_RAMP and the dials' fallbacks", () => {
    const declared = shippedScale("theme-neutral.css", "accent");
    for (const mode of ["light", "dark"] as const) {
      expect(solidScale("accent", mode, fallback("accentHue"), fallback("accentChroma"))).toEqual(declared[mode]);
    }
  });

  it("holds every audited floor for each shipped scheme as the preset generates it", () => {
    const failures: string[] = [];
    for (const preset of SCHEME_PRESETS) {
      for (const row of grayRatios(buildTheme({ grayHue: preset.grayHue, grayChroma: preset.grayChroma }))) {
        if (row.value < row.floor) failures.push(`${preset.id} ${row.key}: ${row.value.toFixed(2)} < ${row.floor}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("ignores the hue entirely when chroma is 0", () => {
    for (const hue of [0, 90, 217, 359]) {
      expect(solidScale("gray", "light", hue, 0)).toEqual(NEUTRAL.light);
    }
  });

  it("keeps light steps 1 and 2 non-monotone, as forge's swap requires", () => {
    const scale = solidScale("gray", "light", 250, 45);
    expect(computeRelativeLuminance(scale[1])).toBeGreaterThan(computeRelativeLuminance(scale[0]));
  });

  it("holds one hue across the steps that carry enough chroma to have one", () => {
    const scale = solidScale("gray", "light", 256, 45);
    const drift = (step: number) => Math.abs(convertHexToOklch(scale[step] ?? "").h - 256);

    for (let step = 2; step < 12; step++) expect(drift(step)).toBeLessThan(2.5);
    expect(drift(0)).toBeGreaterThan(5);
    expect(drift(1)).toBeGreaterThan(5);
  });

  it("gives the accent a materially darker step 9 than the gray ramp", () => {
    const gray = convertHexToOklch(solidScale("gray", "light", 267, 45)[8]);
    const accent = convertHexToOklch(solidScale("accent", "light", 267, 195)[8]);
    expect(gray.l - accent.l).toBeGreaterThan(0.08);
  });

  it("reconstructs indigo everywhere the ramp still follows it", () => {
    const indigo = [
      "#fdfdfe",
      "#f7f9ff",
      "#edf2fe",
      "#e1e9ff",
      "#d2deff",
      "#c1d0ff",
      "#abbdf9",
      "#8da4ef",
      "#3e63dd",
      "#3358d4",
      "#3a5bc7",
      "#1f2d5c",
    ];
    const built = solidScale("accent", "light", 267, 195.4);

    const channel = (hex: string, ch: number) => Number.parseInt(hex.slice(1 + ch * 2, 3 + ch * 2), 16);
    const delta = (i: number) => Math.max(...[0, 1, 2].map((ch) => Math.abs(channel(indigo[i] ?? "", ch) - channel(built[i] ?? "", ch))));

    const SOLID_BAND = [8, 9];
    for (let i = 0; i < 12; i++) {
      if (SOLID_BAND.includes(i)) continue;
      expect(delta(i)).toBeLessThanOrEqual(5);
    }
    expect(built[10]).toBe(indigo[10]);

    expect(delta(8)).toBeGreaterThan(5);
    expect(computeRelativeLuminance(built[8] ?? "")).toBeLessThan(computeRelativeLuminance(indigo[8] ?? ""));
  });

  it("gives the accent solid a darker step 9 in dark than in light, which is what buys dark its headroom", () => {
    const light = solidScale("accent", "light", 267, 195)[8];
    const dark = solidScale("accent", "dark", 267, 195)[8];
    expect(dark).not.toBe(light);
    expect(computeRelativeLuminance(dark)).toBeLessThan(computeRelativeLuminance(light));
  });

  it("keeps step 10 a visible hover on step 9, in the right direction for each mode", () => {
    const light = solidScale("accent", "light", 267, 195);
    const dark = solidScale("accent", "dark", 267, 195);
    expect(computeRelativeLuminance(light[9])).toBeLessThan(computeRelativeLuminance(light[8]));
    expect(computeRelativeLuminance(dark[9])).toBeGreaterThan(computeRelativeLuminance(dark[8]));
    expect(computeContrastRatio(light[8], light[9])).toBeGreaterThan(1.1);
    expect(computeContrastRatio(dark[8], dark[9])).toBeGreaterThan(1.1);
  });
});

describe("the gray dials' safety claim", () => {
  it("clears every audited floor at every gray hue, across the whole gray chroma range", () => {
    const failures: string[] = [];
    let tightest = { margin: Number.POSITIVE_INFINITY, detail: "" };

    for (let hue = 0; hue < 360; hue += 5) {
      for (const chroma of [0, 0.02, 0.045, CHROMA_MAX.gray]) {
        for (const row of grayRatios(buildTheme({ grayHue: hue, grayChroma: chroma * 1000 }))) {
          const detail = `${row.key} hue=${hue} chroma=${chroma} — ${row.value.toFixed(2)}:1 against ${row.floor}:1`;
          if (row.value < row.floor) failures.push(detail);
          if (row.value - row.floor < tightest.margin) tightest = { margin: row.value - row.floor, detail };
        }
      }
    }

    expect(failures).toEqual([]);
    expect(tightest.margin).toBeGreaterThan(0.1);
  });

  it("covers the nine pairs a generated scheme can actually be measured on", () => {
    expect(listScalePairs().map((pair) => pair.token)).toEqual([
      "--foreground",
      "--muted-foreground",
      "--input",
      "--input",
      "--track",
      "--ring",
      "--primary-foreground",
      "--primary-text",
      "--primary-soft-foreground",
    ]);
  });

  it("audits no scale pair at an alpha, because `listLiveRatios` reads a scale step opaque and would report a ratio nothing paints", () => {
    expect(listScalePairs().filter((pair) => pair.foreground.alpha !== undefined || pair.background.alpha !== undefined)).toEqual([]);
  });

  it("leaves every other pair beyond the dials' reach", () => {
    const unreachable = CONTRAST_PAIRS.filter((pair) => pair.foreground.kind === "fixed" || pair.background.kind === "fixed");
    expect(listScalePairs().length + unreachable.length).toBe(CONTRAST_PAIRS.length);
    expect(unreachable).toHaveLength(20);
    expect(CONTRAST_PAIRS).toHaveLength(29);
  });
});

describe("a per-mode contrast side", () => {
  it("resolves to a different step in each mode, which is what --accent-contrast is", () => {
    expect(resolveSideStep(ACCENT_CONTRAST, "light")).toBe(0);
    expect(resolveSideStep(ACCENT_CONTRAST, "dark")).toBe(11);
  });

  it("resolves a uniform side to the same step in both modes", () => {
    const foreground = listScalePairs()[0]?.foreground;
    if (foreground === undefined) throw new Error("no scale pair to read");
    expect(resolveSideStep(foreground, "light")).toBe(resolveSideStep(foreground, "dark"));
  });
});

describe("the accent dials against the --primary-foreground floor", () => {
  const lows = new Map<Mode, { ratio: number; hue: number; chroma: number }>();
  const worst = (mode: Mode) => {
    const known = lows.get(mode);
    if (known !== undefined) return known;
    const low = sweep(mode);
    lows.set(mode, low);
    return low;
  };
  const sweep = (mode: Mode) => {
    let low = { ratio: Number.POSITIVE_INFINITY, hue: 0, chroma: 0 };
    for (let hue = 0; hue < 360; hue += 2) {
      for (let chroma = 0; chroma <= CHROMA_MAX.accent + 1e-9; chroma += 0.01) {
        const theme = buildTheme({ grayHue: 0, grayChroma: 0, accentHue: hue, accentChroma: chroma * 1000 });
        const row = listLiveRatios(theme).find((entry) => entry.token === "--primary-foreground" && entry.mode === mode);
        if (row === undefined) throw new Error("--primary-foreground is not a scale pair");
        if (row.value < low.ratio) low = { ratio: row.value, hue, chroma };
      }
    }
    return low;
  };

  it("holds the 4.5 floor everywhere in light, bottoming out around 4.85", () => {
    const low = worst("light");
    expect(low.ratio).toBeGreaterThan(4.5);
    expect(low.ratio).toBeCloseTo(4.85, 1);
  });

  it("holds the 4.5 floor in dark too, bottoming out around 4.65 in a band of greens", () => {
    const low = worst("dark");
    expect(low.ratio).toBeGreaterThan(4.5);
    expect(low.ratio).toBeCloseTo(4.65, 1);
    expect(low.hue).toBeGreaterThan(120);
    expect(low.hue).toBeLessThan(170);
  });

  it("leaves dark less headroom than light, since its --accent-contrast is the darker --gray-12", () => {
    expect(worst("dark").ratio).toBeLessThan(worst("light").ratio);
  });

  it("is safe at the shipped defaults, in both modes", () => {
    const theme = buildTheme({ grayHue: 0, grayChroma: 0, accentHue: fallback("accentHue"), accentChroma: fallback("accentChroma"), radius: 10 });
    for (const entry of listLiveRatios(theme).filter((row) => row.token === "--primary-foreground")) {
      expect(entry.value).toBeGreaterThan(4.5);
      expect(entry.text).toContain("✓");
    }
  });
});

describe("the elevation families", () => {
  const colors = readFileSync(new URL("../../assets/css/theme-colors.css", import.meta.url).pathname, "utf-8");
  const base = readFileSync(new URL("../../assets/css/theme-base.css", import.meta.url).pathname, "utf-8");

  it("declares every --cast-* and --rim-* as a light-dark() with transparent on exactly one side", () => {
    const declared = [...colors.matchAll(/(--(?:cast|rim)-a\d{1,2}):\s*([^;]+);/g)].map((match) => [match[1], match[2]?.trim()] as const);
    expect(declared.map(([property]) => property)).toEqual(["--cast-a1", "--cast-a2", "--cast-a4", "--rim-a1", "--rim-a2"]);

    for (const [property, value] of declared) {
      const branches = /^light-dark\((.+), (.+)\)$/.exec(value ?? "");
      expect([property, branches?.[1], branches?.[2]]).toEqual(
        property?.startsWith("--cast-")
          ? [property, `var(--black-${property.slice("--cast-".length)})`, "transparent"]
          : [property, "transparent", `var(--white-${property?.slice("--rim-".length)})`],
      );
    }
  });

  it("colors every --shadow-* slot in theme-base.css from those families, never from a literal", () => {
    const declared = [...base.matchAll(/(--shadow-[a-z0-9]+):([^;]+);/g)].map((match) => [match[1], match[2]] as const);
    expect(declared.map(([property]) => property)).toEqual([
      "--shadow-2xs",
      "--shadow-xs",
      "--shadow-sm",
      "--shadow-md",
      "--shadow-lg",
      "--shadow-xl",
      "--shadow-2xl",
    ]);

    for (const [property, value] of declared) {
      const layers = (value ?? "").split(",").map((layer) => layer.trim().replace(/\s+/g, " "));
      for (const layer of layers) {
        const color = /var\(--[a-z0-9-]+\)$/.exec(layer)?.[0] ?? `${property}: ${layer}`;
        expect(color).toMatch(/^var\(--(?:cast|rim)-a\d{1,2}\)$/);
      }
    }
  });
});

describe("the primary family", () => {
  const css = (file: string) => readFileSync(new URL(`../../assets/css/${file}`, import.meta.url).pathname, "utf-8");

  it("reads --primary off accent step 9 and the soft text off step 12", () => {
    const base = css("theme-base.css");
    const declared = (property: string) => new RegExp(`${property}:\\s*([^;]+);`).exec(base)?.[1]?.trim();

    expect([declared("--primary"), declared("--primary-soft-foreground")]).toEqual(["var(--accent-9)", "var(--accent-12)"]);
  });

  it("leaves the accent ramp to theme-neutral.css, so every other scheme inherits its hue", () => {
    const schemes = ["theme-neutral.css", "theme-stone.css", "theme-gray.css", "theme-slate.css"];

    expect(schemes.map((file) => [file, /--accent-[a-z0-9]+\s*:/.test(css(file))])).toEqual([
      ["theme-neutral.css", true],
      ["theme-stone.css", false],
      ["theme-gray.css", false],
      ["theme-slate.css", false],
    ]);
  });
});
