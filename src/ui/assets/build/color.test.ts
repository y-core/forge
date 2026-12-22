import { describe, expect, it } from "bun:test";

import { convertOklchToSrgb } from "../../contracts/theme/color";
import { parseColor, convertRgbToHex } from "./color";

describe("convertOklchToSrgb()", () => {
  it("converts emerald-600 to a green-ish sRGB hex", () => {
    const hex = convertRgbToHex(convertOklchToSrgb(0.596, 0.145, 163.225));
    expect(hex).toHaveLength(7);
    expect(hex.startsWith("#")).toBe(true);
    const r = Number.parseInt(hex.slice(1, 3), 16);
    const g = Number.parseInt(hex.slice(3, 5), 16);
    const b = Number.parseInt(hex.slice(5, 7), 16);
    expect(r).toBeLessThan(0x40);
    expect(g).toBeGreaterThan(0x70);
    expect(b).toBeGreaterThan(0x40);
  });

  it("converts pure black", () => {
    expect(convertRgbToHex(convertOklchToSrgb(0, 0, 0))).toBe("#000000");
  });

  it("converts pure white", () => {
    expect(convertRgbToHex(convertOklchToSrgb(1, 0, 0))).toBe("#ffffff");
  });

  it("clips an out-of-gamut high-chroma color without throwing", () => {
    const hex = convertRgbToHex(convertOklchToSrgb(0.5, 0.4, 30));
    expect(hex).toHaveLength(7);
    expect(hex.startsWith("#")).toBe(true);
    expect(/^#[0-9a-f]{6}$/.test(hex)).toBe(true);
  });
});

describe("parseColor()", () => {
  it("parses percentage-L oklch identically to fractional L", () => {
    const pct = parseColor("oklch(59.6% 0.145 163.225)");
    const frac = convertOklchToSrgb(0.596, 0.145, 163.225);
    expect(pct).not.toBeNull();
    expect(pct![0]).toBeCloseTo(frac[0], 6);
    expect(pct![1]).toBeCloseTo(frac[1], 6);
    expect(pct![2]).toBeCloseTo(frac[2], 6);
  });

  it("parses #rrggbb hex", () => {
    const rgb = parseColor("#059669");
    expect(rgb).not.toBeNull();
    expect(rgb![0]).toBeCloseTo(5 / 255, 6);
    expect(rgb![1]).toBeCloseTo(150 / 255, 6);
    expect(rgb![2]).toBeCloseTo(105 / 255, 6);
  });

  it("parses rgb() identically to the equivalent hex", () => {
    const rgb = parseColor("rgb(5, 150, 105)");
    const hex = parseColor("#059669");
    expect(rgb).not.toBeNull();
    expect(hex).not.toBeNull();
    expect(rgb![0]).toBeCloseTo(hex![0], 6);
    expect(rgb![1]).toBeCloseTo(hex![1], 6);
    expect(rgb![2]).toBeCloseTo(hex![2], 6);
  });

  it("expands #rgb and #rgba shorthand, which Tailwind v4 emits", () => {
    expect(parseColor("#fff")).toEqual(parseColor("#ffffff"));
    expect(parseColor("#abc")).toEqual(parseColor("#aabbcc"));
    expect(parseColor("#ffff")).toEqual(parseColor("#ffffffff"));
    expect(parseColor("#abcf")).toEqual(parseColor("#aabbccff"));
  });

  it("returns null for unrecognized formats", () => {
    expect(parseColor("not-a-color")).toBeNull();
    expect(parseColor("hsl(120 50% 50%)")).toBeNull();
    expect(parseColor("#ab")).toBeNull();
    expect(parseColor("#abcde")).toBeNull();
  });

  it("returns alpha 1 for opaque literals in every format", () => {
    expect(parseColor("#059669")![3]).toBe(1);
    expect(parseColor("rgb(5, 150, 105)")![3]).toBe(1);
    expect(parseColor("oklch(0.596 0.145 163.225)")![3]).toBe(1);
  });

  it("parses #rrggbbaa hex alpha", () => {
    const rgba = parseColor("#00000047");
    expect(rgba).not.toBeNull();
    expect(rgba![0]).toBe(0);
    expect(rgba![1]).toBe(0);
    expect(rgba![2]).toBe(0);
    expect(rgba![3]).toBeCloseTo(0x47 / 255, 6);
  });

  it("parses slash, rgba(), and percentage alpha forms to the same value", () => {
    expect(parseColor("rgb(0 0 0 / 0.28)")![3]).toBeCloseTo(0.28, 6);
    expect(parseColor("rgba(0, 0, 0, 0.28)")![3]).toBeCloseTo(0.28, 6);
    expect(parseColor("rgb(0 0 0 / 28%)")![3]).toBeCloseTo(0.28, 6);
  });

  it("parses oklch slash alpha", () => {
    const rgba = parseColor("oklch(0.596 0.145 163.225 / 0.5)");
    expect(rgba).not.toBeNull();
    expect(rgba![3]).toBeCloseTo(0.5, 6);
    const opaque = parseColor("oklch(0.596 0.145 163.225)");
    expect(rgba![0]).toBeCloseTo(opaque![0], 6);
    expect(rgba![1]).toBeCloseTo(opaque![1], 6);
    expect(rgba![2]).toBeCloseTo(opaque![2], 6);
  });

  it("color-mix interpolates alpha in the srgb path", () => {
    const rgba = parseColor("color-mix(in srgb, rgb(0 0 0 / 0) 50%, #000000)");
    expect(rgba).not.toBeNull();
    expect(rgba![3]).toBeCloseTo(0.5, 6);
  });

  it("premultiplies alpha in the srgb path, so a transparent operand lends no hue", () => {
    const mixed = parseColor("color-mix(in srgb, rgb(255 0 0 / 0) 50%, rgb(0 0 255))");
    expect(mixed?.map((c) => Number(c.toFixed(6)))).toEqual([0, 0, 1, 0.5]);
  });

  it("premultiplies alpha in the oklch path, so a transparent operand lends no lightness", () => {
    const mixed = parseColor("color-mix(in oklch, oklch(1 0 0 / 0) 50%, oklch(0 0 0))");
    expect(mixed?.map((c) => Number(c.toFixed(6)))).toEqual([0, 0, 0, 0.5]);
  });

  it("color-mix interpolates alpha in the oklch path", () => {
    const rgba = parseColor("color-mix(in oklch, oklch(0 0 0 / 0.2) 50%, oklch(0 0 0 / 0.6))");
    expect(rgba).not.toBeNull();
    expect(rgba![3]).toBeCloseTo(0.4, 6);
  });

  it("color-mix(in oklch, white 50%, black) produces a mid-gray", () => {
    const rgb = parseColor("color-mix(in oklch, oklch(1 0 0) 50%, oklch(0 0 0))");
    expect(rgb).not.toBeNull();
    const hex = convertRgbToHex(rgb!);
    const r = Number.parseInt(hex.slice(1, 3), 16);
    const g = Number.parseInt(hex.slice(3, 5), 16);
    const b = Number.parseInt(hex.slice(5, 7), 16);
    expect(r).toBeGreaterThan(0x40);
    expect(r).toBeLessThan(0xd0);
    expect(g).toBe(r);
    expect(b).toBe(r);
  });

  it("scales two color-mix percentages that do not sum to 100% to their share of the sum", () => {
    expect(parseColor("color-mix(in srgb, #000000 60%, #ffffff 60%)")).toEqual([0.5, 0.5, 0.5, 1]);
    expect(parseColor("color-mix(in srgb, #000000 20%, #ffffff 60%)")).toEqual([0.75, 0.75, 0.75, 0.8]);
  });

  it("scales the color-mix alpha by a percentage sum below 100%", () => {
    expect(parseColor("color-mix(in oklch, oklch(0 0 0) 25%, oklch(0 0 0) 25%)")?.[3]).toBe(0.5);
  });

  it("refuses a color-mix whose percentages are both zero or one exceeds 100%", () => {
    expect(parseColor("color-mix(in srgb, #000000 0%, #ffffff 0%)")).toBeNull();
    expect(parseColor("color-mix(in srgb, #000000 120%, #ffffff)")).toBeNull();
  });

  it("reads an rgb() percentage channel as a share of 255", () => {
    expect(parseColor("rgb(100% 0% 50%)")).toEqual([1, 0, 0.5, 1]);
  });

  it("reads an oklch() chroma percentage against 0.4 and a hue in turns", () => {
    expect(parseColor("oklch(60% 40% 0.5turn)")).toEqual(parseColor("oklch(0.6 0.16 180)"));
  });

  it("refuses an oklch() hue in a unit CSS does not define", () => {
    expect(parseColor("oklch(0.6 0.1 250dog)")).toBeNull();
  });

  it("gives an achromatic color-mix operand the other operand's hue, which is what CSS mixes", () => {
    const mixed = parseColor("color-mix(in oklch, oklch(0.6 0.2 250) 50%, oklch(1 0 0))");
    expect(convertRgbToHex(mixed!)).toBe(convertRgbToHex(parseColor("oklch(0.8 0.1 250)")!));
  });
});

describe("convertRgbToHex()", () => {
  it("formats [0, 1, 0.5] as #00ff80", () => {
    expect(convertRgbToHex([0, 1, 0.5])).toBe("#00ff80");
  });

  it("appends the alpha byte only when alpha is below 1", () => {
    expect(convertRgbToHex([0, 0, 0, 0.28])).toBe("#00000047");
    expect(convertRgbToHex([0, 1, 0.5, 1])).toBe("#00ff80");
    expect(convertRgbToHex([0, 0, 0, 0])).toBe("#00000000");
  });

  it("round-trips a parsed alpha literal to 8-digit hex", () => {
    expect(convertRgbToHex(parseColor("rgb(0 0 0 / 0.28)")!)).toBe("#00000047");
    expect(convertRgbToHex(parseColor("#00000047")!)).toBe("#00000047");
  });
});
