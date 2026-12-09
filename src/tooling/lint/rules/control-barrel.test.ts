import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { nextLoc } from "../lint.fixture.ts";
import type { SpecifierNode } from "../types.ts";
import { BOUND_CONTROL_NAMES, barrelOf, importedName } from "./control-barrel.ts";

const uiDir = resolve(import.meta.dir, "../../../ui");

const specifier = (type: string, fields: Record<string, unknown> = {}): SpecifierNode =>
  ({ type, loc: nextLoc(), local: { type: "Identifier", loc: nextLoc(), name: "Local" }, ...fields }) as unknown as SpecifierNode;
const named = (imported: unknown, fields: Record<string, unknown> = {}): SpecifierNode =>
  specifier("ImportSpecifier", { imported: { type: "Identifier", loc: nextLoc(), ...(imported as object) }, ...fields });

describe("barrelOf", () => {
  it.each(["@y-core/forge/ui/core", "@y-core/forge/ui/core/input", "../../ui/core/mod", "../core/input"])("reads %s as `ui/core`", (source) => {
    expect(barrelOf(source)).toBe("ui/core");
  });

  it.each(["@y-core/forge/ui/controls", "@y-core/forge/ui/controls/input", "../../ui/controls/mod", "../controls/input"])(
    "reads %s as `ui/controls`",
    (source) => {
      expect(barrelOf(source)).toBe("ui/controls");
    },
  );

  it.each(["./widgets", "@y-core/forge/ui/server", "../corelike/x"])("reads %s as neither barrel", (source) => {
    expect(barrelOf(source)).toBeUndefined();
  });

  it.each([
    ["/app/src/ui/controls/form.test.tsx", "ui/controls"],
    ["C:\\app\\src\\ui\\core\\form.tsx", "ui/core"],
    ["/app/src/ui/server/form.tsx", undefined],
  ] as const)("reads a `./` source imported from %s as %s", (importer, barrel) => {
    expect(barrelOf("./radio-group", importer)).toBe(barrel);
  });
});

describe("importedName", () => {
  it("takes the exported name, before any `as` renames it", () => {
    expect([importedName(named({ name: "Input" })), importedName(named({ name: "Input" }, { local: { name: "CoreInput" } }))]).toEqual([
      "Input",
      "Input",
    ]);
  });

  it("reads a string-literal export name", () => {
    expect(importedName(specifier("ImportSpecifier", { imported: { type: "Literal", loc: nextLoc(), value: "Input" } }))).toBe("Input");
  });

  it("names nothing for a type-only specifier or a namespace import", () => {
    expect([importedName(named({ name: "Input" }, { importKind: "type" })), importedName(specifier("ImportNamespaceSpecifier"))]).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("BOUND_CONTROL_NAMES", () => {
  it("lists exactly the controls `ui/controls` exports, each of which `ui/core` also exports", () => {
    const controls = [...readFileSync(resolve(uiDir, "controls/mod.ts"), "utf-8").matchAll(/^export \{ (\w+) \} from /gm)].map((match) => match[1]);
    const core = readFileSync(resolve(uiDir, "core/mod.ts"), "utf-8");

    expect({
      names: [...BOUND_CONTROL_NAMES].sort(),
      missingFromCore: [...BOUND_CONTROL_NAMES].filter((name) => !new RegExp(`\\b${name}\\b`).test(core)),
    }).toEqual({ names: controls.sort(), missingFromCore: [] });
  });
});
