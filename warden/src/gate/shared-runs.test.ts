import { describe, expect, it } from "bun:test";

import { findSharedRuns, readRunWords, type RunText } from "./shared-runs";

const text = (file: string, source: string): RunText => ({ file, ...readRunWords(source) });
const words = (count: number, stem = "w"): string => Array.from({ length: count }, (_, i) => `${stem}${i}`).join(" ");

describe("readRunWords()", () => {
  it("reads prose words with their lines, lower-cased", () => {
    expect(readRunWords("One Two\nthree")).toEqual({ words: ["one", "two", "three"], lines: [1, 1, 2] });
  });

  it("skips frontmatter, headings, fences, comments, link targets, definitions and a `See also` list", () => {
    const source = [
      "---",
      "title: Skip",
      "---",
      "# Skip",
      "Keep [text](./skip.md) and [id text][skip].",
      "<!-- rule:skip-me -->",
      "```ts",
      "skip();",
      "```",
      "[skip]: ./skip.md",
      "## See also",
      "- skip",
      "## Next",
      "Last.",
    ].join("\n");

    expect(readRunWords(source).words).toEqual(["keep", "text", "and", "id", "text", "last"]);
  });

  it("offsets lines by where an excerpt starts", () => {
    expect(readRunWords("a", 10).lines).toEqual([10]);
  });
});

describe("findSharedRuns()", () => {
  it("passes a shared run of two shingles, nine words", () => {
    expect(findSharedRuns([text("a.md", words(9)), text("b.md", words(9))])).toEqual([]);
  });

  it("reports a shared run of three shingles, ten words, once, with where each side starts", () => {
    const runs = findSharedRuns([text("a.md", `lead\n${words(10)}`), text("b.md", `other words\n\n${words(12)}`)]);

    expect(runs.map(({ left, leftLine, right, rightLine, words: count }) => [left.file, leftLine, right.file, rightLine, count])).toEqual([
      ["a.md", 2, "b.md", 3, 10],
    ]);
    expect(runs[0]?.opening).toBe("w0 w1 w2 w3 w4 w5 w6 w7");
  });

  it("reports each maximal run between a pair on its own", () => {
    const shared = `${words(10, "x")} gap ${words(10, "y")}`;
    const runs = findSharedRuns([text("a.md", shared), text("b.md", `${words(10, "x")} other ${words(10, "y")}`)]);

    expect(runs.map((run) => run.words)).toEqual([10, 10]);
  });

  it("compares no text with itself, and no pair `comparable` refuses", () => {
    const repeated = `${words(10)} ${words(10)}`;
    expect(findSharedRuns([text("a.md", repeated)])).toEqual([]);
    expect(findSharedRuns([text("a.md", words(10)), text("b.md", words(10))], () => false)).toEqual([]);
  });
});
