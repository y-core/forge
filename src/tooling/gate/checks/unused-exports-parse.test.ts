import { describe, expect, it } from "bun:test";

import type { ImportBinding, ModuleLinks, UnusedExportScope } from "./types";
import {
  findDefaultExportPolicy,
  findLocalExports,
  findUnusedExports,
  isDefaultExportAllowed,
  isGeneratedModule,
  linkModule,
  validateUnusedExports,
} from "./unused-exports-parse";

const names = (source: string): [string, number][] => findLocalExports(source).map(({ name, line }) => [name, line]);

describe("findLocalExports() — declarations", () => {
  it("takes no later declarator from a type-parameter list, and ends a declaration at a line that closes an angle bracket", () => {
    expect(names("export const f = <A, B = string>(a: A): B | A => a;\n")).toEqual([["f", 1]]);
    expect(names("export const h: <A, B = number>(a: A) => B = (a) => a as never;\n")).toEqual([["h", 1]]);
    expect(names("export const A = <p>x</p>\nconst b = 1, c = 2\n")).toEqual([["A", 1]]);
    expect(names("export const t = v as Box<number>\nconst x = 1, y = 2\n")).toEqual([["t", 1]]);
    expect(names("export const a = x < y, b = 2;\n")).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
    expect(names("export const a = 1 << 2, b = 3;\n")).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
    expect(names("export const a = i < n ? 1 : 2, b = 3;\n")).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
    expect(names("export const a = x<y, b = 2;\n")).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
    expect(names("export const a = x <y, b = 2;\n")).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
    expect(names("export const f = <\n  A,\n  B = string,\n>(a: A) => a, g = 1;\n")).toEqual([
      ["f", 1],
      ["g", 4],
    ]);
    expect(names("export const m: Map<\n  string,\n  number\n> = new Map(), n = 1;\n")).toEqual([
      ["m", 1],
      ["n", 4],
    ]);
    expect(names("export declare const enum E { A }\nexport const a = 1, b = 2;\n")).toEqual([
      ["E", 1],
      ["a", 2],
      ["b", 2],
    ]);
    expect(names("export const a = x < y, b = c > d;\n")).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
    expect(names("export const lt = a < b\nconst gt = c > d, other = 1\n")).toEqual([["lt", 1]]);
    expect(names("export const a = i < n, f = <A, B = string>(x: A) => x;\n")).toEqual([
      ["a", 1],
      ["f", 1],
    ]);
    expect(names("export const run = () =>\n  go(1, 2), after = 3;\n")).toEqual([
      ["run", 1],
      ["after", 2],
    ]);
  });

  it("reads every declarator of an exported variable list, each at its own line, and no name inside a type or an initializer", () => {
    const source = [
      "export let a, b;",
      "export declare const c: string, d: number;",
      "export const e = f(1, 2), g = 3;",
      "export const h: Map<string, number> = new Map(), i = 1;",
      "export const j = 1,",
      "  k = 2;",
      "export const l = 1",
      "const m = 2, n = 3;",
    ].join("\n");

    expect(names(source)).toEqual([
      ["a", 1],
      ["b", 1],
      ["c", 2],
      ["d", 2],
      ["e", 3],
      ["g", 3],
      ["h", 4],
      ["i", 4],
      ["j", 5],
      ["k", 6],
      ["l", 7],
    ]);
  });

  it("reads every declaration form, each at its line", () => {
    const source = [
      "export async function* stream() {}",
      "export function plain() {}",
      "export declare function ambient(): void;",
      "export abstract class Base {}",
      "export class Plain {}",
      "export const enum Fixed { A }",
      "export enum Loose { B }",
      "export const one = 1, two = 2;",
      "export let mutable = 1;",
      "export var legacy = 1;",
      "export interface Shape {}",
      "export type Alias = string;",
      "export declare namespace Space {}",
    ].join("\n");

    expect(names(source)).toEqual([
      ["stream", 1],
      ["plain", 2],
      ["ambient", 3],
      ["Base", 4],
      ["Plain", 5],
      ["Fixed", 6],
      ["Loose", 7],
      ["one", 8],
      ["two", 8],
      ["mutable", 9],
      ["legacy", 10],
      ["Shape", 11],
      ["Alias", 12],
      ["Space", 13],
    ]);
  });

  it("reads a destructured `const`, its renamed and rest bindings, and skips a nested pattern", () => {
    expect(names("export const { a, b: c, d: { e }, f = 1, ...rest } = source;")).toEqual([
      ["a", 1],
      ["c", 1],
      ["f", 1],
      ["rest", 1],
    ]);
  });

  it("gives an overload or a declaration merge one entry, at its first line", () => {
    expect(names("export function f(a: string): void;\nexport function f(a: unknown): void {}\nexport interface f {}")).toEqual([["f", 1]]);
  });
});

describe("findLocalExports() — clauses and defaults", () => {
  it("reads a multi-line local clause one line per member, by the exported name, `type` members included", () => {
    expect(names("const a = 1;\nconst b = 2;\ntype T = 1;\nexport {\n  a,\n  b as c,\n  type T,\n};")).toEqual([
      ["a", 5],
      ["c", 6],
      ["T", 7],
    ]);
    expect(names("type T = 1;\nexport type { T as U };")).toEqual([["U", 2]]);
  });

  it("skips a clause that re-exports `from` another module, and `export *`", () => {
    expect(names('export { a } from "./a";\nexport * from "./b";\nexport * as c from "./c";\nexport type { D } from "./d";')).toEqual([]);
  });

  it("names `export default` and `{ x as default }` `default`", () => {
    expect(names("export default function () {}")).toEqual([["default", 1]]);
    expect(names("export default class {}")).toEqual([["default", 1]]);
    expect(names("const x = 1;\nexport { x as default };")).toEqual([["default", 2]]);
  });

  it("ignores an `export` inside `declare module`, `declare global` or a namespace body", () => {
    const source =
      'declare module "m" {\n  export default function g(): void;\n}\ndeclare global {\n  export const G: number;\n}\nexport namespace N {\n  export const inner = 1;\n}';

    expect(names(source)).toEqual([["N", 7]]);
  });

  it("ignores an `export` in a string, a template or a comment", () => {
    const source = "const s = 'export const a = 1';\nconst t = `export const b = ${s}`;\n// export const c = 1;\n/* export const d = 1; */";

    expect(names(source)).toEqual([]);
  });
});

describe("isGeneratedModule()", () => {
  it("reads a GENERATED comment on the first line", () => {
    expect([
      isGeneratedModule("// GENERATED by gen:x\nexport const a = 1;"),
      isGeneratedModule("/** GENERATED by forge db */"),
      isGeneratedModule("// AUTO-GENERATED"),
    ]).toEqual([true, true, true]);
  });

  it("ignores the marker on a later line, and an ordinary file", () => {
    expect([isGeneratedModule("export const a = 1;\n// GENERATED"), isGeneratedModule("export const GENERATED = 1;")]).toEqual([false, false]);
  });
});

describe("findDefaultExportPolicy() and isDefaultExportAllowed()", () => {
  const RULE = "import/no-default-export";
  const allowed = (config: unknown, file: string): boolean => isDefaultExportAllowed(findDefaultExportPolicy(config), file);

  it("allows every default when the rule is absent, or the config is not an object", () => {
    expect([allowed({}, "src/a.ts"), allowed({ rules: {} }, "src/a.ts"), allowed(null, "src/a.ts")]).toEqual([true, true, true]);
  });

  it("refuses a default the rule holds and no override names", () => {
    expect(allowed({ rules: { [RULE]: "error" } }, "src/a.ts")).toBe(false);
  });

  it("allows exactly the globs an `off` override names", () => {
    const config = { rules: { [RULE]: "error" }, overrides: [{ files: ["src/plugin.ts", "tests/**/worker.ts"], rules: { [RULE]: "off" } }] };

    expect([allowed(config, "src/plugin.ts"), allowed(config, "tests/fixtures/a/worker.ts"), allowed(config, "src/other.ts")]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("lets a later override that turns the rule back on win over an earlier `off`", () => {
    const config = {
      rules: { [RULE]: "error" },
      overrides: [
        { files: ["src/**"], rules: { [RULE]: "off" } },
        { files: ["src/strict/**"], rules: { [RULE]: "warn" } },
      ],
    };

    expect([allowed(config, "src/loose.ts"), allowed(config, "src/strict/a.ts")]).toEqual([true, false]);
  });

  it('reads `["error", {}]` as on, and `0` and `"allow"` as off', () => {
    expect([
      allowed({ rules: { [RULE]: ["error", {}] } }, "a.ts"),
      allowed({ rules: { [RULE]: 0 } }, "a.ts"),
      allowed({ rules: { [RULE]: "allow" } }, "a.ts"),
    ]).toEqual([false, true, true]);
  });

  it("allows a file an `ignorePatterns` glob matches", () => {
    expect(allowed({ ignorePatterns: ["tests/fixtures/**"], rules: { [RULE]: "error" } }, "tests/fixtures/x/a.ts")).toBe(true);
  });

  it("matches a glob with no `/` against the basename", () => {
    const config = { rules: { [RULE]: "error" }, overrides: [{ files: ["*.d.ts"], rules: { [RULE]: "off" } }] };

    expect(allowed(config, "src/x/y.d.ts")).toBe(true);
  });

  it("ignores a malformed `overrides` entry", () => {
    const config = {
      rules: { [RULE]: "error" },
      overrides: ["src/**", { files: "src/**", rules: { [RULE]: "off" } }, { rules: { [RULE]: "off" } }],
    };

    expect([findDefaultExportPolicy(config).overrides, allowed(config, "src/a.ts")]).toEqual([[], false]);
  });
});

describe("linkModule()", () => {
  const file = { path: "src/a.ts", source: "export const own = 1;" };
  const resolve = (specifier: string): readonly string[] =>
    specifier === "#relax" ? ["src/relax.dev.ts", "src/relax.ts"] : specifier === "./a" ? ["src/a.ts"] : [`src/${specifier.slice(2)}.ts`];
  const link = (...bindings: ImportBinding[]): ModuleLinks => linkModule(file, bindings, resolve);
  const named = (name: string, alias = name, line = 1): { name: string; alias: string; typeOnly: boolean; line: number } => ({
    name,
    alias,
    typeOnly: false,
    line,
  });

  it("reads its own exports", () => {
    expect(link().own).toEqual([{ name: "own", line: 1 }]);
  });

  it("turns a named and default import into uses, and a bare import into none", () => {
    const links = link(
      { form: "import", line: 1, specifier: "./b", names: [named("x", "y"), named("default", "d")] },
      { form: "import", line: 2, specifier: "./c", names: [] },
    );

    expect(links.uses).toEqual([
      { name: "x", targets: ["src/b.ts"] },
      { name: "default", targets: ["src/b.ts"] },
    ]);
  });

  it("turns an aliased, a default and a `* as ns` re-export into links by the exported name", () => {
    const links = link({ form: "reexport", line: 3, specifier: "./b", names: [named("x", "y", 3), named("default", "z", 4), named("*", "ns", 5)] });

    expect(links.reexports).toEqual([
      { exported: "y", imported: "x", targets: ["src/b.ts"], line: 3 },
      { exported: "z", imported: "default", targets: ["src/b.ts"], line: 4 },
      { exported: "ns", imported: "*", targets: ["src/b.ts"], line: 5 },
    ]);
  });

  it("adds an `export *` target to the stars, and reads a whole-module site as a use of every export", () => {
    const links = link({ form: "reexport-all", line: 1, specifier: "./b", typeOnly: false }, { form: "whole-module", line: 2, specifier: "./c" });

    expect([links.stars, links.uses]).toEqual([["src/b.ts"], [{ name: "*", targets: ["src/c.ts"] }]]);
  });

  it("drops a binding that resolves to the module itself", () => {
    expect(link({ form: "import", line: 1, specifier: "./a", names: [named("own")] }).uses).toEqual([{ name: "own", targets: [] }]);
  });

  it("reads a dynamic-prefix site as a use of every export of every file its prefix resolves to", () => {
    const forms: string[] = [];
    const links = linkModule(file, [{ form: "dynamic-prefix", line: 1, specifier: "./parts/" }], (specifier, form) => {
      forms.push(`${form} ${specifier}`);
      return ["src/parts/a.ts", "src/parts/b.ts"];
    });

    expect([forms, links.uses]).toEqual([["dynamic-prefix ./parts/"], [{ name: "*", targets: ["src/parts/a.ts", "src/parts/b.ts"] }]]);
  });

  it("links both targets of a `#relax` two-target binding", () => {
    expect(link({ form: "import", line: 1, specifier: "#relax", names: [named("relax")] }).uses).toEqual([
      { name: "relax", targets: ["src/relax.dev.ts", "src/relax.ts"] },
    ]);
  });
});

describe("linkModule() — a `.tsx` module", () => {
  it("reads a later declarator after a JSX initializer, which only the `tsx` parse confirms", () => {
    const source = "export const A = () => <div>{1}</div>, b = 1;\n";
    const own = (path: string): string[] => linkModule({ path, source }, [], () => []).own.map(({ name }) => name);

    expect([own("src/a.tsx"), own("src/a.ts")]).toEqual([["A", "b"], ["A"]]);
  });
});

describe("linkModule() — an `import * as ns` binding", () => {
  const usesOf = (body: string): string[] => {
    const file = { path: "src/a.ts", source: `import * as ns from "./b";\n${body}` };
    const binding: ImportBinding = { form: "import", line: 1, specifier: "./b", names: [{ name: "*", alias: "ns", typeOnly: false, line: 1 }] };
    return linkModule(file, [binding], () => ["src/b.ts"]).uses.map(({ name }) => name);
  };

  it("uses each member read as `ns.X` or `ns?.X`, once each", () => {
    expect(usesOf("ns.alpha();\nconst b = ns?.beta;\nns.alpha;")).toEqual(["alpha", "beta"]);
  });

  it("uses a member read as `ns[\"X\"]` or `ns['X']`", () => {
    expect(usesOf(`ns["alpha"]();\nns['beta'];`)).toEqual(["alpha", "beta"]);
  });

  it('uses the member a `spyOn(ns, "X")` names', () => {
    expect(usesOf(`spyOn(ns, "alpha").mockReturnValue(1);\nvi.spyOn(ns, 'beta');`)).toEqual(["alpha", "beta"]);
  });

  it("uses a member read in a type position or a template interpolation", () => {
    expect(usesOf("type T = typeof ns.alpha;\nconst s = `${ns.beta}`;")).toEqual(["alpha", "beta"]);
  });

  it("ignores `ns` in a comment, a string or another object's property", () => {
    expect(usesOf(`// ns is spied below\nconst s = "ns";\nother.ns;\nns.alpha;`)).toEqual(["alpha"]);
  });

  it("uses nothing when the file never reads `ns`", () => {
    expect(usesOf("const x = 1;")).toEqual([]);
  });

  it.each([
    ["passed", "register(ns);"],
    ["spread", "const all = { ...ns };"],
    ["enumerated", "Object.keys(ns);"],
    ["indexed by a computed key", "ns[key];"],
    ["spied with a computed key", "spyOn(ns, key);"],
    ["typed whole", "type T = typeof ns;"],
  ])("falls back to the whole module when `ns` is %s", (_, body) => {
    expect(usesOf(`ns.alpha;\n${body}`)).toEqual(["*"]);
  });
});

function module(path: string, parts: Partial<Omit<ModuleLinks, "path" | "own">> & { own?: readonly string[] } = {}): ModuleLinks {
  return {
    path,
    own: (parts.own ?? []).map((name, index) => ({ name, line: index + 1 })),
    reexports: parts.reexports ?? [],
    stars: parts.stars ?? [],
    uses: parts.uses ?? [],
  };
}

const reexport = (exported: string, imported: string, target: string, line = 1): ModuleLinks["reexports"][number] => ({
  exported,
  imported,
  targets: [target],
  line,
});

function unusedOf(modules: readonly ModuleLinks[], scope: Partial<UnusedExportScope> = {}): [string, string][] {
  const judged = scope.judged ?? new Set(modules.map(({ path }) => path));
  return findUnusedExports(modules, { roots: scope.roots ?? new Set(), judged }).map(({ file, name }) => [file, name]);
}

describe("findUnusedExports() — direct uses and chains", () => {
  it("marks only the name a direct import takes", () => {
    const modules = [module("leaf.ts", { own: ["a", "b"] }), module("user.ts", { uses: [{ name: "a", targets: ["leaf.ts"] }] })];

    expect(unusedOf(modules)).toEqual([["leaf.ts", "b"]]);
  });

  it("marks the leaf through a two-hop re-export chain", () => {
    const modules = [
      module("leaf.ts", { own: ["a"] }),
      module("mid.ts", { reexports: [reexport("a", "a", "leaf.ts")] }),
      module("top.ts", { reexports: [reexport("a", "a", "mid.ts")] }),
      module("user.ts", { uses: [{ name: "a", targets: ["top.ts"] }] }),
    ];

    expect(unusedOf(modules)).toEqual([]);
  });

  it("reports both the barrel and the leaf when nothing imports the chain", () => {
    const modules = [module("leaf.ts", { own: ["a"] }), module("barrel.ts", { reexports: [reexport("a", "a", "leaf.ts")] })];

    expect(unusedOf(modules)).toEqual([
      ["barrel.ts", "a"],
      ["leaf.ts", "a"],
    ]);
  });

  it("marks `a` when an aliased re-export is used as `b`", () => {
    const modules = [
      module("leaf.ts", { own: ["a"] }),
      module("barrel.ts", { reexports: [reexport("b", "a", "leaf.ts")] }),
      module("user.ts", { uses: [{ name: "b", targets: ["barrel.ts"] }] }),
    ];

    expect(unusedOf(modules)).toEqual([]);
  });

  it("forwards a use by name through `export *`", () => {
    const modules = [
      module("leaf.ts", { own: ["a", "b"] }),
      module("barrel.ts", { stars: ["leaf.ts"] }),
      module("user.ts", { uses: [{ name: "a", targets: ["barrel.ts"] }] }),
    ];

    expect(unusedOf(modules)).toEqual([["leaf.ts", "b"]]);
  });

  it("counts a use from a test or a fixture", () => {
    const modules = [module("src/a.ts", { own: ["a"] }), module("src/a.test.ts", { uses: [{ name: "a", targets: ["src/a.ts"] }] })];

    expect(unusedOf(modules)).toEqual([]);
  });

  it("reports an unimported `default`", () => {
    expect(unusedOf([module("a.ts", { own: ["default"] })])).toEqual([["a.ts", "default"]]);
  });
});

describe("findUnusedExports() — whole-module uses and scope", () => {
  it("marks a star target whole when its barrel is marked whole", () => {
    const modules = [module("leaf.ts", { own: ["a", "b"] }), module("barrel.ts", { own: ["c"], stars: ["leaf.ts"] })];

    expect(unusedOf(modules, { roots: new Set(["barrel.ts"]) })).toEqual([]);
  });

  it("marks the target of `export * as ns` whole once `ns` is used", () => {
    const modules = [
      module("leaf.ts", { own: ["a", "b"] }),
      module("barrel.ts", { reexports: [reexport("ns", "*", "leaf.ts")] }),
      module("user.ts", { uses: [{ name: "ns", targets: ["barrel.ts"] }] }),
    ];

    expect(unusedOf(modules)).toEqual([]);
  });

  it("marks every export, through `export *`, on a namespace import or a whole-module use", () => {
    const leaf = module("leaf.ts", { own: ["a"] });
    const barrel = module("barrel.ts", { own: ["b"], stars: ["leaf.ts"] });

    expect(unusedOf([leaf, barrel, module("a.test.ts", { uses: [{ name: "*", targets: ["barrel.ts"] }] })])).toEqual([]);
    expect(unusedOf([leaf, barrel, module("dynamic.ts", { uses: [{ name: "*", targets: ["barrel.ts"] }] })])).toEqual([]);
  });

  it("marks everything a root reaches when nothing imports it", () => {
    const modules = [module("leaf.ts", { own: ["a", "b"] }), module("mod.ts", { reexports: [reexport("a", "a", "leaf.ts")] })];

    expect(unusedOf(modules, { roots: new Set(["mod.ts"]) })).toEqual([["leaf.ts", "b"]]);
  });

  it("terminates on an `export *` cycle", () => {
    const modules = [
      module("a.ts", { own: ["x"], stars: ["b.ts"] }),
      module("b.ts", { own: ["y"], stars: ["a.ts"] }),
      module("user.ts", { uses: [{ name: "z", targets: ["a.ts"] }] }),
    ];

    expect(unusedOf(modules)).toEqual([
      ["a.ts", "x"],
      ["b.ts", "y"],
    ]);
    expect(unusedOf(modules, { roots: new Set(["a.ts"]) })).toEqual([]);
  });

  it("never reports a module it does not judge, and still counts its uses", () => {
    const modules = [module("program/app.ts", { own: ["unused"], uses: [{ name: "a", targets: ["leaf.ts"] }] }), module("leaf.ts", { own: ["a"] })];

    expect(unusedOf(modules, { judged: new Set(["leaf.ts"]) })).toEqual([]);
  });
});

describe("validateUnusedExports()", () => {
  const unused = [{ file: "src/a.ts", name: "a", line: 4 }];

  it("fails an unheld unused export at its file and line", () => {
    const findings = validateUnusedExports(unused, undefined);

    expect(findings.map(({ file, line, message }) => [file, line, message])).toEqual([
      ["src/a.ts", 4, "`a` is exported, but no other module imports it — drop the `export`, or delete it if this file does not use it either"],
    ]);
  });

  it("passes a held one", () => {
    expect(validateUnusedExports(unused, { path: "config/b.json", held: new Map([["src/a.ts", new Set(["a"])]]) })).toEqual([]);
  });

  it("fails a held name that is no longer unused at the baseline, naming its file and name", () => {
    const findings = validateUnusedExports([], { path: "config/b.json", held: new Map([["src/a.ts", new Set(["a"])]]) });

    expect(findings.map(({ file, line, message }) => [file, line, message])).toEqual([
      [
        "config/b.json",
        undefined,
        "holds `a` of `src/a.ts`, which is no longer an unused export — run the `validate-unused-exports` fixer to drop it",
      ],
    ]);
  });

  it("sorts its findings by file, then line", () => {
    const findings = validateUnusedExports(
      [
        { file: "src/b.ts", name: "b", line: 1 },
        { file: "src/a.ts", name: "z", line: 9 },
        { file: "src/a.ts", name: "y", line: 2 },
      ],
      undefined,
    );

    expect(findings.map(({ file, line }) => [file, line])).toEqual([
      ["src/a.ts", 2],
      ["src/a.ts", 9],
      ["src/b.ts", 1],
    ]);
  });
});
