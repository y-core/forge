import { describe, expect, it } from "bun:test";

import { defineDetectorExcludes, defineRules } from "./define";
import type { DetectorExcludes, RuleEntry } from "./types";

describe("defineRules()", () => {
  it("returns the entries it was given, unchanged", () => {
    const entries: RuleEntry[] = [{ id: "forge-x", statement: "Never do x.", detectors: [{ kind: "review" }] }];

    expect(defineRules(entries)).toBe(entries);
  });
});

describe("defineDetectorExcludes()", () => {
  it("returns the map it was given, unchanged", () => {
    const excludes: DetectorExcludes = { rules: { "forge-x": { globs: ["src/gen/**"], reason: "Generated." } } };

    expect(defineDetectorExcludes(excludes)).toBe(excludes);
  });
});
