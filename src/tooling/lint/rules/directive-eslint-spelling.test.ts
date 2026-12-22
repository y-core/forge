import { describe, expect, it } from "bun:test";

import { other, traverse } from "../lint.fixture.ts";
import type { RuleContext, SourceLocation } from "../types.ts";
import { directiveEslintSpelling } from "./directive-eslint-spelling.ts";

interface Comment {
  type: string;
  value: string;
  loc: SourceLocation;
}

const at = (line: number): SourceLocation => ({ start: { line, column: 0 }, end: { line, column: 40 } });

function run(...comments: Comment[]): { message: string; loc: unknown }[] {
  const reported: { message: string; loc: unknown }[] = [];
  const context: RuleContext = {
    report: (diagnostic) => reported.push({ message: diagnostic.message, loc: "loc" in diagnostic ? diagnostic.loc : undefined }),
    sourceCode: { getDisableDirectives: () => ({ directives: [] }), getAllComments: () => comments },
  };
  traverse(directiveEslintSpelling.create(context), other("Program"));
  return reported;
}

const respell = (spelled: string): string =>
  `[forge-lint-directive-eslint-spelling] \`${spelled}\` still suppresses, but no plugin sees it, so \`suppression-names-rule\` cannot judge it — spell it \`${spelled.replace("oxlint-", "eslint-")}\`.`;

describe("directive-eslint-spelling — meta", () => {
  it("is a problem bound to its register id, listening on Program alone", () => {
    expect(directiveEslintSpelling.id).toBe("forge-lint-directive-eslint-spelling");
    expect(directiveEslintSpelling.meta?.type).toBe("problem");
    expect(
      Object.keys(directiveEslintSpelling.create({ report: () => undefined, sourceCode: { getDisableDirectives: () => ({ directives: [] }) } })),
    ).toEqual(["Program"]);
  });
});

describe("directive-eslint-spelling — reports", () => {
  it.each([
    ["Line", " oxlint-disable-next-line no-console", "oxlint-disable-next-line"],
    ["Line", " oxlint-disable-line", "oxlint-disable-line"],
    ["Block", " oxlint-disable ", "oxlint-disable"],
    ["Block", " oxlint-enable no-console ", "oxlint-enable"],
    ["Line", "oxlint-disable-next-line", "oxlint-disable-next-line"],
  ])("a %p comment %p, at its own location", (type, value, spelled) => {
    expect(run({ type, value, loc: at(7) })).toEqual([{ message: respell(spelled), loc: at(7) }]);
  });

  it("each `oxlint-` directive of several, in order", () => {
    const reports = run(
      { type: "Line", value: " oxlint-disable-next-line a", loc: at(1) },
      { type: "Line", value: " eslint-disable-next-line b", loc: at(2) },
      { type: "Block", value: " oxlint-disable ", loc: at(3) },
    );
    expect(reports.map((report) => report.loc)).toEqual([at(1), at(3)]);
  });
});

describe("directive-eslint-spelling — passes", () => {
  it.each([
    [" eslint-disable-next-line no-console"],
    [" oxlint-tsgolint runs the typed rules"],
    [" see oxlint-disable in the changelog"],
    [" oxlint-disabled"],
  ])("a comment %p", (value) => {
    expect(run({ type: "Line", value, loc: at(1) })).toEqual([]);
  });

  it("a source whose comments the linter does not expose", () => {
    const reported: unknown[] = [];
    traverse(
      directiveEslintSpelling.create({ report: (d) => reported.push(d), sourceCode: { getDisableDirectives: () => ({ directives: [] }) } }),
      other("Program"),
    );
    expect(reported).toEqual([]);
  });
});
