import { describe, expect, it } from "bun:test";

import { detectorClass, ruleStats } from "./stats";
import type { RuleEntry } from "./types";

function detected(...detectors: RuleEntry["detectors"]): Pick<RuleEntry, "detectors"> {
  return { detectors };
}

describe("detectorClass()", () => {
  it("takes the strongest detector a rule carries", () => {
    expect(detectorClass(detected({ kind: "review" }, { kind: "step", label: "lint" }))).toBe("automated");
    expect(detectorClass(detected({ kind: "runtime" }, { kind: "lint", key: "forge/a" }))).toBe("automated");
    expect(detectorClass(detected({ kind: "review" }, { kind: "db-lint", rule: "autoincrement" }))).toBe("automated");
    expect(detectorClass(detected({ kind: "runtime" }, { kind: "test", path: "src/a.test.ts" }))).toBe("test");
    expect(detectorClass(detected({ kind: "review" }, { kind: "runtime" }))).toBe("runtime");
    expect(detectorClass(detected({ kind: "review" }, { kind: "rg", pattern: "x", paths: ["."], level: "fail" }))).toBe("automated");
    expect(detectorClass(detected({ kind: "runtime" }, { kind: "rg", pattern: "x", paths: ["."], level: "warn", triage: "t" }))).toBe("triaged");
    expect(
      detectorClass(detected({ kind: "test", path: "a.test.ts" }, { kind: "rg", pattern: "x", paths: ["."], level: "warn", triage: "t" })),
    ).toBe("test");
    expect(detectorClass(detected({ kind: "review" }))).toBe("review-only");
  });

  it("classes a rule as guidance only where guidance is its sole detector", () => {
    expect(detectorClass(detected({ kind: "guidance" }))).toBe("guidance");
    expect(detectorClass(detected({ kind: "guidance" }, { kind: "review" }))).toBe("review-only");
    expect(detectorClass(detected({ kind: "guidance" }, { kind: "lint", key: "forge/a" }))).toBe("automated");
  });
});

describe("ruleStats()", () => {
  it("counts every class, naming an empty one as zero", () => {
    const stats = ruleStats([detected({ kind: "review" }), detected({ kind: "review" }), detected({ kind: "lint", key: "forge/a" })]);

    expect(stats).toEqual({ total: 3, byClass: { automated: 1, test: 0, triaged: 0, runtime: 0, "review-only": 2, guidance: 0 } });
  });
});
