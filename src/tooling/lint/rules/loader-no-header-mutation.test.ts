import { describe, expect, it } from "bun:test";

import { callOn, identifier, literal, member, nextLoc, other, runRule } from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { loaderNoHeaderMutation } from "./loader-no-header-mutation.ts";

const arrow = (...body: AstNode[]): AstNode => {
  const block = other("BlockStatement", ...body);
  return { type: "ArrowFunctionExpression", loc: nextLoc(), body: block, children: [block] } as unknown as AstNode;
};
const prop = (key: string, value: AstNode): AstNode =>
  ({ type: "Property", loc: nextLoc(), key: { type: "Identifier", loc: nextLoc(), name: key }, value, children: [value] }) as unknown as AstNode;
const object = (...properties: AstNode[]): AstNode =>
  ({ type: "ObjectExpression", loc: nextLoc(), properties, children: properties }) as unknown as AstNode;
const headerCall = (method: string) => callOn(member(member(identifier("res"), "headers"), method), literal("x-a"), literal("1"));
const page = (callee: AstNode, ...properties: AstNode[]) => other("Program", callOn(callee, identifier("route"), object(...properties)));

const message = (method: string) =>
  `[forge-loader-no-header-mutation] \`.headers.${method}(…)\` inside a \`definePage\` loader — declare the header in the page's \`headers\` or \`cache\`, or set it in \`app.use\` middleware.`;

describe("loader-no-header-mutation", () => {
  it("reports each header mutation inside a definePage loader", () => {
    const loader = arrow(headerCall("set"), headerCall("append"), headerCall("delete"));

    expect(runRule(loaderNoHeaderMutation, page(identifier("definePage"), prop("loader", loader)))).toEqual([
      message("set"),
      message("append"),
      message("delete"),
    ]);
  });

  it("reaches a loader defined through a namespace and a mutation in a nested callback", () => {
    const loader = arrow(callOn(member(identifier("items"), "forEach"), arrow(headerCall("set"))));

    expect(runRule(loaderNoHeaderMutation, page(member(identifier("forge"), "definePage"), prop("loader", loader)))).toEqual([message("set")]);
  });

  it("leaves the view, a reading call and a call outside definePage alone", () => {
    const read = callOn(member(member(identifier("req"), "headers"), "get"), literal("host"));

    expect(
      runRule(loaderNoHeaderMutation, page(identifier("definePage"), prop("view", arrow(headerCall("set"))), prop("loader", arrow(read)))),
    ).toEqual([]);
    expect(runRule(loaderNoHeaderMutation, page(identifier("defineAction"), prop("loader", arrow(headerCall("set")))))).toEqual([]);
  });

  it("leaves a set on a value that is not a headers property", () => {
    expect(
      runRule(loaderNoHeaderMutation, page(identifier("definePage"), prop("loader", arrow(callOn(member(identifier("map"), "set")))))),
    ).toEqual([]);
  });
});
