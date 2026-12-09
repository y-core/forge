import { describe, expect, it } from "bun:test";

import { nextLoc, other, runRule } from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { controlOneBarrel } from "./control-one-barrel.ts";

const named = (imported: string, local = imported): AstNode =>
  ({
    type: "ImportSpecifier",
    loc: nextLoc(),
    imported: { type: "Identifier", loc: nextLoc(), name: imported },
    local: { type: "Identifier", loc: nextLoc(), name: local },
  }) as unknown as AstNode;
const importFrom = (source: string, specifiers: AstNode[], importKind = "value"): AstNode =>
  ({
    type: "ImportDeclaration",
    loc: nextLoc(),
    importKind,
    source: { type: "Literal", loc: nextLoc(), value: source },
    specifiers,
  }) as unknown as AstNode;

const message = (name: string, first: string, second: string) =>
  `[forge-ui-control-one-barrel] \`${name}\` is imported from both \`${first}\` and \`${second}\` — take it from one, the bound or the unbound variant.`;

describe("control-one-barrel", () => {
  it("reports a name imported from both published barrels, renamed or not", () => {
    const program = other(
      "Program",
      importFrom("@y-core/forge/ui/core", [named("Input"), named("Select")]),
      importFrom("@y-core/forge/ui/controls", [named("Input", "BoundInput"), named("Textarea")]),
    );

    expect(runRule(controlOneBarrel, program)).toEqual([message("Input", "ui/core", "ui/controls")]);
  });

  it("reads a sibling source inside `ui/controls` as that barrel", () => {
    const program = other("Program", importFrom("../core/radio-group", [named("RadioGroup")]), importFrom("./radio-group", [named("RadioGroup")]));

    expect(runRule(controlOneBarrel, program, "/app/src/ui/controls/form.test.tsx")).toEqual([message("RadioGroup", "ui/core", "ui/controls")]);
  });

  it("reads a relative source as the barrel its path names", () => {
    const program = other("Program", importFrom("../controls/input", [named("Input")]), importFrom("../../ui/core/mod", [named("Input")]));

    expect(runRule(controlOneBarrel, program)).toEqual([message("Input", "ui/controls", "ui/core")]);
  });

  it("leaves distinct names, a namespace import and a type-only import alone", () => {
    const namespace = {
      type: "ImportNamespaceSpecifier",
      loc: nextLoc(),
      local: { type: "Identifier", loc: nextLoc(), name: "core" },
    } as unknown as AstNode;
    const program = other(
      "Program",
      importFrom("@y-core/forge/ui/core", [named("Input"), namespace]),
      importFrom("@y-core/forge/ui/controls", [named("Select")]),
      importFrom("@y-core/forge/ui/controls", [named("Input")], "type"),
    );

    expect(runRule(controlOneBarrel, program)).toEqual([]);
  });

  it("leaves the same name from one barrel twice, and from an unrelated module, alone", () => {
    const program = other(
      "Program",
      importFrom("@y-core/forge/ui/core", [named("Input")]),
      importFrom("@y-core/forge/ui/core/input", [named("Input")]),
      importFrom("./widgets", [named("Input")]),
    );

    expect(runRule(controlOneBarrel, program)).toEqual([]);
  });
});
