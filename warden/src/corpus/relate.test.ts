import { describe, expect, it } from "bun:test";

import type { Chunk, SourceDoc } from "../types";
import { readHeaderBlock, extractRelations, resolveCitation, resolveDoc } from "./relate";

const SOURCES: SourceDoc[] = [
  { corpus: "canon", tree: "libs", path: "CODE_RULES.md", file: "/c/CODE_RULES.md" },
  { corpus: "canon", tree: "libs", path: "TESTING.md", file: "/c/TESTING.md" },
  { corpus: "project", path: "docs/TESTING.md", file: "/r/docs/TESTING.md" },
];

const DOC = SOURCES[2] as SourceDoc;

const chunk = (id: string, body: string): Chunk => ({ id, section: "1", title: "One", rules: "", prose: body, body, comparable: true });

describe("resolveDoc()", () => {
  it("resolves a spelling that names exactly one document", () => {
    expect(resolveDoc("CODE_RULES.md", SOURCES)).toBe("canon:CODE_RULES.md");
  });

  it("leaves an ambiguous basename unresolved rather than guessing", () => {
    expect(resolveDoc("TESTING.md", SOURCES)).toBeUndefined();
  });

  it("disambiguates by the tree prefix a chunk id already uses", () => {
    expect(resolveDoc("libs/TESTING.md", SOURCES)).toBe("canon:TESTING.md");
  });

  it("resolves a document nobody names to nothing", () => {
    expect(resolveDoc("ABSENT.md", SOURCES)).toBeUndefined();
  });

  it("prefers the citing document's own tree when both trees carry the name", () => {
    const shared: SourceDoc = { corpus: "canon", tree: "shared", path: "TESTING.md", file: "/c/s/TESTING.md" };

    expect(resolveDoc("TESTING.md", [...SOURCES, shared], shared)).toBe("canon:TESTING.md");
  });

  it("falls back to the citing document's corpus, so a cross-tree citation resolves at all", () => {
    const shared: SourceDoc = { corpus: "canon", tree: "shared", path: "AGENT_GUIDE.md", file: "/c/s/AGENT_GUIDE.md" };

    expect(resolveDoc("TESTING.md", [...SOURCES, shared], shared)).toBe("canon:TESTING.md");
  });

  it("still refuses when the citing document's own corpus is the ambiguous one", () => {
    const second: SourceDoc = { corpus: "canon", tree: "libs", path: "sub/TESTING.md", file: "/c/sub/TESTING.md" };

    expect(resolveDoc("TESTING.md", [...SOURCES, second], SOURCES[1])).toBeUndefined();
  });
});

describe("resolveCitation()", () => {
  it("tells a spelling that names nothing apart from one that names several", () => {
    expect(resolveCitation("ABSENT.md", SOURCES)).toEqual({ kind: "none" });
    expect(resolveCitation("TESTING.md", SOURCES)).toEqual({ kind: "ambiguous", ids: ["canon:TESTING.md", "project:docs/TESTING.md"] });
  });

  it("resolves through the citing document's own tree first", () => {
    expect(resolveCitation("TESTING.md", SOURCES, DOC)).toEqual({ kind: "resolved", id: "project:docs/TESTING.md" });
  });

  it("puts the installed library last, behind the canon and this repository's own", () => {
    const library: SourceDoc = { corpus: "dependency", path: "forge/TESTING.md", file: "/n/forge/TESTING.md" };
    const citing: SourceDoc = { corpus: "dependency", path: "forge/OTHER.md", file: "/n/forge/OTHER.md" };

    expect(resolveCitation("TESTING.md", [...SOURCES, library], DOC)).toEqual({ kind: "resolved", id: "project:docs/TESTING.md" });
    expect(resolveCitation("TESTING.md", [...SOURCES, library], citing)).toEqual({ kind: "resolved", id: "dependency:forge/TESTING.md" });
  });
});

describe("resolveCitation() — a citation made from the installed library", () => {
  const README: SourceDoc = { corpus: "dependency", path: "forge/src/ui/README.md", file: "/n/forge/src/ui/README.md" };
  const LIBRARY_DOC: SourceDoc = { corpus: "dependency", path: "forge/ERROR_HANDLING.md", file: "/n/forge/ERROR_HANDLING.md" };
  const CONSUMER_DOC: SourceDoc = { corpus: "project", path: "docs/ERROR_HANDLING.md", file: "/r/docs/ERROR_HANDLING.md" };
  const CANON_DOC: SourceDoc = { corpus: "canon", tree: "shared", path: "ERROR_HANDLING.md", file: "/c/s/ERROR_HANDLING.md" };

  it("never lands on the consumer's same-named document", () => {
    expect(resolveCitation("docs/ERROR_HANDLING.md", [CONSUMER_DOC], README)).toEqual({ kind: "none" });
  });

  it("strips the prefix a relative href left, so the library's own copy matches", () => {
    expect(resolveCitation("docs/ERROR_HANDLING.md", [CONSUMER_DOC, LIBRARY_DOC], README)).toEqual({
      kind: "resolved",
      id: "dependency:forge/ERROR_HANDLING.md",
    });
  });

  it("prefers the library's copy over the canon's when the stripped spelling names both", () => {
    expect(resolveCitation("docs/ERROR_HANDLING.md", [CONSUMER_DOC, LIBRARY_DOC, CANON_DOC], README)).toEqual({
      kind: "resolved",
      id: "dependency:forge/ERROR_HANDLING.md",
    });
  });

  it("still resolves a tree-qualified canon spelling, which needs no stripping", () => {
    const canon: SourceDoc = { corpus: "canon", tree: "apps", path: "WORKERS_PLATFORM.md", file: "/c/a/WORKERS_PLATFORM.md" };

    expect(resolveCitation("apps/WORKERS_PLATFORM.md", [canon], README)).toEqual({ kind: "resolved", id: "canon:WORKERS_PLATFORM.md" });
  });

  it("leaves a citation from this repository's own document alone", () => {
    expect(resolveCitation("docs/TESTING.md", SOURCES, DOC)).toEqual({ kind: "resolved", id: "project:docs/TESTING.md" });
  });

  it("settles a README spelling both corpora carry, per corpus", () => {
    const own: SourceDoc = { corpus: "project", path: "src/ui/README.md", file: "/r/src/ui/README.md" };

    expect(resolveCitation("ui/README.md", [own, README], README)).toEqual({ kind: "resolved", id: "dependency:forge/src/ui/README.md" });
    expect(resolveCitation("ui/README.md", [own, README], DOC)).toEqual({ kind: "resolved", id: "project:src/ui/README.md" });
  });

  it("resolves a bare README.md cited from the canon to the repository's root README", () => {
    const root: SourceDoc = { corpus: "project", path: "README.md", file: "/r/README.md" };

    expect(resolveCitation("README.md", [root], SOURCES[0])).toEqual({ kind: "resolved", id: "project:README.md" });
  });
});

describe("readHeaderBlock()", () => {
  it("takes everything before the first level-2 heading", () => {
    expect(readHeaderBlock("---\ntitle: X\ndefers:\n  - docs/A.md\n---\n\n## 1. One\n\nBody.")).toContain("defers:");
    expect(readHeaderBlock("---\ntitle: X\n---\n\n## 1. One\n\nBody.")).not.toContain("Body.");
  });
});

describe("extractRelations()", () => {
  const deferring = (...paths: string[]): string => `---\ntitle: X\ndefers:\n${paths.map((path) => `  - ${path}`).join("\n")}\n---\n`;

  it("reads a frontmatter `defers:` list into one edge per document it names", () => {
    expect(extractRelations(DOC, [], deferring("warden/canon/libs/CODE_RULES.md", "docs/TESTING.md"), SOURCES)).toEqual([
      { from: "project:docs/TESTING.md", kind: "defers", raw: "libs/CODE_RULES.md", to: "canon:CODE_RULES.md" },
      { from: "project:docs/TESTING.md", kind: "defers", raw: "docs/TESTING.md", to: "project:docs/TESTING.md" },
    ]);
  });

  it("declares no edge for a non-markdown path, and one for two spellings of the same document", () => {
    expect(extractRelations(DOC, [], deferring("package.json", "warden/canon/libs/CODE_RULES.md", "libs/CODE_RULES.md"), SOURCES)).toEqual([
      { from: "project:docs/TESTING.md", kind: "defers", raw: "libs/CODE_RULES.md", to: "canon:CODE_RULES.md" },
    ]);
  });

  it("keeps a deferral naming no indexed document with its spelling, so it is reported unresolved", () => {
    expect(extractRelations(DOC, [], deferring("docs/ABSENT.md"), SOURCES)).toEqual([
      { from: "project:docs/TESTING.md", kind: "defers", raw: "docs/ABSENT.md" },
    ]);
  });

  it("reads no deferral out of a blockquote", () => {
    expect(extractRelations(DOC, [], "> Defers to: [`CODE_RULES.md`](./CODE_RULES.md) §5c for the budget.", SOURCES)).toEqual([]);
  });

  it("resolves a reference-style citation through its definition, not through the bare link text", () => {
    const body = "The budget is [`CODE_RULES.md`][cr-5c] §5c.";
    const definitions = new Map([["cr-5c", "../warden/canon/libs/CODE_RULES.md#5c-the-comment-budget"]]);

    expect(extractRelations(DOC, [chunk("project:docs/TESTING.md#1", body)], "", SOURCES, undefined, definitions)).toEqual([
      { from: "project:docs/TESTING.md#1", kind: "cites", raw: "libs/CODE_RULES.md §5c", to: "canon:CODE_RULES.md#5c" },
    ]);
  });

  it("resolves a deferral naming a namespace README of the installed library", () => {
    const readme: SourceDoc = { corpus: "dependency", path: "forge/src/ui/README.md", file: "/n/forge/src/ui/README.md" };
    const citing: SourceDoc = { corpus: "dependency", path: "forge/UI_SSR_COMPONENTS.md", file: "/n/forge/UI_SSR_COMPONENTS.md" };

    expect(extractRelations(citing, [], deferring("src/ui/README.md"), [readme])).toEqual([
      { from: "dependency:forge/UI_SSR_COMPONENTS.md", kind: "defers", raw: "src/ui/README.md", to: "dependency:forge/src/ui/README.md" },
    ]);
  });

  it("resolves a repository-relative README path past a README that shares its last two segments", () => {
    const library: SourceDoc = { corpus: "project", path: "src/auth/README.md", file: "/r/src/auth/README.md" };
    const tooling: SourceDoc = { corpus: "project", path: "src/tooling/auth/README.md", file: "/r/src/tooling/auth/README.md" };
    const citing: SourceDoc = { corpus: "project", path: "docs/AUTH_FLOWS.md", file: "/r/docs/AUTH_FLOWS.md" };

    expect(extractRelations(citing, [], deferring("src/auth/README.md"), [library, tooling])).toEqual([
      { from: "project:docs/AUTH_FLOWS.md", kind: "defers", raw: "src/auth/README.md", to: "project:src/auth/README.md" },
    ]);
  });

  it("carries the candidates of a deferral two documents match, so the collision is reported rather than lost", () => {
    const library: SourceDoc = { corpus: "project", path: "src/auth/README.md", file: "/r/src/auth/README.md" };
    const tooling: SourceDoc = { corpus: "project", path: "src/tooling/auth/README.md", file: "/r/src/tooling/auth/README.md" };

    expect(extractRelations(DOC, [], deferring("auth/README.md"), [library, tooling])).toEqual([
      {
        from: "project:docs/TESTING.md",
        kind: "defers",
        raw: "auth/README.md",
        ambiguous: ["project:src/auth/README.md", "project:src/tooling/auth/README.md"],
      },
    ]);
  });

  it("resolves a `warden/canon/` deferral from the installed library's document to the consumer's installed canon", () => {
    const canon: SourceDoc = { corpus: "canon", tree: "shared", path: "AGENT_GUIDE.md", file: "/n/forge/warden/canon/shared/AGENT_GUIDE.md" };
    const citing: SourceDoc = { corpus: "dependency", path: "forge/NAMESPACES.md", file: "/n/forge/docs/NAMESPACES.md" };
    const header =
      "---\ntitle: X\ndefers:\n  - warden/canon/shared/AGENT_GUIDE.md\n  - node_modules/@y-core/forge/warden/canon/shared/AGENT_GUIDE.md\n---\n";

    expect(extractRelations(citing, [], header, [canon])).toEqual([
      { from: "dependency:forge/NAMESPACES.md", kind: "defers", raw: "shared/AGENT_GUIDE.md", to: "canon:AGENT_GUIDE.md" },
    ]);
  });

  it("reads a §N after an inline link whose destination carries an anchor", () => {
    const chunks = [chunk("project:docs/TESTING.md#1", "See [`CODE_RULES.md`](./CODE_RULES.md#5c-the-budget) §5c.")];

    expect(extractRelations(DOC, chunks, "", SOURCES)).toEqual([
      { from: "project:docs/TESTING.md#1", kind: "cites", raw: "CODE_RULES.md §5c", to: "canon:CODE_RULES.md#5c" },
    ]);
  });

  it("reads a §N citation in a chunk into an edge on that section", () => {
    const chunks = [chunk("project:docs/TESTING.md#1", "See `CODE_RULES.md` §5c for the rule.")];

    expect(extractRelations(DOC, chunks, "", SOURCES)).toEqual([
      { from: "project:docs/TESTING.md#1", kind: "cites", raw: "CODE_RULES.md §5c", to: "canon:CODE_RULES.md#5c" },
    ]);
  });

  it("keeps an unresolvable citation with its raw spelling rather than dropping it", () => {
    const chunks = [chunk("project:docs/TESTING.md#1", "See `ABSENT.md` §1.")];

    expect(extractRelations(DOC, chunks, "", SOURCES)).toEqual([{ from: "project:docs/TESTING.md#1", kind: "cites", raw: "ABSENT.md §1" }]);
  });

  it("emits one edge for a citation a section repeats", () => {
    const chunks = [chunk("project:docs/TESTING.md#1", "`CODE_RULES.md` §5c, and again `CODE_RULES.md` §5c.")];

    expect(extractRelations(DOC, chunks, "", SOURCES)).toHaveLength(1);
  });
});

describe("resolveDoc() — a filename two corpora share", () => {
  it("settles the collision by the citing document, not by discovery order", () => {
    expect(resolveDoc("TESTING.md", SOURCES, DOC)).toBe("project:docs/TESTING.md");
    expect(resolveDoc("TESTING.md", SOURCES)).toBeUndefined();
  });
});

describe("extractRelations() — the governs edges", () => {
  const govern = (body: string) =>
    extractRelations(DOC, [chunk("project:docs/TESTING.md#1", body)], "", SOURCES, "@y-core/forge").filter((r) => r.kind === "governs");

  it("emits nothing without a package name, so the parameter is honestly optional", () => {
    const body = "Every HTTP output concern goes to `@y-core/forge/http`.";

    expect(extractRelations(DOC, [chunk("project:docs/TESTING.md#1", body)], "", SOURCES)).toEqual([]);
  });

  it("binds a subpath a section's prose names, targeting a non-null `code:` id", () => {
    expect(govern("Every HTTP output concern goes to `@y-core/forge/http`.")).toEqual([
      { from: "project:docs/TESTING.md#1", kind: "governs", to: "code:./http", raw: "@y-core/forge/http" },
    ]);
  });

  it("skips a table row, because a row lists a subpath and only prose binds it", () => {
    expect(govern("| `@y-core/forge/http` | `src/http/mod.ts` | response builders |")).toEqual([]);
  });

  it("binds once when one section names a subpath in prose and again in a row", () => {
    const body = ["| `@y-core/forge/http` | `src/http/mod.ts` |", "", "HTTP output belongs in `@y-core/forge/http`."].join("\n");

    expect(govern(body).map((relation) => relation.to)).toEqual(["code:./http"]);
  });

  it("binds each distinct subpath a section names once, in the order the prose names them", () => {
    const body = "`@y-core/forge/http` renders; `@y-core/forge/result` carries the outcome; `@y-core/forge/http` again.";

    expect(govern(body).map((relation) => relation.to)).toEqual(["code:./http", "code:./result"]);
  });

  it("scopes the edge to the chunk, so a citation in one section never binds another", () => {
    const chunks = [chunk("project:docs/TESTING.md#1", "Use `@y-core/forge/http`."), chunk("project:docs/TESTING.md#2", "No subpath here.")];
    const edges = extractRelations(DOC, chunks, "", SOURCES, "@y-core/forge").filter((relation) => relation.kind === "governs");

    expect(edges.map((relation) => relation.from)).toEqual(["project:docs/TESTING.md#1"]);
  });
});
