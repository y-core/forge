import { describe, expect, it } from "bun:test";

import { DEFAULT_WIDTH, readTerminalWidth } from "./terminal";

describe("readTerminalWidth()", () => {
  it("reports the stream's own column count", () => {
    expect(readTerminalWidth({ columns: 120 })).toBe(120);
  });

  it("falls back when the stream is not a terminal", () => {
    expect(readTerminalWidth({})).toBe(DEFAULT_WIDTH);
  });

  it("falls back on a zero column count, which no terminal has", () => {
    expect(readTerminalWidth({ columns: 0 })).toBe(DEFAULT_WIDTH);
  });

  it("honours an explicit fallback", () => {
    expect(readTerminalWidth({}, 100)).toBe(100);
  });
});
