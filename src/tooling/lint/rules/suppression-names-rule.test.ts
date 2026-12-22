import { describe, expect, it } from "bun:test";

import { other, traverse } from "../lint.fixture.ts";
import type { DisableDirective, RuleContext } from "../types.ts";
import { suppressionNamesRule } from "./suppression-names-rule.ts";

const directive = (type: string, value: string, justification: string): DisableDirective => ({
  type,
  value,
  justification,
  node: { directive: `${type} ${value}` },
});

interface Report {
  message: string;
  node: unknown;
}

function run(...directives: DisableDirective[]): Report[] {
  const reported: Report[] = [];
  const context: RuleContext = {
    report: ({ message, node }) => reported.push({ message, node }),
    sourceCode: { getDisableDirectives: () => ({ directives }) },
  };
  traverse(suppressionNamesRule.create(context), other("Program"));
  return reported;
}

const messages = (...directives: DisableDirective[]): string[] => run(...directives).map((r) => r.message);

const unnamed = (type: string): string =>
  `[forge-suppression-names-rule] \`eslint-${type}\` names no rule, so it suppresses every rule — name the rules it is for, so nothing else is silenced with them.`;

describe("suppression-names-rule — meta", () => {
  it("is a problem, and says what the rule is for", () => {
    expect(suppressionNamesRule.meta).toEqual({
      type: "problem",
      docs: { description: "Every `eslint-disable` directive names the rules it suppresses, so nothing else is silenced with them." },
    });
  });

  it("is bound to its register id", () => {
    expect(suppressionNamesRule.id).toBe("forge-suppression-names-rule");
  });

  it("listens on Program alone, so the directives are read once per file", () => {
    const visitor = suppressionNamesRule.create({ report: () => undefined, sourceCode: { getDisableDirectives: () => ({ directives: [] }) } });
    expect(Object.keys(visitor)).toEqual(["Program"]);
  });
});

describe("suppression-names-rule — reports", () => {
  const cases: { name: string; input: DisableDirective; expected: string[] }[] = [
    { name: "a blank disable with no reason", input: directive("disable", "", ""), expected: [unnamed("disable")] },
    { name: "a blank disable-line with no reason", input: directive("disable-line", "", ""), expected: [unnamed("disable-line")] },
    { name: "a blank disable-next-line with no reason", input: directive("disable-next-line", "", ""), expected: [unnamed("disable-next-line")] },
    { name: "a blank disable that states why", input: directive("disable", "", " generated file"), expected: [unnamed("disable")] },
    { name: "a blank disable-line that states why", input: directive("disable-line", "", " generated file"), expected: [unnamed("disable-line")] },
    {
      name: "a blank disable-next-line that states why",
      input: directive("disable-next-line", "", " generated file"),
      expected: [unnamed("disable-next-line")],
    },
    { name: "a rule list that is only whitespace", input: directive("disable-next-line", "  \t ", ""), expected: [unnamed("disable-next-line")] },
    { name: "a whitespace rule list that states why", input: directive("disable", "   ", "the reason"), expected: [unnamed("disable")] },
  ];

  for (const { name, input, expected } of cases) {
    it(`reports ${name} as naming no rule`, () => {
      expect(messages(input)).toEqual(expected);
    });
  }

  it("hands back the directive's own node, so the report lands on the comment", () => {
    const blanket = directive("disable", "", "");
    expect(run(blanket)[0]?.node).toBe(blanket.node);
  });
});

describe("suppression-names-rule — leaves alone", () => {
  const cases: { name: string; input: DisableDirective }[] = [
    { name: "a suppression naming its rule with no reason", input: directive("disable-next-line", "no-console", "") },
    { name: "a suppression naming its rule with a reason", input: directive("disable-next-line", "no-console", " the CLI writes to stdout") },
    { name: "a disable-line naming several rules", input: directive("disable-line", "no-console, no-debugger", "") },
    { name: "a blanket enable, which only restores what a disable switched off", input: directive("enable", "", "") },
    { name: "a named enable", input: directive("enable", "no-console", "") },
  ];

  for (const { name, input } of cases) {
    it(`accepts ${name}`, () => {
      expect(messages(input)).toEqual([]);
    });
  }

  it("reports nothing for a file with no directives at all", () => {
    expect(messages()).toEqual([]);
  });
});

describe("suppression-names-rule — several directives", () => {
  it("reports one finding per directive that names no rule, in the order the file wrote them", () => {
    const first = directive("disable", "", "");
    const second = directive("disable-next-line", "", "the reason");
    const reports = run(
      directive("disable", "no-console", "the CLI writes to stdout"),
      first,
      directive("disable-line", "no-explicit-any", ""),
      directive("enable", "", ""),
      second,
    );
    expect(reports).toEqual([
      { message: unnamed("disable"), node: first.node },
      { message: unnamed("disable-next-line"), node: second.node },
    ]);
  });
});
