import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { wardenRoot } from "../paths";
import { readAudience, resolveDependencyRoot, resolveLibraryRoot, listLibrarySources } from "./dependency";
import { discoverCorpusSources } from "./source";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function doc(audience: string | undefined, body = "Body."): string {
  const key = audience === undefined ? "" : `\naudience: ${audience}`;
  return `---\ntitle: Rules\ndescription: "One."${key}\n---\n\n## 0. Quick Reference\n\n- §1 One: what it decides\n\n## 1. One\n\n${body}\n`;
}

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "warden-dependency-"));
  roots.push(root);
  for (const [path, source] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source, "utf-8");
  }
  return root;
}

const LIBRARY = {
  "package.json": '{ "name": "@y-core/forge" }',
  "docs/UI_CLASS_COMPOSITION.md": doc("consumer"),
  "docs/NAMESPACES.md": doc("internal"),
  "docs/UNDECLARED.md": doc(undefined),
  "src/ui/README.md": doc("consumer"),
  "src/crypto/README.md": doc("internal"),
  "src/tooling/gate/README.md": doc(undefined),
};

describe("readAudience()", () => {
  it("reads a declared audience", () => {
    expect(readAudience(doc("consumer"))).toBe("consumer");
    expect(readAudience(doc("internal"))).toBe("internal");
  });

  it("answers for nothing it was not given, so an undeclared document fails closed", () => {
    expect(readAudience(doc(undefined))).toBeUndefined();
    expect(readAudience(doc("consumers"))).toBeUndefined();
    expect(readAudience("# No frontmatter\n")).toBeUndefined();
  });
});

describe("listLibrarySources()", () => {
  it("serves the consumer-facing documents and READMEs, and nothing else", () => {
    expect(listLibrarySources(tree(LIBRARY)).map((source) => source.path)).toEqual(["forge/UI_CLASS_COMPOSITION.md", "forge/src/ui/README.md"]);
  });

  it("spells a path under the package's own last segment, never as `docs/` or a bare filename", () => {
    const [only] = listLibrarySources(tree(LIBRARY));

    expect(only?.path).toBe("forge/UI_CLASS_COMPOSITION.md");
    expect(only?.corpus).toBe("dependency");
    expect(only?.tree).toBeUndefined();
  });

  it("keeps a README's own directory, and carries the same shape as a docs entry", () => {
    const readme = listLibrarySources(tree(LIBRARY)).find((source) => source.path.endsWith("README.md"));

    expect(readme?.path).toBe("forge/src/ui/README.md");
    expect(readme?.corpus).toBe("dependency");
    expect(readme?.tree).toBeUndefined();
  });
});

describe("resolveLibraryRoot()", () => {
  it("returns nothing when the library is the repository being indexed", () => {
    expect(resolveLibraryRoot(resolve(wardenRoot, ".."))).toBeUndefined();
  });

  it("returns the installed library's own root for any other repository", () => {
    expect(resolveLibraryRoot(tree(LIBRARY))).toBe(resolve(wardenRoot, ".."));
  });

  it("answers nothing for a root that is not on disk", () => {
    expect(resolveLibraryRoot(join(tmpdir(), "warden-dependency-absent-nothing-here"))).toBeUndefined();
  });
});

describe("resolveDependencyRoot()", () => {
  it("is off unless asked, which is the default every config shares", () => {
    expect(resolveDependencyRoot({}, "/repo")).toBeUndefined();
    expect(resolveDependencyRoot({ dependency: false }, "/repo")).toBeUndefined();
  });

  it("takes a stated root over a derived one, so a test and an odd install shape both work", () => {
    expect(resolveDependencyRoot({ dependencyRoot: "/lib" }, "/repo")).toBe("/lib");
  });
});

describe("discover()", () => {
  it("indexes nothing of the library until a root is passed", () => {
    const repo = tree({ "docs/A.md": doc(undefined), "warden/canon/shared/CODE_RULES.md": doc(undefined) });
    const canonRoot = join(repo, "warden/canon");

    expect(discoverCorpusSources(repo, "libs", { canonRoot }).some((source) => source.corpus === "dependency")).toBe(false);
    expect(
      discoverCorpusSources(repo, "libs", { canonRoot, dependencyRoot: tree(LIBRARY) }).filter((source) => source.corpus === "dependency"),
    ).toHaveLength(2);
  });
});
