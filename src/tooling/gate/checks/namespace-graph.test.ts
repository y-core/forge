import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { createFailure } from "../finding";
import { gateFixtureRoot } from "./gate.fixture";
import { checkNamespaceGraph, findNamespaces, validateNoEnumeration, validateNoValueCycles } from "./namespace-graph";
import type { DeclaredGraph, EdgeKind, ExportsMap } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(...args: Parameters<typeof gateFixtureRoot>): string {
  const root = gateFixtureRoot(...args);
  roots.push(root);
  return root;
}

const DOC = "docs/NAMESPACES.md";

const EXPORTS: ExportsMap = { "./alpha": "./src/alpha/mod.ts", "./beta": "./src/beta/mod.ts" };

const EMPTY_GRAPH: DeclaredGraph = { primitives: [], leaf: [], edges: {} };

describe("findNamespaces() — the namespace set is derived, never listed", () => {
  it("takes the directory of every mod.ts the exports map names", () => {
    const map = { ".": "./src/app/mod.ts", "./http": "./src/http/mod.ts" };

    expect(findNamespaces(map)).toEqual(["app", "http"]);
  });

  it("attributes a sub-namespace separately from its parent", () => {
    const map = { "./storage/db": "./src/storage/db/mod.ts", "./storage/kv": "./src/storage/kv/mod.ts" };

    expect(findNamespaces(map)).toEqual(["storage/db", "storage/kv"]);
  });

  it("includes a sealed-internal barrel that owns no subpath at all", () => {
    const map = { "./http": "./src/http/mod.ts" };

    expect(findNamespaces(map, ["src/crypto/primitives/mod.ts"])).toEqual(["crypto/primitives", "http"]);
  });

  it("ignores an exports entry that is not a barrel", () => {
    const map = { "./css": "./src/ui/assets/css/forge.css", "./http": "./src/http/mod.ts" };

    expect(findNamespaces(map)).toEqual(["http"]);
  });

  it("honors a source root other than src/", () => {
    const map = { "./http": "./lib/http/mod.ts" };

    expect(findNamespaces(map, [], "lib")).toEqual(["http"]);
  });

  it("resolves a target written without the leading ./", () => {
    expect(findNamespaces({ "./http": "src/http/mod.ts" })).toEqual(["http"]);
  });
});

describe("validateNoValueCycles()", () => {
  const edges = (value: Record<string, Record<string, EdgeKind>>) => value;

  it("passes a pair whose one direction is type-only", () => {
    expect(validateNoValueCycles(edges({ logging: { "storage/kv": "type" }, "storage/kv": { logging: "value" } }))).toEqual([]);
  });

  it("fails a pair carrying a value edge in both directions", () => {
    const findings = validateNoValueCycles(edges({ a: { b: "value" }, b: { a: "value" } }));

    expect(findings).toHaveLength(1);
    expect(findings[0]?.level).toBe("fail");
    expect(findings[0]?.message).toContain("`a` → `b` → `a` is a cycle of `value` edges");
  });

  it("reports an offending pair once, naming the alphabetically first namespace first", () => {
    const findings = validateNoValueCycles(edges({ zed: { alpha: "value" }, alpha: { zed: "value" } }));

    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe("edges alpha → zed → alpha");
  });

  it("passes a graph with no mutual naming at all", () => {
    expect(validateNoValueCycles(edges({ a: { b: "value" }, b: { c: "value" } }))).toEqual([]);
  });

  const threeCycleListings = [
    { listedFirst: "a", graph: edges({ a: { b: "value" }, b: { c: "value" }, c: { a: "value" } }) },
    { listedFirst: "b", graph: edges({ b: { c: "value" }, c: { a: "value" }, a: { b: "value" } }) },
    { listedFirst: "c", graph: edges({ c: { a: "value" }, a: { b: "value" }, b: { c: "value" } }) },
  ];

  for (const { listedFirst, graph } of threeCycleListings) {
    it(`reports a three-namespace value cycle once, from its alphabetically first namespace, when ${listedFirst} is listed first`, () => {
      const findings = validateNoValueCycles(graph);

      expect(findings.map((finding) => [finding.level, finding.file])).toEqual([["fail", "edges a → b → c → a"]]);
      expect(findings[0]?.message).toContain("`a` → `b` → `c` → `a` is a cycle of `value` edges");
    });
  }

  it("passes a three-namespace cycle in which one edge is type-only", () => {
    expect(validateNoValueCycles(edges({ a: { b: "value" }, b: { c: "type" }, c: { a: "value" } }))).toEqual([]);
  });
});

describe("validateNoEnumeration()", () => {
  const NS = ["alpha", "beta"];

  it("reports nothing for a document carrying no enumeration, with no headings needed", () => {
    expect(validateNoEnumeration(["Prose only.", "| Concern | Home |", "| CSRF | `form` |"], DOC, NS)).toEqual([]);
  });

  it("names a returned `Namespace | Composes` table at its own line", () => {
    const lines = ["Prose.", "| Subpath | Barrel |", "Prose.", "| Namespace | Composes |", ""];
    const findings = validateNoEnumeration(lines, DOC, NS);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe(DOC);
    expect(findings[0]?.line).toBe(4);
    expect(findings[0]?.message).toContain("the `| Namespace | Composes |` table is back");
  });

  it("names a returned namespace catalog at the row that names a namespace", () => {
    const findings = validateNoEnumeration(["Prose.", "| Subpath | Barrel |", "| `./alpha` | `src/alpha/mod.ts` |"], DOC, NS);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe(DOC);
    expect(findings[0]?.line).toBe(3);
    expect(findings[0]?.message).toContain("a namespace catalog is back");
  });

  it("names a returned classification column at its own line", () => {
    const findings = validateNoEnumeration(["Prose.", "| Subpath | Category |"], DOC, NS);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.line).toBe(2);
    expect(findings[0]?.message).toContain("the catalog's classification column is back");
  });
});

describe("checkNamespaceGraph() — the vacuity refusal", () => {
  it("refuses an exports map that derives no namespace at all", () => {
    const result = checkNamespaceGraph({ root: ".", exports: {}, graph: { primitives: [], leaf: [], edges: {} } });

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      createFailure("`src` resolved no namespace from the export map — refusing to report a green namespace-graph gate that scanned nothing"),
    ]);
    expect(result.summary).toBe("");
  });

  it("refuses a walk that matched no source, even where the export map names namespaces", () => {
    const root = fixtureRoot({ "src/alpha/README.md": "# alpha\n", "README.md": "# forge\n" });
    const result = checkNamespaceGraph({ root, exports: EXPORTS, graph: EMPTY_GRAPH });

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      createFailure("`src` matched no source — refusing to report a green namespace-graph gate that scanned nothing"),
    ]);
    expect(result.summary).toBe("");
  });
});

describe("checkNamespaceGraph() — the walk over a tree carrying a real violation", () => {
  it("reports an undeclared cross-namespace edge against the importing file and its specifier's line", () => {
    const root = fixtureRoot({
      "src/alpha/mod.ts": 'export { a } from "./a";\n',
      "src/alpha/a.ts": ["export const a = 1;", 'import { b } from "../beta/b";', "export const c = b;"].join("\n"),
      "src/beta/mod.ts": 'export { b } from "./b";\n',
      "src/beta/b.ts": "export const b = 2;\n",
    });

    const result = checkNamespaceGraph({ root, exports: EXPORTS, graph: EMPTY_GRAPH });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([["src/alpha/a.ts", 2]]);
    expect(result.findings[0]?.message).toContain("`alpha` imports `beta` but `EDGES` declares no such edge");
  });

  it("reports the same undeclared edge in a tree whose `sourceDir` is not `src`", () => {
    const root = fixtureRoot({
      "lib/alpha/mod.ts": 'export { a } from "./a";\n',
      "lib/alpha/a.ts": ["export const a = 1;", 'import { b } from "../beta/b";', "export const c = b;"].join("\n"),
      "lib/beta/mod.ts": 'export { b } from "./b";\n',
      "lib/beta/b.ts": "export const b = 2;\n",
    });
    const exports: ExportsMap = { "./alpha": "./lib/alpha/mod.ts", "./beta": "./lib/beta/mod.ts" };

    const result = checkNamespaceGraph({ root, exports, graph: EMPTY_GRAPH, sourceDir: "lib" });

    expect([result.ok, result.findings.map((finding) => [finding.file, finding.line, finding.message])]).toEqual([
      false,
      [
        [
          "lib/alpha/a.ts",
          2,
          '`alpha` imports `beta` but `EDGES` declares no such edge — add `"beta": "value"` to `EDGES["alpha"]`, or remove the import',
        ],
      ],
    ]);
  });

  const ALIASED = {
    "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@beta/*": ["./src/beta/*"] } } }),
    "src/alpha/mod.ts": 'export { a } from "./a";\n',
    "src/alpha/a.ts": ["export const a = 1;", 'import { b } from "@beta/b";', "export const c = b;"].join("\n"),
    "src/beta/mod.ts": 'export { b } from "./b";\n',
    "src/beta/b.ts": "export const b = 2;\n",
  };

  it("reports an undeclared edge made through a tsconfig `paths` alias, at the aliased import's line", () => {
    const result = checkNamespaceGraph({ root: fixtureRoot(ALIASED), exports: EXPORTS, graph: EMPTY_GRAPH });

    expect([result.ok, result.findings.map((finding) => [finding.file, finding.line, finding.message])]).toEqual([
      false,
      [
        [
          "src/alpha/a.ts",
          2,
          '`alpha` imports `beta` but `EDGES` declares no such edge — add `"beta": "value"` to `EDGES["alpha"]`, or remove the import',
        ],
      ],
    ]);
  });

  it("passes the aliased tree once the edge is declared", () => {
    const result = checkNamespaceGraph({
      root: fixtureRoot(ALIASED),
      exports: EXPORTS,
      graph: { primitives: [], leaf: [], edges: { alpha: { beta: "value" } } },
    });

    expect([result.ok, result.findings]).toEqual([true, []]);
  });

  it("fails on a tsconfig.json that does not parse, since an alias it hides cannot be judged", () => {
    const result = checkNamespaceGraph({
      root: fixtureRoot({ ...ALIASED, "tsconfig.json": '{ "compilerOptions": ' }),
      exports: EXPORTS,
      graph: EMPTY_GRAPH,
    });
    const prefix = "`tsconfig.json` does not parse as JSONC";

    expect([result.ok, result.findings.map((finding) => [finding.file, finding.message.slice(0, prefix.length), finding.detail])]).toEqual([
      false,
      [["tsconfig.json", prefix, ["an alias the gate cannot read may hide a cross-namespace edge unseen"]]],
    ]);
  });

  it("passes the same tree once the edge is declared with the kind the import has", () => {
    const root = fixtureRoot({
      "src/alpha/mod.ts": 'export { a } from "./a";\n',
      "src/alpha/a.ts": 'import { b } from "../beta/b";\nexport const a = b;\n',
      "src/beta/mod.ts": 'export { b } from "./b";\n',
      "src/beta/b.ts": "export const b = 2;\n",
    });

    const result = checkNamespaceGraph({ root, exports: EXPORTS, graph: { primitives: [], leaf: [], edges: { alpha: { beta: "value" } } } });

    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("fails a leaf reaching another namespace by the package's own name", () => {
    const root = fixtureRoot({
      "src/alpha/mod.ts": 'import { b } from "@y-core/forge/beta";\nexport const a = b;\n',
      "src/beta/mod.ts": "export const b = 2;\n",
    });

    const result = checkNamespaceGraph({
      root,
      packageName: "@y-core/forge",
      exports: EXPORTS,
      graph: { primitives: [], leaf: ["alpha"], edges: { alpha: { beta: "value" } } },
    });

    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([["src/alpha/mod.ts", 1]]);
    expect(result.findings[0]?.message).toContain("`alpha` is declared leaf in `LEAF` but imports `beta`");
  });

  it("finds a violating file nested below the namespace directory, so the walk must recurse", () => {
    const root = fixtureRoot({
      "src/alpha/mod.ts": "export const m = 1;\n",
      "src/alpha/deep/nested/a.ts": 'import { b } from "../../../beta/b";\nexport const a = b;\n',
      "src/beta/mod.ts": "export const m = 2;\n",
      "src/beta/b.ts": "export const b = 2;\n",
    });

    const result = checkNamespaceGraph({ root, exports: EXPORTS, graph: EMPTY_GRAPH });

    expect(result.findings.map((finding) => finding.file)).toEqual(["src/alpha/deep/nested/a.ts"]);
  });

  it("raises no edge for the same import written in a test file, which ships to nobody", () => {
    const root = fixtureRoot({
      "src/alpha/mod.ts": "export const m = 1;\n",
      "src/alpha/a.test.ts": 'import { b } from "../beta/b";\nexport const a = b;\n',
      "src/beta/mod.ts": "export const m = 2;\n",
      "src/beta/b.ts": "export const b = 2;\n",
    });

    expect(checkNamespaceGraph({ root, exports: EXPORTS, graph: EMPTY_GRAPH }).findings).toEqual([]);
  });
});

describe("checkNamespaceGraph() — a declared primitive whose directory holds no barrel", () => {
  const tree = {
    "src/alpha/mod.ts": 'export { a } from "./a";\n',
    "src/alpha/a.ts": 'import { p } from "../prim/p";\nexport const a = p;\n',
    "src/beta/mod.ts": 'export { b } from "./b";\n',
    "src/beta/b.ts": "export const b = 2;\n",
    "src/prim/p.ts": 'import { b } from "../beta/b";\n\nexport const p = b;\n',
  };
  const graph: DeclaredGraph = { primitives: ["prim"], leaf: [], edges: {} };

  it("counts the primitive as a namespace, so an import into it is no edge and an import out of it breaks closure", () => {
    const result = checkNamespaceGraph({ root: fixtureRoot(tree), exports: EXPORTS, graph });

    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([["src/prim/p.ts", 1]]);
    expect(result.findings[0]?.message).toContain("`prim` is a foundational primitive in `PRIMITIVES` but imports `beta`");
  });

  it("adds no namespace for a declared primitive whose directory is absent", () => {
    const withoutPrimitive = {
      "src/alpha/mod.ts": tree["src/alpha/mod.ts"],
      "src/alpha/a.ts": 'import { b } from "../beta/b";\nexport const a = b;\n',
      "src/beta/mod.ts": tree["src/beta/mod.ts"],
      "src/beta/b.ts": tree["src/beta/b.ts"],
    };

    const declared = checkNamespaceGraph({ root: fixtureRoot(withoutPrimitive), exports: EXPORTS, graph }).findings;
    const undeclared = checkNamespaceGraph({ root: fixtureRoot(withoutPrimitive), exports: EXPORTS, graph: EMPTY_GRAPH }).findings;

    expect(declared).toEqual(undeclared);
    expect(declared.map((finding) => [finding.file, finding.line])).toEqual([["src/alpha/a.ts", 1]]);
  });
});

describe("checkNamespaceGraph() — what no namespace owns", () => {
  const tree = {
    "src/alpha/mod.ts": 'import "../shared/s";\n',
    "src/shared/s.ts": 'import "../beta/mod";\n',
    "src/beta/mod.ts": "export const b = 1;\n",
  };
  const UNOWNED = "no namespace owns this file, so an edge through it is unseen — move it into a namespace, or list it in `ownerless`";
  const judge = (ownerless?: readonly string[], graph: DeclaredGraph = EMPTY_GRAPH) =>
    checkNamespaceGraph({ root: fixtureRoot(tree), exports: EXPORTS, graph, ...(ownerless === undefined ? {} : { ownerless }) }).findings;

  it("fails a module two namespaces reach each other through, until `ownerless` lists it", () => {
    expect(judge()).toEqual([createFailure(UNOWNED, { file: "src/shared/s.ts" })]);
    expect(judge(["src/shared/s.ts"])).toEqual([]);
  });

  it("fails an `ownerless` entry a namespace owns, and one that names no file", () => {
    expect(judge(["src/shared/s.ts", "src/beta/mod.ts", "src/gone.ts"])).toEqual([
      createFailure("`ownerless` lists `src/beta/mod.ts`, which is no source file without a namespace — delete the entry"),
      createFailure("`ownerless` lists `src/gone.ts`, which is no source file without a namespace — delete the entry"),
    ]);
  });

  it("fails a declared leaf that names no namespace", () => {
    expect(judge(["src/shared/s.ts"], { primitives: [], leaf: ["alpha", "nope"], edges: {} }).map((finding) => finding.message)).toEqual([
      "`LEAF` declares `nope`, which owns no `mod.ts` export subpath — remove it, or give `nope` a subpath in `package.json` `exports`",
    ]);
  });
});

describe("checkNamespaceGraph() — a declared edge no source makes", () => {
  const BARRELS = {
    "src/alpha/mod.ts": "export const a = 1;\n",
    "src/beta/mod.ts": "export const b = 2;\n",
    "src/prim/p.ts": "export const p = 3;\n",
  };

  for (const { name, files, edges, message } of [
    {
      name: "an edge no file imports",
      files: {},
      edges: { alpha: { beta: "value" as const } },
      message: '`EDGES` declares `alpha` → `beta` but no non-test source file imports it — remove `"beta"` from `EDGES["alpha"]`',
    },
    {
      name: "an edge only a test file imports",
      files: { "src/alpha/a.test.ts": 'import { b } from "../beta/mod";\nexport const a = b;\n' },
      edges: { alpha: { beta: "value" as const } },
      message: '`EDGES` declares `alpha` → `beta` but no non-test source file imports it — remove `"beta"` from `EDGES["alpha"]`',
    },
    {
      name: "an edge into a primitive, even one a source file imports",
      files: { "src/alpha/x.ts": 'import { p } from "../prim/p";\nexport const x = p;\n' },
      edges: { alpha: { prim: "value" as const } },
      message:
        '`EDGES` declares `alpha` → `prim` but `prim` is a foundational primitive in `PRIMITIVES`, and an import of one is not an edge — remove `"prim"` from `EDGES["alpha"]`',
    },
  ]) {
    it(`fails ${name}, naming the edge to remove`, () => {
      const result = checkNamespaceGraph({
        root: fixtureRoot({ ...BARRELS, ...files }),
        exports: EXPORTS,
        graph: { primitives: ["prim"], leaf: [], edges },
      });

      expect([result.ok, result.findings, result.summary]).toEqual([
        false,
        [{ level: "fail", message, file: "edges" }],
        "3 namespaces, 1 declared edges — the imports and the declaration disagree once.",
      ]);
    });
  }

  it("claims every import matches only once no edge is left over", () => {
    const result = checkNamespaceGraph({
      root: fixtureRoot({ ...BARRELS, "src/alpha/x.ts": 'import { b } from "../beta/mod";\nexport const x = b;\n' }),
      exports: EXPORTS,
      graph: { primitives: ["prim"], leaf: [], edges: { alpha: { beta: "value" } } },
    });

    expect([result.ok, result.summary]).toEqual([true, "3 namespaces, 1 declared edges — every import matches the declaration."]);
  });
});

describe("checkNamespaceGraph() — an edge reached through the `imports` map", () => {
  it("reports an undeclared edge a `#` specifier reaches, against the importing file and its line", () => {
    const root = fixtureRoot({
      "package.json": JSON.stringify({ imports: { "#beta/*": "./src/beta/*.ts" } }),
      "src/alpha/mod.ts": "export const m = 1;\n",
      "src/alpha/a.ts": 'export const a = 1;\nimport { b } from "#beta/b";\nexport const c = b;\n',
      "src/beta/mod.ts": "export const m = 2;\n",
      "src/beta/b.ts": "export const b = 2;\n",
    });

    const result = checkNamespaceGraph({ root, exports: EXPORTS, graph: EMPTY_GRAPH });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([["src/alpha/a.ts", 2]]);
    expect(result.findings[0]?.message).toContain("`alpha` imports `beta` but `EDGES` declares no such edge");
  });

  it("reports an edge only a condition the deployed bundle never sets reaches, since an edge in any build is an edge", () => {
    const root = fixtureRoot({
      "package.json": JSON.stringify({ imports: { "#relax/b": { "forge-dev": "./src/beta/b.dev.ts", default: "./src/alpha/b.ts" } } }),
      "src/alpha/mod.ts": "export const m = 1;\n",
      "src/alpha/a.ts": 'import { b } from "#relax/b";\nexport const a = b;\n',
      "src/alpha/b.ts": "export const b = 0;\n",
      "src/beta/mod.ts": "export const m = 2;\n",
      "src/beta/b.dev.ts": "export const b = 2;\n",
    });

    const result = checkNamespaceGraph({ root, exports: EXPORTS, graph: EMPTY_GRAPH });

    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([["src/alpha/a.ts", 1]]);
  });

  it("raises no edge for a `#` specifier the manifest does not map", () => {
    const root = fixtureRoot({
      "package.json": JSON.stringify({ imports: { "#beta/*": "./src/beta/*.ts" } }),
      "src/alpha/mod.ts": 'import { x } from "#gamma/x";\nexport const m = x;\n',
      "src/beta/mod.ts": "export const m = 2;\n",
    });

    expect(checkNamespaceGraph({ root, exports: EXPORTS, graph: EMPTY_GRAPH }).findings).toEqual([]);
  });
});

describe("checkNamespaceGraph() — an edge narrowed to named files of its target", () => {
  const files = {
    "src/alpha/mod.ts": "export const m = 1;\n",
    "src/alpha/a.ts": 'export const a = 1;\nimport { b } from "../beta/mod.ts";\nexport const c = b;\n',
    "src/beta/mod.ts": 'export { b } from "./b";\n',
    "src/beta/b.ts": "export const b = 2;\n",
  };
  const edges: DeclaredGraph["edges"] = { alpha: { beta: "value" } };

  it("fails an import of the target's barrel, against the importing file and its line", () => {
    const root = fixtureRoot(files);
    const result = checkNamespaceGraph({
      root,
      exports: EXPORTS,
      graph: { primitives: [], leaf: [], edges, modules: { alpha: { beta: ["src/beta/b.ts"] } } },
    });

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      createFailure(
        "`alpha` imports `src/beta/mod`, but `EDGE_MODULES` admits `alpha` into `beta` only through `src/beta/b.ts` — import from it, or name the module there",
        { file: "src/alpha/a.ts", line: 2 },
      ),
    ]);
  });

  it("passes the same tree once the narrowing admits the barrel", () => {
    const root = fixtureRoot(files);
    const result = checkNamespaceGraph({
      root,
      exports: EXPORTS,
      graph: { primitives: [], leaf: [], edges, modules: { alpha: { beta: ["src/beta/mod.ts"] } } },
    });

    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
  });
});

describe("checkNamespaceGraph() — the document guarded against a returning catalog", () => {
  const tree = (doc: string) =>
    fixtureRoot({ "src/alpha/mod.ts": "export const m = 1;\n", "src/beta/mod.ts": "export const m = 2;\n", [DOC]: doc });

  it("fails a document whose table names a namespace's barrel, at that row", () => {
    const root = tree("# Namespaces\n\n| Barrel |\n| `src/alpha/mod.ts` |\n");
    const result = checkNamespaceGraph({ root, exports: EXPORTS, graph: EMPTY_GRAPH, enumerationDoc: DOC });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([[DOC, 4]]);
  });

  it("passes the same document once the barrel is named in prose", () => {
    const root = tree("# Namespaces\n\nThe barrel is `src/alpha/mod.ts`.\n");

    expect(checkNamespaceGraph({ root, exports: EXPORTS, graph: EMPTY_GRAPH, enumerationDoc: DOC }).findings).toEqual([]);
  });
});

describe("checkNamespaceGraph() — inputs it cannot read", () => {
  const SOURCES = { "src/alpha/mod.ts": "export const m = 1;\n", "src/beta/mod.ts": "export const m = 2;\n" };

  it("fails a classification document that is missing, rather than guarding nothing", () => {
    const result = checkNamespaceGraph({ root: fixtureRoot(SOURCES), exports: EXPORTS, graph: EMPTY_GRAPH, enumerationDoc: DOC });

    expect([result.ok, result.findings]).toEqual([
      false,
      [createFailure("the classification document is missing — this check has nothing to guard", { file: DOC })],
    ]);
  });

  it("fails a `package.json` whose `imports` it cannot read, since a `#` specifier could hide an edge", () => {
    const root = fixtureRoot({ ...SOURCES, "package.json": '{ "imports": [] }' });
    const result = checkNamespaceGraph({ root, exports: EXPORTS, graph: EMPTY_GRAPH });

    expect([result.ok, result.findings]).toEqual([
      false,
      [
        createFailure("`package.json` declares an `imports` that is not an object", {
          file: "package.json",
          detail: ["an `imports` entry the gate cannot read may hide a cross-namespace edge unseen"],
        }),
      ],
    ]);
  });
});
