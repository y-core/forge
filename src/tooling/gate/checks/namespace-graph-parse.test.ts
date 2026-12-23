import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { gateFixtureRoot } from "./gate.fixture";
import {
  buildGraph,
  diffEdgeModules,
  findEnumerations,
  findOwningNamespace,
  findSpecifierPrefixFiles,
  parseImportBindings,
  parseImports,
  parseModuleUrls,
  parseStaticImports,
  publishedSubpaths,
  parseSpecifierPath,
  resolveSpecifierFiles,
} from "./namespace-graph-parse";
import type { DeclaredGraph, EdgeKind, ModuleResolution, PackageImports, SourceFile, TsconfigPaths } from "./types";

describe("parseStaticImports", () => {
  it("reads static imports and re-exports, and leaves out a dynamic `import()`", () => {
    const source = 'import { a } from "./a";\nexport { b } from "./b";\nconst c = await import("./c");\nimport "./d";\n';

    expect(parseStaticImports(source).map((ref) => ref.specifier)).toEqual(["./a", "./b", "./d"]);
    expect(parseImports(source).map((ref) => ref.specifier)).toEqual(["./a", "./b", "./c", "./d"]);
  });

  it("reads a `require()` as a value dependency, leaving out a method named `require` and one in a comment", () => {
    const source = 'const a = require("./a");\nconst b = loader.require("./b");\n// require("./c")\nconst d = require ( "./d" );\n';

    expect(parseImports(source)).toEqual([
      { line: 1, specifier: "./a", kind: "value" },
      { line: 4, specifier: "./d", kind: "value" },
    ]);
    expect(parseStaticImports(source)).toEqual([]);
  });
});

function sites(source: string): [string, EdgeKind][] {
  return parseImports(source).map((ref) => [ref.specifier, ref.kind]);
}

function kindOf(statement: string): [string, EdgeKind] {
  const refs = parseImports(statement);
  const only = refs.length === 1 ? refs[0] : undefined;
  return [statement, only === undefined ? (`expected exactly one site, got ${refs.length}` as EdgeKind) : only.kind];
}

function edges(
  files: readonly SourceFile[],
  dirs: readonly string[],
  imports: PackageImports = {},
  published: ReadonlyMap<string, string> = new Map(),
  aliases?: TsconfigPaths,
) {
  const rows: { from: string; to: string; kind: EdgeKind; file: string; line: number }[] = [];
  for (const [from, targets] of buildGraph(files, dirs, imports, published, aliases)) {
    for (const [to, edge] of targets) rows.push({ from, to, kind: edge.kind, file: edge.file, line: edge.line });
  }
  return rows;
}

describe("parseImports() — kind classification (the leaf/integration ruling)", () => {
  it("calls a site type-only exactly when every binding at it is erased at emit", () => {
    const cases = [
      'import { a } from "./x";',
      'import type { A } from "./x";',
      'import type A from "./x";',
      'import { type A, type B } from "./x";',
      'import { type A, B } from "./x";',
      'import D, { type E } from "./x";',
    ];

    expect(cases.map(kindOf)).toEqual([
      ['import { a } from "./x";', "value"],
      ['import type { A } from "./x";', "type"],
      ['import type A from "./x";', "type"],
      ['import { type A, type B } from "./x";', "type"],
      ['import { type A, B } from "./x";', "value"],
      ['import D, { type E } from "./x";', "value"],
    ]);
  });

  it("calls every re-export form a value edge, since a barrel that forwards a symbol depends on it", () => {
    const cases = ['export { a } from "./x";', 'export * from "./x";', 'export * as ns from "./x";'];

    expect(cases.map(kindOf)).toEqual([
      ['export { a } from "./x";', "value"],
      ['export * from "./x";', "value"],
      ['export * as ns from "./x";', "value"],
    ]);
  });

  it("calls a dynamic import a value edge whichever quote it uses, since the module loads at runtime", () => {
    const cases = ['const m = await import("./x");', "const m = await import(`./x`);"];

    expect(cases.map(kindOf)).toEqual([
      ['const m = await import("./x");', "value"],
      ["const m = await import(`./x`);", "value"],
    ]);
  });

  it("calls a bare side-effect import a value edge", () => {
    expect(kindOf('import "./x";')).toEqual(['import "./x";', "value"]);
  });
});

describe("parseImports() — the three settled rulings (readers who will disagree with them)", () => {
  it("classifies `export type { A }` as a type edge, because it is erased exactly like `import type`", () => {
    expect(kindOf('export type { A } from "./x";')).toEqual(['export type { A } from "./x";', "type"]);
  });

  it("reports the line of the specifier, not the line of the `import` keyword", () => {
    const source = ["import {", "  type A,", '} from "./m";'].join("\n");

    expect(parseImports(source)).toEqual([{ line: 3, specifier: "./m", kind: "type" }]);
  });

  it("classifies `{ type as t }` as a value edge, because it binds a value literally named `type`", () => {
    expect(kindOf('import { type as t } from "./x";')).toEqual(['import { type as t } from "./x";', "value"]);
  });

  it("keeps a type import a type edge when the statement above it lacks a semicolon", () => {
    expect(parseImports('export default foo\nimport type { A } from "./x";')).toEqual([{ line: 2, specifier: "./x", kind: "type" }]);
  });
});

describe("parseImports() — unusual but legal spellings", () => {
  const spellings: readonly [string, EdgeKind][] = [
    ['import { "a-b" as c } from "./x";', "value"],
    ["import { d, 'a-b' as c, e } from './x';", "value"],
    ['import { type "a-b" as C } from "./x";', "type"],
    ['export { a as "a-b" } from "./x";', "value"],
    ['import café from "./x";', "value"],
    ['import * as été from "./x";', "value"],
    ['import type from "./x";', "value"],
    ['import type, { a } from "./x";', "value"],
    ['import type type from "./x";', "type"],
  ];
  for (const [source, kind] of spellings) {
    it(`reads \`${source}\` as a ${kind} edge`, () => {
      expect(parseImports(source)).toEqual([{ line: 1, specifier: "./x", kind }]);
    });
  }

  it("keeps two imports apart when a bare import with no semicolon precedes one", () => {
    expect(
      parseImports('import "./a"\nimport { b } from "./b"\nconst c = { "x": 1 }\nexport { d } from "./d"').map((ref) => ref.specifier),
    ).toEqual(["./a", "./b", "./d"]);
  });
});

describe("parseImportBindings() — the names each site takes", () => {
  it("reads a string-named and a non-ASCII member", () => {
    expect(imported('import { "a-b" as c, é } from "./x";')).toEqual([
      { form: "import", line: 1, specifier: "./x", names: [named("a-b", "c"), named("é", "é")] },
    ]);
    expect(imported('export { a as "a-b" } from "./x";')).toEqual([{ form: "reexport", line: 1, specifier: "./x", names: [named("a", "a-b")] }]);
  });

  const named = (name: string, alias = name, typeOnly = false, line = 1) => ({ name, alias, typeOnly, line });
  const imported = (source: string) => parseImportBindings(source);

  it("reads a default import as the name `default`", () => {
    expect(imported('import d from "./x";')).toEqual([
      { form: "import", line: 1, specifier: "./x", names: [{ name: "default", alias: "d", typeOnly: false, line: 1 }] },
    ]);
  });

  it("reads a namespace import as the name `*`", () => {
    expect(imported('import * as ns from "./x";')).toEqual([{ form: "import", line: 1, specifier: "./x", names: [named("*", "ns")] }]);
  });

  it("reads a default beside a namespace, default first", () => {
    expect(imported('import d, * as ns from "./x";')).toEqual([
      { form: "import", line: 1, specifier: "./x", names: [named("default", "d"), named("*", "ns")] },
    ]);
  });

  it("reads a default beside named members, default first", () => {
    expect(imported('import d, { a } from "./x";')).toEqual([
      { form: "import", line: 1, specifier: "./x", names: [named("default", "d"), named("a")] },
    ]);
  });

  it("applies aliases and accepts a trailing comma", () => {
    expect(imported('import { a, b as c, default as d, } from "./x";')).toEqual([
      { form: "import", line: 1, specifier: "./x", names: [named("a"), named("b", "c"), named("default", "d")] },
    ]);
  });

  it("makes every name type-only under a statement-level `type`", () => {
    expect(imported('import type { A, B as C } from "./x";')).toEqual([
      { form: "import", line: 1, specifier: "./x", names: [named("A", "A", true), named("B", "C", true)] },
    ]);
    expect(imported('import type D from "./x";')).toEqual([{ form: "import", line: 1, specifier: "./x", names: [named("default", "D", true)] }]);
    expect(imported('import type * as T from "./x";')).toEqual([{ form: "import", line: 1, specifier: "./x", names: [named("*", "T", true)] }]);
  });

  it("sets `typeOnly` per member under a member-level `type`", () => {
    expect(imported('import { type A, b, type C as D } from "./x";')).toEqual([
      { form: "import", line: 1, specifier: "./x", names: [named("A", "A", true), named("b"), named("C", "D", true)] },
    ]);
  });

  it("reads `{ type as t }` as the value `type` aliased to `t`", () => {
    expect(imported('import { type as t } from "./x";')).toEqual([{ form: "import", line: 1, specifier: "./x", names: [named("type", "t")] }]);
  });

  it("reads `import type from` as a value default bound as `type`", () => {
    expect(imported('import type from "./x";')).toEqual([{ form: "import", line: 1, specifier: "./x", names: [named("default", "type")] }]);
  });

  it("reads `import type, { a } from` as the default `type` beside `a`", () => {
    expect(imported('import type, { a } from "./x";')).toEqual([
      { form: "import", line: 1, specifier: "./x", names: [named("default", "type"), named("a")] },
    ]);
  });

  it("gives a bare import and an empty clause no names", () => {
    expect(imported('import "./x";')).toEqual([{ form: "import", line: 1, specifier: "./x", names: [] }]);
    expect(imported('import {} from "./x";')).toEqual([{ form: "import", line: 1, specifier: "./x", names: [] }]);
  });

  it("reads named re-exports, under a statement-level or a member-level `type`", () => {
    expect(imported('export { a, b as c, default, default as d } from "./x";')).toEqual([
      { form: "reexport", line: 1, specifier: "./x", names: [named("a"), named("b", "c"), named("default"), named("default", "d")] },
    ]);
    expect(imported('export type { A } from "./x";')).toEqual([{ form: "reexport", line: 1, specifier: "./x", names: [named("A", "A", true)] }]);
    expect(imported('export { type A } from "./x";')).toEqual([{ form: "reexport", line: 1, specifier: "./x", names: [named("A", "A", true)] }]);
  });

  it("reads a namespace re-export as the name `*`", () => {
    expect(imported('export * as ns from "./x";')).toEqual([
      { form: "reexport", line: 1, specifier: "./x", names: [{ name: "*", alias: "ns", typeOnly: false, line: 1 }] },
    ]);
    expect(imported('export type * as ns from "./x";')).toEqual([{ form: "reexport", line: 1, specifier: "./x", names: [named("*", "ns", true)] }]);
  });

  it("reads `export *` as a re-export of every name", () => {
    expect(imported('export * from "./x";')).toEqual([{ form: "reexport-all", line: 1, specifier: "./x", typeOnly: false }]);
    expect(imported('export type * from "./x";')).toEqual([{ form: "reexport-all", line: 1, specifier: "./x", typeOnly: true }]);
  });

  it("reads a dynamic import as the whole module", () => {
    expect(imported('await import("./x");')).toEqual([{ form: "whole-module", line: 1, specifier: "./x" }]);
    expect(imported("import(`./x`);")).toEqual([{ form: "whole-module", line: 1, specifier: "./x" }]);
    expect(imported('type M = typeof import("./x");')).toEqual([{ form: "whole-module", line: 1, specifier: "./x" }]);
  });

  it("reads a dynamic import or `require` of a template with a substitution as its static prefix", () => {
    expect(imported("import(`../http/${name}`);")).toEqual([{ form: "dynamic-prefix", line: 1, specifier: "../http/" }]);
    expect(imported("require(`./x/${a}`);")).toEqual([{ form: "dynamic-prefix", line: 1, specifier: "./x/" }]);
  });

  it("keeps a template without a substitution whole, and reads no site inside a template's text", () => {
    expect(imported("import(`./x`);")).toEqual([{ form: "whole-module", line: 1, specifier: "./x" }]);
    expect(imported('const s = `import("./y/${a}")`;')).toEqual([]);
  });

  it("reads a `require` call as the whole module, but not a method or a comment", () => {
    expect(imported('require("./x");')).toEqual([{ form: "whole-module", line: 1, specifier: "./x" }]);
    expect(imported('const { a } = require("./x");')).toEqual([{ form: "whole-module", line: 1, specifier: "./x" }]);
    expect(imported('import x = require("./x");')).toEqual([{ form: "whole-module", line: 1, specifier: "./x" }]);
    expect(imported('loader.require("./x");')).toEqual([]);
    expect(imported('// require("./x");')).toEqual([]);
  });

  it("reads a clause the grammar rejects as the whole module, never a misread name", () => {
    expect(imported('import d e from "./x";')).toEqual([{ form: "whole-module", line: 1, specifier: "./x" }]);
  });

  it("takes the nearest keyword when a match stitches across a statement without a semicolon", () => {
    expect(imported('export default foo\nimport type { A } from "./x";')).toEqual([
      { form: "import", line: 2, specifier: "./x", names: [named("A", "A", true, 2)] },
    ]);
  });

  it("gives each member of a multi-line clause its own line", () => {
    expect(imported('export {\n  a,\n  b as c,\n} from "./x";')).toEqual([
      { form: "reexport", line: 4, specifier: "./x", names: [named("a", "a", false, 2), named("b", "c", false, 3)] },
    ]);
    expect(imported('import d, {\n  a,\n} from "./x";')).toEqual([
      { form: "import", line: 3, specifier: "./x", names: [named("default", "d", false, 1), named("a", "a", false, 2)] },
    ]);
    expect(imported('import * as\n  ns from "./x";')).toEqual([{ form: "import", line: 2, specifier: "./x", names: [named("*", "ns", false, 2)] }]);
    expect(imported('import {\n  /** What a is. */\n  a,\n  type B,\n} from "./x";')).toEqual([
      { form: "import", line: 5, specifier: "./x", names: [named("a", "a", false, 3), named("B", "B", true, 4)] },
    ]);
  });

  it("reads a commented-out `type` as no modifier", () => {
    expect(imported('import { /* type */ A } from "./x";')).toEqual([{ form: "import", line: 1, specifier: "./x", names: [named("A")] }]);
  });

  it("yields nothing from masked text", () => {
    expect(imported('// import { a } from "./x";')).toEqual([]);
    expect(imported("const s = 'import { a } from \"./x\"';")).toEqual([]);
    expect(imported("const url = import.meta.url;")).toEqual([]);
  });

  it("keeps a bare package specifier", () => {
    expect(imported('import { v } from "valibot";')).toEqual([{ form: "import", line: 1, specifier: "valibot", names: [named("v")] }]);
  });

  it("sees the same sites as `parseImports`", () => {
    const source = [
      'import { a } from "./a";',
      'export { b } from "./b";',
      'import "./c";',
      'const d = await import("./d");',
      'const e = require("./e");',
      'export * from "./f";',
      'import type {\n  G,\n} from "./g";',
    ].join("\n");

    expect(parseImportBindings(source).map((binding) => [binding.line, binding.specifier])).toEqual(
      parseImports(source).map((ref) => [ref.line, ref.specifier]),
    );
  });
});

describe("parseModuleUrls() — the files a module names relative to itself", () => {
  it("reads a double- or single-quoted first argument against `import.meta.url`", () => {
    expect(parseModuleUrls('const w = new URL("./w.ts", import.meta.url);')).toEqual([{ line: 1, specifier: "./w.ts" }]);
    expect(parseModuleUrls("const w = new URL('./w.ts', import.meta.url);")).toEqual([{ line: 1, specifier: "./w.ts" }]);
  });

  it("reports the literal's line when the arguments span three lines, with or without a trailing comma", () => {
    expect(parseModuleUrls('const w = new URL(\n  "./w.ts",\n  import.meta.url,\n);')).toEqual([{ line: 2, specifier: "./w.ts" }]);
    expect(parseModuleUrls('const w = new URL(\n  "./w.ts",\n  import.meta.url\n);')).toEqual([{ line: 2, specifier: "./w.ts" }]);
  });

  it("reads nothing against another base, without a base, or from a template with a substitution", () => {
    expect(parseModuleUrls('new URL("./x", base);')).toEqual([]);
    expect(parseModuleUrls('new URL("./x");')).toEqual([]);
    expect(parseModuleUrls("new URL(`./${a}.ts`, import.meta.url);")).toEqual([]);
  });

  it("reads nothing inside a comment or a string", () => {
    expect(parseModuleUrls('// new URL("./x", import.meta.url);')).toEqual([]);
    expect(parseModuleUrls("const s = 'new URL(\"./x\", import.meta.url)';")).toEqual([]);
  });

  it("returns two sites in source order", () => {
    expect(parseModuleUrls('new URL("./b", import.meta.url);\nnew URL("./a", import.meta.url);')).toEqual([
      { line: 1, specifier: "./b" },
      { line: 2, specifier: "./a" },
    ]);
  });
});

describe("findSpecifierPrefixFiles() — the files a template specifier's prefix can load", () => {
  const files = [
    "src/a/icons-a.ts",
    "src/a/icons-b.ts",
    "src/a/other.ts",
    "src/a/x.ts",
    "src/http/b.ts",
    "src/http/a/c.ts",
    "src/ui/z.ts",
    "src/ui/core/y.ts",
  ];
  const resolution: ModuleResolution = {
    root: "/nowhere",
    imports: {},
    published: new Map([
      ["@scope/pkg/ui/core", "src/ui/core/y.ts"],
      ["@scope/pkg/ui/z", "src/ui/z.ts"],
      ["@scope/pkg/http", "src/http/b.ts"],
      ["@scope/pkg/ui/gone", "src/ui/gone.ts"],
    ]),
    aliases: { root: "/nowhere", paths: {}, pathsBase: "/nowhere", baseUrl: null },
  };
  const prefixFiles = (specifier: string): readonly string[] => findSpecifierPrefixFiles(resolution, { file: "src/a/x.ts", specifier }, files);

  it("returns every listed file under a relative directory prefix", () => {
    expect(prefixFiles("../http/")).toEqual(["src/http/a/c.ts", "src/http/b.ts"]);
  });

  it("returns only the files whose name the prefix opens", () => {
    expect(prefixFiles("./icons-")).toEqual(["src/a/icons-a.ts", "src/a/icons-b.ts"]);
  });

  it("returns the listed published targets under a self-import prefix", () => {
    expect(prefixFiles("@scope/pkg/ui/")).toEqual(["src/ui/core/y.ts", "src/ui/z.ts"]);
  });

  it("returns nothing for an external prefix or one that climbs above the root", () => {
    expect([prefixFiles("lodash/"), prefixFiles("../../../")]).toEqual([[], []]);
  });
});

describe("resolveSpecifierFiles() — specifier to repo file", () => {
  const root = gateFixtureRoot(
    {
      "src/a/user.ts": "",
      "src/a/other.ts": "",
      "src/a/x.ts": "",
      "src/a/dir/mod.ts": "",
      "src/a/idx/index.ts": "",
      "src/a/data.json": "",
      "src/a/legacy.mjs": "",
      "src/b/y.tsx": "",
      "src/security/rate.strict.ts": "",
      "src/security/rate.dev.ts": "",
      "src/app/mod.ts": "",
    },
    "forge-graph-resolve-",
  );
  const memoRoot = gateFixtureRoot({ "src/a/user.ts": "", "src/a/z.ts": "" }, "forge-graph-memo-");
  const resolutionOver = (base: string): ModuleResolution => ({
    root: base,
    imports: { "#relax/rate": { "forge-dev": "./src/security/rate.dev.ts", default: "./src/security/rate.strict.ts" } },
    published: new Map([["@pkg/app", "src/app/mod.ts"]]),
    aliases: { root: base, paths: { "@beta/*": ["./src/b/*"] }, pathsBase: base, baseUrl: null },
  });
  const resolution = resolutionOver(root);
  const filesOf = (specifier: string) => resolveSpecifierFiles(resolution, { file: "src/a/user.ts", specifier });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(memoRoot, { recursive: true, force: true });
  });

  it("resolves a relative specifier with no extension, a `.js` one or a `.ts` one to the source file", () => {
    expect([filesOf("./x"), filesOf("./x.js"), filesOf("./x.ts")]).toEqual([["src/a/x.ts"], ["src/a/x.ts"], ["src/a/x.ts"]]);
  });

  it("resolves a directory to its `mod.ts` or its `index.ts`", () => {
    expect([filesOf("./dir"), filesOf("./idx")]).toEqual([["src/a/dir/mod.ts"], ["src/a/idx/index.ts"]]);
  });

  it("resolves a non-source file as written", () => {
    expect([filesOf("./data.json"), filesOf("./legacy.mjs")]).toEqual([["src/a/data.json"], ["src/a/legacy.mjs"]]);
  });

  it("resolves a parent-relative specifier to a `.tsx` file", () => {
    expect(filesOf("../b/y")).toEqual(["src/b/y.tsx"]);
  });

  it("resolves a `#` specifier to every condition's target", () => {
    expect(filesOf("#relax/rate")).toEqual(["src/security/rate.dev.ts", "src/security/rate.strict.ts"]);
  });

  it("resolves a self-import through the published subpaths", () => {
    expect(filesOf("@pkg/app")).toEqual(["src/app/mod.ts"]);
  });

  it("resolves a tsconfig alias", () => {
    expect(filesOf("@beta/y")).toEqual(["src/b/y.tsx"]);
  });

  it("resolves a missing, external, builtin or unmapped specifier to nothing", () => {
    expect([filesOf("./missing"), filesOf("valibot"), filesOf("node:fs"), filesOf("#unmapped")]).toEqual([[], [], [], []]);
  });

  it("resolves a specifier that escapes the root to nothing", () => {
    expect(filesOf("../../../outside")).toEqual([]);
  });

  it("memoises per directory and specifier within one resolution, and never across two", () => {
    const first = resolutionOver(memoRoot);
    const second = resolutionOver(memoRoot);

    const before = resolveSpecifierFiles(first, { file: "src/a/user.ts", specifier: "./z" });
    rmSync(`${memoRoot}/src/a/z.ts`);
    const sameDirectory = resolveSpecifierFiles(first, { file: "src/a/other.ts", specifier: "./z" });
    const otherResolution = resolveSpecifierFiles(second, { file: "src/a/user.ts", specifier: "./z" });

    expect([before, sameDirectory, otherResolution]).toEqual([["src/a/z.ts"], ["src/a/z.ts"], []]);
  });
});

describe("parseImports() — the shapes that must produce no edge (declared leaves)", () => {
  it("ignores an import written inside a line comment", () => {
    expect(parseImports('// import { a } from "./x";')).toEqual([]);
  });

  it("ignores an import written inside a block comment, which is how TSDoc shows an example", () => {
    expect(parseImports('/* import { a } from "./x"; */')).toEqual([]);
  });

  it("ignores an import written inside a template literal", () => {
    const source = ["const snippet = `", "import { a } from './x';", "`;"].join("\n");

    expect(parseImports(source)).toEqual([]);
  });

  it("ignores an import written inside an ordinary string, which is how a fixture holds one", () => {
    expect(parseImports("const snippet = \"import { a } from './x';\";")).toEqual([]);
  });

  it("ignores `import.meta`, which names no module", () => {
    expect(parseImports("const here = import.meta.url;")).toEqual([]);
  });
});

describe("parseImports() — the scanner must not go blind (the drift gate itself)", () => {
  it("still finds a real import below a regex literal whose character class holds a quote", () => {
    const source = [`const re = /["']/g;`, 'import { a } from "./x";'].join("\n");

    expect(parseImports(source)).toEqual([{ line: 2, specifier: "./x", kind: "value" }]);
  });

  it("finds a dynamic import that follows a JSX closing tag on its line", () => {
    const source = 'const view = <p>hi</p>; const lazy = import("./x");';

    expect(parseImports(source)).toEqual([{ line: 1, specifier: "./x", kind: "value" }]);
  });

  it("names a template literal's specifier up to its first substitution, so the directory it reaches still counts", () => {
    expect(parseImports("const lazy = import(`../http/${name}`);")).toEqual([{ line: 1, specifier: "../http/", kind: "value" }]);
  });

  it("finds both of two adjacent imports written without semicolons", () => {
    const source = ['import { a } from "./x"', 'import { b } from "./y"'].join("\n");

    expect(sites(source)).toEqual([
      ["./x", "value"],
      ["./y", "value"],
    ]);
  });

  it("does not stitch a bare import and the next statement into one phantom site", () => {
    const source = ['import "./x"', 'import { b } from "./y"'].join("\n");

    expect(sites(source)).toEqual([
      ["./x", "value"],
      ["./y", "value"],
    ]);
  });

  it("reports a bare specifier rather than dropping it, since externality is parseSpecifierPath's ruling", () => {
    expect(sites('import { v } from "valibot";')).toEqual([["valibot", "value"]]);
  });
});

describe("parseImports() — a comment inside the statement (the masked interior the clause must cross)", () => {
  it("finds the site through a comment in every place one may be written between `import` and its specifier", () => {
    const cases = [
      'import { a /* x */ } from "./x";',
      'import { a } from /* x */ "./x";',
      'export { a /* x */ } from "./x";',
      'import d /* x */, { a } from "./x";',
      ["import {", "  /** What a is. */", "  a,", '} from "./x";'].join("\n"),
    ];

    expect(cases.map(sites)).toEqual([[["./x", "value"]], [["./x", "value"]], [["./x", "value"]], [["./x", "value"]], [["./x", "value"]]]);
  });

  it("keeps a commented type-only clause a type edge, since the comment erases with the bindings around it", () => {
    expect(sites('import type { A /* x */ } from "./x";')).toEqual([["./x", "type"]]);
  });

  it("reads a member commented with the word `type` as a value, since prose binds nothing", () => {
    expect(sites('import { /* type */ A } from "./x";')).toEqual([["./x", "value"]]);
  });
});

describe("findOwningNamespace() — attribution (nested namespaces)", () => {
  it("attributes a file to the longest matching namespace, so a nested one is not merged into its parent", () => {
    expect(findOwningNamespace("src/core/one/x.ts", ["core", "core/one"])).toEqual("core/one");
  });

  it("attributes a path that is exactly a namespace directory to that namespace", () => {
    expect(findOwningNamespace("src/alpha", ["alpha", "beta"])).toEqual("alpha");
  });

  it("returns null for a file under src that belongs to no declared namespace", () => {
    expect(findOwningNamespace("src/gamma/x.ts", ["alpha", "beta"])).toEqual(null);
  });

  it("returns null for a file outside src, which is never part of the namespace graph", () => {
    expect(findOwningNamespace("config/alpha/x.ts", ["alpha"])).toEqual(null);
  });

  it("attributes a file under the given source root, and nothing under `src` once the root is another", () => {
    expect([findOwningNamespace("lib/alpha/x.ts", ["alpha"], "lib"), findOwningNamespace("src/alpha/x.ts", ["alpha"], "lib")]).toEqual([
      "alpha",
      null,
    ]);
  });
});

describe("parseSpecifierPath() — specifier arithmetic (pure string computation)", () => {
  it("resolves a parent-relative specifier into the sibling directory it names", () => {
    expect(parseSpecifierPath("src/alpha/x.ts", "../beta/y")).toEqual("src/beta/y");
  });

  it("resolves a same-directory specifier against the importing file's directory", () => {
    expect(parseSpecifierPath("src/alpha/x.ts", "./y")).toEqual("src/alpha/y");
  });

  it("normalizes repeated parent segments rather than leaving them in the attributed path", () => {
    expect(parseSpecifierPath("src/alpha/deep/nested/x.ts", "../../../beta/y")).toEqual("src/beta/y");
  });

  it("strips a module extension, since attribution is a directory question and not a file one", () => {
    const cases: [string, string][] = [
      ["./y.ts", "src/alpha/y"],
      ["./y.tsx", "src/alpha/y"],
      ["./y.js", "src/alpha/y"],
    ];

    expect(cases.map(([specifier]) => parseSpecifierPath("src/alpha/x.ts", specifier))).toEqual(cases.map(([, expected]) => expected));
  });

  it("returns null for every bare specifier, which is external and never a namespace edge", () => {
    const cases = ["valibot", "@scope/pkg", "node:path"];

    expect(cases.map((specifier) => parseSpecifierPath("src/alpha/x.ts", specifier))).toEqual([null, null, null]);
  });
});

describe("buildGraph() — edge recording (the declared-edge check)", () => {
  it("records an edge between two different namespaces with the site that produced it", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.ts", source: 'import { b } from "../beta/b";' }];

    expect(edges(files, ["alpha", "beta"])).toEqual([{ from: "alpha", to: "beta", kind: "value", file: "src/alpha/a.ts", line: 1 }]);
  });

  it("drops a self-edge, since a namespace importing its own files says nothing about coupling", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.ts", source: 'import { b } from "./b";' }];

    expect(edges(files, ["alpha", "beta"])).toEqual([]);
  });

  it("records an edge between two nested namespaces attributed by longest prefix", () => {
    const files: SourceFile[] = [{ path: "src/core/one/a.ts", source: 'import { b } from "../two/b";' }];

    expect(edges(files, ["core", "core/one", "core/two"])).toEqual([
      { from: "core/one", to: "core/two", kind: "value", file: "src/core/one/a.ts", line: 1 },
    ]);
  });

  it("excludes test files, so a fixture import cannot invent an edge a shipped module never has", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.test.ts", source: 'import { b } from "../beta/b";' }];

    expect(edges(files, ["alpha", "beta"])).toEqual([]);
  });

  it("returns no edge for a file outside every declared namespace", () => {
    const files: SourceFile[] = [{ path: "config/tool.ts", source: 'import { b } from "../src/beta/b";' }];

    expect(edges(files, ["alpha", "beta"])).toEqual([]);
  });
});

describe("buildGraph() — a `#` specifier through the `imports` map", () => {
  it("records an edge to every namespace any condition's target lies in", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.ts", source: 'import { b } from "#relax/b";' }];
    const imports = { "#relax/b": { "forge-dev": "./src/beta/b.dev.ts", default: "./src/gamma/b.ts" } };

    expect(edges(files, ["alpha", "beta", "gamma"], imports)).toEqual([
      { from: "alpha", to: "beta", kind: "value", file: "src/alpha/a.ts", line: 1 },
      { from: "alpha", to: "gamma", kind: "value", file: "src/alpha/a.ts", line: 1 },
    ]);
  });

  it("keeps a type-only `#` import a type edge", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.ts", source: 'import type { B } from "#beta/b";' }];

    expect(edges(files, ["alpha", "beta"], { "#beta/*": "./src/beta/*.ts" })).toEqual([
      { from: "alpha", to: "beta", kind: "type", file: "src/alpha/a.ts", line: 1 },
    ]);
  });

  it("records nothing for a `#` specifier when no map is given", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.ts", source: 'import { b } from "#beta/b";' }];

    expect(edges(files, ["alpha", "beta"])).toEqual([]);
  });
});

describe("buildGraph() and diffEdgeModules() — a specifier through a tsconfig `paths` alias", () => {
  const root = gateFixtureRoot(
    { "src/alpha/a.ts": "", "src/beta/b.ts": "", "src/markdown/editing.ts": "", "src/markdown/types.ts": "" },
    "forge-graph-alias-",
  );

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const aliases = (paths: TsconfigPaths["paths"]): TsconfigPaths => ({ root, paths, pathsBase: root, baseUrl: null });
  const BETA = aliases({ "@beta/*": ["./src/beta/*"] });

  it("records an edge through an alias, the same row its relative form records", () => {
    const through = (specifier: string): SourceFile[] => [{ path: "src/alpha/a.ts", source: `import { b } from "${specifier}";` }];
    const row = { from: "alpha", to: "beta", kind: "value", file: "src/alpha/a.ts", line: 1 };

    expect([edges(through("@beta/b"), ["alpha", "beta"], {}, new Map(), BETA), edges(through("../beta/b"), ["alpha", "beta"])]).toEqual([
      [row],
      [row],
    ]);
  });

  it("records an edge through a `.js`-suffixed alias, the same row its relative form records", () => {
    const through = (specifier: string): SourceFile[] => [{ path: "src/alpha/a.ts", source: `import { b } from "${specifier}";` }];
    const row = { from: "alpha", to: "beta", kind: "value", file: "src/alpha/a.ts", line: 1 };

    expect([edges(through("@beta/b.js"), ["alpha", "beta"], {}, new Map(), BETA), edges(through("../beta/b.js"), ["alpha", "beta"])]).toEqual([
      [row],
      [row],
    ]);
  });

  it("keeps a type-only aliased import a type edge", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.ts", source: 'import type { B } from "@beta/b";' }];

    expect(edges(files, ["alpha", "beta"], {}, new Map(), BETA)).toEqual([
      { from: "alpha", to: "beta", kind: "type", file: "src/alpha/a.ts", line: 1 },
    ]);
  });

  it("records nothing for an alias whose target names no module", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.ts", source: 'import { c } from "@beta/missing";' }];

    expect(edges(files, ["alpha", "beta"], {}, new Map(), BETA)).toEqual([]);
  });

  it("does not turn a package import into an edge under a bare `*` key", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.ts", source: 'import "valibot";' }];

    expect(edges(files, ["alpha", "beta", "valibot"], {}, new Map(), aliases({ "*": ["./src/*"] }))).toEqual([]);
  });

  const dirs = ["editor", "markdown"];
  const declared: DeclaredGraph = {
    primitives: [],
    leaf: [],
    edges: { editor: { markdown: "value" } },
    modules: { editor: { markdown: ["src/markdown/editing.ts"] } },
  };
  const target: SourceFile[] = [
    { path: "src/markdown/editing.ts", source: "" },
    { path: "src/markdown/types.ts", source: "" },
  ];
  const MARKDOWN = aliases({ "@markdown/*": ["./src/markdown/*"] });

  it("fails an aliased import of a file the narrowing does not admit, naming the file it resolves to", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: 'import { scan } from "@markdown/types";' }];

    expect(diffEdgeModules(files, declared, dirs, {}, new Map(), MARKDOWN)).toEqual([
      {
        kind: "module-edge",
        from: "editor",
        to: "markdown",
        file: "src/editor/keys.ts",
        line: 1,
        detail:
          "`editor` imports `src/markdown/types.ts`, but `EDGE_MODULES` admits `editor` into `markdown` only through `src/markdown/editing.ts` — import from it, or name the module there",
      },
    ]);
  });

  it("passes an aliased import of the admitted file", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: 'import { continueList } from "@markdown/editing";' }];

    expect(diffEdgeModules(files, declared, dirs, {}, new Map(), MARKDOWN)).toEqual([]);
  });
});

describe("publishedSubpaths() — the subpaths a self-import names", () => {
  it("spells each subpath under the package name, mapped to the file it exports", () => {
    const exports = { ".": "./src/app/mod.ts", "./beta": { types: "./src/beta/mod.ts", import: "./src/beta/mod.js" } };

    expect([...publishedSubpaths("@y-core/forge", exports)]).toEqual([
      ["@y-core/forge", "src/app/mod.ts"],
      ["@y-core/forge/beta", "src/beta/mod.js"],
    ]);
  });

  it("answers nothing without a package name", () => {
    expect(publishedSubpaths(undefined, { "./beta": "./src/beta/mod.ts" }).size).toBe(0);
  });
});

describe("buildGraph() — a self-import by package name", () => {
  const published = publishedSubpaths("@y-core/forge", { "./beta": "./src/beta/mod.ts" });

  it("records an edge to the namespace the published subpath exports", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.ts", source: 'import { b } from "@y-core/forge/beta";' }];

    expect(edges(files, ["alpha", "beta"], {}, published)).toEqual([{ from: "alpha", to: "beta", kind: "value", file: "src/alpha/a.ts", line: 1 }]);
  });

  it("records nothing for a third party's bare specifier", () => {
    const files: SourceFile[] = [{ path: "src/alpha/a.ts", source: 'import { v } from "valibot";' }];

    expect(edges(files, ["alpha", "beta"], {}, published)).toEqual([]);
  });
});

describe("buildGraph() — kind is the AND over every site (the reader chasing the message)", () => {
  it("promotes a type edge to a value edge and moves the reported site onto the value import", () => {
    const files: SourceFile[] = [
      { path: "src/alpha/a.ts", source: ['import type { B } from "../beta/b";', 'import { c } from "../beta/c";'].join("\n") },
    ];

    expect(edges(files, ["alpha", "beta"])).toEqual([{ from: "alpha", to: "beta", kind: "value", file: "src/alpha/a.ts", line: 2 }]);
  });

  it("keeps a value edge a value edge when a later site is type-only, and does not move the site", () => {
    const files: SourceFile[] = [
      { path: "src/alpha/a.ts", source: ['import { b } from "../beta/b";', 'import type { C } from "../beta/c";'].join("\n") },
    ];

    expect(edges(files, ["alpha", "beta"])).toEqual([{ from: "alpha", to: "beta", kind: "value", file: "src/alpha/a.ts", line: 1 }]);
  });

  it("keeps the first contributing site when two value sites agree on the kind", () => {
    const files: SourceFile[] = [
      { path: "src/alpha/a.ts", source: ['import { b } from "../beta/b";', 'import { c } from "../beta/c";'].join("\n") },
    ];

    expect(edges(files, ["alpha", "beta"])).toEqual([{ from: "alpha", to: "beta", kind: "value", file: "src/alpha/a.ts", line: 1 }]);
  });

  it("keeps the first contributing site when every site is type-only, and the edge stays a type edge", () => {
    const files: SourceFile[] = [
      { path: "src/alpha/a.ts", source: ['import type { B } from "../beta/b";', 'import type { C } from "../beta/c";'].join("\n") },
    ];

    expect(edges(files, ["alpha", "beta"])).toEqual([{ from: "alpha", to: "beta", kind: "type", file: "src/alpha/a.ts", line: 1 }]);
  });

  it("promotes a type edge across files, moving the reported site into the file that imports a value", () => {
    const files: SourceFile[] = [
      { path: "src/alpha/a.ts", source: 'import type { B } from "../beta/b";' },
      { path: "src/alpha/z.ts", source: ["", 'import { c } from "../beta/c";'].join("\n") },
    ];

    expect(edges(files, ["alpha", "beta"])).toEqual([{ from: "alpha", to: "beta", kind: "value", file: "src/alpha/z.ts", line: 2 }]);
  });

  it("keeps edges to different targets independent of one another", () => {
    const files: SourceFile[] = [
      { path: "src/alpha/a.ts", source: ['import type { B } from "../beta/b";', 'import { g } from "../gamma/g";'].join("\n") },
    ];

    expect(edges(files, ["alpha", "beta", "gamma"])).toEqual([
      { from: "alpha", to: "beta", kind: "type", file: "src/alpha/a.ts", line: 1 },
      { from: "alpha", to: "gamma", kind: "value", file: "src/alpha/a.ts", line: 2 },
    ]);
  });
});

describe("diffEdgeModules() — an edge admitted through named files", () => {
  const dirs = ["editor", "markdown", "other"];
  const declared: DeclaredGraph = {
    primitives: [],
    leaf: [],
    edges: { editor: { markdown: "value" } },
    modules: { editor: { markdown: ["src/markdown/editing.ts"] } },
  };
  const target: SourceFile[] = [
    { path: "src/markdown/editing.ts", source: "" },
    { path: "src/markdown/mod.ts", source: "" },
    { path: "src/markdown/types.ts", source: "" },
    { path: "src/other/x.ts", source: "" },
  ];
  const narrowedTo = (path: string, line: number) => ({
    kind: "module-edge",
    from: "editor",
    to: "markdown",
    file: "src/editor/keys.ts",
    line,
    detail: `\`editor\` imports \`${path}\`, but \`EDGE_MODULES\` admits \`editor\` into \`markdown\` only through \`src/markdown/editing.ts\` — import from it, or name the module there`,
  });

  it("passes an import of an admitted file", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: 'import { continueList } from "../markdown/editing.ts";' }];
    expect(diffEdgeModules(files, declared, dirs)).toEqual([]);
  });

  it("passes an import of an admitted file written without its extension", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: 'import { continueList } from "../markdown/editing";' }];
    expect(diffEdgeModules(files, declared, dirs)).toEqual([]);
  });

  it("fails an import of the target's barrel, at its site", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: '\nimport { continueList } from "../markdown/mod.ts";' }];
    expect(diffEdgeModules(files, declared, dirs)).toEqual([narrowedTo("src/markdown/mod", 2)]);
  });

  it("fails a type-only import of another file of the target", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: 'import type { MarkdownEdit } from "../markdown/types.ts";' }];
    expect(diffEdgeModules(files, declared, dirs)).toEqual([narrowedTo("src/markdown/types", 1)]);
  });

  it("fails a `#` specifier the imports map resolves to a file the narrowing does not admit", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: 'import { scan } from "#markdown/types";' }];
    expect(diffEdgeModules(files, declared, dirs, { "#markdown/*": "./src/markdown/*.ts" })).toEqual([narrowedTo("src/markdown/types.ts", 1)]);
  });

  it("passes a `#` specifier the imports map resolves to the admitted file", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: 'import { continueList } from "#markdown/editing";' }];
    expect(diffEdgeModules(files, declared, dirs, { "#markdown/*": "./src/markdown/*.ts" })).toEqual([]);
  });

  it("fails a self-import by package name of a file the narrowing does not admit", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: 'import { continueList } from "@y-core/forge/markdown";' }];
    const published = publishedSubpaths("@y-core/forge", { "./markdown": "./src/markdown/mod.ts" });
    expect(diffEdgeModules(files, declared, dirs, {}, published)).toEqual([narrowedTo("src/markdown/mod.ts", 1)]);
  });

  it("passes a test source importing the target's barrel, which ships to nobody", () => {
    const files = [...target, { path: "src/editor/keys.test.ts", source: 'import { continueList } from "../markdown/mod.ts";' }];
    expect(diffEdgeModules(files, declared, dirs)).toEqual([]);
  });

  it("passes an import of a namespace the narrowing does not name", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: 'import { x } from "../other/x.ts";' }];
    expect(diffEdgeModules(files, declared, dirs)).toEqual([]);
  });

  it("fails a narrowing of an edge EDGES does not declare", () => {
    expect(diffEdgeModules(target, { ...declared, edges: {} }, dirs)).toEqual([
      {
        kind: "module-edge",
        from: "editor",
        to: "markdown",
        detail:
          '`EDGE_MODULES` narrows `editor` → `markdown`, which `EDGES` does not declare — declare the edge, or remove `EDGE_MODULES["editor"]["markdown"]`',
      },
    ]);
  });

  const misnamed: readonly { name: string; module: string }[] = [
    { name: "a file that does not exist", module: "src/markdown/missing.ts" },
    { name: "a file of another namespace", module: "src/other/x.ts" },
    { name: "a test file of the target", module: "src/markdown/editing.test.ts" },
  ];

  for (const { name, module } of misnamed) {
    it(`fails a narrowing that names ${name}`, () => {
      const files = [...target, { path: "src/markdown/editing.test.ts", source: "" }];
      expect(diffEdgeModules(files, { ...declared, modules: { editor: { markdown: [module] } } }, dirs)).toEqual([
        {
          kind: "module-edge",
          from: "editor",
          to: "markdown",
          detail: `\`EDGE_MODULES["editor"]["markdown"]\` names \`${module}\`, which is no source of \`markdown\` — name a module inside it`,
        },
      ]);
    });
  }

  it("answers nothing when no edge is narrowed", () => {
    const files = [...target, { path: "src/editor/keys.ts", source: 'import { continueList } from "../markdown/mod.ts";' }];
    const { modules: _narrowed, ...unnarrowed } = declared;
    expect(diffEdgeModules(files, unnarrowed, dirs)).toEqual([]);
  });
});

describe("findEnumerations() — the enumerations the data files or a namespace's README own", () => {
  const NS = ["app", "ui/core", "crypto"];

  it("reports nothing for a document whose tables name no namespace path", () => {
    const lines = ["# Namespace design", "| Concern | Correct home |", "| --- | --- |", "| CSRF | `form` |"];

    expect(findEnumerations(lines, NS)).toEqual([]);
  });

  it("reports a `| Namespace | Composes |` row at its own line in any section, not only the classification one", () => {
    const lines = ["## 4. Composition", "Prose.", "## 5. Growth", "| Namespace | Composes |"];

    expect(findEnumerations(lines, NS)).toEqual([{ kind: "composes-table", line: 4 }]);
  });

  it("reports a `Category` column row at its own line with no catalog heading anywhere", () => {
    const lines = ["# Namespace design", "Prose.", "| Subpath | Category |"];

    expect(findEnumerations(lines, NS)).toEqual([{ kind: "classification-column", line: 3 }]);
  });

  it("reports a row naming a package subpath and its barrel as a catalog at that row", () => {
    const lines = ["Prose.", "| `@y-core/forge/app` | `src/app/mod.ts` | bootstrap |"];

    expect(findEnumerations(lines, NS)).toEqual([{ kind: "catalog-table", line: 2 }]);
  });

  it("reports a row naming only a package subpath, since the subpath alone restates the catalog", () => {
    expect(findEnumerations(["| `@y-core/forge/ui/core` | components |"], NS)).toEqual([{ kind: "catalog-table", line: 1 }]);
  });

  it("reports a sealed-internal source directory in a row, so an internal-namespaces table is caught too", () => {
    const lines = ["### 3b. Internal Namespaces", "| `src/crypto/` | HMAC | `auth` |"];

    expect(findEnumerations(lines, NS)).toEqual([{ kind: "catalog-table", line: 2 }]);
  });

  it("reports one catalog per table, at its first naming row, and a second table separately", () => {
    const lines = [
      "| Subpath | Purpose |",
      "| `src/app/` | bootstrap |",
      "| `src/ui/core/` | components |",
      "| `src/crypto/` | HMAC |",
      "Prose between the tables.",
      "| `src/app/` | bootstrap |",
    ];

    expect(findEnumerations(lines, NS)).toEqual([
      { kind: "catalog-table", line: 2 },
      { kind: "catalog-table", line: 6 },
    ]);
  });

  it("reports nothing for a namespace path written in prose rather than a table row", () => {
    expect(findEnumerations(["The barrel is `src/app/mod.ts`."], NS)).toEqual([]);
  });

  it("reports nothing for a row naming a namespace bare, which is how a growth ruling names its home", () => {
    expect(findEnumerations(["| `Timeline` | shipped | lives in `ui/core` |"], NS)).toEqual([]);
  });

  it("reports nothing for a directory that only begins with a namespace's name", () => {
    expect(findEnumerations(["| `src/apple/x.ts` | fruit |"], NS)).toEqual([]);
  });

  it("reports nothing for a row naming a directory outside the namespace set", () => {
    expect(findEnumerations(["| `src/tooling/root/` | helpers |"], NS)).toEqual([]);
  });

  it("returns mixed kinds in ascending line order", () => {
    const lines = ["| Subpath | Category |", "Prose.", "| `src/app/` | bootstrap |", "Prose.", "| Namespace | Composes |"];

    expect(findEnumerations(lines, NS)).toEqual([
      { kind: "classification-column", line: 1 },
      { kind: "catalog-table", line: 3 },
      { kind: "composes-table", line: 5 },
    ]);
  });

  it("reads namespace paths under the source root it is given", () => {
    const lines = ["| `lib/app/mod.ts` | bootstrap |", "Prose.", "| `src/app/mod.ts` | bootstrap |"];

    expect(findEnumerations(lines, NS, "lib")).toEqual([{ kind: "catalog-table", line: 1 }]);
  });

  it("reports no catalog when the namespace set is empty", () => {
    expect(findEnumerations(["| `src/app/` | bootstrap |"], [])).toEqual([]);
  });
});
