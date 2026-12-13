import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isCssSourceCovered, stylesheetPath } from "../../../tooling/assets/css-declaration";

const { compile } = await import("tailwindcss");

const repoRoot = realpathSync(resolve(import.meta.dir, "../../../.."));
const cssDir = resolve(repoRoot, "src/ui/assets/css");
const appDir = realpathSync(mkdtempSync(join(tmpdir(), "forge-tailwind-sources-")));
mkdirSync(join(appDir, "node_modules/@y-core"), { recursive: true });
symlinkSync(dirname(fileURLToPath(import.meta.resolve("tailwindcss/index.css"))), join(appDir, "node_modules/tailwindcss"));
symlinkSync(repoRoot, join(appDir, "node_modules/@y-core/forge"));

afterAll(() => rmSync(appDir, { recursive: true, force: true }));

const EXCLUDED = "*.{test,browser,fixture}.*";

const loadStylesheet = async (id: string, base: string): Promise<{ path: string; base: string; content: string }> => {
  const path = stylesheetPath(id, base);
  return { path, base: dirname(path), content: readFileSync(path, "utf-8") };
};

const compileApp = (css: string) => compile(css, { base: appDir, loadStylesheet });

describe("tailwind.css", () => {
  it("turns automatic source detection off for the whole build", async () => {
    expect((await compileApp('@import "@y-core/forge/ui/assets/css/tailwind.css";\n')).root).toBe("none");
  });

  it("leaves an app's own @source based at the app's stylesheet", async () => {
    const { sources } = await compileApp('@import "@y-core/forge/ui/assets/css/tailwind.css";\n@source "./src";\n');
    expect(sources.filter((source) => source.base === appDir)).toEqual([{ base: appDir, pattern: "./src", negated: false }]);
  });
});

describe("forge.css", () => {
  it("excludes tests, browser specs, fixtures, the class-group table and generated node bundles across all of src/ui", async () => {
    const { sources } = await compileApp('@import "tailwindcss" source(none);\n@import "@y-core/forge/ui/assets/css/forge.css";\n');
    expect(sources.filter((source) => source.negated)).toEqual([
      { base: cssDir, pattern: `../../**/${EXCLUDED}`, negated: true },
      { base: cssDir, pattern: "../../core/utils/class-groups.ts", negated: true },
      { base: cssDir, pattern: "../../**/*.node.mjs", negated: true },
    ]);
  });
});

const DEFAULT_APP_STYLESHEET_UNMINIFIED_BUDGET = 128_000;

const byteLength = (text: string): number => new TextEncoder().encode(text).byteLength;

const scannedCandidates = (sources: readonly { base: string; pattern: string; negated: boolean }[]): string[] => {
  const candidates = new Set<string>();
  for (const source of sources.filter((declared) => !declared.negated)) {
    const root = resolve(source.base, source.pattern);
    for (const entry of readdirSync(root, { recursive: true })) {
      const path = join(root, entry);
      if (!statSync(path).isFile() || !isCssSourceCovered(sources, path)) continue;
      for (const token of readFileSync(path, "utf-8").split(/[\s"'`]+/)) if (token !== "") candidates.add(token);
    }
  }
  return [...candidates];
};

describe("the default app stylesheet", () => {
  it("compiles within its byte budget, with forge.css scanning only files that render", async () => {
    const compiled = await compileApp('@import "@y-core/forge/ui/assets/css/tailwind.css";\n');
    const unscanned = byteLength(compiled.build([]));
    const bytes = byteLength(compiled.build(scannedCandidates(compiled.sources)));

    expect(bytes > unscanned, "the scan found no class forge.css's sources render").toBe(true);
    expect(
      bytes,
      `the default app stylesheet compiles to ${bytes} bytes, over DEFAULT_APP_STYLESHEET_UNMINIFIED_BUDGET (${DEFAULT_APP_STYLESHEET_UNMINIFIED_BUDGET}): a generated or non-rendering file has probably entered forge.css's scan; exclude it with \`@source not\` (FORGE_STRUCTURE.md §3d)`,
    ).toBeLessThanOrEqual(DEFAULT_APP_STYLESHEET_UNMINIFIED_BUDGET);
  });
});

for (const namespace of ["auth", "render/htmx", "logging", "app"]) {
  describe(`@y-core/forge/${namespace}/sources.css`, () => {
    const directory = resolve(repoRoot, "src", namespace);
    const subpath = `@y-core/forge/${namespace}/sources.css`;

    it("resolves through the export map to the namespace's own directory", () => {
      expect(stylesheetPath(subpath, appDir)).toBe(resolve(directory, "sources.css"));
    });

    it("scans its namespace directory, minus tests, browser specs and fixtures, whatever the app's base", async () => {
      const { root, sources } = await compileApp(`@import "tailwindcss" source(none);\n@import "${subpath}";\n`);
      expect({ root, sources }).toEqual({
        root: "none",
        sources: [
          { base: directory, pattern: "./", negated: false },
          { base: directory, pattern: `./**/${EXCLUDED}`, negated: true },
        ],
      });
    });
  });
}

describe("tailwind.css theme variables", () => {
  it("declares no custom property as a var() of itself, which would void the shape radii inside a shadow root", async () => {
    const css = (await compileApp('@import "@y-core/forge/ui/assets/css/tailwind.css";\n')).build([
      "rounded-field",
      "rounded-box",
      "rounded-selector",
    ]);
    const cyclic = [...css.matchAll(/(--[a-z0-9-]+)\s*:\s*var\((--[a-z0-9-]+)\)\s*;/g)]
      .filter((match) => match[1] === match[2])
      .map((match) => match[1]);
    expect({ cyclic, rounded: css.includes(".rounded-field {") }).toEqual({ cyclic: [], rounded: true });
  });
});

describe("markdown.css", () => {
  it("resolves through the export map to the shipped sheet", () => {
    expect(stylesheetPath("@y-core/forge/ui/assets/css/markdown.css", appDir)).toBe(resolve(cssDir, "markdown.css"));
  });

  it("compiled after tailwind.css, emits every theme variable its --markdown-* properties fall back to, and keeps its rules", async () => {
    const sheet = readFileSync(resolve(cssDir, "markdown.css"), "utf-8");
    const fallbacks = [...new Set([...sheet.matchAll(/var\(--markdown-[a-z-]+, var\((--[a-z0-9-]+)\)\)/g)].map((match) => match[1] ?? ""))];
    const css = (
      await compileApp('@import "@y-core/forge/ui/assets/css/tailwind.css";\n@import "@y-core/forge/ui/assets/css/markdown.css";\n')
    ).build([]);

    expect({
      fallbacks: fallbacks.length > 0,
      missing: fallbacks.filter((name) => !new RegExp(`${name}\\s*:`).test(css)),
      rules: css.includes(":where(.markdown"),
    }).toEqual({ fallbacks: true, missing: [], rules: true });
  });
});
