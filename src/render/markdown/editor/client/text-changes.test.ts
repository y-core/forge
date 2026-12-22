import { describe, expect, it } from "bun:test";

import * as fc from "fast-check";

import { computeTextChanges } from "./text-changes";
import type { TextChange } from "./types";

function applied(before: string, changes: readonly TextChange[]): string {
  let text = before;
  for (const change of [...changes].reverse()) text = text.slice(0, change.from) + change.insert + text.slice(change.to);
  return text;
}

const TOKENS = ["\n", "\r\n", "a", "b", " ", "# ", "😀", "😁"] as const;
const text = fc.string({ unit: fc.constantFrom(...TOKENS), maxLength: 40 });

describe("computeTextChanges", () => {
  it("turns any text into any other, with changes in order that never overlap", async () => {
    await fc.assert(
      fc.property(text, text, (before, after) => {
        const changes = computeTextChanges(before, after);
        const ordered = changes.every((change, index) => index === 0 || (changes[index - 1] as TextChange).to <= change.from);
        expect([applied(before, changes), ordered]).toEqual([after, true]);
      }),
      { numRuns: 500 },
    );
  });

  it("answers no change for identical text", () => {
    expect(computeTextChanges("one\ntwo\n", "one\ntwo\n")).toEqual([]);
  });

  it("keeps a line both texts share out of every change, so two edits around it stay two", () => {
    expect(computeTextChanges("one\nkeep\nthree\n", "ONE\nkeep\nthree!\n")).toEqual([
      { from: 0, to: 3, insert: "ONE" },
      { from: 14, to: 14, insert: "!" },
    ]);
  });

  it("matches a moved block of lines rather than replacing everything after the first difference", () => {
    expect(computeTextChanges("a\nb\nc\nd\n", "a\nc\nd\nb\n")).toEqual([
      { from: 2, to: 4, insert: "" },
      { from: 8, to: 8, insert: "b\n" },
    ]);
  });

  it("never splits a surrogate pair the two texts share half of", () => {
    expect(computeTextChanges("a😀b", "a😁b")).toEqual([{ from: 1, to: 3, insert: "😁" }]);
  });

  it("falls back to one change for a rewrite too large to match line by line", () => {
    const before = Array.from({ length: 1500 }, (_, line) => `old ${line}\n`).join("");
    const after = Array.from({ length: 1500 }, (_, line) => `new ${line}\n`).join("");

    const changes = computeTextChanges(before, after);

    expect([changes.length, applied(before, changes)]).toEqual([1, after]);
  });

  it("falls back to one change for a long text whose scattered edits would cost too many line comparisons", () => {
    const lines = Array.from({ length: 20_000 }, (_, line) => `line ${line}\n`);
    const before = lines.join("");
    const after = lines.map((line, index) => (index % 100 === 50 ? `edited ${line}` : line)).join("");

    const changes = computeTextChanges(before, after);

    expect([changes.length, applied(before, changes)]).toEqual([1, after]);
  });
});
