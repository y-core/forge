import { describe, expect, it } from "bun:test";

import {
  findBarrelEntries,
  findBarrelOwner,
  findExportAliases,
  findSymbolOrigin,
  validateBarrelNames,
  validateBarrelSources,
  validateBarrelStatements,
  validateSharedSymbols,
  validateUnpublishedBarrel,
} from "./barrel-discipline-parse";
import { parseSpecifierPath } from "./namespace-graph-parse";
import type { BarrelEntry, BarrelSurface, OriginLookup, SymbolOrigin } from "./types";

function memoryLookup(files: Record<string, string>): OriginLookup {
  return {
    read: (file) => files[file],
    resolve: (file, specifier) => {
      const path = parseSpecifierPath(file, specifier);
      if (path === null) return [];
      return [`${path}.ts`, path].filter((candidate) => files[candidate] !== undefined);
    },
  };
}

function origin(module: string, name: string, external = false): SymbolOrigin {
  return { module, name, external };
}

function entry(name: string, line: number, from: SymbolOrigin, extra: Partial<BarrelEntry> = {}): BarrelEntry {
  return { name, line, specifier: null, targets: [], source: from, identity: from, ...extra };
}

describe("findExportAliases()", () => {
  it("reads a local clause's renamed member as a binding alias", () => {
    expect(findExportAliases("const a = 1;\nexport { a as b };\n")).toEqual([{ exported: "b", local: "a", line: 2, kind: "binding" }]);
  });

  it("reads nothing from a re-export clause, which names another module's binding", () => {
    expect(findExportAliases('export { a as b } from "./x";\n')).toEqual([]);
  });

  it("reads `export default` of an identifier as the default's alias", () => {
    expect(findExportAliases("const x = 1;\nexport default x;\n")).toEqual([{ exported: "default", local: "x", line: 2, kind: "binding" }]);
  });

  it("reads nothing from a default that declares a function", () => {
    expect(findExportAliases("export default function f() {}\n")).toEqual([]);
  });

  it.each([["export const B = A;\n"], ["export const B: T = A;\n"]])("reads `%s` as a value alias", (source) => {
    expect(findExportAliases(source)).toEqual([{ exported: "B", local: "A", line: 1, kind: "value" }]);
  });

  it("reads nothing from a constant computed from another", () => {
    expect(findExportAliases("export const B = A + 1;\n")).toEqual([]);
  });

  it("reads nothing from the same text inside a string or a comment", () => {
    expect(findExportAliases('const s = "export { a as b };";\n// export default x;\n/* export const B = A; */\n')).toEqual([]);
  });

  it("places each alias on the line of its exported name", () => {
    expect(findExportAliases("const a = 1;\nexport {\n  a,\n  a as b,\n};\n").map(({ exported, line }) => [exported, line])).toEqual([
      ["a", 3],
      ["b", 4],
    ]);
  });
});

describe("findBarrelOwner()", () => {
  it("gives a file to the barrel with the longest directory prefix", () => {
    expect(findBarrelOwner("src/a/b/x.ts", ["src/a/mod.ts", "src/a/b/mod.ts"])).toBe("src/a/b/mod.ts");
  });

  it("gives a file under no barrel to none", () => {
    expect(findBarrelOwner("src/c/x.ts", ["src/a/mod.ts"])).toBeNull();
  });

  it("does not give a sibling directory sharing a name prefix to the barrel", () => {
    expect(findBarrelOwner("src/auth-x/a.ts", ["src/auth/mod.ts"])).toBeNull();
  });
});

describe("findSymbolOrigin()", () => {
  it("follows a two-hop re-export chain to the declaration", () => {
    const lookup = memoryLookup({
      "src/a/mod.ts": 'export { y as z } from "./b";\n',
      "src/a/b.ts": 'export { x as y } from "./c";\n',
      "src/a/c.ts": "export const x = 1;\n",
    });

    expect(findSymbolOrigin({ file: "src/a/mod.ts", name: "z" }, lookup, false)).toEqual(origin("src/a/c.ts", "x"));
  });

  it("follows an import that the module then exports", () => {
    const lookup = memoryLookup({ "src/a/b.ts": 'import { x } from "./c";\nexport { x };\n', "src/a/c.ts": "export const x = 1;\n" });

    expect(findSymbolOrigin({ file: "src/a/b.ts", name: "x" }, lookup, false)).toEqual(origin("src/a/c.ts", "x"));
  });

  it("follows a re-exported default through to the identifier it names", () => {
    const lookup = memoryLookup({
      "src/a/mod.ts": 'export { default } from "./plugin";\n',
      "src/a/plugin.ts": "export const plugin = {};\nexport default plugin;\n",
    });

    expect(findSymbolOrigin({ file: "src/a/mod.ts", name: "default" }, lookup, false)).toEqual(origin("src/a/plugin.ts", "plugin"));
  });

  it("follows a value alias only when asked to", () => {
    const lookup = memoryLookup({
      "src/a/config.ts": 'import { FLOOR } from "../b/floor";\nexport const A_FLOOR = FLOOR;\n',
      "src/b/floor.ts": "export const FLOOR = 60;\n",
    });
    const site = { file: "src/a/config.ts", name: "A_FLOOR" };

    expect([findSymbolOrigin(site, lookup, false), findSymbolOrigin(site, lookup, true)]).toEqual([
      origin("src/a/config.ts", "A_FLOOR"),
      origin("src/b/floor.ts", "FLOOR"),
    ]);
  });

  it("gives a bare package specifier as an external origin", () => {
    const lookup = memoryLookup({ "src/a/mod.ts": 'export { route } from "@remix-run/fetch-router";\n' });

    expect(findSymbolOrigin({ file: "src/a/mod.ts", name: "route" }, lookup, false)).toEqual(origin("@remix-run/fetch-router", "route", true));
  });

  it("gives an unresolvable relative specifier as its normalized path", () => {
    const lookup = memoryLookup({ "src/a/mod.ts": 'export { x } from "../gone/x.ts";\n' });

    expect(findSymbolOrigin({ file: "src/a/mod.ts", name: "x" }, lookup, false)).toEqual(origin("src/gone/x", "x"));
  });

  it("terminates on a re-export cycle", () => {
    const lookup = memoryLookup({ "src/a/b.ts": 'export { x } from "./c";\n', "src/a/c.ts": 'export { x } from "./b";\n' });

    expect(findSymbolOrigin({ file: "src/a/b.ts", name: "x" }, lookup, true)).toEqual(origin("src/a/b.ts", "x"));
  });
});

describe("findBarrelEntries()", () => {
  const files = {
    "src/a/mod.ts": 'export type {\n  A,\n  B,\n} from "./t";\nexport * from "./star";\nexport const local = 1;\n',
    "src/a/t.ts": "export type A = 1;\nexport type B = 2;\n",
    "src/a/star.ts": "export const s = 1;\n",
  };

  it("gives each member of a multi-line clause its own line, takes local declarations, and skips a star", () => {
    const entries = findBarrelEntries("src/a/mod.ts", files["src/a/mod.ts"], memoryLookup(files));

    expect(entries.map(({ name, line, specifier, targets }) => [name, line, specifier, targets])).toEqual([
      ["A", 2, "./t", ["src/a/t.ts"]],
      ["B", 3, "./t", ["src/a/t.ts"]],
      ["local", 6, null, []],
    ]);
    expect(entries[0]?.source).toEqual(origin("src/a/t.ts", "A"));
  });
});

function surfaceOf(barrel: string, files: Record<string, string>): BarrelSurface {
  return { barrel, published: true, entries: findBarrelEntries(barrel, files[barrel] ?? "", memoryLookup(files)) };
}

describe("validateBarrelSources()", () => {
  const barrels = ["src/a/mod.ts", "src/a/inner/mod.ts", "src/b/mod.ts"];
  const shared = {
    "src/a/inner/mod.ts": 'export { i } from "./i";\n',
    "src/a/inner/i.ts": "export const i = 1;\n",
    "src/b/mod.ts": 'export { f } from "./f";\n',
    "src/b/f.ts": "export const f = 1;\n",
  };
  const judge = (source: string, extra: Record<string, string> = {}) => {
    const files = { ...shared, ...extra, "src/a/mod.ts": source };
    return validateBarrelSources(surfaceOf("src/a/mod.ts", files), barrels).map((f) => [f.file, f.line, f.message]);
  };

  it("fails a `../` re-export at the barrel and its line", () => {
    expect(judge('export { f } from "../b/f";\n')).toEqual([
      [
        "src/a/mod.ts",
        1,
        "re-exports from `../b/f`, which resolves to `src/b/f.ts` outside this barrel's namespace — a barrel names only its own files; export the names from the barrel that owns the file, and drop them here",
      ],
    ]);
  });

  it("fails a re-export reaching into a nested barrel's directory", () => {
    expect(judge('export { i } from "./inner/i";\n').map(([, line, message]) => [line, String(message).split(" — ")[0]])).toEqual([
      [1, "re-exports from `./inner/i`, which resolves to `src/a/inner/i.ts` outside this barrel's namespace"],
    ]);
  });

  it("fails a relative re-export that resolves to no file", () => {
    expect(judge('const x = 1;\nexport { gone } from "./gone";\n')).toEqual([
      ["src/a/mod.ts", 2, "re-exports from `./gone`, which resolves to no file"],
    ]);
  });

  it("fails a re-export of an own file that passes a foreign symbol on", () => {
    expect(judge('export { f } from "./leaf";\n', { "src/a/leaf.ts": 'export { f } from "../b/f";\n' })).toEqual([
      [
        "src/a/mod.ts",
        1,
        "re-exports `f`, which `src/a/leaf.ts` passes on from `src/b/f.ts` outside this barrel's namespace — export it from the barrel that owns that file, and drop it here",
      ],
    ]);
  });

  it("fails a foreign import the barrel then exports", () => {
    expect(judge('import { f } from "../b/f";\n\nexport { f };\n')).toEqual([
      [
        "src/a/mod.ts",
        3,
        "exports `f`, which it takes from `src/b/f.ts` outside this barrel's namespace — export it from the barrel that owns that file, and drop it here",
      ],
    ]);
  });

  it("passes an own-file re-export, a package re-export, and a value alias of a foreign constant", () => {
    const files = { "src/a/own.ts": 'import { f } from "../b/f";\nexport const A = f;\nexport const o = 1;\n' };

    expect(judge('export { A, o } from "./own";\nexport { route } from "@remix-run/fetch-router";\n', files)).toEqual([]);
  });
});

describe("validateBarrelNames()", () => {
  it("fails the second name of one binding at the second name's line", () => {
    const files = {
      "src/lint/mod.ts": 'export { lintPlugin } from "./plugin";\nexport { default } from "./plugin";\n',
      "src/lint/plugin.ts": "export const lintPlugin = {};\nexport default lintPlugin;\n",
    };

    expect(validateBarrelNames(surfaceOf("src/lint/mod.ts", files)).map((f) => [f.file, f.line, f.message])).toEqual([
      [
        "src/lint/mod.ts",
        2,
        "exports `default` as a second name for `lintPlugin` — both are `lintPlugin` of `src/lint/plugin.ts`; export it under one name",
      ],
    ]);
  });

  it("passes one name exported once as a type and once as a value", () => {
    const files = {
      "src/a/mod.ts": 'export type { Thing } from "./thing";\nexport { Thing } from "./thing";\n',
      "src/a/thing.ts": "export interface Thing {}\nexport const Thing = {};\n",
    };

    expect(validateBarrelNames(surfaceOf("src/a/mod.ts", files))).toEqual([]);
  });
});

describe("validateSharedSymbols()", () => {
  const surface = (barrel: string, entries: BarrelEntry[]): BarrelSurface => ({ barrel, published: true, entries });

  it("leaves the symbol with the barrel that owns its module, and fails the other", () => {
    const shared = origin("src/p/c/x.ts", "x");
    const found = validateSharedSymbols(
      [surface("src/p/mod.ts", [entry("x", 4, shared)]), surface("src/p/c/mod.ts", [entry("x", 1, shared)])],
      ["src/p/mod.ts", "src/p/c/mod.ts"],
    );

    expect(found.map((f) => [f.file, f.line, f.message])).toEqual([
      ["src/p/mod.ts", 4, "exports `x`, which `src/p/c/mod.ts` exports too — one symbol reaches consumers through one barrel; drop it here"],
    ]);
  });

  it("leaves a symbol no barrel of the group owns with the first by path", () => {
    const shared = origin("src/z/x.ts", "x");
    const found = validateSharedSymbols(
      [surface("src/b/mod.ts", [entry("x", 2, shared)]), surface("src/a/mod.ts", [entry("x", 3, shared)])],
      ["src/a/mod.ts", "src/b/mod.ts", "src/z/mod.ts"],
    );

    expect(found.map((f) => [f.file, f.line])).toEqual([["src/b/mod.ts", 2]]);
  });

  it("fails one package symbol exported through two barrels", () => {
    const shared = origin("@remix-run/headers", "Headers", true);
    const found = validateSharedSymbols(
      [surface("src/a/mod.ts", [entry("Headers", 1, shared)]), surface("src/b/mod.ts", [entry("Headers", 1, shared)])],
      ["src/a/mod.ts", "src/b/mod.ts"],
    );

    expect(found.map((f) => [f.file, f.line])).toEqual([["src/b/mod.ts", 1]]);
  });

  it("passes two barrels exporting different symbols under one name", () => {
    const found = validateSharedSymbols(
      [surface("src/a/mod.ts", [entry("x", 1, origin("src/a/x.ts", "x"))]), surface("src/b/mod.ts", [entry("x", 1, origin("src/b/x.ts", "x"))])],
      ["src/a/mod.ts", "src/b/mod.ts"],
    );

    expect(found).toEqual([]);
  });
});

describe("validateUnpublishedBarrel()", () => {
  const barrel = "src/p/mod.ts";

  it("fails a barrel an outside importer skips, at its first line, naming each skip", () => {
    const found = validateUnpublishedBarrel(barrel, [
      { file: "src/a/x.ts", line: 3, target: "src/p/leaf.ts" },
      { file: "src/a/y.ts", line: 1, target: barrel },
    ]);

    expect(found).toEqual([
      {
        level: "fail",
        message:
          "unpublished barrel its importers skip — `src/a/x.ts` imports `src/p/leaf.ts` directly; delete the barrel and point every importer at the file it uses",
        file: barrel,
        line: 1,
        detail: ["src/a/x.ts:3 imports src/p/leaf.ts"],
      },
    ]);
  });

  it("fails a barrel nothing outside its directory imports", () => {
    expect(validateUnpublishedBarrel(barrel, []).map((f) => [f.file, f.line, f.message])).toEqual([
      [barrel, 1, "unpublished barrel that nothing outside its directory imports — delete it"],
    ]);
  });

  it("passes a barrel every outside importer reaches through itself", () => {
    expect(validateUnpublishedBarrel(barrel, [{ file: "src/a/x.ts", line: 1, target: barrel }])).toEqual([]);
  });
});

describe("validateBarrelStatements()", () => {
  const barrel = "src/p/mod.ts";
  const judge = (source: string) => validateBarrelStatements(barrel, source).map((f) => [f.line, f.message.split(" — ")[0]]);

  it("fails an empty re-export clause, which loads its file for the side effect as an import would", () => {
    expect(judge('export { a } from "./a";\nexport {} from "./x";\nexport type {} from "./y";\n').map(([line]) => line)).toEqual([2, 3]);
  });

  it("passes named and type re-exports, a multi-line clause, comments, and a star it leaves to validate-exports", () => {
    const source = [
      "// the surface",
      'export { a, b as c } from "./a";',
      "export type { A } from './types';",
      "export {",
      "  d,",
      "  type D,",
      '} from "./d"',
      'export * from "./e";',
      "",
    ].join("\n");

    expect(validateBarrelStatements(barrel, source)).toEqual([]);
  });

  it("fails a side-effect import, an import, and a call, each at its line", () => {
    const source = ['import "./client";', 'import { register } from "./register";', "", "register(1);", 'export { a } from "./a";', ""].join("\n");

    expect(judge(source)).toEqual([
      [1, 'holds `import "./client";`, which is not a re-export'],
      [2, 'holds `import { register } from "./register";`, which is not a re-export'],
      [4, "holds `register(1);`, which is not a re-export"],
    ]);
  });

  it("fails a multi-line declaration once, at its first line, whatever its body holds", () => {
    const source = [
      'export { a } from "./a";',
      "",
      "export function f(): string {",
      "  const pattern = /[{(]/;",
      "",
      '  return `${"}"} export { x } from "./x"`;',
      "}",
      "",
      "const g = {",
      "  h: 1,",
      "};",
      "",
    ].join("\n");

    expect(judge(source).map(([line]) => line)).toEqual([3, 9]);
  });

  it("fails a local export clause and an `export default`, which re-export nothing", () => {
    const source = ['import { a } from "./a";', "export { a };", "export default a;", ""].join("\n");

    expect(judge(source).map(([line]) => line)).toEqual([1, 2, 3]);
  });

  it("fails a statement indented after a semicolon, and cuts a long one to sixty characters", () => {
    const long = `  register(${"x".repeat(80)});`;
    const [finding] = validateBarrelStatements(barrel, `export { a } from "./a";\n${long}\n`);

    expect([finding?.line, finding?.message.split(" — ")[0]]).toEqual([2, `holds \`register(${"x".repeat(48)}...\`, which is not a re-export`]);
  });
});
