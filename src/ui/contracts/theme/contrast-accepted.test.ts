import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { convertOklchToPaintedHex, parseOklch } from "../../../tooling/gate/checks/color";
import { computeContrastRatio } from "./color";
import { ACCEPTED_CONTRAST } from "./contrast-accepted";
import { splitLightDark } from "./theme-contract";
import type { Mode } from "./types";

const SHEETS = [
  new URL("../../assets/css/theme-base.css", import.meta.url).pathname,
  new URL("../../assets/css/theme-colors.css", import.meta.url).pathname,
  new URL("../../assets/css/theme-neutral.css", import.meta.url).pathname,
  new URL("../../../../node_modules/tailwindcss/theme.css", import.meta.url).pathname,
];

function readDeclarations(): ReadonlyMap<string, string> {
  const declared = new Map<string, string>();
  for (const sheet of SHEETS) {
    for (const [, name = "", value = ""] of readFileSync(sheet, "utf-8").matchAll(/(--[\w-]+):\s*([^;{}]+);/g)) {
      if (!declared.has(name)) declared.set(name, value.trim());
    }
  }
  return declared;
}

const fixedDeclared = readDeclarations();

function paintedHex(token: string, value: string): string {
  const parsed = parseOklch(value);
  if (parsed === null) throw new Error(`${token} resolves to ${value}, which is not an oklch() literal`);
  return convertOklchToPaintedHex(parsed.l, parsed.c, parsed.h);
}

function resolveHex(token: string, mode: Mode): string {
  let value = fixedDeclared.get(token);
  for (let hops = 0; value !== undefined && hops < 10; hops++) {
    const branches = splitLightDark(value);
    const picked = branches === undefined ? value : branches[mode === "light" ? 0 : 1];
    const ref = /^var\((--[\w-]+)\)$/.exec(picked.trim());
    if (ref?.[1] === undefined) {
      return paintedHex(token, picked);
    }
    value = fixedDeclared.get(ref[1]);
  }
  throw new Error(`${token} resolves to no declared color in ${mode}`);
}

const ratio = (token: string, background: string, mode: Mode): number =>
  computeContrastRatio(resolveHex(token, mode), resolveHex(background, mode));

describe("ACCEPTED_CONTRAST", () => {
  for (const row of ACCEPTED_CONTRAST) {
    it(`states the ratios ${row.token} measures today against the shipped tokens`, () => {
      const measuredToday = Object.fromEntries(
        (["light", "dark"] as const).map((mode) => [
          mode,
          Object.fromEntries(
            Object.keys(row.measured[mode]).map((background) => [background, Number(ratio(row.token, background, mode).toFixed(2))]),
          ),
        ]),
      );
      expect(measuredToday).toEqual(row.measured);
    });
  }
});
