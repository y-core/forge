import { describe, expect, it } from "bun:test";

import { nextLoc, other, runRule } from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { typeImportExternal } from "./type-import-external.ts";

function declared(type: string, name: string): AstNode {
  return { type, loc: nextLoc(), id: { type: "Identifier", loc: nextLoc(), name } } as unknown as AstNode;
}

function exported(declaration?: AstNode): AstNode {
  return { type: "ExportNamedDeclaration", loc: nextLoc(), declaration, children: [] } as unknown as AstNode;
}

const message = (kind: string, name: string) =>
  `[forge-type-import-external] \`export ${kind} ${name}\` is declared outside \`types.ts\` — move it to the \`types.ts\` beside this file and import it with its own \`import type\` line.`;

describe("type-import-external", () => {
  it("reports an exported interface", () => {
    expect(runRule(typeImportExternal, exported(declared("TSInterfaceDeclaration", "SessionRow")))).toEqual([message("interface", "SessionRow")]);
  });

  it("reports an exported type alias", () => {
    expect(runRule(typeImportExternal, exported(declared("TSTypeAliasDeclaration", "FactorId")))).toEqual([message("type", "FactorId")]);
  });

  it("accepts a bare re-export, which declares nothing", () => {
    expect(runRule(typeImportExternal, exported())).toEqual([]);
  });

  it("accepts an exported value declaration", () => {
    expect(runRule(typeImportExternal, exported(declared("FunctionDeclaration", "sign")))).toEqual([]);
  });

  it("leaves an unexported declaration alone, since only the exported surface has to be findable", () => {
    expect(runRule(typeImportExternal, other("TSInterfaceDeclaration"))).toEqual([]);
  });

  it("reports a local interface or type alias exported through an `export { … }` list, declared before or after it", () => {
    const list = (...names: string[]): AstNode =>
      ({
        type: "ExportNamedDeclaration",
        loc: nextLoc(),
        source: null,
        specifiers: names.map((name) => ({ local: { name } })),
        children: [],
      }) as unknown as AstNode;
    const program = other("Program", declared("TSInterfaceDeclaration", "Row"), list("Row", "Id", "run"), declared("TSTypeAliasDeclaration", "Id"));

    expect(runRule(typeImportExternal, program)).toEqual([message("interface", "Row"), message("type", "Id")]);
  });

  it("accepts an `export { … } from` re-export of a type, which declares nothing here", () => {
    const reexport = {
      type: "ExportNamedDeclaration",
      loc: nextLoc(),
      source: { type: "Literal", value: "./types" },
      specifiers: [{ local: { name: "Row" } }],
      children: [],
    } as unknown as AstNode;

    expect(runRule(typeImportExternal, other("Program", declared("TSInterfaceDeclaration", "Row"), reexport))).toEqual([]);
  });

  it("names the declaration even when the parser gave it no id", () => {
    const anonymous = {
      type: "ExportNamedDeclaration",
      loc: nextLoc(),
      declaration: { type: "TSTypeAliasDeclaration", loc: nextLoc() },
    } as unknown as AstNode;

    expect(runRule(typeImportExternal, anonymous)).toEqual([message("type", "this type")]);
  });
});
