import { describe, expect, it } from "bun:test";

import {
  attribute,
  call,
  container,
  declaration,
  declarator,
  element,
  identifier,
  jsxElement,
  literal,
  memberElement,
  other,
  runRule,
} from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { interactionFilterCollapses } from "./interaction-filter-collapses.ts";

const classMessage = (token: string) =>
  `[forge-ui-interaction-filter-collapses] \`${token}\` on a \`<Filter.Item>\` collapses the chip by hand — \`Filter\` already clips the unchosen chips and keeps them in the radio group`;
const HIDDEN_MESSAGE =
  "[forge-ui-interaction-filter-collapses] `hidden` on a `<Filter.Item>` lands on its radio and drops it from the group — `Filter` already clips the unchosen chips and keeps them in the radio group";

const item = (...attributes: AstNode[]) => jsxElement(memberElement("Filter", "Item", ...attributes));
const chipClassed = (text: string) => item(attribute("class", literal(text)));
const run = (...nodes: AstNode[]) => runRule(interactionFilterCollapses, other("Program", ...nodes));

describe("interaction-filter-collapses", () => {
  it("reports `hidden` in a chip's class", () => {
    expect(run(chipClassed("px-2 hidden"))).toEqual([classMessage("hidden")]);
  });

  it("names the token as written, variants and all", () => {
    expect(run(chipClassed("group-has-[:checked]/filter:hidden"))).toEqual([classMessage("group-has-[:checked]/filter:hidden")]);
  });

  it.each(["!hidden", "hidden!", "[display:none]", "md:[display:none]", "invisible", "collapse", "[visibility:hidden]", "[visibility:collapse]"])(
    "reports `%s`",
    (token) => {
      expect(run(chipClassed(token))).toEqual([classMessage(token)]);
    },
  );

  it.each(["max-h-0", "h-0", "w-0", "max-w-0", "size-0", "max-h-[0px]"])("reports the zero extent `%s`", (token) => {
    expect(run(chipClassed(token))).toEqual([classMessage(token)]);
  });

  it("reads `className` as it reads `class`", () => {
    expect(run(item(attribute("className", literal("px-2 invisible"))))).toEqual([classMessage("invisible")]);
  });

  it("reads a `cn(…)` call in the class", () => {
    expect(run(item(attribute("class", container(call("cn", literal("px-2"), literal("hidden"))))))).toEqual([classMessage("hidden")]);
  });

  it("follows a module constant the class names", () => {
    expect(run(declaration(declarator("chip", literal("hidden"))), item(attribute("class", container(identifier("chip")))))).toEqual([
      classMessage("hidden"),
    ]);
  });

  it("judges a `*_CLASS` constant once, at the end, even when declared after the chip", () => {
    expect(run(item(attribute("class", container(identifier("CHIP_CLASS")))), declaration(declarator("CHIP_CLASS", literal("max-h-0"))))).toEqual([
      classMessage("max-h-0"),
    ]);
  });

  it("judges a `*_CLASS` constant declared before the chip once too", () => {
    expect(
      run(declaration(declarator("CHIP_CLASS", literal("px-2 hidden"))), item(attribute("class", container(identifier("CHIP_CLASS"))))),
    ).toEqual([classMessage("hidden")]);
  });

  it("reports a bare `hidden` attribute and one set from an expression", () => {
    expect(run(item(attribute("hidden")), item(attribute("hidden", container(identifier("isOff")))))).toEqual([HIDDEN_MESSAGE, HIDDEN_MESSAGE]);
  });

  it("leaves utilities that clip, size or space without collapsing alone", () => {
    expect(run(chipClassed("sr-only overflow-hidden min-h-0 min-w-0 h-0.5 p-0 gap-0 max-h-10 hover:bg-accent"))).toEqual([]);
  });

  it("leaves `hidden={false}` alone, which renders no attribute", () => {
    expect(run(item(attribute("hidden", container(literal(false)))))).toEqual([]);
  });

  it("leaves `hidden` on every element but the chip alone", () => {
    const hidden = () => attribute("class", literal("hidden"));
    expect(
      run(
        jsxElement(memberElement("Filter", "Reset", hidden())),
        jsxElement(memberElement("Filter", "Group", hidden())),
        jsxElement(element("Filter", hidden())),
        jsxElement(element("label", hidden())),
      ),
    ).toEqual([]);
  });

  it("leaves a class read from a binding that is no module constant alone", () => {
    expect(run(item(attribute("class", container(identifier("chipClass")))))).toEqual([]);
  });

  it("leaves a collapsing `*_CLASS` constant no chip names alone", () => {
    expect(run(declaration(declarator("PANEL_CLASS", literal("hidden"))), chipClassed("px-2"))).toEqual([]);
  });
});
