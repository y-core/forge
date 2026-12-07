import { describe, expect, it } from "bun:test";

import { attribute, call, element, literal, memberElement, nextLoc, other, runRule, spread } from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { catalogWrongUnboundInput } from "./catalog-wrong-unbound-input.ts";

const named = (imported: string, local = imported, importKind = "value"): AstNode =>
  ({
    type: "ImportSpecifier",
    loc: nextLoc(),
    importKind,
    imported: { type: "Identifier", loc: nextLoc(), name: imported },
    local: { type: "Identifier", loc: nextLoc(), name: local },
  }) as unknown as AstNode;
const namespaceImport = (local: string): AstNode =>
  ({ type: "ImportNamespaceSpecifier", loc: nextLoc(), local: { type: "Identifier", loc: nextLoc(), name: local } }) as unknown as AstNode;
const importFrom = (source: string, specifiers: AstNode[], importKind = "value"): AstNode =>
  ({
    type: "ImportDeclaration",
    loc: nextLoc(),
    importKind,
    source: { type: "Literal", loc: nextLoc(), value: source },
    specifiers,
  }) as unknown as AstNode;
const callSpread = (callee: string, field: string): AstNode =>
  ({ type: "JSXSpreadAttribute", loc: nextLoc(), argument: call(callee, literal(field)), children: [] }) as unknown as AstNode;

const message = (tag: string, name: string) =>
  `[forge-ui-catalog-wrong-unbound-input] \`<${tag}>\` from \`ui/core\` is bound by hand — render \`${name}\` from \`ui/controls\` and pass \`bind\``;

const CORE = "@y-core/forge/ui/core";
const run = (nodes: AstNode[], filename?: string) => runRule(catalogWrongUnboundInput, other("Program", ...nodes), filename);

describe("catalog-wrong-unbound-input", () => {
  it("reports a `ui/core` control handed `createFieldAttr` by spread", () => {
    expect(run([importFrom(CORE, [named("Input")]), element("Input", callSpread("createFieldAttr", "email"))])).toEqual([
      message("Input", "Input"),
    ]);
  });

  it("reports a `ui/core` control handed `data-field` as an attribute", () => {
    expect(run([importFrom(CORE, [named("Input")]), element("Input", attribute("data-field", literal("email")))])).toEqual([
      message("Input", "Input"),
    ]);
  });

  it("names a renamed import both as written and as `ui/controls` exports it", () => {
    expect(
      run([importFrom("../../ui/core/mod", [named("Input", "CoreInput")]), element("CoreInput", callSpread("createFieldAttr", "email"))]),
    ).toEqual([message("CoreInput", "Input")]);
  });

  it("reports a part of a bound compound by the compound it belongs to", () => {
    expect(run([importFrom(CORE, [named("RadioGroup")]), memberElement("RadioGroup", "Item", attribute("data-field", literal("plan")))])).toEqual([
      message("RadioGroup.Item", "RadioGroup"),
    ]);
  });

  it("reports a control reached through a namespace import", () => {
    expect(run([importFrom(CORE, [namespaceImport("core")]), memberElement("core", "Switch", callSpread("createFieldAttr", "on"))])).toEqual([
      message("core.Switch", "Switch"),
    ]);
  });

  it("follows `createFieldAttr` renamed on import", () => {
    expect(
      run([
        importFrom(CORE, [named("Input")]),
        importFrom("@y-core/forge/ui/server", [named("createFieldAttr", "field")]),
        element("Input", callSpread("field", "email")),
      ]),
    ).toEqual([message("Input", "Input")]);
  });

  it("reports a relative `../core/` import outside `ui/controls`, and a published one inside it", () => {
    const relative = run(
      [importFrom("../core/input", [named("Input")]), element("Input", callSpread("createFieldAttr", "q"))],
      "/repo/src/ui/chrome/search.tsx",
    );
    const published = run([importFrom(CORE, [named("Input")]), element("Input", callSpread("createFieldAttr", "q"))], "/app/src/ui/controls/x.tsx");

    expect([relative, published]).toEqual([[message("Input", "Input")], [message("Input", "Input")]]);
  });

  it("leaves a control `ui/controls` does not bind, and a bound one from `ui/controls`, alone", () => {
    expect(
      run([
        importFrom(CORE, [named("Button")]),
        importFrom("@y-core/forge/ui/controls", [named("Input")]),
        element("Button", attribute("data-field", literal("x"))),
        element("Input", callSpread("createFieldAttr", "email")),
      ]),
    ).toEqual([]);
  });

  it("leaves a namespace part `ui/controls` does not bind, and a local control no barrel supplies, alone", () => {
    expect(
      run([
        importFrom(CORE, [namespaceImport("core")]),
        memberElement("core", "Button", attribute("data-field", literal("x"))),
        element("Input", callSpread("createFieldAttr", "email")),
      ]),
    ).toEqual([]);
  });

  it("leaves an unbound `ui/core` control and a type-only import alone", () => {
    expect(run([importFrom(CORE, [named("Input")]), element("Input", attribute("name", literal("email")))])).toEqual([]);
    expect(run([importFrom(CORE, [named("Input")], "type"), element("Input", attribute("data-field", literal("email")))])).toEqual([]);
  });

  it("leaves a plain spread and a spread of another call alone", () => {
    expect(run([importFrom(CORE, [named("Input")]), element("Input", spread("rest"), callSpread("attrs", "x"))])).toEqual([]);
  });

  it.each(["/src/forge/src/ui/controls/input.tsx", "C:\\forge\\src\\ui\\controls\\input.tsx"])(
    "exempts the `ui/controls` source wrapping its `ui/core` control (%s)",
    (filename) => {
      expect(
        run([importFrom("../core/input", [named("Input", "CoreInput")]), element("CoreInput", callSpread("createFieldAttr", "email"))], filename),
      ).toEqual([]);
    },
  );
});
