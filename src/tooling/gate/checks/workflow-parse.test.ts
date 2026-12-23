import { describe, expect, it } from "bun:test";

import { parseWorkflowLines, readShellLines } from "./workflow-parse";

const read = (...lines: string[]): [string, string, number][] =>
  parseWorkflowLines(`${lines.join("\n")}\n`).map(({ key, command, line }) => [key, command, line]);

describe("parseWorkflowLines()", () => {
  it("reads a plain scalar broken over lines as one command, on the line of its key", () => {
    expect(read("steps:", "  - run: npx wrangler", "      deploy", "  - run: b")).toEqual([
      ["run", "npx wrangler deploy", 2],
      ["run", "b", 4],
    ]);
  });

  it("reads a folded block under a commented header, and one that opens with a blank line", () => {
    expect(read("steps:", "  - run: > # ship", "      a", "      b", "  - run: >-", "", "      c", "      d")).toEqual([
      ["run", "a b", 2],
      ["run", "c d", 5],
    ]);
  });

  it("numbers each command of a literal block, joining a continued line, and reads the key after it", () => {
    expect(read("steps:", "  - run: |", "", "      a", "      b \\", "        c", "      echo run: q", "    uses: x")).toEqual([
      ["run", "a", 4],
      ["run", "b  c", 5],
      ["run", "echo run: q", 7],
      ["uses", "x", 8],
    ]);
  });

  it("reads flow mappings, quoted values and a key a comment also names", () => {
    expect(read("steps: # run: no", "  - {uses: x, run: a}", "  - run: 'b ''c''' # run: no")).toEqual([
      ["uses", "x", 2],
      ["run", "a", 2],
      ["run", "b 'c'", 3],
    ]);
  });

  it("finds a step's `run` past a job of that name", () => {
    expect(read("jobs:", "  run:", "    steps:", "      - run: a")).toEqual([["run", "a", 4]]);
  });

  it("reads an anchored step once, and no name or description", () => {
    expect(read("name: wrangler deploy", "a: &s", "  description: x", "  run: q", "b: *s")).toEqual([["run", "q", 4]]);
  });

  it("throws on text that is not YAML", () => {
    expect(() => parseWorkflowLines("a: [b\n")).toThrow("YAML");
  });
});

describe("readShellLines()", () => {
  it("joins a continued line on the line it starts, and leaves blank lines out", () => {
    expect(readShellLines("a \\\n  b\n\nc")).toEqual([
      { command: "a  b", line: 1 },
      { command: "c", line: 4 },
    ]);
  });
});
