import { describe, expect, it } from "bun:test";

import { callOn, identifier, literal, member, other, runRule } from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { suiteNesting } from "./suite-nesting.ts";

const arrow = (...body: AstNode[]): AstNode => other("ArrowFunctionExpression", other("BlockStatement", ...body));
const suite = (...body: AstNode[]) => callOn(identifier("describe"), literal("group"), arrow(...body));
const testCase = () => callOn(identifier("it"), literal("case"), arrow());

const message = (depth: number) =>
  `[libs-testing-suite-nesting] \`describe\` nested ${depth} levels deep — lift the inner group to its own top-level \`describe\`, or fold its name into the cases.`;

describe("suite-nesting", () => {
  it("accepts two levels of describe", () => {
    expect(runRule(suiteNesting, other("Program", suite(suite(testCase()))))).toEqual([]);
  });

  it("reports a third level, and each level past it", () => {
    expect(runRule(suiteNesting, other("Program", suite(suite(suite(testCase())))))).toEqual([message(3)]);
    expect(runRule(suiteNesting, other("Program", suite(suite(suite(suite())))))).toEqual([message(3), message(4)]);
  });

  it("counts describe.each once, not once for its table call as well", () => {
    const each = callOn(callOn(member(identifier("describe"), "each"), identifier("rows")), literal("%s"), arrow(suite()));

    expect(runRule(suiteNesting, other("Program", suite(each)))).toEqual([message(3)]);
    expect(runRule(suiteNesting, other("Program", each))).toEqual([]);
  });

  it("counts Playwright's test.describe and describe.skip as suites", () => {
    const playwright = callOn(
      member(identifier("test"), "describe"),
      literal("g"),
      arrow(suite(callOn(member(identifier("describe"), "skip"), arrow()))),
    );

    expect(runRule(suiteNesting, other("Program", playwright))).toEqual([message(3)]);
  });

  it("leaves cases and other calls out of the depth", () => {
    const deepCases = suite(callOn(identifier("it"), literal("a"), arrow(callOn(identifier("helper"), arrow(suite())))));

    expect(runRule(suiteNesting, other("Program", deepCases))).toEqual([]);
  });
});
