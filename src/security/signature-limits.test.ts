import { describe, expect, it } from "bun:test";

import { assertWholeAtLeastOne, readEpochSeconds } from "./signature-limits";

describe("assertWholeAtLeastOne", () => {
  it("accepts a whole number of at least 1", () => {
    expect(() => assertWholeAtLeastOne("op", "maxBytes", 1, "byte", "why")).not.toThrow();
  });

  it("refuses a fraction, naming the knob", () => {
    expect(() => assertWholeAtLeastOne("op", "maxBytes", 1.5, "byte", "why")).toThrow("op: maxBytes is 1.5, which is not a whole number.");
  });

  it("refuses zero, naming the floor and the reason", () => {
    expect(() => assertWholeAtLeastOne("op", "maxBytes", 0, "byte", "a zero ceiling refuses every body")).toThrow(
      "op: maxBytes is 0, below the 1-byte floor — a zero ceiling refuses every body.",
    );
  });
});

describe("readEpochSeconds", () => {
  it("floors the injected clock's milliseconds to whole seconds", () => {
    expect(readEpochSeconds(() => 1_700_000_000_999)).toBe(1_700_000_000);
  });

  it("reads Date.now when no clock is injected", () => {
    const before = Math.floor(Date.now() / 1000);
    const read = readEpochSeconds(undefined);
    expect(read).toBeGreaterThanOrEqual(before);
    expect(read).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  });
});
