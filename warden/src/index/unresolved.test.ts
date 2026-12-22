import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { SourceDoc } from "../types";
import { buildCorpusIndex } from "./build";
import { openDatabase } from "./db";
import { listUnresolvedRelations } from "./unresolved";

const roots: string[] = [];
afterAll(() => {
  for (const tempRoot of roots) rmSync(tempRoot, { recursive: true, force: true });
});

function write(root: string, path: string, source: string): string {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source, "utf-8");
  return file;
}

function doc(title: string, defers: string, body: string): string {
  return `---\ntitle: ${title}\ndescription: "One."\ndefers:\n  - ${defers}\n---\n\n## 1. One\n\n${body}\n`;
}

const root = mkdtempSync(join(tmpdir(), "warden-unresolved-"));
roots.push(root);
const sources: SourceDoc[] = [
  { corpus: "canon", tree: "libs", path: "CODE_RULES.md", file: write(root, "CODE_RULES.md", doc("Rules", "docs/TESTING.md", "Body.")) },
  {
    corpus: "project",
    path: "docs/TESTING.md",
    file: write(root, "docs/TESTING.md", doc("Testing", "warden/canon/libs/CODE_RULES.md", "See `CODE_RULES.md` §5c, and `ABSENT.md` §1.")),
  },
];

const db = openDatabase();
buildCorpusIndex(db, sources);

describe("listUnresolvedRelations()", () => {
  it("keeps a citation that resolved to nothing, with the spelling the document wrote", () => {
    expect(listUnresolvedRelations(db)).toEqual([{ kind: "cites", id: "project:docs/TESTING.md#1", raw: "ABSENT.md §1" }]);
  });

  it("narrows to the corpora a caller names, and to nothing when it names one the corpus lacks", () => {
    expect(listUnresolvedRelations(db, ["canon", "project"])).toHaveLength(1);
    expect(listUnresolvedRelations(db, ["dependency"])).toEqual([]);
  });
});
