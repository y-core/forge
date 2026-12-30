import { describe, expect, it } from "bun:test";

import * as oxc from "oxc-parser";

import { dropCovered, findAlterations, runtimeOf } from "./alterations";
import type { Alteration, OxcModule } from "./types";

const parser = oxc as unknown as OxcModule;

function alter(source: string, blocks: Parameters<typeof findAlterations>[3] = null, file = "a.ts"): string[] {
  return findAlterations(parser, file, source, blocks).map(({ line, code, change, unusable = "" }) =>
    `${line} ${code} ${change} ${unusable}`.trim(),
  );
}

function results(source: string, blocks: Parameters<typeof findAlterations>[3] = null): string[] {
  return findAlterations(parser, "a.ts", source, blocks).map(({ start, end, text }) => source.slice(0, start) + text + source.slice(end));
}

describe("findAlterations() — what it alters", () => {
  it.each([
    ["an if", "if (a) b = 1;\nelse b = 2;", ["1 a forced to true", "1 a forced to false", "1 b = 1; deleted", "2 b = 2; deleted"]],
    ["a ternary", "export const c = a ? 1 : 2;", ["1 a forced to true", "1 a forced to false"]],
    ["a while, never into an endless loop", "while (a) {}", ["1 a forced to false"]],
    ["a do-while", "do {} while (a);", ["1 a forced to false"]],
    ["a for", "for (; a; ) {}", ["1 a forced to false"]],
    ["a for with no condition", "for (;;) {}", []],
    ["a literal condition", "while (true) {}", []],
    [
      "every operand of one chain",
      "export const c = x && y && z;",
      ["1 x dropped from its `&&`", "1 y dropped from its `&&`", "1 z dropped from its `&&`"],
    ],
    [
      "mixed operators apart",
      "export const c = x || (y && z);",
      ["1 x dropped from its `||`", "1 (y && z) dropped from its `||`", "1 y dropped from its `&&`", "1 z dropped from its `&&`"],
    ],
    ["no `??`", "export const c = x ?? y;", []],
    [
      "a chain joined to another operator",
      "export const c = x && y || z;",
      ["1 x && y dropped from its `||`", "1 z dropped from its `||`", "1 x dropped from its `&&`", "1 y dropped from its `&&`"],
    ],
    ["what an `as` holds", "export const c = (x && y) as T;", ["1 x dropped from its `&&`", "1 y dropped from its `&&`"]],
    ["no switch case", "switch (a) { case b: }", []],
    [
      "code beside a regular expression and an arrow that returns a call",
      "export const f = () => g(/a/, `b`, a ? 1 : 2);",
      ["1 a forced to true", "1 a forced to false"],
    ],
    ["a type assertion, which JSX would misread", "export const c = a ? <T>x : 2;", ["1 a forced to true", "1 a forced to false"]],
    ["a throw", 'throw new Error("no");', ['1 throw new Error("no"); deleted']],
    ["an early return and not the last", "export function f() {\n  { return 1; }\n  return 2;\n}", ["2 return 1; deleted"]],
    ["a call", "go();", ["1 go(); deleted"]],
    ["no directive", '"use strict";\nexport const a = 1;', []],
    ["no super call", "export class A extends B {\n  constructor() {\n    super();\n  }\n}", []],
    ["nothing in a type", "export type A = B extends C ? 1 : 2;", []],
  ])("alters %s", (_name, source, expected) => {
    expect(alter(source)).toEqual(expected);
  });

  it("writes each alteration in place", () => {
    expect(results("export const c = x && y && z;")).toEqual(["export const c = y && z;", "export const c = x && z;", "export const c = x && y;"]);
    expect(results("if (a) b();")).toEqual(["if (true) b();", "if (false) b();"]);
  });

  it("does not delete the one statement of an `if` whose condition it forces, unless there is an `else`", () => {
    expect(alter("if (a) {\n  b();\n}")).toEqual(["1 a forced to true", "1 a forced to false"]);
    expect(alter("if (a) {\n  b();\n  c();\n}")).toContain("2 b(); deleted");
    expect(alter("if (a) b();\nelse c();")).toContain("1 b(); deleted");
    expect(alter("if (a)\n  b();", [{ line: 2, count: 1, old: "  c();\n" }])).toContain("2 b(); deleted");
  });

  it("reads a `.tsx` file as JSX", () => {
    expect(alter("export const c = <p>{a && <b />}</p>;", null, "a.tsx")).toEqual(["1 a dropped from its `&&`", "1 <b /> dropped from its `&&`"]);
  });

  it("refuses a file it cannot parse", () => {
    expect(() => alter("const = ;")).toThrow("oxc-parser cannot parse a.ts");
  });
});

describe("dropCovered()", () => {
  const isForced = ({ change }: Alteration): boolean => change.startsWith("forced");
  const forced = (
    source: string,
    blocks: Parameters<typeof findAlterations>[3] = null,
    keep: (tried: Alteration) => boolean = () => true,
  ): string[] =>
    dropCovered(findAlterations(parser, "a.ts", source, blocks).filter(keep))
      .filter(isForced)
      .map(({ change }) => change);
  const BOTH = ["forced to true", "forced to false"];

  it.each([
    ["an `&&` in an `if`", "if (a && b) go();", ["forced to false"]],
    ["a longer `&&` in a ternary", "export const c = a && b && c ? 1 : 2;", ["forced to false"]],
    ["an `||` in an `if`", "if (a || b) go();", ["forced to true"]],
    ["a longer `||` in a ternary", "export const c = a || b || c ? 1 : 2;", ["forced to true"]],
    ["a condition with one operand", "if (a) go();", BOTH],
    ["an `&&` that holds an `||`", "if (a && (b || c)) go();", BOTH],
    ["an `||` that holds an `&&`", "if (a || b && c) go();", BOTH],
    ["an `||` in a call an `&&` makes", "if (a && f(b || c)) go();", BOTH],
    ["a `??` in an `&&`", "if (a && (b ?? c)) go();", BOTH],
    ["a `??` in a function an `||` calls", "if (a || f(() => b ?? c)) go();", BOTH],
    ["an `||` in a `while`", "while (a || b) go();", ["forced to false"]],
    ["an `||` in a `do`", "do go(); while (a || b);", ["forced to false"]],
    ["an `||` in a `for`", "for (; a || b; ) go();", ["forced to false"]],
    ["an `&&` whose last operand repeats the first", "if (a && a) go();", BOTH],
  ])("of %s, leaves what no dropped operand covers", (_name, source, expected) => {
    expect(forced(source)).toEqual(expected);
  });

  it("takes out nothing else, and keeps the order", () => {
    const found = findAlterations(parser, "a.ts", "if (a && b) go();\nif (c || d) go();\n", null);
    const lines = (kept: readonly Alteration[]): string[] => kept.map(({ line, code, change }) => `${line} ${code} ${change}`);
    expect(lines(dropCovered(found))).toEqual(
      lines(found).filter((line) => !["1 a && b forced to true", "2 c || d forced to false"].includes(line)),
    );
  });

  it("covers only by the last operand, and only where that one changed", () => {
    const source = "if (\n  a &&\n  b\n) go();\n";
    expect([forced(source, [{ line: 2, count: 1, old: "  z &&\n" }]), forced(source, [{ line: 3, count: 1, old: "  z\n" }])]).toEqual([
      BOTH,
      ["forced to false"],
    ]);
  });

  it("covers by no alteration that is exempted or cannot be a proof", () => {
    const source = "if (a && b) go();";
    const isLast = ({ code }: Alteration): boolean => code === "b";
    const marked = findAlterations(parser, "a.ts", source, null).map((tried) => (isLast(tried) ? { ...tried, unusable: "does not parse" } : tried));
    const changes = dropCovered(marked)
      .filter(isForced)
      .map(({ change }) => change);
    expect([forced(source, null, (tried) => !isLast(tried)), changes]).toEqual([BOTH, BOTH]);
  });
});

describe("findAlterations() — which lines", () => {
  const SOURCE = "first();\nif (a) b = 1;\nlast();\n";

  it("alters only what a changed line holds, and puts that block back", () => {
    expect(alter(SOURCE, [{ line: 2, count: 1, old: "b = 2;\n" }])).toEqual([
      "2 a forced to true",
      "2 a forced to false",
      "2 if (a) b = 1; put back to its old text",
    ]);
  });

  it("takes an added block out", () => {
    expect(results("export const a = 1;\nexport const b = 2;\n", [{ line: 2, count: 1, old: "" }])).toEqual(["export const a = 1;\n"]);
  });

  it("deletes a statement only where it starts on a changed line", () => {
    expect(alter("go(\n  1,\n);\n", [{ line: 2, count: 1, old: "  2,\n" }])).toEqual(["2 1, put back to its old text"]);
  });

  it("skips a block of imports and re-exports, and a change to types, comments or layout alone", () => {
    expect(alter('import { a } from "./a";\na();\n', [{ line: 1, count: 1, old: 'import { z } from "./z";\n' }])).toEqual([]);
    expect(alter('export {\n  a,\n  b,\n} from "./a";\nexport * from "./c";\n', [{ line: 3, count: 1, old: "" }])).toEqual([]);
    expect(alter("export const a = 1;\nexport { a as b };\n", [{ line: 2, count: 1, old: "" }])).toHaveLength(1);
    expect(alter("export const a: number = 1; // why\n", [{ line: 1, count: 1, old: "export const a:string =  1;\n" }])).toEqual([]);
  });

  it("quotes no operator with an operand, and counts offsets past a wide character", () => {
    const source = 'export const s = "😀é";\nexport const c =\n  x ||\n  y;\n';
    const [first, second] = findAlterations(parser, "a.ts", source, [{ line: 4, count: 1, old: "  z;\n" }]);
    expect([first?.code, first?.line, source.slice(first?.start, first?.end).trim()]).toEqual(["y", 4, "||\n  y"]);
    expect(second?.code).toBe("y;");
  });
});

describe("findAlterations() — what cannot be a proof", () => {
  const unusable = (source: string, old: string, line = 2): (string | undefined)[] =>
    findAlterations(parser, "a.ts", source, [{ line, count: 1, old }]).map((alteration) => alteration.unusable);

  it.each([
    ["does not parse", "const a = 1;\nexport const b = a;\n", "export const b = (;\n", "does not parse"],
    ["declares a name twice", "let a = 1;\nexport const b = a;\n", "let a = 2;\n", "does not compile"],
    ["reads a name nothing declares", "const a = 1;\nexport const b = a;\n", "export const b = gone;\n", "leaves `gone` undeclared"],
    [
      "renders a component nothing declares",
      "const a = 1;\nexport const b = a;\n",
      "export const b = gone(gone2);\n",
      "leaves `gone`, `gone2` undeclared",
    ],
  ])("marks old text that %s", (_name, source, old, expected) => {
    expect(unusable(source, old)).toEqual([expected]);
  });

  it.each([
    ["a global", "export const b = String(1);"],
    ["a property and a key", "export const b = { gone: a.gone };"],
    ["a parameter, a pattern, a default and a rest", "export const b = ({ x, y: [z] = [a], ...r }, ...s) => [x, z, r, s];"],
    ["a catch binding", "try { a; } catch (e) { e; }"],
    ["a function and a class", "function f() { return f; } class K { m() { return K; } }"],
    ["a label", "l: for (;;) { break l; }"],
    ["a type", "export const b = a as Gone;"],
    ["an import it brings", 'import { z } from "./z"; export const b = z;'],
    ["a variable it brings", "const q = a; export const b = q;"],
    ["the name an export takes", "export { a as gone };"],
    ["an enum", "enum E { A } export const b = E;"],
    ["a re-export", 'export { gone } from "./x";'],
    ["a parameter property", "class P { constructor(private q = a) { q; } }"],
    ["import.meta", "export const b = import.meta;"],
  ])("does not take %s for a name nothing declares", (_name, old) => {
    expect(unusable("const a = 1;\nexport const b = a + 1;\n", `${old}\n`)).toEqual([undefined]);
  });

  it("reads a computed key and a pattern's default as uses", () => {
    expect(unusable("const a = 1;\nexport const b = a;\n", "export const { [gone]: b = lost } = {};\n")).toEqual([
      "leaves `gone`, `lost` undeclared",
    ]);
    expect(unusable("const a = 1;\nexport const b = a;\n", "export const b = a[gone];\n")).toEqual(["leaves `gone` undeclared"]);
    expect(unusable("const a = 1;\nexport const b = a;\n", "export const b = gone as Type;\n")).toEqual(["leaves `gone` undeclared"]);
  });

  it("reads an exported name as a use, and passes over a name the file already left undeclared", () => {
    expect(unusable("const a = 1;\nexport const b = a;\n", "export { gone as b };\n")).not.toEqual([undefined]);
    expect(unusable("AMBIENT;\nexport const b = 1;\n", "export const b = 2 + AMBIENT;\n")).toEqual([undefined]);
  });

  it("reads a component as a use, and an element as none", () => {
    const at = (old: string): (string | undefined)[] =>
      findAlterations(parser, "a.tsx", "export const b = 1;\n", [{ line: 1, count: 1, old }]).map((alteration) => alteration.unusable);
    expect([at("export const b = <Gone />;\n"), at("export const b = <p />;\n")]).toEqual([["leaves `Gone` undeclared"], [undefined]]);
  });
});

describe("findAlterations() — code that was removed", () => {
  const WHY = "the step does not put removed code back";
  const removed = (source: string, old: string, line = 1, file = "a.ts"): string[] => alter(source, [{ line, count: 0, old }], file);

  it("lists a removed guard, operand, element and last line, and never as something to try", () => {
    expect(removed("go();\nstop();\n", 'if (!a) throw new Error("no");\n')).toEqual([`2 if (!a) throw new Error("no"); removed ${WHY}`]);
    expect(removed("if (\n  a\n) go();\n", "  b &&\n")).toEqual([`2 b && removed ${WHY}`]);
    expect(removed("export const a = [\n  1,\n];\n", "  0,\n")).toEqual([`2 0, removed ${WHY}`]);
    expect(removed("go();\n", "stop();\n")).toEqual([`2 stop(); removed ${WHY}`]);
    expect(removed("export const a = <p>\n</p>;\n", "  <b />\n", 1, "a.tsx")).toEqual([`2 <b /> removed ${WHY}`]);
  });

  it("lists a statement that an import or a comment took the place of", () => {
    const at = (line: string): string[] => alter(`go();\n${line}\n`, [{ line: 2, count: 1, old: "stop();\n" }]);
    expect([at('import { a } from "./a";'), at("// gone")]).toEqual([[`2 stop(); removed ${WHY}`], [`2 stop(); removed ${WHY}`]]);
  });

  it("passes over removed types, comments, layout and imports", () => {
    expect(removed("export interface I {\n  a: 1;\n}\n", "  b: 2;\n")).toEqual([]);
    expect(removed("go();\nstop();\n", "// why\n\n")).toEqual([]);
    expect(removed("go();\nstop();\n", 'import { a } from "./a";\nexport type T = 1;\n')).toEqual([]);
  });
});

describe("runtimeOf()", () => {
  it.each<[string, string, string | undefined]>([
    ["nothing of an empty file", "", ""],
    ["nothing of comments and types", "// why\nexport type T = 1;\nexport interface I {\n  b: 2;\n}\ndeclare const e: 1;", ""],
    ["nothing of imports and re-exports", 'import { a } from "./a";\nexport { c } from "./c";\nexport * from "./d";\nexport type T = 1;', ""],
    ["the code beside an import", 'import "./a";\nexport const b: number = 5;\ngo();', "export const b = 5;\ngo();"],
    ["`undefined` where it does not compile", "b &&", undefined],
  ])("gives %s", (_name, source, expected) => {
    expect(runtimeOf(parser, "a.ts", source)).toBe(expected);
  });
});
