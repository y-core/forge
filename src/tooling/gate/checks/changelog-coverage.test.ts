import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cloneWorktree, worktreeFixture } from "../../cli/worktree.fixture";
import { checkChangelogCoverage, findSurfaceChanges, parsePublicSurface, validateChangelogCoverage } from "./changelog-coverage";
import { gateFixtureRoot } from "./gate.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const PACKAGE = "@acme/kit";

function manifest(exports: Record<string, string>): string {
  return JSON.stringify({ name: PACKAGE, exports }, null, 2);
}

function changelog(unreleased: string): string {
  return `# Changelog\n\n## [Unreleased]\n\n${unreleased}\n\n## [0.1.0] — 2026-01-01\n\n- First.\n`;
}

const template = worktreeFixture({
  "package.json": manifest({ "./a": "./src/a/mod.ts", "./b": "./src/b/mod.ts" }),
  "src/a/mod.ts": 'export { makeA } from "./make";\n',
  "src/b/mod.ts": 'export { makeB, type Bee } from "./make";\n',
  "CHANGELOG.md": changelog("_Nothing yet._"),
});
roots.push(template);

function repo(): string {
  const root = cloneWorktree(template);
  roots.push(root);
  return root;
}

function write(root: string, path: string, contents: string): void {
  writeFileSync(join(root, path), contents, "utf-8");
}

function run(root: string) {
  return checkChangelogCoverage({ root, packageName: PACKAGE });
}

describe("checkChangelogCoverage()", () => {
  it("is a no-op on a tree whose surface matches HEAD, and its summary says so", () => {
    const result = run(repo());

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.summary).toContain("no public name or subpath changed since HEAD across 2 subpaths");
  });

  it("fails an export added with no `[Unreleased]` entry, at the Unreleased heading", () => {
    const root = repo();
    write(root, "src/a/mod.ts", 'export { makeA, parseA } from "./make";\n');
    const result = run(root);

    expect(result.ok).toBe(false);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message).toContain("`parseA` in `@acme/kit/a` was added since HEAD");
    expect(result.findings[0]).toMatchObject({ file: "CHANGELOG.md", line: 3 });
  });

  it("passes an export added with an entry that names it", () => {
    const root = repo();
    write(root, "src/a/mod.ts", 'export { makeA, parseA } from "./make";\n');
    write(root, "CHANGELOG.md", changelog("### Added\n\n- **`parseA` reads an A.**"));
    const result = run(root);

    expect(result.ok).toBe(true);
    expect(result.summary).toContain("1 public changes since HEAD");
  });

  it("does not take a longer identifier that contains the name as naming it", () => {
    const root = repo();
    write(root, "src/a/mod.ts", 'export { makeA, parseA } from "./make";\n');
    write(root, "CHANGELOG.md", changelog("- `parseAll` reads everything."));

    expect(run(root).ok).toBe(false);
  });

  it("fails a removed subpath until the entry names it, by specifier or by key", () => {
    const root = repo();
    write(root, "package.json", manifest({ "./a": "./src/a/mod.ts" }));
    const bare = run(root);
    expect(bare.ok).toBe(false);
    expect(bare.findings.map((finding) => finding.message)).toEqual([expect.stringContaining("subpath `@acme/kit/b` was removed since HEAD")]);

    write(root, "CHANGELOG.md", changelog("- **`@acme/kit/b` is removed.**"));
    expect(run(root).ok).toBe(true);
    write(root, "CHANGELOG.md", changelog("- **The `./b` subpath is removed.**"));
    expect(run(root).ok).toBe(true);
  });

  it("does not take a longer subpath as naming the removed one", () => {
    const root = repo();
    write(root, "package.json", manifest({ "./a": "./src/a/mod.ts" }));
    write(root, "CHANGELOG.md", changelog("- `@acme/kit/b/dev` is removed."));

    expect(run(root).ok).toBe(false);
  });

  it("fails a removed type export, which a consumer imports as surely as a value", () => {
    const root = repo();
    write(root, "src/b/mod.ts", 'export { makeB } from "./make";\n');

    expect(run(root).findings.map((finding) => finding.message)).toEqual([expect.stringContaining("`Bee` from `@acme/kit/b` was removed")]);
  });

  it("fails outside a git work tree rather than passing a comparison it never made", () => {
    const root = gateFixtureRoot({ "package.json": manifest({ "./a": "./src/a/mod.ts" }) });
    roots.push(root);
    const result = run(root);

    expect(result.ok).toBe(false);
    expect(result.findings[0]?.message).toContain("not inside a git work tree");
  });

  it("refuses a manifest with no exports as an empty scan", () => {
    const root = repo();
    write(root, "package.json", JSON.stringify({ name: PACKAGE }));

    expect(run(root).ok).toBe(false);
  });
});

describe("findSurfaceChanges()", () => {
  const surface = (entries: Record<string, string[]>) => new Map(Object.entries(entries).map(([key, names]) => [key, new Set(names)]));

  it("reports a new subpath once, its names riding on it, and a name added to two subpaths once", () => {
    const changes = findSurfaceChanges(surface({ "./a": [], "./b": [] }), surface({ "./a": ["x"], "./b": ["x"], "./c": ["y", "z"] }));

    expect(changes).toEqual([
      { change: "added", kind: "subpath", subject: "./c", subpaths: ["./c"] },
      { change: "added", kind: "name", subject: "x", subpaths: ["./a", "./b"] },
    ]);
  });

  it("reports a name that moved between subpaths as removed from one and added to the other", () => {
    const changes = findSurfaceChanges(surface({ "./a": ["x"], "./b": [] }), surface({ "./a": [], "./b": ["x"] }));

    expect(changes.map(({ change, subject }) => `${change} ${subject}`)).toEqual(["removed x", "added x"]);
  });
});

describe("parsePublicSurface()", () => {
  it("maps every key, a non-barrel one to no names", () => {
    const sources: Record<string, string> = { "./src/a/mod.ts": "export const one = 1;" };
    const surface = parsePublicSurface({ "./a": "./src/a/mod.ts", "./styles": "./styles.css" }, (target) => sources[target]);

    expect([...surface].map(([key, names]) => [key, [...names]])).toEqual([
      ["./a", ["one"]],
      ["./styles", []],
    ]);
  });
});

describe("validateChangelogCoverage()", () => {
  it("names a name and a subpath by their package specifiers", () => {
    const findings = validateChangelogCoverage(
      [
        { change: "removed", kind: "name", subject: "x", subpaths: ["./a"] },
        { change: "added", kind: "subpath", subject: "./c", subpaths: ["./c"] },
      ],
      "",
      PACKAGE,
      { file: "CHANGELOG.md", line: 3 },
    );

    expect(findings.map((finding) => finding.message)).toEqual([
      expect.stringContaining("`x` from `@acme/kit/a` was removed"),
      expect.stringContaining("subpath `@acme/kit/c` was added"),
    ]);
  });
});

describe("checkChangelogCoverage() — reading HEAD", () => {
  it("reads a barrel the tree deletes at HEAD, so its names count as removed", () => {
    const root = repo();
    rmSync(join(root, "src/b/mod.ts"));

    expect(run(root).findings.map((finding) => finding.message)).toEqual([
      expect.stringContaining("`makeB` from `@acme/kit/b` was removed"),
      expect.stringContaining("`Bee` from `@acme/kit/b` was removed"),
    ]);
  });

  it("is a no-op in a repository with no commit yet", () => {
    const root = gateFixtureRoot({ "package.json": manifest({ "./a": "./src/a/mod.ts" }), "src/a/mod.ts": "export const a = 1;\n" });
    roots.push(root);
    spawnSync("git", ["init", "-q"], { cwd: root });
    const result = run(root);

    expect(result.ok).toBe(true);
    expect(result.summary).toContain("no commit yet");
  });
});
