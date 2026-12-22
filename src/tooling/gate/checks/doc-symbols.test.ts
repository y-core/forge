import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cloneWorktree, worktreeFixture } from "../../cli/worktree.fixture";
import {
  checkDocSymbols,
  findDocSymbolCitations,
  findFenceDeclarations,
  findSourceDeclarations,
  parseDocCode,
  validateDocSymbols,
} from "./doc-symbols";
import { gateFixtureRoot } from "./gate.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): string {
  const root = gateFixtureRoot(files);
  roots.push(root);
  return root;
}

const EXPORTS = { "./a": "./src/a/mod.ts" };
const BARREL = 'export { createWidget } from "./widget";\n';

describe("findDocSymbolCitations()", () => {
  it("takes a bare verb-prefixed camelCase span, with or without `()`, at its line", () => {
    const source = "Call `createWidget()` then `parseWidget`.\n\nAnd `isReady`.";

    expect(findDocSymbolCitations(source)).toEqual([
      { name: "createWidget", line: 1 },
      { name: "parseWidget", line: 1 },
      { name: "isReady", line: 3 },
    ]);
  });

  it("skips spans that are not a bare verb-prefixed identifier", () => {
    const source = "`create` `creation` `store.createWidget()` `createWidget(x)` `Widget` `isolate` `--create-x` `createWidget` in\n";

    expect(findDocSymbolCitations(source).map(({ name }) => name)).toEqual(["createWidget"]);
  });

  it("does not read a span inside a fence", () => {
    const source = "```ts\nconst x = `createWidget`;\n```\n~~~\n`parseThing`\n~~~\n";

    expect(findDocSymbolCitations(source)).toEqual([]);
  });

  it("reads a double-backtick span", () => {
    expect(findDocSymbolCitations("Use ``createWidget`` here.")).toEqual([{ name: "createWidget", line: 1 }]);
  });
});

describe("parseDocCode()", () => {
  it("closes a fence only on a marker as long as its opener, of the same character", () => {
    const { prose, fences } = parseDocCode("a\n````md\n```ts\nx\n```\n````\nb");

    expect(prose.map(({ text }) => text)).toEqual(["a", "b"]);
    expect(fences).toEqual(["```ts\nx\n```"]);
  });
});

describe("findFenceDeclarations()", () => {
  it("collects functions, bindings, classes, types, methods and destructured names", () => {
    const source = [
      "```ts",
      "function createA() {}",
      "const parseB = () => 1;",
      "class ReadC {}",
      "type IsD = boolean;",
      "  renderE(x: string): void {",
      "export const { definePage, defineAction: defineAct } = createHandlerFactory();",
      "```",
    ].join("\n");

    expect([...findFenceDeclarations(source)].sort()).toEqual(["IsD", "ReadC", "createA", "defineAct", "definePage", "parseB", "renderE"].sort());
  });
});

describe("findSourceDeclarations()", () => {
  it("collects a type's members and an object literal's properties beside top-level declarations", () => {
    const source = [
      "export interface Store {",
      "  readEntry(key: string): Promise<string | null>;",
      "  readonly isAdmin: boolean;",
      "}",
      "const impl = {",
      "  resolveHome: (root: string) => root,",
      "};",
      "// function createCommented() {}",
    ].join("\n");
    const names = findSourceDeclarations(source);

    expect(["Store", "readEntry", "isAdmin", "impl", "resolveHome"].every((name) => names.has(name))).toBe(true);
    expect(names.has("createCommented")).toBe(false);
  });
});

describe("validateDocSymbols()", () => {
  const citations = [
    { name: "createWidget", line: 1 },
    { name: "sendEach", line: 2 },
  ];

  it("fails a citation no known set holds, at its line", () => {
    const findings = validateDocSymbols("docs/A.md", citations, [new Set(["createWidget"])]);

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ level: "fail", file: "docs/A.md", line: 2 });
    expect(findings[0]?.message).toContain("`sendEach` reads as a callable");
  });

  it("warns instead of failing in report-only form", () => {
    expect(validateDocSymbols("docs/A.md", citations, [], true).map(({ level }) => level)).toEqual(["warn", "warn"]);
  });
});

describe("checkDocSymbols()", () => {
  it("fails a cited name nothing exports or declares", () => {
    const root = fixture({ "src/a/mod.ts": BARREL, "docs/A.md": "Send through `sendEach`.\n" });
    const result = checkDocSymbols({ root, exports: EXPORTS, docs: ["docs"] });

    expect(result.ok).toBe(false);
    expect(result.findings).toMatchObject([{ file: "docs/A.md", line: 1 }]);
  });

  it("passes a name a barrel exports, a fence of the same document declares, a source declares or an exemption names", () => {
    const root = fixture({
      "src/a/mod.ts": BARREL,
      "src/a/internal.ts": "export function resolveHome() {}\n",
      "docs/A.md": "`createWidget`, `defineLocal`, `resolveHome` and `createTestHarness`.\n\n```ts\nfunction defineLocal() {}\n```\n",
    });
    const result = checkDocSymbols({
      root,
      exports: EXPORTS,
      docs: ["docs"],
      sources: ["src"],
      documentedNonExports: new Map([["createTestHarness", "wrangler's API"]]),
    });

    expect(result.findings).toEqual([]);
    expect(result.summary).toContain("4 cited symbols across 1 documents");
  });

  it("fails an exemption no citation needs, whether nothing cites it or something else resolves it", () => {
    const root = fixture({ "src/a/mod.ts": BARREL, "docs/A.md": "`createWidget`\n" });
    const result = checkDocSymbols({
      root,
      exports: EXPORTS,
      docs: ["docs"],
      documentedNonExports: new Map([
        ["createWidget", "shadowed by the barrel"],
        ["createNothing", "cited nowhere"],
      ]),
    });

    expect(result.findings.map(({ message }) => message)).toEqual([
      "`createWidget` is exempt in `documentedNonExports`, but no citation needs the exemption — delete the entry",
      "`createNothing` is exempt in `documentedNonExports`, but no citation needs the exemption — delete the entry",
    ]);
  });

  it("does not let a fence in one document resolve a citation in another", () => {
    const root = fixture({ "src/a/mod.ts": BARREL, "docs/A.md": "```ts\nfunction defineLocal() {}\n```\n", "docs/B.md": "`defineLocal`\n" });

    expect(checkDocSymbols({ root, exports: EXPORTS, docs: ["docs"] }).findings).toMatchObject([{ file: "docs/B.md" }]);
  });

  it.each(["x.test.ts", "x.fixture.ts", "x.browser.ts", "x.browser.tsx"])("does not take a declaration in %s as a source declaration", (file) => {
    const root = fixture({ "src/a/mod.ts": BARREL, [`src/a/${file}`]: "function parseOnlyInTest() {}\n", "docs/A.md": "`parseOnlyInTest`\n" });

    expect(checkDocSymbols({ root, exports: EXPORTS, docs: ["docs"], sources: ["src"] }).findings).toMatchObject([{ file: "docs/A.md", line: 1 }]);
  });

  it("reads the changelog's `[Unreleased]` body alone, at file lines, and resolves a name the newest release tag exported", () => {
    const template = worktreeFixture({
      "package.json": JSON.stringify({ exports: { "./a": "./src/a/mod.ts" } }),
      "src/a/mod.ts": 'export { createWidget, parseGone } from "./widget";\n',
      "docs/A.md": "\n",
    });
    roots.push(template);
    const root = cloneWorktree(template);
    roots.push(root);
    spawnSync("git", ["tag", "v1.0.0"], { cwd: root });
    writeFileSync(join(root, "src/a/mod.ts"), BARREL);
    writeFileSync(
      `${root}/CHANGELOG.md`,
      "# Changelog\n\n## [Unreleased]\n\n- `parseGone` is removed.\n- `sendEach` sends.\n\n## [1.0.0] — 2026-01-01\n\n- `readOld`.\n",
    );
    const base = { root, exports: EXPORTS, docs: ["docs"], changelog: "CHANGELOG.md" };

    expect(checkDocSymbols(base).findings.map(({ line }) => line)).toEqual([5, 6]);
    expect(checkDocSymbols({ ...base, releaseTagPrefix: "v" }).findings.map(({ line }) => line)).toEqual([6]);
  });

  it("does not fail while a release is open, package.json naming a version whose tag is not cut yet", () => {
    const template = worktreeFixture({
      "package.json": JSON.stringify({ version: "1.0.0", exports: { "./a": "./src/a/mod.ts" } }),
      "src/a/mod.ts": 'export { createWidget, parseGone } from "./widget";\n',
      "docs/A.md": "\n",
      "CHANGELOG.md": "# Changelog\n\n## [Unreleased]\n\n- `parseGone` is removed.\n\n## [1.0.0] — 2026-01-01\n\n- First.\n",
    });
    roots.push(template);
    const root = cloneWorktree(template);
    roots.push(root);
    spawnSync("git", ["tag", "v1.0.0"], { cwd: root });
    writeFileSync(join(root, "package.json"), JSON.stringify({ version: "1.1.0", exports: { "./a": "./src/a/mod.ts" } }));
    writeFileSync(join(root, "src/a/mod.ts"), BARREL);

    expect(checkDocSymbols({ root, exports: EXPORTS, docs: ["docs"], changelog: "CHANGELOG.md", releaseTagPrefix: "v" }).findings).toEqual([]);
  });

  it("reads no release while no tag carries the prefix", () => {
    const root = worktreeFixture({ "src/a/mod.ts": BARREL, "docs/A.md": "`createWidget`\n" });
    roots.push(root);

    expect(checkDocSymbols({ root, exports: EXPORTS, docs: ["docs"], releaseTagPrefix: "v" }).findings).toEqual([]);
  });

  it("refuses an empty scan", () => {
    const root = fixture({ "src/a/mod.ts": BARREL });

    expect(checkDocSymbols({ root, exports: EXPORTS, docs: ["src"] }).ok).toBe(false);
  });
});
