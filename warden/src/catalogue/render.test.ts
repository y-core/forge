import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { renderCanon } from "./render";

const roots: string[] = [];
afterAll(() => {
  for (const tempRoot of roots) rmSync(tempRoot, { recursive: true, force: true });
});

function doc(title: string, description: string): string {
  return `---\ntitle: ${title}\ndescription: "${description}"\n---\n\n## 0. Quick Reference\n\n- §1 One: what it decides\n\n## 1. One\n\nBody.\n`;
}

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

  // The header names where each tree lives on disk, since no retrieval tool is left to reach a section through.
  it("opens on a header that points each tree at its directory and names the command that regenerates it", () => {
    expect(whole.slice(0, whole.indexOf("\n## "))).toBe(
      [
        "# Catalogue",
        "",
        "Every document of the fleet canon, with the sentence its own frontmatter uses to describe it. A document",
        "listed under Applications is in `warden/canon/apps/`, under Libraries in `warden/canon/libs/`, and under",
        "Shared in `warden/canon/shared/`.",
        "",
        "Generated — run `warden catalogue --write` after adding, removing or re-describing a document.",
        "",
        "",
      ].join("\n"),
    );
  });

  it("is byte-identical on a second render, which is what the drift check depends on", () => {
    expect(renderCanon(canon)).toBe(whole);
  });
});
