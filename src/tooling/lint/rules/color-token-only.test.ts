import { describe, expect, it } from "bun:test";

import { attribute, literal, other, runRule } from "../lint.fixture.ts";
import { colorTokenOnly } from "./color-token-only.ts";

const PREFIX = "[forge-ui-color-token-only] ";

const raw = (hit: string): string => `${PREFIX}raw color literal \`${hit}\` in a class string — resolve the color through a semantic token`;

describe("color-token-only", () => {
  it("reports a hex literal in a class string", () => {
    expect(runRule(colorTokenOnly, attribute("class", literal("bg-[#fff] flex")))).toEqual([raw("#fff")]);
  });

  it("reports each color function form", () => {
    for (const hit of ["rgb(", "rgba(", "hsl(", "oklch(", "oklab(", "lab(", "lch(", "hwb(", "color("]) {
      expect(runRule(colorTokenOnly, attribute("class", literal(`bg-[${hit}0 0 0)]`)))).toEqual([raw(hit)]);
    }
  });

  it("reports a named color in an arbitrary value on a color root, or under a `color:` hint on any root", () => {
    expect(runRule(colorTokenOnly, attribute("class", literal("bg-[red] hover:text-[tomato] stroke-[color:navy]")))).toEqual([
      raw("red"),
      raw("tomato"),
      raw("navy"),
    ]);
  });

  it("leaves a keyword that names no color, and a named color on a root that paints none, alone", () => {
    expect(runRule(colorTokenOnly, attribute("class", literal("bg-[transparent] text-[inherit] grid-cols-[red] bg-[url(x.png)]")))).toEqual([]);
  });

  it("reports each distinct literal once", () => {
    expect(runRule(colorTokenOnly, attribute("class", literal("bg-[#fff] text-[#fff] ring-[#000]")))).toEqual([raw("#fff"), raw("#000")]);
  });

  for (const root of ["shadow", "inset-shadow", "drop-shadow", "text-shadow"]) {
    it(`leaves \`${root}-(--x)\` alone — the bare form compiles to the shadow value, not a color`, () => {
      expect(runRule(colorTokenOnly, attribute("class", literal(`${root}-(--shadow-lg)`)))).toEqual([]);
    });
  }

  it("leaves a palette utility alone — that pattern is `forge-ui-color-theme-no-raw-utility`", () => {
    expect(runRule(colorTokenOnly, attribute("class", literal("bg-red-50 dark:bg-red-950")))).toEqual([]);
  });

  it("leaves a hex outside every class position alone", () => {
    expect(runRule(colorTokenOnly, other("JSXAttribute", literal("#163030")))).toEqual([]);
  });

  it("reports a color utility naming a custom property the theme declares no token for", () => {
    expect(runRule(colorTokenOnly, attribute("class", literal("bg-(--brand-ink)")))).toEqual([
      `${PREFIX}\`bg-(--brand-ink)\` names a property the theme declares no color token for`,
    ]);
  });

  it("accepts a color utility naming a token the theme does declare", () => {
    expect(runRule(colorTokenOnly, attribute("class", literal("bg-(--color-primary)")))).toEqual([]);
  });

  it("reports a bare palette property, which the theme declares in its `--color-` form only", () => {
    for (const property of ["--red-500", "--zinc-500", "--white"]) {
      expect(runRule(colorTokenOnly, attribute("class", literal(`bg-(${property})`)))).toEqual([
        `${PREFIX}\`bg-(${property})\` names a property the theme declares no color token for`,
      ]);
    }
  });

  it("accepts a bare semantic property, which `theme-base.css` does declare", () => {
    expect(runRule(colorTokenOnly, attribute("class", literal("bg-(--primary) text-(--muted-foreground)")))).toEqual([]);
  });

  it("leaves a non-color root's custom property alone", () => {
    expect(runRule(colorTokenOnly, attribute("class", literal("w-(--sidebar-width)")))).toEqual([]);
  });
});
