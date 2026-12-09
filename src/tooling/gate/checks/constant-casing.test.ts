import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { checkConstantCasing, findMiscasedConstants } from "./constant-casing";
import { gateFixtureRoot } from "./gate.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const names = (source: string) => findMiscasedConstants(source).map(({ name, kind }) => `${name}:${kind}`);

describe("findMiscasedConstants()", () => {
  it("reports a module constant holding an arrow, a function expression or a generic arrow", () => {
    const source = [
      "const SCANNED = (name: string): boolean => name.endsWith('.ts');",
      "export const IS_ON = function () { return true; };",
      "const PICK = async (x) => x;",
      "const ECHO = <T>(x: T) => x;",
    ].join("\n");

    expect(names(source)).toEqual(["SCANNED:function", "IS_ON:function", "PICK:function", "ECHO:function"]);
  });

  it("reports a value built by a call, a `new` or a tagged template, including one opening on the next line", () => {
    const source = [
      "const ROOT = resolve(import.meta.dir, '..');",
      "const ENTRY = new URL('./a', import.meta.url);",
      "const QUERY = sql`SELECT 1`;",
      "export const BUNDLES =",
      "  listNodeBundles(ROOT);",
    ].join("\n");

    expect(names(source)).toEqual(["ROOT:call", "ENTRY:call", "QUERY:call", "BUNDLES:call"]);
  });

  it("passes a literal setting, a literal wrapped to freeze or index it, and a member read", () => {
    const source = [
      "const SECONDS_PER_DAY = 86_400;",
      "const NAMES = new Set(['a', 'b']);",
      "const TABLE = Object.freeze({ a: 1 });",
      "const PATTERN = new RegExp('a+');",
      "const RAW = String.raw`\\d`;",
      "const EXPORTS = pkg.exports as ExportsMap;",
      "const HEADERS = ['a', 'b'] as const;",
    ].join("\n");

    expect(names(source)).toEqual([]);
  });

  it("passes a camelCase constant, an indented one and one inside a string or comment", () => {
    const source = [
      "const root = resolve('.');",
      "function f() {",
      "  const LOCAL = g();",
      "}",
      "// const ROOT = resolve('.');",
      "const s = 'const ROOT = x()';",
    ].join("\n");

    expect(names(source)).toEqual([]);
  });
});

describe("checkConstantCasing()", () => {
  it("fails each miscased constant at its line, and closes with the rule", () => {
    const root = gateFixtureRoot({ "src/a.ts": "const A = 1;\nconst ROOT = resolve('.');\n" }, "forge-constant-casing-");
    roots.push(root);
    const result = checkConstantCasing({ root, sources: ["src"] });

    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      ["src/a.ts", 2, "`ROOT` holds a value built by a call — name it camelCase; SCREAMING_SNAKE is for a literal setting"],
      [undefined, undefined, "SCREAMING_SNAKE names a fixed value that acts as a setting; a handle, a function or a computed value is camelCase."],
    ]);
  });

  it("refuses a walk that matched no module", () => {
    const root = gateFixtureRoot({ "src/a.md": "" }, "forge-constant-casing-");
    roots.push(root);

    expect(checkConstantCasing({ root, sources: ["src"] }).ok).toBe(false);
  });
});
