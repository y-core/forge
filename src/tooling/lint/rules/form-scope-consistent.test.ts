import { describe, expect, it } from "bun:test";

import { attribute, container, element, identifier, jsxElement, literal, memberElement, nextLoc, other, runRule } from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { formScopeConsistent } from "./form-scope-consistent.ts";

const scope = (value: string) => attribute("scope", literal(value));
const property = (key: string, value: AstNode): AstNode =>
  ({ type: "Property", loc: nextLoc(), key: { type: "Identifier", loc: nextLoc(), name: key }, value, children: [value] }) as unknown as AstNode;
const descriptor = (...properties: AstNode[]) =>
  attribute("field", container({ type: "ObjectExpression", loc: nextLoc(), properties, children: properties } as unknown as AstNode));
const part = (owner: string, name: string, ...attributes: AstNode[]) => jsxElement(memberElement(owner, name, ...attributes));
const run = (root: AstNode) => runRule(formScopeConsistent, other("Program", root));

describe("form-scope-consistent", () => {
  it("accepts a field whose members and control all state the same scope", () => {
    const field = jsxElement(
      element("FormField"),
      part("FormField", "Label", scope("signin")),
      jsxElement(element("Input", descriptor(property("name", literal("email")), property("scope", literal("signin"))))),
      part("FormField", "Error", scope("signin")),
    );

    expect(run(field)).toEqual([]);
  });

  it("reports a member and a control descriptor that leave the scope out", () => {
    const field = jsxElement(
      element("FormField"),
      part("FormField", "Label", scope("signin")),
      jsxElement(element("Input", descriptor(property("name", literal("email"))))),
      part("FormField", "Description"),
    );

    expect(run(field)).toEqual([
      '[forge-ui-form-scope-consistent] `<Input>` states no `scope`, but `<FormField.Label>` states "signin" — its id no longer matches the one the rest of the field points at.',
      '[forge-ui-form-scope-consistent] `<FormField.Description>` states no `scope`, but `<FormField.Label>` states "signin" — its id no longer matches the one the rest of the field points at.',
    ]);
  });

  it("holds a group's items to the scope its root states, by literal or by name", () => {
    const group = jsxElement(
      element("RadioGroup", attribute("scope", container(identifier("form")))),
      part("RadioGroup", "Item", attribute("scope", container(identifier("form")))),
      part("RadioGroup", "Item", scope("other")),
    );

    expect(run(group)).toEqual([
      '[forge-ui-form-scope-consistent] `<RadioGroup.Item>` states `scope` "other", but `<RadioGroup>` states form — its id no longer matches the one the rest of the field points at.',
    ]);
  });

  it("leaves a field that states no scope anywhere, and a computed scope, alone", () => {
    expect(run(jsxElement(element("CheckboxGroup"), part("CheckboxGroup", "Item"), part("CheckboxGroup", "Error")))).toEqual([]);
    const computed = attribute("scope", container(other("CallExpression")));
    expect(run(jsxElement(element("CheckboxGroup", computed), part("CheckboxGroup", "Item")))).toEqual([]);
  });

  it("judges a group nested in a field on its own, not as the field's member", () => {
    const field = jsxElement(
      element("FormField"),
      part("FormField", "Label", scope("a")),
      jsxElement(element("RadioGroup", scope("b")), part("RadioGroup", "Item", scope("b"))),
    );

    expect(run(field)).toEqual([]);
  });
});
