import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { probe } from "./probe";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function doc(gloss: string, body: string): string {
  return `---\ntitle: Rules\ndescription: "One."\n---\n\n## 0. Quick Reference\n\n- §1 One: ${gloss}\n\n## 1. One\n\n${body}\n`;
}

function repo(prefix: string, files: readonly (readonly [string, string])[]): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  for (const [path, source] of files) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source, "utf-8");
  }
  return root;
}

const CORPUS = [
  ["warden/canon/shared/CODE_RULES.md", doc("the comment budget", "A comment earns its line or it is deleted.")],
  ["docs/NAMESPACES.md", doc("where a new namespace goes", "A leaf namespace imports no sibling.")],
] as const;

function measure(prefix: string, files: readonly (readonly [string, string])[] = CORPUS): string {
  const root = repo(prefix, files);
  return probe({ root, kind: "libs", canonRoot: join(root, "warden/canon") });
}

describe("probe()", () => {
  it("counts documents and chunks per corpus, which is the only cheap defence against an empty one", () => {
    const report = measure("warden-probe-corpora-");

    expect(report).toContain("canon       1     documents  1 chunks");
    expect(report).toContain("project     1     documents  1 chunks");
  });

  // A temp dir of its own, so a scratch directory another test worker leaves in the shared one is never counted.
  it("removes the scratch index it built, leaving no directory of its own in the temp dir", () => {
    const saved = process.env.TMPDIR;
    const own = mkdtempSync(join(tmpdir(), "warden-probe-tmpdir-"));
    roots.push(own);
    const root = repo("warden-probe-scratch-", CORPUS);
    process.env.TMPDIR = own;
    try {
      probe({ root, kind: "libs", canonRoot: join(root, "warden/canon") });
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }

    expect(readdirSync(own)).toEqual([]);
  });

  it("refuses a root whose corpus roots find nothing, rather than reporting an empty index as a result", () => {
    const root = repo("warden-probe-empty-", [["package.json", "{}"]]);

    expect(() => probe({ root, kind: "libs", canonRoot: join(root, "warden/canon") })).toThrow("discovery found no document to index");
  });
});
