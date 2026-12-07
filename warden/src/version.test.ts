import { describe, expect, it } from "bun:test";

import { readCanonVersion } from "./version";

describe("readCanonVersion()", () => {
  it("reads the installed forge version, which is the only way the canon changes in a consumer", () => {
    expect(readCanonVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("is stable across calls, so an index stamped with it is not invalidated by reading it twice", () => {
    expect(readCanonVersion()).toBe(readCanonVersion());
  });
});
