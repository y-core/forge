import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { baseDirHazards, createBuiltBundle, prepareUpload, removeBuiltBundle, uploadHazards } from "./built-upload";
import type { FakeBuild } from "./built-upload.fixture";
import { createFakeBuild } from "./built-upload.fixture";
import type { BuiltBundle } from "./types";

const roots: string[] = [];
let built: BuiltBundle;

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "forge-cf-built-upload-"));
  roots.push(root);
  built = createBuiltBundle(root);
});

function build(fake: FakeBuild): void {
  createFakeBuild(["--outdir", built.outdir, "--metafile", built.metafile, "--outfile", built.form], fake);
  prepareUpload(built, "index.js");
}

const messages = (rules: unknown, uploadSourceMaps?: unknown): string[] =>
  uploadHazards(built, "index.js", { rules, findAdditionalModules: undefined, uploadSourceMaps }).map((found) => found.message);

describe("createBuiltBundle and removeBuiltBundle", () => {
  it("keeps the metafile and the form outside the directory wrangler uploads from, and removes all of it", () => {
    build({});
    expect([dirname(built.metafile), dirname(built.form), readdirSync(built.outdir)]).toEqual([built.dir, built.dir, ["index.js"]]);
    removeBuiltBundle(built);
    expect(existsSync(built.dir)).toBe(false);
  });
});

describe("uploadHazards — a rule's glob, as wrangler matches the built file", () => {
  const cases: { glob: string; file: string; matches: boolean }[] = [
    { glob: "**/*.md", file: "page.md", matches: true },
    { glob: "**/*.md", file: "a/b/page.md", matches: true },
    { glob: "**/**/*.md", file: "page.md", matches: true },
    { glob: "*.md", file: "page.md", matches: true },
    { glob: "*.md", file: "a/page.md", matches: false },
    { glob: "a/**", file: "a/b/page.md", matches: true },
    { glob: "**/*.m?", file: "page.md", matches: false },
    { glob: "**/*.{md,mdx}", file: "page.md", matches: false },
    { glob: "**/*.md", file: "pageXmd", matches: false },
  ];
  for (const { glob, file, matches } of cases) {
    it(`${matches ? "matches" : "does not match"} \`${file}\` with \`${glob}\``, () => {
      build({ files: { "index.js": "x", [file]: "x" }, modules: { [`./${file}`]: "text/plain" } });
      expect(messages([{ type: "Text", globs: [glob] }])).toHaveLength(matches ? 0 : 1);
    });
  }
});

describe("uploadHazards — the glob it suggests", () => {
  const hash = "0123456789abcdef0123456789abcdef01234567";
  for (const [file, glob] of [
    [`${hash}-LICENSE`, "**/*LICENSE"],
    [`${hash}-raw.txt`, "**/*raw.txt"],
  ] as const) {
    it(`names the one file for \`${file.slice(41)}\`, and accepts its own suggestion`, () => {
      build({ files: { "index.js": "x", [file]: "x" }, modules: { [`./${file}`]: "application/octet-stream" } });
      const [found] = uploadHazards(built, "index.js", { rules: undefined, findAdditionalModules: undefined, uploadSourceMaps: undefined });
      expect([found?.detail[0]?.includes(`\`${glob}\``), messages([{ type: "Data", globs: [glob] }])]).toEqual([true, []]);
    });
  }
});

describe("uploadHazards — a module linking a source map", () => {
  const link = "//# sourceMappingURL=w.map";
  const cases: { name: string; text: string; setting: unknown; found: number }[] = [
    { name: "its last line", text: `x\n${link}\n\n`, setting: true, found: 1 },
    { name: "a line above another directive", text: `x\n${link}\n//# sourceURL=w\n`, setting: true, found: 1 },
    { name: "a line above code", text: `${link}\nx\n`, setting: true, found: 0 },
    { name: "its last line, with the setting unstated", text: `x\n${link}`, setting: undefined, found: 0 },
  ];
  for (const { name, text, setting, found } of cases) {
    it(`${found === 1 ? "refuses" : "allows"} the comment as ${name}`, () => {
      build({ files: { "index.js": "x", "w.txt": text }, modules: { "w.txt": "text/plain" } });
      expect(messages(undefined, setting)).toHaveLength(found);
    });
  }
});

describe("uploadHazards — the upload form", () => {
  it("reads a module's type from its part, not its file name", () => {
    build({ files: { "index.js": "x", "ab-raw.txt": "x" }, modules: { "./ab-raw.txt": "application/octet-stream" } });
    expect([messages([{ type: "Data", globs: ["**/*.txt"] }]), messages(undefined)]).toEqual([
      [],
      ["the built module `ab-raw.txt` is `Data`, but the first rule matching it would upload it as `Text`"],
    ]);
  });

  for (const [name, text] of [
    ["missing", null],
    ["not multipart", "nothing"],
  ] as const) {
    it(`refuses a form that is ${name}`, () => {
      build({});
      if (text === null) rmSync(built.form);
      else writeFileSync(built.form, text);
      expect(messages(undefined)).toEqual(["wrangler wrote no upload form forge can read, so forge cannot tell which modules the Worker needs"]);
    });
  }
});

describe("prepareUpload", () => {
  it("keeps a module of the Worker's named README.md, which a rule then attaches", () => {
    build({ files: { "index.js": "x", "README.md": "the app's own" }, modules: { "README.md": "text/plain" } });
    expect([messages([{ type: "Text", globs: ["**/*.md"] }]), readFileSync(join(built.outdir, "README.md"), "utf-8")]).toEqual([
      [],
      "the app's own",
    ]);
  });

  it("clears only the source map's `sourceRoot`", () => {
    const map = { version: 3, sourceRoot: built.outdir, sources: ["../../../../src/a.ts"], mappings: "AAAA" };
    build({ files: { "index.js": "x", "index.js.map": JSON.stringify(map) } });
    expect(JSON.parse(readFileSync(join(built.outdir, "index.js.map"), "utf-8"))).toEqual({ ...map, sourceRoot: "" });
  });
});

describe("baseDirHazards", () => {
  it("refuses a stated `base_dir` alone", () => {
    expect([baseDirHazards("w.jsonc", undefined), baseDirHazards("w.jsonc", "src").map(({ file }) => file)]).toEqual([[], ["w.jsonc"]]);
  });
});
