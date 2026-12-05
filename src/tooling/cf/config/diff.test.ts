import { describe, expect, it } from "bun:test";

import { diffConfig } from "./diff";

describe("diffConfig()", () => {
  it("finds nothing when the two are identical", () => {
    expect(diffConfig({ name: "w", a: 1 }, { name: "w", a: 1 })).toEqual([]);
  });

  it("reports a changed primitive as a set", () => {
    expect(diffConfig({ a: 1 }, { a: 2 })).toEqual([{ kind: "set", path: ["a"], value: 2 }]);
  });

  it("reports an added primitive as a set", () => {
    expect(diffConfig({}, { a: "x" })).toEqual([{ kind: "set", path: ["a"], value: "x" }]);
  });

  it("finds a set nested inside an array", () => {
    const before = { kv: [{ binding: "A" }] };
    const after = { kv: [{ binding: "A", id: "ns" }] };
    expect(diffConfig(before, after)).toEqual([{ kind: "set", path: ["kv", 0, "id"], value: "ns" }]);
  });

  it("treats a removed key as unsupported rather than dropping it silently", () => {
    const diffs = diffConfig({ a: 1, b: 2 }, { a: 1 });
    expect(diffs).toEqual([{ kind: "unsupported", path: ["b"], reason: "key removed" }]);
  });

  it("treats an array length change as unsupported", () => {
    const diffs = diffConfig({ kv: [{ binding: "A" }] }, { kv: [{ binding: "A" }, { binding: "B" }] });
    expect(diffs[0]?.kind).toBe("unsupported");
    expect((diffs[0] as { reason: string }).reason).toMatch(/array length changed \(1 → 2\)/);
  });

  it("treats an added container as unsupported", () => {
    const diffs = diffConfig({}, { kv: [{ binding: "A" }] });
    expect(diffs).toEqual([{ kind: "unsupported", path: ["kv"], reason: "added array value" }]);
  });

  it("reports a primitive array that grew as one set of the whole array", () => {
    expect(diffConfig({ secrets: { required: ["A"] } }, { secrets: { required: ["A", "B", "C"] } })).toEqual([
      { kind: "set", path: ["secrets", "required"], value: ["A", "B", "C"] },
    ]);
  });

  it("reports a primitive array that shrank as one set of the whole array", () => {
    expect(diffConfig({ required: ["A", "B"] }, { required: [] })).toEqual([{ kind: "set", path: ["required"], value: [] }]);
  });

  it("reports a same-length primitive array per element, so an untouched element keeps its bytes", () => {
    expect(diffConfig({ required: ["A", "B"] }, { required: ["A", "C"] })).toEqual([{ kind: "set", path: ["required", 1], value: "C" }]);
  });

  it("treats a length change into an array holding an object as unsupported", () => {
    expect(diffConfig({ a: [1] }, { a: [1, { b: 2 }] })).toEqual([{ kind: "unsupported", path: ["a"], reason: "array length changed (1 → 2)" }]);
  });

  it("reports an added object of primitives and primitive arrays as one set", () => {
    expect(diffConfig({ name: "w" }, { name: "w", secrets: { required: ["A_A", "A_B"] }, vars: { A_ACTIVE: "A" } })).toEqual([
      { kind: "set", path: ["secrets"], value: { required: ["A_A", "A_B"] } },
      { kind: "set", path: ["vars"], value: { A_ACTIVE: "A" } },
    ]);
  });

  it("reports an added object nesting another such object as one set", () => {
    expect(diffConfig({ env: {} }, { env: { staging: { secrets: { required: ["K"] } } } })).toEqual([
      { kind: "set", path: ["env", "staging"], value: { secrets: { required: ["K"] } } },
    ]);
  });

  it("reports an added primitive array as one set", () => {
    expect(diffConfig({}, { flags: ["x", "y"] })).toEqual([{ kind: "set", path: ["flags"], value: ["x", "y"] }]);
  });

  it("treats an added object holding an array of objects as unsupported", () => {
    expect(diffConfig({}, { staging: { kv: [{ binding: "A" }] } })).toEqual([
      { kind: "unsupported", path: ["staging"], reason: "added object value" },
    ]);
  });

  it("treats a type change as unsupported", () => {
    const diffs = diffConfig({ a: 1 }, { a: { b: 2 } });
    expect(diffs[0]?.kind).toBe("unsupported");
    expect((diffs[0] as { reason: string }).reason).toMatch(/type changed \(number → object\)/);
  });

  it("reports every difference, not just the first", () => {
    const diffs = diffConfig({ a: 1, b: 2, c: 3 }, { a: 9, b: 8, c: 3 });
    expect(diffs).toHaveLength(2);
  });

  it("distinguishes null from a missing key", () => {
    expect(diffConfig({ a: null }, { a: null })).toEqual([]);
    expect(diffConfig({ a: null }, { a: 1 })).toEqual([{ kind: "set", path: ["a"], value: 1 }]);
  });
});
