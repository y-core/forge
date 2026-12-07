import { convertOklabToLinearSrgb, applySrgbGamma } from "../../../ui/contracts/theme/color";

/** The opaque `#rrggbb` a browser paints `foreground` at `alpha` over `background`, blended in gamma-encoded sRGB. @public */
export function computeCompositeColor(foreground: string, background: string, alpha: number): string {
  const channel = (index: number): string => {
    const fg = Number.parseInt(foreground.slice(1 + index * 2, 3 + index * 2), 16);
    const bg = Number.parseInt(background.slice(1 + index * 2, 3 + index * 2), 16);
    return Math.round(fg * alpha + bg * (1 - alpha))
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}

// An alpha component is rejected rather than dropped: a translucent color has no single contrast
// ratio, and measuring it at full opacity reports a number wrong in the safe-looking direction.
/** Parses `oklch(50.5% 0.213 27.518)` into its three numbers, or `null` when the value is not one. @public */
export function parseOklch(value: string): { l: number; c: number; h: number } | null {
  const match = /^oklch\(\s*([0-9.]+)(%?)\s+([0-9.]+)\s+([0-9.]+)\s*\)$/i.exec(value.trim());
  if (match === null) return null;
  const [, rawL = "", percent = "", rawC = "", rawH = ""] = match;
  const l = Number(rawL);
  const c = Number(rawC);
  const h = Number(rawH);
  if (!Number.isFinite(l) || !Number.isFinite(c) || !Number.isFinite(h)) return null;
  return { l: percent === "%" ? l / 100 : l, c, h };
}

// Per-channel clipping, not CSS Color 4 chroma reduction: a browser clips, and a conformance
// measurement must match what is painted — `ui/contracts/theme` gamut-maps because it generates.
/** Converts OKLCh to the `#rrggbb` a browser paints. @public */
export function convertOklchToPaintedHex(l: number, c: number, h: number): string {
  const hRad = (h * Math.PI) / 180;
  const linear = convertOklabToLinearSrgb(l, c * Math.cos(hRad), c * Math.sin(hRad));
  const channel = (value: number): string =>
    Math.round(Math.min(1, Math.max(0, applySrgbGamma(Math.max(value, 0)))) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${linear.map(channel).join("")}`;
}
