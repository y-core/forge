import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { build } from "../index/build";
import { openDatabase } from "../index/db";
import type { Corpus, SourceDoc } from "../types";
import { renderCanon, renderCatalogue, renderMap } from "./render";

const roots: string[] = [];
afterAll(() => {
  for (const tempRoot of roots) rmSync(tempRoot, { recursive: true, force: true });
});

function doc(title: string, description: string): string {
  return `---\ntitle: ${title}\ndescription: "${description}"\n---\n\n## 0. Quick Reference\n\n- §1 One: what it decides\n\n## 1. One\n\nBody.\n`;
}

const root = mkdtempSync(join(tmpdir(), "warden-catalogue-"));
roots.push(root);
const sources: SourceDoc[] = [
  ["canon", "libs", "CODE_RULES.md", "Six rules every source file obeys."],
  ["canon", "shared", "AGENT_GUIDE.md", "How a governing document is written."],
  ["project", undefined, "docs/NAMESPACES.md", "This repository's subpath catalog."],
  ["dependency", undefined, "forge/UI_CLASS_COMPOSITION.md", "How the library composes class strings."],
].map(([corpus, tree, path, description]) => {
  const file = join(root, String(path).replace("/", "-"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, doc(String(path), String(description)), "utf-8");
  return { corpus: corpus as Corpus, ...(tree === undefined ? {} : { tree: tree as "libs" }), path: String(path), file, weight: 1.3 };
});

const db = openDatabase(":memory:");
build(db, sources, "1.0.0");
const rendered = renderCatalogue(db);

describe("renderCatalogue()", () => {
  it("lists every canon document with the sentence its own frontmatter uses", () => {
    expect(rendered).toContain("- `CODE_RULES.md` — CODE_RULES.md: Six rules every source file obeys.");
    expect(rendered).toContain("- `AGENT_GUIDE.md` — AGENT_GUIDE.md: How a governing document is written.");
  });

  it("leaves the local half out — it varies per repository and would make the file unstable", () => {
    expect(rendered).not.toContain("NAMESPACES.md");
  });

  it("lists the local half under its own heading when asked, which is what the resource serves", () => {
    const both = renderCatalogue(db, { local: true });
    expect(both).toContain("## This repository — its own documents");
    expect(both).toContain("- `docs/NAMESPACES.md` — docs/NAMESPACES.md: This repository's subpath catalog.");
    expect(both).toContain("- `CODE_RULES.md` — CODE_RULES.md: Six rules every source file obeys.");
    expect(both.indexOf("## The fleet canon")).toBeLessThan(both.indexOf("## This repository"));
  });

  it("lists each document's `##` headings under it, so a document is picked by what it covers", () => {
    expect(rendered).toContain("- `CODE_RULES.md` — CODE_RULES.md: Six rules every source file obeys.\n  §1 One\n");
  });

  it("groups by tree, in a fixed order", () => {
    expect(rendered.indexOf("## Libraries")).toBeLessThan(rendered.indexOf("## Shared"));
  });

  it("carries nothing that changes when prose changes without the document set changing", () => {
    expect(rendered).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b/);
    expect(rendered).not.toMatch(/\b\d+ documents?\b/);
    expect(rendered).not.toContain("1.0.0");
  });

  it("is byte-identical on a second render, which is what a drift check depends on", () => {
    expect(renderCatalogue(db)).toBe(rendered);
  });
});

describe("renderCatalogue() — the corpus a row is filed under", () => {
  // A `row.corpus === "project" ? … : …` filed every corpus that was not `project` under the fleet
  // canon's heading — in the resource an agent reads before it asks anything.
  it("gives the installed library a heading of its own, and says the rules are the library's", () => {
    const served = renderCatalogue(db, { local: true });

    expect(served).toContain("## The installed library — advisory, and about the library rather than this repository");
    expect(served).toContain("- `forge/UI_CLASS_COMPOSITION.md` — forge/UI_CLASS_COMPOSITION.md: How the library composes class strings.");
  });

  // A dependency row reaching the committed `warden/CATALOGUE.md` would fail every consumer's
  // catalogue-drift check for a file none of them wrote.
  it("keeps the committed file canon-only, whatever else the index holds", () => {
    expect(rendered).not.toContain("forge/UI_CLASS_COMPOSITION.md");
    expect(rendered).not.toContain("docs/NAMESPACES.md");
  });
});

const MAPPED = [
  "---",
  "title: Rules",
  'description: "The rules."',
  "---",
  "",
  "## 1. One",
  "",
  "First body.",
  "",
  "### 1a. Sub",
  "",
  "Refined body.",
  "",
  "## 2. Heads",
  "",
  "### 2a. Child",
  "",
  "Child body.",
  "",
].join("\n");

const README = '---\ntitle: Forms\ndescription: "Reading a form."\n---\n\n## Getting started\n\nRead it.\n\n## See also\n\n- [x](x.md)\n';

const mapRoot = mkdtempSync(join(tmpdir(), "warden-map-"));
roots.push(mapRoot);
const mapped: SourceDoc[] = [
  ["canon", "libs", "CODE_RULES.md", MAPPED],
  ["project", undefined, "docs/RULES.md", MAPPED],
  [
    "project",
    undefined,
    "docs/GUIDE.md",
    MAPPED.replace("title: Rules", "title: Writing Guide").replace("The rules.", "How a document is written."),
  ],
  ["project", undefined, "README.md", "# `forge`\n\nWhat the package is. More about it.\n\n## Install\n\nInstall it.\n"],
  ["project", undefined, "src/auth/README.md", README],
  ["project", undefined, "src/form/README.md", README],
  ["dependency", undefined, "CODE_RULES.md", MAPPED],
].map(([corpus, tree, path, source], index) => {
  const file = join(mapRoot, `${index}.md`);
  writeFileSync(file, String(source), "utf-8");
  return { corpus: corpus as Corpus, ...(tree === undefined ? {} : { tree: tree as "libs" }), path: String(path), file, weight: 1 };
});
const mapDb = openDatabase(":memory:");
build(mapDb, mapped, "1.0.0");
const map = renderMap(mapDb);

describe("renderMap()", () => {
  it("lists every document on one line, the canon included, with the sentence its frontmatter uses", () => {
    expect(map).toContain("- `CODE_RULES.md` — The rules.\n\n## This repository");
    expect(map).not.toContain("#1 —");
    expect(map).not.toContain("Getting started");
  });

  it("drops a title its path already says, and keeps one that says more", () => {
    expect(map).toContain("- `CODE_RULES.md` — The rules.\n");
    expect(map).toContain("- `docs/GUIDE.md` — Writing Guide: How a document is written.\n");
  });

  // The READMEs are a namespace's usage, reached by unfolding one; each path stays whole, so it is what a caller passes as `path`.
  it("names every README of a corpus by path on one line, after its other documents", () => {
    expect(map).toContain("- `docs/RULES.md` — The rules.\n- READMEs, one per namespace: `src/auth/README.md`, `src/form/README.md`\n");
    expect(map).not.toContain("Reading a form.");
  });

  it("says how a section's chunk id is formed from a line's corpus and path", () => {
    expect(map).toContain("`canon:CODE_RULES.md#1a`");
  });

  it("names the corpus in each heading, which completes a line's id", () => {
    expect(map).toContain("## The fleet canon — `canon:`\n\n- `CODE_RULES.md` — The rules.\n");
    expect(map).toContain("## This repository — its own documents — `project:`\n\n- `README.md` — forge:");
    expect(map).toContain("## The installed library — advisory, and about the library rather than this repository — `dependency:`");
  });

  it("orders the corpora as CORPORA does, the canon first and the library last", () => {
    expect(map.indexOf("`canon:`")).toBeLessThan(map.indexOf("`project:`"));
    expect(map.indexOf("`project:`")).toBeLessThan(map.indexOf("`dependency:`"));
  });

  it("lists one document's sections with the full id, title and gloss of each", () => {
    expect(renderMap(mapDb, { path: "docs/RULES.md" })).toBe(
      [
        "## This repository — its own documents",
        "",
        "- `docs/RULES.md` — Rules: The rules.",
        "  project:docs/RULES.md#1 — One",
        "    project:docs/RULES.md#1a — Sub",
        "  project:docs/RULES.md#2 — Heads",
        "    project:docs/RULES.md#2a — Child",
        "",
      ].join("\n"),
    );
  });

  it("keeps two documents sharing a path whole, each under its own corpus", () => {
    const shared = renderMap(mapDb, { path: "CODE_RULES.md" });

    expect(shared.indexOf("## The fleet canon")).toBeLessThan(shared.indexOf("dependency:CODE_RULES.md#1 "));
    expect(shared.indexOf("canon:CODE_RULES.md#2a")).toBeLessThan(shared.indexOf("## The installed library"));
  });

  it("keeps a root README on its own described line, since it is no namespace's README", () => {
    expect(map).toContain("- `README.md` — forge: What the package is.\n");
    expect(map).not.toContain("namespace: `README.md`");
  });

  it("unfolds a README by its path like any other document, its title kept", () => {
    expect(renderMap(mapDb, { path: "src/form/README.md" })).toContain("- `src/form/README.md` — Forms: Reading a form.\n");
  });

  it("renders nothing for a path that names no document, so a caller can say so", () => {
    expect(renderMap(mapDb, { path: "docs/ABSENT.md" })).toBe("");
  });

  it("is byte-identical on a second render", () => {
    expect(renderMap(mapDb)).toBe(map);
  });
});

describe("renderCanon()", () => {
  const canon = mkdtempSync(join(tmpdir(), "warden-canon-"));
  roots.push(canon);
  for (const [tree, name, description] of [
    ["shared", "CODE_RULES.md", "Seven rules every source file obeys."],
    ["libs", "NAMESPACE_DESIGN.md", "Barrel discipline and the leaf split."],
    ["apps", "WORKERS_PLATFORM.md", "What the platform gives an application."],
  ]) {
    const file = join(canon, String(tree), String(name));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, doc(String(name), String(description)), "utf-8");
  }
  const whole = renderCanon(canon);

  it("carries all three trees, so the header's claim to cover the fleet canon is true", () => {
    expect(whole).toContain("- `CODE_RULES.md` — CODE_RULES.md: Seven rules every source file obeys.");
    expect(whole).toContain("- `NAMESPACE_DESIGN.md` — NAMESPACE_DESIGN.md: Barrel discipline and the leaf split.");
    expect(whole).toContain("- `WORKERS_PLATFORM.md` — WORKERS_PLATFORM.md: What the platform gives an application.");
  });

  it("names the apps tree, which no per-kind index of a library could ever hold", () => {
    expect(whole).toContain("## Applications");
  });

  it("strips the tree from each path, so a row is spelled as a citation spells it", () => {
    expect(whole).not.toContain("apps/WORKERS_PLATFORM.md");
  });

  it("is byte-identical on a second render, which is what the drift check depends on", () => {
    expect(renderCanon(canon)).toBe(whole);
  });
});
