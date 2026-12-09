import { describe, expect, it } from "bun:test";

import type { SourceDoc } from "../types";
import { chunkDocument, extractProse, extractRuleClauses, parseFrontmatter } from "./chunk";

const DOC: SourceDoc = { corpus: "canon", tree: "libs", path: "CODE_RULES.md", file: "/nowhere/CODE_RULES.md" };

const SOURCE = [
  "---",
  "title: Code Rules",
  'description: "Six rules every source file obeys."',
  "---",
  "",
  "# Code Rules",
  "",
  "## 0. Quick Reference",
  "",
  "- §1 Zero Global State: why an isolate makes it unsafe",
  "- §1a No Module-Level Mutable Variables: the rule itself",
  "- §2 Explicit Errors: return failures",
  "",
  "## 1. Zero Global State",
  "",
  "The lead paragraph, which the parent keeps.",
  "",
  "### 1a. No Module-Level Mutable Variables",
  "",
  "**A module-level `let` outlives the request.** See [`BOUNDARIES.md`](./BOUNDARIES.md) §1.",
  "",
  "```ts",
  "let counter = 0;",
  "```",
  "",
  "## 2. Explicit Errors",
  "",
  "**Return failures, never throw them.**",
  "",
].join("\n");

describe("parseFrontmatter()", () => {
  it("reads the two fields, quotes stripped", () => {
    expect(parseFrontmatter(SOURCE)).toEqual({ title: "Code Rules", description: "Six rules every source file obeys." });
  });

  it("returns empties for a document carrying none", () => {
    expect(parseFrontmatter("# Title\n")).toEqual({ title: "", description: "" });
  });
});

describe("extractRuleClauses()", () => {
  it("collects the bolded clauses", () => {
    expect(extractRuleClauses(["**One rule.** Prose.", "And **another**."])).toBe("One rule. another");
  });
});

describe("extractProse()", () => {
  it("flattens an inline and a reference link to its text, and drops a definition line", () => {
    expect(extractProse(["See [`BOUNDARIES.md`](./BOUNDARIES.md) §1 and [the guide][ag].", "", "[ag]: ./AGENT_GUIDE.md"])).toBe(
      "See `BOUNDARIES.md` §1 and the guide.",
    );
  });
});

describe("chunkDocument()", () => {
  const chunks = chunkDocument(DOC, SOURCE);

  it("never emits the Quick Reference as a chunk, which maps the document rather than being a section of it", () => {
    expect(chunks.map((chunk) => chunk.section)).toEqual(["1", "1a", "2"]);
  });

  it("gives every chunk the id a citation already spells", () => {
    expect(chunks.map((chunk) => chunk.id)).toEqual(["canon:CODE_RULES.md#1", "canon:CODE_RULES.md#1a", "canon:CODE_RULES.md#2"]);
  });

  it("chunks at the leaf: a parent keeps its lead paragraph and nothing of its children", () => {
    expect(chunks[0]?.body).toBe("The lead paragraph, which the parent keeps.");
    expect(chunks[0]?.body).not.toContain("module-level");
  });

  it("redistributes the Quick Reference line into the section it names", () => {
    expect(chunks[1]?.gloss).toBe("No Module-Level Mutable Variables: the rule itself");
  });

  it("keeps the fence in `body` and strips it from the prose the duplicates check compares", () => {
    expect(chunks[1]?.body).toContain("let counter = 0;");
    expect(chunks[1]?.prose).not.toContain("let counter = 0;");
  });

  it("lifts the bolded clause into its own field", () => {
    expect(chunks[1]?.rules).toBe("A module-level `let` outlives the request.");
  });
});

describe("chunkDocument() — a document numbering two sections the same", () => {
  const source = ["## 1. One", "", "First.", "", "## 1. One Again", "", "Second.", ""].join("\n");

  it("suffixes the second rather than colliding, so a build reports it instead of throwing", () => {
    expect(chunkDocument(DOC, source).map((chunk) => chunk.section)).toEqual(["1", "1-2"]);
  });
});

describe("chunkDocument() — a fence-only section that carries a gloss", () => {
  const source = ["## 0. Quick Reference", "", "- §1 Usage: how to call it", "", "## 1. Usage", "", "```ts", "run();", "```", ""].join("\n");

  it("stays comparable on its gloss though its prose is empty", () => {
    const [chunk] = chunkDocument(DOC, source);

    expect(chunk?.prose).toBe("");
    expect(chunk?.gloss).toBe("Usage: how to call it");
    expect(chunk?.comparable).toBe(true);
  });
});

describe("chunkDocument() — a heading quoted inside a fence", () => {
  const readme: SourceDoc = { corpus: "project", path: "src/ui/README.md", file: "/nowhere/README.md" };
  const source = ["# UI", "", "## One", "", "Before.", "", "```md", "## Fake Heading", "```", "", "After.", ""].join("\n");

  it("is a line of an example, not a boundary — the section stays whole", () => {
    const chunks = chunkDocument(readme, source);

    expect(chunks.map((chunk) => chunk.section)).toEqual(["~one"]);
    expect(chunks[0]?.body).toContain("Before.");
    expect(chunks[0]?.body).toContain("After.");
  });
});

describe("chunkDocument() — a document with no section numbers", () => {
  const readme: SourceDoc = { corpus: "project", path: "src/ui/README.md", file: "/nowhere/README.md" };
  const source = ["# UI", "", "## Sub-path A", "", "### Exports", "", "One.", "", "## Sub-path B", "", "### Exports", "", "Two.", ""].join("\n");

  it("qualifies a repeated slug by its parent", () => {
    expect(chunkDocument(readme, source).map((chunk) => chunk.section)).toEqual([
      "~sub-path-a",
      "~sub-path-a~exports",
      "~sub-path-b",
      "~sub-path-b~exports",
    ]);
  });

  it("keeps a parent whose children carry everything, but out of the duplicates comparison", () => {
    const byName = new Map(chunkDocument(readme, source).map((chunk) => [chunk.section, chunk]));

    expect(byName.get("~sub-path-a")?.comparable).toBe(false);
    expect(byName.get("~sub-path-a")?.body).toBe("");
    expect(byName.get("~sub-path-a~exports")?.comparable).toBe(true);
  });

  it("keeps a fence-only section addressable but out of the duplicates comparison", () => {
    const fenced = ["# UI", "", "## Usage", "", "```ts", "run();", "```", ""].join("\n");
    const [chunk] = chunkDocument(readme, fenced);

    expect(chunk?.comparable).toBe(false);
    expect(chunk?.body).toContain("run();");
  });

  it("keeps the library's export table out of a consumer's duplicates comparison but not out of the corpus", () => {
    const library: SourceDoc = { corpus: "dependency", path: "forge/src/ui/README.md", file: "/n/forge/src/ui/README.md" };
    const byName = new Map(chunkDocument(library, source).map((chunk) => [chunk.section, chunk]));
    const exports = byName.get("~sub-path-a~exports");

    expect(exports?.comparable).toBe(false);
    expect(exports?.id).toBe("dependency:forge/src/ui/README.md#~sub-path-a~exports");
    expect(exports?.body).toBe("One.");
  });

  it("leaves a section of the library that is not an export table comparable", () => {
    const library: SourceDoc = { corpus: "dependency", path: "forge/src/ui/README.md", file: "/n/forge/src/ui/README.md" };
    const prose = ["# UI", "", "## Usage", "", "Mount the controller in the layout.", ""].join("\n");

    expect(chunkDocument(library, prose)[0]?.comparable).toBe(true);
  });

  it("keeps every id unique, which is what makes one an address", () => {
    const ids = chunkDocument(readme, source).map((chunk) => chunk.id);

    expect(new Set(ids).size).toBe(ids.length);
  });
});
