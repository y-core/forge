import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { SourceDoc } from "../types";
import { buildCorpusIndex, loadCorpusDocuments } from "./build";
import { openDatabase } from "./db";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function doc(title: string, body: string): string {
  return `---\ntitle: ${title}\ndescription: "One sentence."\n---\n\n## 0. Quick Reference\n\n- §1 One: what it decides\n\n## 1. One\n\n${body}\n`;
}

function fixture(files: Record<string, string>, prefix: string): SourceDoc[] {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return Object.entries(files).map(([path, source]) => {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, source, "utf-8");
    return { corpus: "project" as const, path, file: full };
  });
}

describe("load()", () => {
  it("reads each document into its chunks and the relations they carry", () => {
    const [entry] = loadCorpusDocuments(fixture({ "docs/A.md": doc("A", "See `B.md` §1.") }, "warden-load-"));

    expect(entry?.chunks.map((chunk) => chunk.id)).toEqual(["project:docs/A.md#1"]);
    expect(entry?.relations.map((relation) => relation.raw)).toEqual(["B.md §1"]);
  });

  it("renders each statement at its marker before chunking", () => {
    const sources = fixture({ "docs/A.md": doc("A", "<!-- rule:forge-x --> Because y.") }, "warden-load-rendered-");
    const [entry] = loadCorpusDocuments(sources, undefined, new Map([["forge-x", "Never do x."]]));

    expect(entry?.chunks[0]?.body).toContain("**Never do x.** <!-- rule:forge-x --> Because y.");
    expect(entry?.chunks[0]?.rules).toBe("Never do x.");
  });
});

describe("build()", () => {
  it("reports what it wrote", () => {
    const db = openDatabase();
    const sources = fixture({ "docs/A.md": doc("A", "See `B.md` §1."), "docs/B.md": doc("B", "Body.") }, "warden-build-");

    const report = buildCorpusIndex(db, sources);

    expect(report).toEqual({ documents: 2, chunks: 2, relations: 1, unresolved: 0, ambiguous: [] });
    db.close();
  });

  it("keeps an organizing heading addressable while leaving it out of the duplicates comparison", () => {
    const db = openDatabase();
    const source = [
      "---",
      "title: A",
      'description: "One sentence."',
      "---",
      "",
      "## 0. Quick Reference",
      "",
      "- §3 Catalog: every subpath",
      "- §3a Paths: the table",
      "",
      "## 3. Catalog",
      "",
      "### 3a. Paths",
      "",
      "The honeypot table.",
      "",
    ].join("\n");
    const sources = fixture({ "docs/A.md": source }, "warden-organizing-");
    buildCorpusIndex(db, sources);

    expect(db.query<{ c: number }, []>("SELECT count(*) AS c FROM chunk WHERE section = '3'").get()?.c).toBe(1);
    expect(loadCorpusDocuments(sources)[0]?.chunks.map((chunk) => [chunk.section, chunk.comparable])).toEqual([
      ["3", false],
      ["3a", true],
    ]);
    db.close();
  });

  it("replaces the previous index rather than appending to it", () => {
    const db = openDatabase();
    buildCorpusIndex(db, fixture({ "docs/A.md": doc("A", "Body."), "docs/B.md": doc("B", "Body.") }, "warden-replace-a-"));
    buildCorpusIndex(db, fixture({ "docs/A.md": doc("A", "Body.") }, "warden-replace-b-"));

    expect(db.query<{ c: number }, []>("SELECT count(*) AS c FROM source").get()?.c).toBe(1);
    expect(db.query<{ c: number }, []>("SELECT count(*) AS c FROM chunk").get()?.c).toBe(1);
    db.close();
  });

  it("counts a citation that resolves to nothing as unresolved rather than dropping it", () => {
    const db = openDatabase();

    expect(buildCorpusIndex(db, fixture({ "docs/A.md": doc("A", "See `ABSENT.md` §1.") }, "warden-unresolved-")).unresolved).toBe(1);
    db.close();
  });
});
