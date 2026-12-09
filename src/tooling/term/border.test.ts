import { describe, expect, it } from "bun:test";

import { BORDERS } from "./border";
import type { BorderSlot, BorderStyle } from "./types";

const SLOTS: readonly (keyof BorderStyle)[] = [
  "topLeft",
  "topBody",
  "topJoin",
  "topRight",
  "joinLeft",
  "joinBody",
  "joinJoin",
  "joinRight",
  "bodyLeft",
  "bodyJoin",
  "bodyRight",
  "bottomLeft",
  "bottomBody",
  "bottomJoin",
  "bottomRight",
];

const drawn = (char: string): BorderSlot => ({ char, width: 1 });
const SKIP: BorderSlot = { char: "", width: 0 };

describe("BORDERS", () => {
  it("names exactly the four presets renderGrid accepts", () => {
    expect(Object.keys(BORDERS)).toEqual(["none", "ascii", "single", "markdown"]);
  });

  it("refuses a write to a preset, a slot or a slot's character, so no caller can redraw every grid in the process", () => {
    const writable = BORDERS as unknown as Record<string, Record<string, { char: string }>>;
    expect(() => (writable.single = {})).toThrow(TypeError);
    expect(() => ((writable.single as Record<string, unknown>).topLeft = { char: "x", width: 1 })).toThrow(TypeError);
    expect(() => ((BORDERS.none.topLeft as { char: string }).char = "#")).toThrow(TypeError);
    expect([BORDERS.single.topLeft.char, BORDERS.none.topLeft.char, BORDERS.markdown.topLeft.char]).toEqual(["┌", "", ""]);
  });

  for (const preset of ["none", "ascii", "single", "markdown"] as const) {
    it(`gives ${preset} all fifteen slots`, () => {
      expect(Object.keys(BORDERS[preset]).sort()).toEqual([...SLOTS].sort());
    });

    it(`gives every ${preset} slot a width matching whether it draws`, () => {
      const wrong = SLOTS.filter((slot) => {
        const { char, width } = BORDERS[preset][slot];
        return width !== (char === "" ? 0 : 1);
      });
      expect(wrong).toEqual([]);
    });
  }
});

describe("BORDERS.none", () => {
  it("skips every slot, which is what leaves columns separated by the grid gap alone", () => {
    expect(SLOTS.filter((slot) => BORDERS.none[slot].width !== 0)).toEqual([]);
  });

  it("carries the empty character in every slot", () => {
    expect(BORDERS.none.bodyJoin).toEqual(SKIP);
  });
});

describe("BORDERS.ascii", () => {
  it("boxes the grid in characters every terminal has", () => {
    expect(BORDERS.ascii).toEqual({
      topLeft: drawn("+"),
      topBody: drawn("-"),
      topJoin: drawn("+"),
      topRight: drawn("+"),
      joinLeft: drawn("+"),
      joinBody: drawn("-"),
      joinJoin: drawn("+"),
      joinRight: drawn("+"),
      bodyLeft: drawn("|"),
      bodyJoin: drawn("|"),
      bodyRight: drawn("|"),
      bottomLeft: drawn("+"),
      bottomBody: drawn("-"),
      bottomJoin: drawn("+"),
      bottomRight: drawn("+"),
    });
  });
});

describe("BORDERS.single", () => {
  it("boxes the grid in single-line box-drawing characters", () => {
    expect(BORDERS.single).toEqual({
      topLeft: drawn("┌"),
      topBody: drawn("─"),
      topJoin: drawn("┬"),
      topRight: drawn("┐"),
      joinLeft: drawn("├"),
      joinBody: drawn("─"),
      joinJoin: drawn("┼"),
      joinRight: drawn("┤"),
      bodyLeft: drawn("│"),
      bodyJoin: drawn("│"),
      bodyRight: drawn("│"),
      bottomLeft: drawn("└"),
      bottomBody: drawn("─"),
      bottomJoin: drawn("┴"),
      bottomRight: drawn("┘"),
    });
  });
});

describe("BORDERS.markdown", () => {
  it("draws pipes and the header rule, and skips the lines above and below", () => {
    expect(BORDERS.markdown).toEqual({
      topLeft: SKIP,
      topBody: SKIP,
      topJoin: SKIP,
      topRight: SKIP,
      joinLeft: drawn("|"),
      joinBody: drawn("-"),
      joinJoin: drawn("|"),
      joinRight: drawn("|"),
      bodyLeft: drawn("|"),
      bodyJoin: drawn("|"),
      bodyRight: drawn("|"),
      bottomLeft: SKIP,
      bottomBody: SKIP,
      bottomJoin: SKIP,
      bottomRight: SKIP,
    });
  });
});
