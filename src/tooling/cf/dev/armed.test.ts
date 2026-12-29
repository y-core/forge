import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { BUILD_HEADER, FACES_HEADER, TYPES_HEADER } from "../../assets/generated";
import {
  ARMED_BANNER,
  ARMED_MARKER,
  ARMED_MARKER_TEXT,
  DEV_ONLY_BINDINGS,
  hasArmedBanner,
  isArmedDirectory,
  isArmedFile,
  isArmedInput,
  isInsideArmedRoot,
  isTypesOnlyInput,
  markArmedOutput,
  withArmedBanner,
} from "./armed";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("isInsideArmedRoot", () => {
  const cwd = "/work/app";

  for (const outdir of [".forge/preview", "./.forge/a/b", "/work/app/.forge/x"]) {
    it(`holds ${outdir} inside .forge/`, () => {
      expect(isInsideArmedRoot(cwd, outdir)).toBe(true);
    });
  }

  for (const outdir of [".forge", ".forge/", "dist", "../.forge/x", ".forgery/x", "/elsewhere/.forge/x", ".forge/x/.."]) {
    it(`refuses ${outdir}`, () => {
      expect(isInsideArmedRoot(cwd, outdir)).toBe(false);
    });
  }
});

describe("withArmedBanner", () => {
  it("puts the banner above a trailing source-map line, leaving every earlier line where it was", () => {
    const source = "const a = 1;\nexport default a;\n//# sourceMappingURL=index.js.map\n";
    const banner = withArmedBanner(source);
    expect(banner).toBe(`const a = 1;\nexport default a;\n${ARMED_BANNER}\n//# sourceMappingURL=index.js.map\n`);
    expect(banner.split("\n").slice(0, 2)).toEqual(source.split("\n").slice(0, 2));
  });

  it("appends the banner as a line of its own when there is no source-map line", () => {
    expect([withArmedBanner("export default 1;\n"), withArmedBanner("export default 1;")]).toEqual([
      `export default 1;\n${ARMED_BANNER}\n`,
      `export default 1;\n${ARMED_BANNER}\n`,
    ]);
  });

  it("leaves a module that already carries it unchanged", () => {
    const once = withArmedBanner("export default 1;\n//# sourceMappingURL=a.js.map\n");
    expect(withArmedBanner(once)).toBe(once);
  });
});

describe("ARMED_BANNER", () => {
  for (const minify of [false, true]) {
    it(`survives a re-bundle through esbuild${minify ? ", minified" : ""}`, async () => {
      const { build } = await import("esbuild");
      const dir = mkdtempSync(join(tmpdir(), "forge-armed-rebundle-"));
      roots.push(dir);
      const entry = join(dir, "index.js");
      writeFileSync(entry, withArmedBanner("export default { fetch: () => new Response('ok') };\n"));
      const output = await build({ entryPoints: [entry], bundle: true, write: false, format: "esm", minify, logLevel: "silent" });
      expect(output.outputFiles.map((file) => hasArmedBanner(file.text))).toEqual([true]);
    });
  }
});

describe("hasArmedBanner", () => {
  for (const source of [`a;\n${ARMED_BANNER}\n`, "//! forge:armed"]) {
    it(`finds the banner in ${JSON.stringify(source)}`, () => {
      expect(hasArmedBanner(source)).toBe(true);
    });
  }

  for (const source of ["/* forge:armed */\n", "a;\n// forge:armed\n", "const a = 1; // forge:armed\n", "// forge:armedx\n", "a;\n"]) {
    it(`finds none in ${JSON.stringify(source)}`, () => {
      expect(hasArmedBanner(source)).toBe(false);
    });
  }
});

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "forge-armed-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe("isArmedFile and isArmedDirectory", () => {
  it("holds a file armed under `.forge/`, beneath a marker, or carrying the banner", () => {
    const root = tree({
      ".forge/p/index.js": "x",
      "dist/w/index.js": "x",
      [`dist/${ARMED_MARKER}`]: "",
      "vendor/w.js": `x;\n${ARMED_BANNER}\n`,
      "src/index.js": "x",
    });
    expect(["/.forge/p/index.js", "/dist/w/index.js", "/vendor/w.js", "/src/index.js"].map((path) => isArmedFile(root, `${root}${path}`))).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("holds a directory armed under `.forge/`, beneath a marker, or holding one", () => {
    const root = tree({ [`dist/w/${ARMED_MARKER}`]: "", [`site/${ARMED_MARKER}`]: "", "public/a.txt": "a" });
    expect([".forge/site", "dist", "site/sub", "public"].map((dir) => isArmedDirectory(root, join(root, dir)))).toEqual([true, true, true, false]);
  });
});

describe("isArmedInput and isTypesOnlyInput", () => {
  const BUILT = `${BUILD_HEADER}\nexport const assets = 1;\n`;
  const FACES = `${FACES_HEADER}\nexport const FACES = [];\n`;
  const TYPES = `${TYPES_HEADER}\nexport const assets = 1;\n`;

  const cases: {
    name: string;
    path?: string;
    project?: string;
    source?: string;
    beside?: Record<string, string>;
    armed: boolean;
    typesOnly?: boolean;
  }[] = [
    { name: "a built assets module", source: BUILT, armed: false },
    { name: "a faces module", path: ".forge/faces.ts", source: FACES, armed: false },
    { name: "a source file outside `.forge/`", path: "src/index.ts", source: "x", armed: false },
    { name: "a types-only assets module", source: TYPES, armed: true, typesOnly: true },
    { name: "a types-only module carrying the banner", source: `${TYPES}${ARMED_BANNER}\n`, armed: true },
    { name: "a hand-written module", source: "export const assets = 1;\n", armed: true },
    { name: "a header below the first line", source: `\n${BUILT}`, armed: true },
    { name: "a header with more text on its line", source: BUILT.replace("\n", " x\n"), armed: true },
    { name: "a built module carrying the banner", source: `${BUILT}${ARMED_BANNER}\n`, armed: true },
    { name: "a marker in `.forge/`", source: BUILT, beside: { [`.forge/${ARMED_MARKER}`]: "" }, armed: true },
    { name: "a marker at the root", source: BUILT, beside: { [ARMED_MARKER]: "" }, armed: true },
    { name: "a `.js` file", path: ".forge/assets.js", source: BUILT, armed: true },
    { name: "a file in a subfolder of `.forge/`", path: ".forge/prod/assets.ts", source: BUILT, armed: true },
    { name: "a `.forge/` in a subfolder that is not the config's", path: "packages/a/.forge/assets.ts", source: BUILT, armed: true },
    { name: "the `.forge/` of a config in a subfolder", path: "packages/a/.forge/assets.ts", project: "packages/a", source: BUILT, armed: false },
    { name: "the root's `.forge/` under a config in a subfolder", project: "config", source: BUILT, armed: false },
    {
      name: "a marker above a config in a subfolder",
      path: "packages/a/.forge/assets.ts",
      project: "packages/a",
      source: BUILT,
      beside: { [`packages/${ARMED_MARKER}`]: "" },
      armed: true,
    },
    { name: "a config that itself lies under `.forge/`", path: ".forge/p/.forge/assets.ts", project: ".forge/p", source: BUILT, armed: true },
    { name: "a file that does not exist", armed: true },
    { name: "a directory named like the assets module", beside: { ".forge/assets.ts/index.ts": BUILT }, armed: true },
  ];

  for (const { name, path = ".forge/assets.ts", project = ".", source, beside, armed, typesOnly = false } of cases) {
    it(`${armed ? "refuses" : "accepts"} ${name}`, () => {
      const root = tree({ ...beside, ...(source === undefined ? {} : { [path]: source }) });
      const file = join(root, path);
      expect([isArmedInput(root, join(root, project), file), isTypesOnlyInput(root, join(root, project), file)]).toEqual([armed, typesOnly]);
    });
  }

  it("leaves `isArmedFile` holding every file under `.forge/`, so a config pointing there is still refused", () => {
    const root = tree({ ".forge/assets.ts": BUILT });
    expect(isArmedFile(root, join(root, ".forge/assets.ts"))).toBe(true);
  });
});

describe("markArmedOutput", () => {
  it("writes the marker, banners every module but not the map, and returns the modules sorted", () => {
    const outdir = mkdtempSync(join(tmpdir(), "forge-armed-"));
    roots.push(outdir);
    mkdirSync(join(outdir, "chunk"));
    writeFileSync(join(outdir, "index.js"), "export default 1;\n");
    writeFileSync(join(outdir, "chunk", "a.mjs"), "export const a = 1;\n");
    writeFileSync(join(outdir, "index.js.map"), "{}");

    expect(markArmedOutput(outdir)).toEqual(["chunk/a.mjs", "index.js"]);
    expect([
      readFileSync(join(outdir, ARMED_MARKER), "utf-8"),
      readFileSync(join(outdir, "index.js"), "utf-8").includes(ARMED_BANNER),
      readFileSync(join(outdir, "chunk", "a.mjs"), "utf-8").includes(ARMED_BANNER),
      readFileSync(join(outdir, "index.js.map"), "utf-8"),
    ]).toEqual([ARMED_MARKER_TEXT, true, true, "{}"]);
  });

  it("returns nothing, with the marker written, when the directory holds no module", () => {
    const outdir = mkdtempSync(join(tmpdir(), "forge-armed-"));
    roots.push(outdir);
    expect([markArmedOutput(outdir), existsSync(join(outdir, ARMED_MARKER))]).toEqual([[], true]);
  });
});

describe("DEV_ONLY_BINDINGS", () => {
  const src = resolve(import.meta.dir, "../../..");
  const devModules = readdirSync(src, { recursive: true })
    .filter((path) => /\.dev\.tsx?$/.test(path))
    .map((path) => readFileSync(join(src, path), "utf-8"));

  for (const name of DEV_ONLY_BINDINGS) {
    it(`names \`${name}\`, which some development module reads`, () => {
      expect(devModules.some((text) => text.includes(name))).toBe(true);
    });
  }
});
