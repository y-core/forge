import { describe, expect, it } from "bun:test";

import { attribute, container, element, jsxElement, literal, logical, identifier, other, runRule } from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { peerFromSibling } from "./peer-from-sibling.ts";

const tag = (name: string, classes: string, ...children: AstNode[]) => jsxElement(element(name, attribute("class", literal(classes))), ...children);
const run = (root: AstNode) => runRule(peerFromSibling, other("Program", root));

const MESSAGE =
  "[forge-ui-peer-from-sibling] `peer-*` on an element with no earlier sibling marked `peer` — it matches nothing; key off a `data-slot`-anchored selector or `group-*` instead.";

describe("peer-from-sibling", () => {
  it("accepts a peer variant whose earlier sibling is the peer", () => {
    expect(run(tag("label", "flex", tag("input", "peer sr-only"), tag("span", "bg-track peer-checked:bg-primary")))).toEqual([]);
  });

  it("reports a peer variant on an element nested inside the sibling, the thumb-in-track trap", () => {
    const track = tag("span", "peer-checked:bg-primary", tag("span", "start-0.5 peer-checked:translate-x-4"));

    expect(run(tag("label", "flex", tag("input", "peer sr-only"), track))).toEqual([MESSAGE]);
  });

  it("reports a peer variant whose peer comes after it, which a general-sibling combinator never matches", () => {
    expect(run(tag("label", "flex", tag("span", "peer-focus-visible:ring-2"), tag("input", "peer")))).toEqual([MESSAGE]);
  });

  it("reads a named peer and a peer rendered through an expression", () => {
    const conditional = container(logical(identifier("on"), tag("input", "peer/toggle")));

    expect(run(tag("div", "", tag("input", "peer/email"), tag("p", "peer-invalid/email:block")))).toEqual([]);
    expect(run(tag("div", "", conditional, tag("p", "peer-checked/toggle:block")))).toEqual([]);
  });

  it("leaves a component's root alone, since its caller renders the siblings", () => {
    expect(run(tag("span", "peer-checked:bg-primary"))).toEqual([]);
  });

  it("leaves a class that only mentions peer as a word alone", () => {
    expect(run(tag("div", "", tag("span", "peer-reviewed text-sm")))).toEqual([]);
  });
});
