import { describe, expect, it } from "bun:test";

import { hashFnv1a } from "./hash";

describe("hashFnv1a()", () => {
  it("is stable for the same text and different for a one-character change", () => {
    expect(hashFnv1a("the rule")).toBe(hashFnv1a("the rule"));
    expect(hashFnv1a("the rule")).not.toBe(hashFnv1a("the rules"));
  });

  it("always returns eight hex digits, empty input included", () => {
    for (const text of ["", "a", "a much longer sentence with §5c and ui/core in it"]) {
      expect(hashFnv1a(text)).toMatch(/^[0-9a-f]{8}$/);
    }
  });

  it("distinguishes text that differs only above the ASCII range", () => {
    expect(hashFnv1a("§5c")).not.toBe(hashFnv1a("§5d"));
    expect(hashFnv1a("café")).not.toBe(hashFnv1a("cafe"));
  });
});
