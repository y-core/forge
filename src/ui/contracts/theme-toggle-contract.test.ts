import { describe, expect, it } from "bun:test";

import { isThemePref, THEME_PREFS } from "./theme-toggle-contract";

describe("THEME_PREFS", () => {
  it("lists light, dark and system, in the order the toggle cycles through them", () => {
    expect(THEME_PREFS).toEqual(["light", "dark", "system"]);
  });
});

describe("isThemePref", () => {
  for (const value of ["light", "dark", "system"]) {
    it(`accepts ${value}`, () => {
      expect(isThemePref(value)).toBe(true);
    });
  }

  for (const value of [null, undefined, "", "Dark", " dark", "dark ", "sepia", "light dark"]) {
    it(`refuses ${JSON.stringify(value) ?? "undefined"}`, () => {
      expect(isThemePref(value)).toBe(false);
    });
  }
});
