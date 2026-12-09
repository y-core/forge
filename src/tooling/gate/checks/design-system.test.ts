import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalizeModuleSource, convertFileUrlToPath, hasTailwind, loadDesignSystem } from "./design-system";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const tailwindPath = dirname(fileURLToPath(import.meta.resolve("tailwindcss/index.css")));

function stylesheet(files: Record<string, string>, entry: string, { linkTailwind = true } = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "forge-design-system-")));
  roots.push(root);
  if (linkTailwind) {
    mkdirSync(join(root, "node_modules"));
    symlinkSync(tailwindPath, join(root, "node_modules/tailwindcss"));
  }
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), contents, "utf-8");
  }
  return join(root, entry);
}

describe("hasTailwind()", () => {
  it("finds the optional peer this repository installs", () => {
    expect(hasTailwind()).toBe(true);
  });
});

describe("convertFileUrlToPath()", () => {
  it("takes the path out of a file URL", () => {
    expect(convertFileUrlToPath("file:///tmp/node_modules/tailwindcss/index.css")).toBe("/tmp/node_modules/tailwindcss/index.css");
  });

  it("leaves a plain absolute path alone", () => {
    expect(convertFileUrlToPath("/tmp/node_modules/tailwindcss/index.css")).toBe("/tmp/node_modules/tailwindcss/index.css");
  });

  it("leaves a path that merely contains the scheme alone, matching on the prefix only", () => {
    expect(convertFileUrlToPath("/tmp/file://weird/index.css")).toBe("/tmp/file://weird/index.css");
  });

  it("decodes a URL whose directory holds a space, so the path names the directory on disk", () => {
    expect(convertFileUrlToPath("file:///tmp/my dir/index.css")).toBe("/tmp/my dir/index.css");
    expect(convertFileUrlToPath("file:///tmp/my%20dir/index.css")).toBe("/tmp/my dir/index.css");
  });
});

describe("canonicalizeModuleSource()", () => {
  it("strips the layout a formatter chose, keeping the content", () => {
    expect(canonicalizeModuleSource("export const A = [\n  1,\n  2,\n];\n")).toBe("exportconstA=[1,2];");
  });

  it("drops the trailing comma before a closing bracket or brace, which is layout too", () => {
    expect(canonicalizeModuleSource("{ a: [1,], b: 2, }")).toBe("{a:[1],b:2}");
  });

  it("keeps whitespace inside a string literal, so an edit to a literal's content is drift", () => {
    expect(canonicalizeModuleSource('const A = ["border-style@:where(& > :not(:last-child))"];')).not.toBe(
      canonicalizeModuleSource('const A = ["border-style@:where(&>:not(:last-child))"];'),
    );
  });

  it("keeps a literal byte for byte, a comma before a bracket and a quote of the other kind included", () => {
    expect(canonicalizeModuleSource('const A = [ "a ,]", \'b " c\', `d\n  e`, ];')).toBe('constA=["a ,]",\'b " c\',`d\n  e`];');
  });

  it("reads a lone apostrophe in a comment as layout, never as the start of a literal", () => {
    expect(canonicalizeModuleSource("// forge's table\nconst A = [\n  1,\n];\n")).toBe("//forge'stableconstA=[1];");
  });

  it("leaves a source with neither to strip untouched", () => {
    expect(canonicalizeModuleSource("exportconstA=[1,2];")).toBe("exportconstA=[1,2];");
  });
});

describe("loadDesignSystem()", () => {
  it.skipIf(!hasTailwind())("compiles a stylesheet importing tailwindcss into the theme it declares", async () => {
    const entry = stylesheet({ "entry.css": '@import "tailwindcss";\n@theme {\n  --color-brand: #123456;\n}\n' }, "entry.css");

    const ds = await loadDesignSystem(entry);

    expect([...ds.theme.entries()].find(([key]) => key === "--color-brand")?.[1].value).toBe("#123456");
    expect(ds.candidatesToCss(["text-brand"])[0]).toBe(".text-brand {\n  color: var(--color-brand);\n}\n");
  });

  it.skipIf(!hasTailwind())("resolves a relative @import against the importing file's own directory", async () => {
    const entry = stylesheet(
      { "entry.css": '@import "tailwindcss";\n@import "./tokens.css";\n', "tokens.css": "@theme {\n  --color-brand: #123456;\n}\n" },
      "entry.css",
    );

    const ds = await loadDesignSystem(entry);

    expect(ds.candidatesToCss(["text-brand"])[0]).toBe(".text-brand {\n  color: var(--color-brand);\n}\n");
  });

  it.skipIf(!hasTailwind())("resolves a bare package @import through the resolver, not against the importing file's directory", async () => {
    const entry = stylesheet(
      { "entry.css": '@import "tailwindcss/index.css";\n@import "./tokens.css";\n', "tokens.css": "@theme {\n  --color-brand: #123456;\n}\n" },
      "entry.css",
    );

    const ds = await loadDesignSystem(entry);

    expect(ds.candidatesToCss(["text-brand"])[0]).toBe(".text-brand {\n  color: var(--color-brand);\n}\n");
  });

  it.skipIf(!hasTailwind())("resolves a package found only in the app's node_modules, from the importing stylesheet's directory", async () => {
    const entry = stylesheet(
      {
        "styles/entry.css": '@import "tailwindcss";\n@import "@acme/tokens/tokens.css";\n',
        "node_modules/@acme/tokens/package.json": JSON.stringify({ exports: { "./tokens.css": { style: "./tokens.css" } } }),
        "node_modules/@acme/tokens/tokens.css": "@theme {\n  --color-brand: #123456;\n}\n",
      },
      "styles/entry.css",
    );

    const ds = await loadDesignSystem(entry);

    expect(ds.candidatesToCss(["text-brand"])[0]).toBe(".text-brand {\n  color: var(--color-brand);\n}\n");
  });

  it.skipIf(!hasTailwind())("takes tailwindcss's stylesheet from the app's install, not forge's", async () => {
    const entry = stylesheet(
      {
        "node_modules/tailwindcss/package.json": JSON.stringify({ exports: { ".": { style: "./index.css" } } }),
        "node_modules/tailwindcss/index.css": "@tailwind utilities;\n@theme {\n  --color-app-copy: #abcdef;\n}\n",
        "entry.css": '@import "tailwindcss";\n',
      },
      "entry.css",
      { linkTailwind: false },
    );

    const ds = await loadDesignSystem(entry);

    expect([...ds.theme.entries()].map(([key]) => key)).toEqual(["--color-app-copy"]);
    expect(ds.candidatesToCss(["text-app-copy"])[0]).toBe(".text-app-copy {\n  color: var(--color-app-copy);\n}\n");
  });

  it.skipIf(!hasTailwind())("rejects a bare @import the importing stylesheet cannot reach, naming the import", async () => {
    const entry = stylesheet({ "entry.css": '@import "tailwindcss";\n@import "@acme/absent/tokens.css";\n' }, "entry.css");

    await expect(loadDesignSystem(entry)).rejects.toThrow('`@import "@acme/absent/tokens.css"` resolves to no stylesheet');
  });

  it.skipIf(!hasTailwind())("returns null for a candidate the compiled system produces no CSS for", async () => {
    const entry = stylesheet({ "entry.css": '@import "tailwindcss";\n' }, "entry.css");

    const ds = await loadDesignSystem(entry);

    expect(ds.candidatesToCss(["text-brand"])).toEqual([null]);
  });

  it.skipIf(!hasTailwind())("parses a candidate into the utility root and value the AST is built from", async () => {
    const entry = stylesheet({ "entry.css": '@import "tailwindcss";\n' }, "entry.css");

    const ds = await loadDesignSystem(entry);

    expect([...ds.parseCandidate("flex")].map((parsed) => ({ kind: parsed.kind, root: parsed.root }))).toEqual([
      { kind: "static", root: "flex" },
      { kind: "functional", root: "flex" },
    ]);
    expect(ds.candidatesToAst(["flex"])[0]).toEqual([
      { kind: "rule", selector: ".flex", nodes: [{ kind: "declaration", property: "display", value: "flex", important: false }] },
    ]);
  });

  it.skipIf(!hasTailwind())("throws rather than stubbing when the stylesheet loads a plugin", async () => {
    const entry = stylesheet({ "entry.css": '@import "tailwindcss";\n@plugin "./thing.js";\n' }, "entry.css");

    await expect(loadDesignSystem(entry)).rejects.toThrow(
      "`./thing.js` was loaded as a module: this design system is expected to use no `@plugin` or `@config`.",
    );
  });

  it.skipIf(!hasTailwind())("throws when the entry stylesheet does not exist, rather than compiling an empty system", async () => {
    await expect(loadDesignSystem(resolve(tmpdir(), "forge-design-system-absent", "entry.css"))).rejects.toThrow("ENOENT");
  });
});
