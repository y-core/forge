import { describe, expect, it } from "bun:test";

import {
  collectExportOwners,
  findBarrelTarget,
  findPublicSymbols,
  parseBarrelExportNames,
  parseBarrelExports,
  parseCallableExports,
  parseConsumerExportNames,
  parseTypeExportNames,
} from "./barrel-parse";

function sorted(names: Set<string>): string[] {
  return [...names].sort();
}

describe("parseBarrelExports() — export star ban", () => {
  it("flags the namespaced `export * as ns from` form", () => {
    const source = ['export * as patterns from "./patterns";', 'export { createHxAttrs } from "./htmx-attrs";', ""].join("\n");

    expect(parseBarrelExports(source).hasExportStar).toBe(true);
  });

  it("flags the bare `export * from` form", () => {
    const source = ['export * from "./patterns";', ""].join("\n");

    expect(parseBarrelExports(source).hasExportStar).toBe(true);
  });

  it("flags each form written with no space around the star or the specifier", () => {
    for (const source of ['export*from"./patterns";', 'export*as patterns from"./patterns";', "export type*from'./types';"]) {
      expect(parseBarrelExports(source).hasExportStar).toBe(true);
    }
  });

  it("leaves a barrel of named exports unflagged", () => {
    const source = [
      'export { createHxAttrs } from "./htmx-attrs";',
      'export type { HxAttrs } from "./htmx-attrs";',
      'export { isHxRequest } from "./hx-request";',
      "",
    ].join("\n");
    const result = parseBarrelExports(source);

    expect(result.hasExportStar).toBe(false);
    expect(result.values).toEqual(["createHxAttrs", "isHxRequest"]);
    expect(result.hasTypeExports).toBe(true);
  });

  it("leaves an identifier that merely contains the words unflagged", () => {
    const source = ['export { exportStarFrom } from "./names";', "export const starFromRatio = 1;", ""].join("\n");

    expect(parseBarrelExports(source).hasExportStar).toBe(false);
  });

  it("leaves a star re-export that is commented out unflagged", () => {
    const source = ['// export * as patterns from "./patterns";', 'export { createHxAttrs } from "./htmx-attrs";', ""].join("\n");

    expect(parseBarrelExports(source).hasExportStar).toBe(false);
  });

  it("flags the type-only `export type * from` form", () => {
    const source = ['export type * from "./types";', 'export { createHxAttrs } from "./htmx-attrs";', ""].join("\n");

    expect(parseBarrelExports(source).hasExportStar).toBe(true);
  });

  it("flags the type-only namespaced `export type * as ns from` form", () => {
    const source = ['export type * as types from "./types";', 'export { createHxAttrs } from "./htmx-attrs";', ""].join("\n");

    expect(parseBarrelExports(source).hasExportStar).toBe(true);
  });

  it("leaves a named type re-export unflagged — only the star form is banned", () => {
    const source = ['export type { HxAttrs, HxRequest } from "./types";', 'export { createHxAttrs } from "./htmx-attrs";', ""].join("\n");
    const result = parseBarrelExports(source);

    expect(result.hasExportStar).toBe(false);
    expect(result.hasTypeExports).toBe(true);
  });

  it("leaves a type-only star re-export that is commented out unflagged", () => {
    const source = ['// export type * from "./types";', 'export { createHxAttrs } from "./htmx-attrs";', ""].join("\n");

    expect(parseBarrelExports(source).hasExportStar).toBe(false);
  });
});

describe("parseBarrelExports() — declared type exports", () => {
  it("counts a declared interface as a type export with no values", () => {
    const result = parseBarrelExports("export interface Receipt {\n  ok: boolean;\n}\n");

    expect(result.values).toEqual([]);
    expect(result.hasTypeExports).toBe(true);
  });

  it("counts a declared type alias, generic or not", () => {
    expect(parseBarrelExports('export type Mode = "quick" | "full";\n').hasTypeExports).toBe(true);
    expect(parseBarrelExports("export type Box<T> = { value: T };\n").hasTypeExports).toBe(true);
  });

  it("counts an ambient `export declare interface`", () => {
    expect(parseBarrelExports("export declare interface Receipt {}\n").hasTypeExports).toBe(true);
  });

  it("still counts a named type re-export", () => {
    expect(parseBarrelExports('export type { A } from "./a";\n').hasTypeExports).toBe(true);
  });

  it("reports no type export for a file that exports nothing", () => {
    expect(parseBarrelExports("const internal = 1;\ninterface Local {}\n").hasTypeExports).toBe(false);
  });

  it("ignores a declared interface that is commented out", () => {
    expect(parseBarrelExports("// export interface Receipt {}\nconst internal = 1;\n").hasTypeExports).toBe(false);
  });

  it("leaves `export type * from` to the star ban rather than counting it", () => {
    const result = parseBarrelExports('export type * from "./types";\n');

    expect(result.hasExportStar).toBe(true);
    expect(result.hasTypeExports).toBe(false);
  });
});

describe("findPublicSymbols() — TSDoc block extent", () => {
  it("finds the symbol when the tag sits more than nine lines above the declaration", () => {
    const source = [
      "/**",
      " * Renders a fragment.",
      " *",
      " * @public",
      " * @param one - first",
      " * @param two - second",
      " * @param three - third",
      " * @param four - fourth",
      " * @param five - fifth",
      " * @param six - sixth",
      " * @param seven - seventh",
      " * @returns the fragment",
      " */",
      "export function renderFragment(): string {",
      '  return "";',
      "}",
      "",
    ].join("\n");

    expect(findPublicSymbols(source)).toEqual(["renderFragment"]);
  });

  it("finds the symbol behind a one-line TSDoc block", () => {
    const source = ["/** Reads a field. @public */", 'export const readField = (): string => "";', ""].join("\n");

    expect(findPublicSymbols(source)).toEqual(["readField"]);
  });

  it("finds the symbol behind a short multi-line TSDoc block", () => {
    const source = ["/**", " * Reads a field.", " * @public", " */", 'export const readField = (): string => "";', ""].join("\n");

    expect(findPublicSymbols(source)).toEqual(["readField"]);
  });

  it("skips an intervening lint-suppression comment line", () => {
    const source = [
      "/** Reads a field. @public */",
      "// eslint-disable-next-line typescript/no-explicit-any -- fixture",
      "export const readField = (value: any): string => value;",
      "",
    ].join("\n");

    expect(findPublicSymbols(source)).toEqual(["readField"]);
  });

  it("binds to the declaration rather than to an export inside the block's @example", () => {
    const source = [
      "/**",
      " * Builds a config.",
      " *",
      " * @public",
      " * @example",
      " * ```ts",
      " * export const example = buildConfig();",
      " * ```",
      " */",
      "export function buildConfig(): string {",
      '  return "";',
      "}",
      "",
    ].join("\n");

    expect(findPublicSymbols(source)).toEqual(["buildConfig"]);
  });

  it("reads the export list, default export and later list a tag belongs to, never the next export in the file", () => {
    expect(findPublicSymbols("/** A. @public */\nconst a = 1;\nexport const other = 2;\nexport { a, other as b };\n")).toEqual(["a"]);
    expect(findPublicSymbols("/** A. @public */\nconst a = 1;\nexport { a as renamed };\n")).toEqual(["renamed"]);
    expect(findPublicSymbols("/** A. @public */\nexport default function a() {}\n")).toEqual(["a"]);
    expect(findPublicSymbols("/** A. @public */\nexport default class {}\n")).toEqual(["default"]);
    expect(findPublicSymbols("/** A. @public */\nexport {\n  a,\n  type B as C,\n} from './a';\nexport const z = 1;\n")).toEqual(["a", "C"]);
    expect(findPublicSymbols("interface P {\n  /** A. @public */\n  a: string;\n}\nexport const z = 1;\n")).toEqual([]);
  });

  it("reads no tag from a string or a line comment", () => {
    expect(findPublicSymbols('const s = "/** @public */ export const x = 1;";\n// @public\nexport const z = 1;\n')).toEqual([]);
  });

  it("finds nothing in a file with no @public tag", () => {
    const source = ["/**", " * Reads a field.", " */", 'export const readField = (): string => "";', ""].join("\n");

    expect(findPublicSymbols(source)).toEqual([]);
  });

  it("finds nothing when a @public tag is followed by no declaration at all", () => {
    const source = ["/**", " * A module of constants. @public", " */", "", "const INTERNAL = 1;", ""].join("\n");

    expect(findPublicSymbols(source)).toEqual([]);
  });
});

describe("parseConsumerExportNames() — the exported side of a re-export", () => {
  it("registers only the aliased name, where parseBarrelExportNames registers both sides", () => {
    const source = ['export { Skeleton as SkeletonRenamed } from "./skeleton";', ""].join("\n");

    expect(sorted(parseBarrelExportNames(source))).toEqual(["Skeleton", "SkeletonRenamed"]);
    expect(sorted(parseConsumerExportNames(source))).toEqual(["SkeletonRenamed"]);
  });

  it("yields the same single name from both for a plain re-export", () => {
    const source = ['export { Card } from "./card";', ""].join("\n");

    expect(sorted(parseBarrelExportNames(source))).toEqual(["Card"]);
    expect(sorted(parseConsumerExportNames(source))).toEqual(["Card"]);
  });

  it("collects a type re-export in the block form", () => {
    const source = ['export type { AlertVariant } from "./alert";', ""].join("\n");

    expect(sorted(parseBarrelExportNames(source))).toEqual(["AlertVariant"]);
    expect(sorted(parseConsumerExportNames(source))).toEqual(["AlertVariant"]);
  });

  it("collects a type re-export in the inline form alongside its value sibling", () => {
    const source = ['export { Alert, type AlertVariant } from "./alert";', ""].join("\n");

    expect(sorted(parseBarrelExportNames(source))).toEqual(["Alert", "AlertVariant"]);
    expect(sorted(parseConsumerExportNames(source))).toEqual(["Alert", "AlertVariant"]);
  });

  it("registers only the aliased name for an inline type specifier with `as`", () => {
    const source = ['export { type ToggleGroupType as TGType } from "./toggle-group";', ""].join("\n");

    expect(sorted(parseBarrelExportNames(source))).toEqual(["TGType", "ToggleGroupType"]);
    expect(sorted(parseConsumerExportNames(source))).toEqual(["TGType"]);
  });

  it("collects inline declarations identically from both", () => {
    const source = ["export const cn = (value: string): string => value;", "export function foo(): void {}", "export interface Bar {}", ""].join(
      "\n",
    );

    expect(sorted(parseBarrelExportNames(source))).toEqual(["Bar", "cn", "foo"]);
    expect(sorted(parseConsumerExportNames(source))).toEqual(["Bar", "cn", "foo"]);
  });

  it("collects a multi-line brace group mixing plain, aliased and type specifiers", () => {
    const source = [
      "export {",
      "  Button,",
      "  Skeleton as SkeletonRenamed,",
      "  type CardProps,",
      "  type ToggleGroupType as TGType,",
      '} from "./ui";',
      "",
    ].join("\n");

    expect(sorted(parseBarrelExportNames(source))).toEqual(["Button", "CardProps", "Skeleton", "SkeletonRenamed", "TGType", "ToggleGroupType"]);
    expect(sorted(parseConsumerExportNames(source))).toEqual(["Button", "CardProps", "SkeletonRenamed", "TGType"]);
  });

  it("ignores an export that appears only inside a block comment", () => {
    const source = ['/* export { Ghost } from "./ghost"; */', 'export { Card } from "./card";', ""].join("\n");

    expect(sorted(parseBarrelExportNames(source))).toEqual(["Card"]);
    expect(sorted(parseConsumerExportNames(source))).toEqual(["Card"]);
  });

  it("ignores an export that appears only inside a line comment", () => {
    const source = ['// export { Ghost } from "./ghost";', "// export const ghostConst = 1;", 'export { Card } from "./card";', ""].join("\n");

    expect(sorted(parseBarrelExportNames(source))).toEqual(["Card"]);
    expect(sorted(parseConsumerExportNames(source))).toEqual(["Card"]);
  });
});

describe("parseTypeExportNames() — the type half of a barrel", () => {
  it("reads a `export type { … }` block, alias resolved", () => {
    const source = ['export type { CardProps, ToggleGroupType as TGType } from "./ui";', ""].join("\n");

    expect(sorted(parseTypeExportNames(source))).toEqual(["CardProps", "TGType"]);
  });

  it("reads a `type` marker inside a value block and leaves the values out", () => {
    const source = ['export { Button, type CardProps, type Size as ControlSize } from "./ui";', ""].join("\n");

    expect(sorted(parseTypeExportNames(source))).toEqual(["CardProps", "ControlSize"]);
  });

  it("reads a local `interface` and `type` declaration and no other declaration form", () => {
    const source = [
      "export interface GlyphEntry {}",
      "export type GlyphSource = string;",
      "export const NAMES = [];",
      "export function parse() {}",
      "",
    ].join("\n");

    expect(sorted(parseTypeExportNames(source))).toEqual(["GlyphEntry", "GlyphSource"]);
  });

  it("names nothing a plain value barrel exports, so the values are the difference", () => {
    const source = ['export { Card } from "./card";', ""].join("\n");

    expect(sorted(parseTypeExportNames(source))).toEqual([]);
    expect(sorted(parseConsumerExportNames(source))).toEqual(["Card"]);
  });
});

describe("parseCallableExports() — the claim a declaration file makes", () => {
  const callable: [string, string, string][] = [
    ["a function declaration", "export function alpha(): void {}", "alpha"],
    ["an async function declaration", "export async function alpha(): Promise<void> {}", "alpha"],
    ["a class declaration", "export class Alpha {}", "Alpha"],
    ["a default function", "export default function alpha(): void {}", "alpha"],
    ["a default class", "export default class Alpha {}", "Alpha"],
    ["a const bound to an arrow", "export const alpha = () => {};", "alpha"],
    ["a const bound to an async arrow", "export const alpha = async () => {};", "alpha"],
    ["an annotated const bound to an arrow", "export const alpha: Handler = (a) => a;", "alpha"],
    ["a const bound to a function expression", "export const alpha = function () {};", "alpha"],
    ["a const bound to an async function expression", "export const alpha = async function () {};", "alpha"],
    ["a const bound to a single-parameter arrow", "export const alpha = (a) => a;", "alpha"],
    ["a const whose annotation is itself a function type", "export const alpha: (a: number) => void = (a) => {};", "alpha"],
    ["a generator declaration, which is a function and not an unnamed default", "export function* alpha(): Generator<number> {}", "alpha"],
    ["an async generator declaration", "export async function* alpha(): AsyncGenerator<number> {}", "alpha"],
    ["a generator whose star hugs its name", "export function *alpha(): Generator<number> {}", "alpha"],
    ["a function exported by a separate block", "function alpha(): void {}\nexport { alpha };", "alpha"],
    ["a class exported by a separate block", "class Alpha {}\nexport { Alpha };", "Alpha"],
    ["an arrow const exported by a separate block", "const alpha = () => {};\nexport { alpha };", "alpha"],
    ["a generic arrow const exported by a separate block", "const alpha = <T>(x: T) => x;\nexport { alpha };", "alpha"],
    ["a generator exported by a separate block", "function* alpha(): Generator<number> {}\nexport { alpha };", "alpha"],
  ];

  for (const [label, source, name] of callable) {
    it(`finds ${label}`, () => {
      expect([...parseCallableExports(source)]).toEqual([name]);
    });
  }

  const declared: [string, string][] = [
    ["an object literal", "export const TABLE = { a: 1 };"],
    ["an object literal holding a method", "export const rule: LintRule = { create() {} };"],
    ["an interface", "export interface Thing {\n  a: number;\n}"],
    ["a type alias of a function", "export type Handler = (a: number) => void;"],
    ["a string constant", 'export const NAME = "alpha";'],
    ["an array of records", "export const PAIRS = [{ a: 1 }];"],
    ["an object literal exported by a separate block", "const TABLE = { a: 1 };\nexport { TABLE };"],
    ["a type exported by a separate block", "type Handler = (a: number) => void;\nexport type { Handler };"],
    ["a block re-exporting a name this file never declared", 'export { alpha } from "./other";'],
  ];

  for (const [label, source] of declared) {
    it(`finds nothing in ${label}`, () => {
      expect([...parseCallableExports(source)]).toEqual([]);
    });
  }

  it("finds nothing in a callable that is commented out", () => {
    expect([...parseCallableExports("// export function alpha(): void {}\n/* export class Alpha {} */\n")]).toEqual([]);
  });

  it("finds an unnamed default export by its kind, so it is still reported", () => {
    expect([...parseCallableExports("export default function () {}")]).toEqual(["default function"]);
  });

  it("publishes a block export under the name it was aliased to, which is the one a barrel names", () => {
    expect([...parseCallableExports("function alpha(): void {}\nexport { alpha as beta };")]).toEqual(["beta"]);
  });
});

describe("barrel-parse — every declaration form an export can lead", () => {
  const source = [
    "export abstract class Shape {}",
    "export function* walk() {}",
    "export async function* stream() {}",
    "export let counter = 0;",
    "export var legacy = 1;",
    "export declare const ambient: number;",
    "export const enum Mode { A }",
    "export const identity = <T>(value: T): T => value;",
    "export const run = async <T,>(value: T) => value;",
    "export enum Color { A }",
    "",
  ].join("\n");

  it("reads each runtime binding as a value, and no ambient one", () => {
    expect(parseBarrelExports(source).values.sort()).toEqual(["Color", "Shape", "counter", "identity", "legacy", "run", "stream", "walk"]);
  });

  it("names every declared binding, the ambient one and a const enum included", () => {
    const names = ["Color", "Mode", "Shape", "ambient", "counter", "identity", "legacy", "run", "stream", "walk"];
    expect([[...parseConsumerExportNames(source)].sort(), [...parseBarrelExportNames(source)].sort()]).toEqual([names, names]);
  });

  it("reads an abstract class and a generic arrow, async or not, as callable", () => {
    expect([...parseCallableExports(source)].sort()).toEqual(["Shape", "identity", "run", "stream", "walk"]);
  });

  it("finds a `@public` generator and abstract class by the line that declares them", () => {
    expect(findPublicSymbols("/** A. @public */\nexport function* walk() {}\n/** B. @public */\nexport abstract class Shape {}\n")).toEqual([
      "walk",
      "Shape",
    ]);
  });
});

describe("parseBarrelExports() and parseCallableExports() — unusual export forms", () => {
  it("counts no export a string holds, and reads a member's `type` across a line break", () => {
    expect(parseBarrelExports('const s = `export { ghost } from "./g"`;\nexport { a } from "./a";').values).toEqual(["a"]);
    expect(parseBarrelExports('export { type\n  B, c } from "./b";').values).toEqual(["c"]);
    expect(sorted(parseConsumerExportNames('export{x}from"./x";export type{ Y }from"./y";'))).toEqual(["Y", "x"]);
  });

  for (const [form, name] of [
    ["export const f = (a = g(), b: number) => a;", "f"],
    ["export const h = ({ a = g(1) }: P) => a;", "h"],
    ["export const $a$b = () => 1;", "$a$b"],
    ["export const n = (a: number,\n  b: Map<string, () => void>) => 1;", "n"],
  ] as const) {
    it(`reads \`${form.replace("\n", " ")}\` as callable`, () => {
      expect([...parseCallableExports(form)]).toEqual([name]);
    });
  }

  it("reads a record and a parenthesized sum as no callable", () => {
    expect([...parseCallableExports("export const w: Record<string, string> = {};\nexport const o = (a + b) * c;")]).toEqual([]);
  });
});

describe("findBarrelTarget() — the source module an exports entry names", () => {
  it("takes a string entry that is TypeScript, and the import or types target of a conditional one", () => {
    expect(findBarrelTarget("./src/a/mod.ts")).toBe("./src/a/mod.ts");
    expect(findBarrelTarget({ import: "./src/b/mod.tsx", types: "./src/b/mod.d.ts" })).toBe("./src/b/mod.tsx");
    expect(findBarrelTarget({ import: "./dist/c.js", types: "./src/c/types.d.ts" })).toBe("./src/c/types.d.ts");
  });

  it("answers undefined for an entry that names no TypeScript module", () => {
    expect(findBarrelTarget("./styles/base.css")).toBeUndefined();
    expect(findBarrelTarget({ workerd: "./src/w.ts" })).toBeUndefined();
  });
});

describe("collectExportOwners() — which subpaths export each name", () => {
  const sources: Record<string, string> = {
    "./src/a/mod.ts": 'export { make, type Made } from "./make";\nexport { shared } from "./shared";',
    "./src/b/mod.ts": 'export { shared as shared } from "../a/shared";\nexport function only() {}',
  };
  const read = (target: string): string | undefined => sources[target];

  it("maps each consumer-importable name to every key that exports it", () => {
    const owners = collectExportOwners({ "./a": "./src/a/mod.ts", "./b": { import: "./src/b/mod.ts" } }, read);
    expect(Object.fromEntries(owners)).toEqual({ make: ["./a"], Made: ["./a"], shared: ["./a", "./b"], only: ["./b"] });
  });

  it("skips wildcard keys, declaration files, non-TypeScript entries and targets the reader cannot answer", () => {
    const owners = collectExportOwners(
      { "./star/*": "./src/a/mod.ts", "./decl": "./src/a/mod.d.ts", "./css": "./a.css", "./gone": "./src/gone/mod.ts" },
      read,
    );
    expect(owners.size).toBe(0);
  });
});
