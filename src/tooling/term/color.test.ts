import { describe, expect, it } from "bun:test";

import { ESC } from "./ansi";
import { createColorize, stylePlain } from "./color";

const sgr = (code: string) => `${ESC}[${code}m`;

describe("createColorize()", () => {
  const c = createColorize(1);

  it("reports the level it was built for", () => {
    expect(c.level).toBe(1);
  });

  it("wraps text in one style", () => {
    expect(c.red("x")).toBe(`${sgr("31")}x${sgr("39")}`);
  });

  it("composes a chain outermost-first", () => {
    expect(c.red.bold("x")).toBe(`${sgr("31")}${sgr("1")}x${sgr("22")}${sgr("39")}`);
  });

  it("returns the empty string untouched", () => {
    expect(c.red("")).toBe("");
  });

  it("memoizes a chain, so a table of cells does not rebuild it per cell", () => {
    expect(c.red.bold).toBe(c.red.bold);
  });

  it("restores the outer style after a nested one, rather than resetting", () => {
    expect(c.red(`${c.green("g")}y`)).toBe(`${sgr("31")}${sgr("32")}g${sgr("31")}y${sgr("39")}`);
  });

  it("closes and reopens across a newline, so a background does not bleed to the edge", () => {
    expect(c.bgRed("a\nb")).toBe(`${sgr("41")}a${sgr("49")}\n${sgr("41")}b${sgr("49")}`);
  });

  it("takes a hex color", () => {
    expect(createColorize(3).hex("#E0115F")("x")).toBe(`${sgr("38;2;224;17;95")}x${sgr("39")}`);
  });

  it("takes an RGB triple", () => {
    expect(createColorize(3).rgb(224, 17, 95)("x")).toBe(`${sgr("38;2;224;17;95")}x${sgr("39")}`);
  });

  it("takes a palette entry", () => {
    expect(createColorize(2).ansi256(162)("x")).toBe(`${sgr("38;5;162")}x${sgr("39")}`);
  });

  it("chains onward from a style method", () => {
    expect(createColorize(3).hex("#E0115F").bold("x")).toBe(`${sgr("38;2;224;17;95")}${sgr("1")}x${sgr("22")}${sgr("39")}`);
  });

  it("strips escape sequences whatever produced them", () => {
    expect(c.strip(c.red.bold("x"))).toBe("x");
  });

  it("returns stylePlain at level 0", () => {
    expect(createColorize(0)).toBe(stylePlain);
  });
});

describe("stylePlain", () => {
  it("is level 0", () => {
    expect(stylePlain.level).toBe(0);
  });

  it("returns its input from any chain", () => {
    expect(stylePlain.red.bold.underline("x")).toBe("x");
  });

  it("returns its input from a style method", () => {
    expect(stylePlain.hex("#E0115F")("x")).toBe("x");
  });

  it("opens and closes nothing", () => {
    expect([stylePlain.open, stylePlain.close]).toEqual(["", ""]);
  });

  it("is frozen, so no caller can turn the shared no-op into something else", () => {
    expect(Object.isFrozen(stylePlain)).toBe(true);
  });
});
