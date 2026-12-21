import { describe, expect, it } from "bun:test";

import { isPlaywrightProbe, PLAYWRIGHT_PROBE_VAR } from "./probe";

describe("isPlaywrightProbe", () => {
  it("is true with FORGE_PLAYWRIGHT_PROBE set to 1", () => {
    expect([PLAYWRIGHT_PROBE_VAR, isPlaywrightProbe({ FORGE_PLAYWRIGHT_PROBE: "1" })]).toEqual(["FORGE_PLAYWRIGHT_PROBE", true]);
  });

  for (const value of [undefined, "", "0", "true", "yes"]) {
    it(`is false with FORGE_PLAYWRIGHT_PROBE ${JSON.stringify(value ?? null)}`, () => {
      expect(isPlaywrightProbe({ FORGE_PLAYWRIGHT_PROBE: value })).toBe(false);
    });
  }
});
