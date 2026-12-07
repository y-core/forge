import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { listCanonSources, discover, listLocalSources, deriveRepoRelativePath } from "./source";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tree(files: readonly string[], prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  for (const path of files) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, "# doc\n", "utf-8");
  }
  return root;
}

describe("listCanonSources()", () => {
  const canon = tree(["shared/AGENT_GUIDE.md", "libs/CODE_RULES.md", "apps/APP_ARCHITECTURE.md"], "warden-canon-");

  it("takes `shared` and the repository's own tree, and never the other one", () => {
    expect(listCanonSources("libs", canon).map((doc) => `${doc.tree}/${doc.path}`)).toEqual(["shared/AGENT_GUIDE.md", "libs/CODE_RULES.md"]);
  });

  it("indexing the other tree would return two hits for every shared rule, so it does not", () => {
    expect(listCanonSources("apps", canon).map((doc) => doc.tree)).toEqual(["shared", "apps"]);
  });

  it("strips the tree from the path, so a citation spells the document and not its directory", () => {
    expect(listCanonSources("libs", canon).map((doc) => doc.path)).toEqual(["AGENT_GUIDE.md", "CODE_RULES.md"]);
  });
});

describe("listLocalSources()", () => {
  const files = ["docs/NAMESPACES.md", "src/ui/design/floor.md", "src/ui/README.md", "src/ui/core/button.tsx", "README.md"];

  it("takes docs/, the design corpus, every source README, and a library's front page", () => {
    const root = tree(files, "warden-local-");

    expect(listLocalSources(root, "libs").map((doc) => doc.path)).toEqual([
      "README.md",
      "docs/NAMESPACES.md",
      "src/ui/README.md",
      "src/ui/design/floor.md",
    ]);
  });

  it("drops an application's front page, which has no frontmatter and would gloss as nothing", () => {
    const root = tree(files, "warden-local-app-");

    expect(listLocalSources(root, "apps").map((doc) => doc.path)).toEqual(["docs/NAMESPACES.md", "src/ui/README.md", "src/ui/design/floor.md"]);
  });

  it("lists a document under both `docs/` and a README root exactly once", () => {
    const root = tree(["docs/README.md"], "warden-dedupe-");

    expect(listLocalSources(root, "libs").map((doc) => doc.path)).toEqual(["docs/README.md"]);
  });
});

describe("discover()", () => {
  it("puts the canon first and spells every path with forward slashes", () => {
    const canonRoot = tree(["libs/CODE_RULES.md"], "warden-discover-canon-");
    const root = tree(["docs/NAMESPACES.md"], "warden-discover-repo-");

    expect(discover(root, "libs", { canonRoot }).map((doc) => `${doc.corpus}:${doc.path}`)).toEqual([
      "canon:CODE_RULES.md",
      "project:docs/NAMESPACES.md",
    ]);
  });
});

describe("deriveRepoRelativePath()", () => {
  it("spells a path the way an id does, whatever the host separator", () => {
    expect(deriveRepoRelativePath("/repo", "/repo/docs/A.md")).toBe("docs/A.md");
  });
});
