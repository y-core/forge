import { describe, expect, it } from "bun:test";

import { findNearestTests, selectTests } from "./nearest";

describe("findNearestTests() and selectTests()", () => {
  const graph: Record<string, string[]> = {
    "z/a.test.ts": ["a.ts"],
    "a.test.ts": ["m1.ts"],
    "m1.ts": ["a.ts", "m2.ts"],
    "m2.ts": ["m3.ts"],
    "m3.ts": ["far.ts", "m1.ts"],
    "b.test.ts": ["m1.ts"],
  };
  const near = findNearestTests(["a.test.ts", "b.test.ts", "z/a.test.ts"], (file) => graph[file] ?? []);

  it("puts a file's own test first, then the fewest imports away, then as listed", () => {
    expect(near("a.ts")).toEqual([
      { test: "a.test.ts", distance: 2 },
      { test: "z/a.test.ts", distance: 1 },
      { test: "b.test.ts", distance: 2 },
    ]);
    expect([near("far.ts"), near("none.ts")]).toEqual([
      [
        { test: "a.test.ts", distance: 4 },
        { test: "b.test.ts", distance: 4 },
      ],
      [],
    ]);
  });

  it("drops a test more than three imports away unless none is nearer", () => {
    const at = (...distances: number[]): string[] =>
      selectTests(
        distances.map((distance) => ({ test: `t${distance}`, distance })),
        3,
      );
    expect([at(1, 3, 4), at(5, 6), at(1, 2, 3, 3), at()]).toEqual([["t1", "t3"], ["t5"], ["t1", "t2", "t3"], []]);
  });
});
