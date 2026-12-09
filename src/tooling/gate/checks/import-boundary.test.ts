import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import type { FeatureManifest } from "../../curate/types";
import { createFailure } from "../finding";
import { gateFixtureRoot } from "./gate.fixture";
import { checkImportBoundary, listGuardedSubpaths, isGuarded } from "./import-boundary";
import type { ImportBoundaryCheckOptions } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(...args: Parameters<typeof gateFixtureRoot>): string {
  const root = gateFixtureRoot(...args);
  roots.push(root);
  return root;
}

const BUILD_DIRS = ["src/tooling", "src/ui/assets/build"] as const;

const EXPORTS = {
  "./http": { import: "./src/http/mod.ts", types: "./src/http/mod.ts" },
  "./tooling/assets": { import: "./src/tooling/assets/mod.ts", types: "./src/tooling/assets/mod.ts" },
  "./ui/assets/build": { import: "./src/ui/assets/build/mod.ts", types: "./src/ui/assets/build/mod.ts" },
  "./ui/assets/css/*.css": "./src/ui/assets/css/*.css",
};

const guardedTrees = Object.fromEntries(BUILD_DIRS.map((dir) => [`${dir}/.keep`, ""]));

function project(files: Record<string, string>): ImportBoundaryCheckOptions {
  return {
    root: fixtureRoot({ ...guardedTrees, ...files }, "forge-ib-"),
    packageName: "@y-core/forge",
    exports: EXPORTS,
    guarded: BUILD_DIRS,
    sources: ["src"],
  };
}

function reasoned(paths: readonly string[]): ReadonlyMap<string, string> {
  return new Map(paths.map((path) => [path, "the composition root"]));
}

function app(files: Record<string, string>, crossings?: readonly string[]): ImportBoundaryCheckOptions {
  return {
    root: fixtureRoot(files, "forge-ib-app-"),
    guarded: ["src/showcase"],
    ...(crossings === undefined ? {} : { crossings: reasoned(crossings) }),
  };
}

const SHOWCASE = { "src/showcase/mod.ts": "export const registerShowcase = () => 1;\n" };

describe("isGuarded", () => {
  it("accepts a guarded directory itself and anything under it", () => {
    expect(isGuarded("src/tooling", BUILD_DIRS)).toBe(true);
    expect(isGuarded("src/tooling/gate/checks/exports.ts", BUILD_DIRS)).toBe(true);
    expect(isGuarded("src/ui/assets/build/color.ts", BUILD_DIRS)).toBe(true);
  });

  it("does not mistake a sibling with the same prefix for a guarded directory", () => {
    expect(isGuarded("src/tooling-helpers/thing.ts", BUILD_DIRS)).toBe(false);
    expect(isGuarded("src/ui/assets/glyphs.ts", BUILD_DIRS)).toBe(false);
  });
});

describe("listGuardedSubpaths", () => {
  it("names every published subpath whose target is guarded, as a consumer spells it", () => {
    const found = listGuardedSubpaths({ packageName: "@y-core/forge", exports: EXPORTS, guarded: BUILD_DIRS });

    expect([...found.entries()].sort()).toEqual([
      ["@y-core/forge/tooling/assets", "src/tooling/assets/mod.ts"],
      ["@y-core/forge/ui/assets/build", "src/ui/assets/build/mod.ts"],
    ]);
  });

  it("omits an unguarded subpath, so importing it is never reported", () => {
    expect(listGuardedSubpaths({ packageName: "@y-core/forge", exports: EXPORTS, guarded: BUILD_DIRS }).has("@y-core/forge/http")).toBe(false);
  });

  it("is empty for an application that publishes nothing", () => {
    expect(listGuardedSubpaths({ exports: EXPORTS, guarded: BUILD_DIRS }).size).toBe(0);
    expect(listGuardedSubpaths({ packageName: "@y-core/forge", guarded: BUILD_DIRS }).size).toBe(0);
  });

  it("reads a string target, and falls back to `types` for an entry carrying no `import`", () => {
    const found = listGuardedSubpaths({
      packageName: "pkg",
      exports: { "./a": "./src/tooling/a.ts", "./b": { types: "./src/tooling/b.d.ts" }, "./c": {} },
      guarded: BUILD_DIRS,
    });

    expect([...found.entries()].sort()).toEqual([
      ["pkg/a", "src/tooling/a.ts"],
      ["pkg/b", "src/tooling/b.d.ts"],
    ]);
  });
});

describe("checkImportBoundary — a build-time tree", () => {
  it("passes an unguarded module that imports only unguarded modules", () => {
    const result = checkImportBoundary(
      project({
        "src/http/mod.ts": 'export { html } from "./html";\n',
        "src/http/html.ts": "export const html = 1;\n",
        "src/tooling/assets/mod.ts": 'export { safeJoin } from "./paths";\n',
        "src/tooling/assets/paths.ts": 'import { resolve } from "node:path";\nexport const safeJoin = resolve;\n',
      }),
    );

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.summary).toBe("2 sources outside `src/tooling`, `src/ui/assets/build` import nothing inside them");
  });

  it("reports a relative import into a guarded directory, with the file, line and resolved target", () => {
    const result = checkImportBoundary(
      project({
        "src/http/mod.ts": '/** doc */\nexport { safeJoin } from "../tooling/assets/paths";\n',
        "src/tooling/assets/paths.ts": "export const safeJoin = 1;\n",
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.file).toBe("src/http/mod.ts");
    expect(result.findings[0]?.line).toBe(2);
    expect(result.findings[0]?.message).toBe("import boundary crossed — `../tooling/assets/paths` resolves to `src/tooling/assets/paths.ts`");
  });

  it("tells the author which directories are guarded and how to clear the finding", () => {
    const result = checkImportBoundary(
      project({
        "src/http/mod.ts": 'export { safeJoin } from "../tooling/assets/paths";\n',
        "src/tooling/assets/paths.ts": "export const safeJoin = 1;\n",
      }),
    );

    expect(result.findings[0]?.detail).toEqual([
      "nothing outside `src/tooling`, `src/ui/assets/build` may import from inside them at value",
      "move the importing module inside the guarded tree, or drop the import",
    ]);
  });

  it("resolves a directory specifier through its `mod.ts`", () => {
    const result = checkImportBoundary(
      project({
        "src/http/mod.ts": 'export { safeJoin } from "../tooling/assets";\n',
        "src/tooling/assets/mod.ts": "export const safeJoin = 1;\n",
      }),
    );

    expect(result.findings[0]?.message).toBe("import boundary crossed — `../tooling/assets` resolves to `src/tooling/assets/mod.ts`");
  });

  it("reports a self-import by package name, which resolves to nothing relative", () => {
    const result = checkImportBoundary(
      project({
        "src/http/mod.ts": 'export { hashString } from "@y-core/forge/tooling/assets";\n',
        "src/tooling/assets/mod.ts": "export const hashString = 1;\n",
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.findings[0]?.message).toBe("import boundary crossed — `@y-core/forge/tooling/assets` resolves to `src/tooling/assets/mod.ts`");
  });

  it("reports a module no barrel exports, which no reachability walk would find", () => {
    const result = checkImportBoundary(
      project({
        "src/http/mod.ts": "export const html = 1;\n",
        "src/ui/orphan.ts": 'import { safeJoin } from "../tooling/assets/paths";\nexport const x = safeJoin;\n',
        "src/tooling/assets/paths.ts": "export const safeJoin = 1;\n",
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.findings[0]?.file).toBe("src/ui/orphan.ts");
  });

  it("reports a side-effect import and a dynamic one, neither of which binds a name", () => {
    const result = checkImportBoundary(
      project({
        "src/http/mod.ts": 'import "../tooling/assets/paths";\nexport const later = () => import("../tooling/assets/paths");\n',
        "src/tooling/assets/paths.ts": "export const safeJoin = 1;\n",
      }),
    );

    expect(result.findings.map((finding) => finding.line)).toEqual([1, 2]);
  });

  it("allows a type-only import, which is erased before anything is bundled", () => {
    const result = checkImportBoundary(
      project({
        "src/http/mod.ts": 'import type { Paths } from "../tooling/assets/paths";\nexport type P = Paths;\n',
        "src/tooling/assets/paths.ts": "export type Paths = string;\n",
      }),
    );

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it("allows a spec to import the guarded module it covers, because a spec is not shipped", () => {
    const result = checkImportBoundary(
      project({
        "src/http/mod.ts": "export const html = 1;\n",
        "src/ui/thing.test.ts": 'import { safeJoin } from "../tooling/assets/paths";\nexport const x = safeJoin;\n',
        "src/tooling/assets/paths.ts": "export const safeJoin = 1;\n",
      }),
    );

    expect(result.ok).toBe(true);
  });

  it("allows a `*.fixture.ts` the same import, because `files` excludes one from the tarball", () => {
    const result = checkImportBoundary(
      project({
        "src/http/mod.ts": "export const html = 1;\n",
        "src/ui/thing.fixture.ts": 'import { safeJoin } from "../tooling/assets/paths";\nexport const x = safeJoin;\n',
        "src/tooling/assets/paths.ts": "export const safeJoin = 1;\n",
      }),
    );

    expect(result.ok).toBe(true);
  });

  it("allows a guarded module to import another one, which is the whole point of the container", () => {
    const result = checkImportBoundary(
      project({
        "src/tooling/gate/mod.ts": 'export { safeJoin } from "../assets/paths";\n',
        "src/tooling/assets/paths.ts": "export const safeJoin = 1;\n",
        "src/ui/assets/build/color.ts": 'import { safeJoin } from "../../assets/paths";\nexport const c = safeJoin;\n',
      }),
    );

    expect(result.ok).toBe(true);
  });

  it("refuses a green verdict when the source directory holds nothing", () => {
    const result = checkImportBoundary({ ...project({}), sources: ["src"] });

    expect(result.ok).toBe(false);
    expect(result.findings[0]?.message).toBe("`src` matched no source — refusing to report a green import-boundary gate that scanned nothing");
  });

  it("names every source directory when none of them holds a source", () => {
    const result = checkImportBoundary({ ...project({}), sources: ["src", "lib"] });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual([
      "`src`, `lib` matched no source — refusing to report a green import-boundary gate that scanned nothing",
    ]);
  });

  it("fails on a `sources` entry naming no directory, even beside one that finds files", () => {
    const result = checkImportBoundary({ ...project({ "src/http/mod.ts": "export const a = 1;\n" }), sources: ["src", "lib"] });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["`sources` entry `lib` names no directory under the root"]);
  });
});

describe("checkImportBoundary — a `#` specifier through the `imports` map", () => {
  const manifest = (imports: Record<string, unknown>): string => JSON.stringify({ name: "app", imports });

  it("reports a `#` specifier whose target is guarded, with the file, line and target", () => {
    const result = checkImportBoundary(
      project({
        "package.json": manifest({ "#assets/*": "./src/tooling/assets/*.ts" }),
        "src/http/mod.ts": '/** doc */\nexport { safeJoin } from "#assets/paths";\n',
        "src/tooling/assets/paths.ts": "export const safeJoin = 1;\n",
      }),
    );

    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      ["src/http/mod.ts", 2, "import boundary crossed — `#assets/paths` resolves to `src/tooling/assets/paths.ts`"],
    ]);
  });

  it("reports a `#` specifier whose guarded target sits only under `forge-dev`, since that build bundles it", () => {
    const result = checkImportBoundary(
      project({
        "package.json": manifest({ "#relax/paths": { "forge-dev": "./src/tooling/assets/paths.ts", default: "./src/http/paths.ts" } }),
        "src/http/mod.ts": 'export { safeJoin } from "#relax/paths";\n',
        "src/http/paths.ts": "export const safeJoin = 0;\n",
        "src/tooling/assets/paths.ts": "export const safeJoin = 1;\n",
      }),
    );

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "import boundary crossed — `#relax/paths` resolves to `src/tooling/assets/paths.ts`",
    ]);
  });

  it("reports one finding per guarded target when a `#` specifier's targets land in more than one guarded file", () => {
    const result = checkImportBoundary(
      project({
        "package.json": manifest({
          "#relax/paths": { "forge-dev": "./src/tooling/assets/paths.dev.ts", default: "./src/ui/assets/build/paths.ts" },
        }),
        "src/http/mod.ts": '/** doc */\nexport { safeJoin } from "#relax/paths";\n',
        "src/tooling/assets/paths.dev.ts": "export const safeJoin = 1;\n",
        "src/ui/assets/build/paths.ts": "export const safeJoin = 0;\n",
      }),
    );
    const detail = [
      "nothing outside `src/tooling`, `src/ui/assets/build` may import from inside them at value",
      "move the importing module inside the guarded tree, or drop the import",
    ];

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      createFailure("import boundary crossed — `#relax/paths` resolves to `src/tooling/assets/paths.dev.ts`", {
        file: "src/http/mod.ts",
        line: 2,
        detail,
      }),
      createFailure("import boundary crossed — `#relax/paths` resolves to `src/ui/assets/build/paths.ts`", {
        file: "src/http/mod.ts",
        line: 2,
        detail,
      }),
    ]);
  });

  it("passes a `#` specifier whose every target stays outside the guarded trees", () => {
    const result = checkImportBoundary(
      project({
        "package.json": manifest({ "#relax/paths": { "forge-dev": "./src/http/paths.dev.ts", default: "./src/http/paths.ts" } }),
        "src/http/mod.ts": 'export { safeJoin } from "#relax/paths";\n',
        "src/http/paths.ts": "export const safeJoin = 0;\n",
      }),
    );

    expect(result.findings).toEqual([]);
  });

  it("ignores a `#` specifier the manifest does not map", () => {
    const result = checkImportBoundary(
      project({
        "package.json": manifest({ "#assets/*": "./src/tooling/assets/*.ts" }),
        "src/http/mod.ts": 'export { safeJoin } from "#tooling/paths";\n',
      }),
    );

    expect(result.findings).toEqual([]);
  });

  it("allows a type-only `#` import of a guarded target, as it allows a relative one", () => {
    const result = checkImportBoundary(
      project({
        "package.json": manifest({ "#assets/*": "./src/tooling/assets/*.ts" }),
        "src/http/mod.ts": 'import type { Paths } from "#assets/paths";\nexport type P = Paths;\n',
        "src/tooling/assets/paths.ts": "export type Paths = string;\n",
      }),
    );

    expect(result.findings).toEqual([]);
  });

  it("reports a skeleton module reaching a one-way slice through a `#` specifier", () => {
    const result = checkImportBoundary(
      app({
        ...SHOWCASE,
        "package.json": manifest({ "#showcase": "./src/showcase/mod.ts" }),
        "src/views/layout.ts": 'import { registerShowcase } from "#showcase";\nexport const l = registerShowcase;\n',
      }),
    );

    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["src/views/layout.ts", "import boundary crossed — `#showcase` resolves to `src/showcase/mod.ts`"],
    ]);
  });
});

describe("checkImportBoundary — a specifier through a tsconfig `paths` alias", () => {
  const tsconfig = (paths: Record<string, string[]>): string => JSON.stringify({ compilerOptions: { paths } });

  it("reports an alias whose target is guarded, with the file, line and resolved target", () => {
    const result = checkImportBoundary(
      project({
        "tsconfig.json": tsconfig({ "~build/*": ["./src/tooling/*"] }),
        "src/tooling/assets/mod.ts": "export const a = 1;\n",
        "src/http/mod.ts": 'import { a } from "~build/assets/mod";\nexport const h = a;\n',
      }),
    );

    expect([result.ok, result.findings.map((finding) => [finding.file, finding.line, finding.message])]).toEqual([
      false,
      [["src/http/mod.ts", 1, "import boundary crossed — `~build/assets/mod` resolves to `src/tooling/assets/mod.ts`"]],
    ]);
  });

  it("reports a `.js`-suffixed alias whose target is guarded, resolved to the TypeScript source the bundler takes", () => {
    const result = checkImportBoundary(
      project({
        "tsconfig.json": tsconfig({ "~build/*": ["./src/tooling/*"] }),
        "src/tooling/assets/mod.ts": "export const a = 1;\n",
        "src/http/mod.ts": 'export const h = 1;\nimport { a } from "~build/assets/mod.js";\n',
      }),
    );

    expect([result.ok, result.findings.map((finding) => [finding.file, finding.line, finding.message])]).toEqual([
      false,
      [["src/http/mod.ts", 2, "import boundary crossed — `~build/assets/mod.js` resolves to `src/tooling/assets/mod.ts`"]],
    ]);
  });

  it("reports a skeleton module reaching a one-way slice through an alias, naming the file its relative form names", () => {
    const result = checkImportBoundary(
      app({
        ...SHOWCASE,
        "tsconfig.json": tsconfig({ "~showcase/*": ["./src/showcase/*"] }),
        "src/views/layout.tsx": 'import { registerShowcase } from "~showcase/mod";\nexport const l = registerShowcase;\n',
      }),
    );

    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["src/views/layout.tsx", "import boundary crossed — `~showcase/mod` resolves to `src/showcase/mod.ts`"],
    ]);
  });

  it("fails on a tsconfig.json that does not parse, since an alias it hides cannot be judged", () => {
    const result = checkImportBoundary(project({ "tsconfig.json": '{ "compilerOptions": ', "src/http/mod.ts": "export const h = 1;\n" }));
    const prefix = "`tsconfig.json` does not parse as JSONC";

    expect([result.ok, result.findings.map((finding) => [finding.file, finding.message.slice(0, prefix.length), finding.detail])]).toEqual([
      false,
      [["tsconfig.json", prefix, ["an alias the gate cannot read may cross a guarded tree unseen"]]],
    ]);
  });

  it("passes an alias whose target stays outside the guarded trees", () => {
    const result = checkImportBoundary(
      project({
        "tsconfig.json": tsconfig({ "@http/*": ["./src/http/*"] }),
        "src/http/html.ts": "export const html = 1;\n",
        "src/views/page.ts": 'import { html } from "@http/html";\nexport const p = html;\n',
      }),
    );

    expect([result.ok, result.findings]).toEqual([true, []]);
  });

  it("passes a named crossing importing the slice through an alias", () => {
    const result = checkImportBoundary(
      app(
        {
          ...SHOWCASE,
          "tsconfig.json": tsconfig({ "~showcase/*": ["./src/showcase/*"] }),
          "src/router.tsx": 'import { registerShowcase } from "~showcase/mod";\nexport const r = registerShowcase;\n',
        },
        ["src/router.tsx"],
      ),
    );

    expect([result.ok, result.findings]).toEqual([true, []]);
  });

  it("allows a type-only import through an alias into a guarded tree, as it allows a relative one", () => {
    const result = checkImportBoundary(
      project({
        "tsconfig.json": tsconfig({ "~build/*": ["./src/tooling/*"] }),
        "src/tooling/assets/mod.ts": "export type A = string;\n",
        "src/http/mod.ts": 'import type { A } from "~build/assets/mod";\nexport type H = A;\n',
      }),
    );

    expect([result.ok, result.findings]).toEqual([true, []]);
  });

  it("passes an alias into a guarded tree whose target module does not exist", () => {
    const result = checkImportBoundary(
      project({
        "tsconfig.json": tsconfig({ "~build/*": ["./src/tooling/*"] }),
        "src/http/mod.ts": 'import { a } from "~build/assets/mod";\nexport const h = a;\n',
      }),
    );

    expect([result.ok, result.findings]).toEqual([true, []]);
  });
});

describe("checkImportBoundary — a one-way slice with a named crossing", () => {
  it("reports a skeleton view importing the slice, naming the `.tsx` target", () => {
    const result = checkImportBoundary(
      app({ ...SHOWCASE, "src/views/layout.tsx": 'import { registerShowcase } from "../showcase/mod";\nexport const l = registerShowcase;\n' }),
    );

    expect(result.ok).toBe(false);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.file).toBe("src/views/layout.tsx");
    expect(result.findings[0]?.message).toBe("import boundary crossed — `../showcase/mod` resolves to `src/showcase/mod.ts`");
  });

  it("resolves a `.tsx` target inside the slice to its file", () => {
    const result = checkImportBoundary(
      app({
        "src/showcase/views/page.tsx": "export const Page = () => 1;\n",
        "src/views/layout.tsx": 'import { Page } from "../showcase/views/page";\nexport const l = Page;\n',
      }),
    );

    expect(result.findings[0]?.message).toBe("import boundary crossed — `../showcase/views/page` resolves to `src/showcase/views/page.tsx`");
  });

  it("passes the composition root when it is named as the crossing", () => {
    const result = checkImportBoundary(
      app(
        {
          ...SHOWCASE,
          "src/views/layout.tsx": "export const Layout = () => 1;\n",
          "src/router.tsx": 'import { registerShowcase } from "./showcase/mod";\nexport const r = registerShowcase;\n',
        },
        ["src/router.tsx"],
      ),
    );

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.summary).toBe("1 sources outside `src/showcase` import nothing inside them, save `src/router.tsx`");
  });

  it("does not stretch a crossing to another file with the same basename", () => {
    const result = checkImportBoundary(
      app(
        {
          ...SHOWCASE,
          "src/router.tsx": "export const r = 1;\n",
          "src/admin/router.tsx": 'import { registerShowcase } from "../showcase/mod";\nexport const r = registerShowcase;\n',
        },
        ["src/router.tsx"],
      ),
    );

    expect(result.ok).toBe(false);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.file).toBe("src/admin/router.tsx");
  });

  it("passes the slice importing the skeleton, because the boundary runs one way", () => {
    const result = checkImportBoundary(
      app({
        "src/views/layout.tsx": "export const Layout = () => 1;\n",
        "src/showcase/views/page.tsx": 'import { Layout } from "../../views/layout";\nexport const Page = Layout;\n',
      }),
    );

    expect(result.ok).toBe(true);
  });

  it("passes a skeleton module importing only a type from the slice", () => {
    const result = checkImportBoundary(
      app({
        "src/showcase/model/demo.ts": "export type Demo = string;\n",
        "src/views/layout.tsx": 'import type { Demo } from "../showcase/model/demo";\nexport type D = Demo;\n',
      }),
    );

    expect(result.ok).toBe(true);
  });

  it("fails a crossing mapped to a blank reason", () => {
    const result = checkImportBoundary({
      ...app({ ...SHOWCASE, "src/router.tsx": 'import { registerShowcase } from "./showcase/mod";\n' }),
      crossings: new Map([["src/router.tsx", " "]]),
    });

    expect([result.ok, result.findings.map((finding) => finding.message)]).toEqual([false, ["crossing `src/router.tsx` gives no reason"]]);
  });

  it("fails a crossing that names no scanned file, so a renamed composition root cannot leave a dead exemption", () => {
    const result = checkImportBoundary(app({ ...SHOWCASE, "src/app.tsx": "export const a = 1;\n" }, ["src/router.tsx"]));

    expect(result.ok).toBe(false);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message).toBe("crossing `src/router.tsx` names no source the walk judges");
  });

  it("fails a crossing that sits inside the guarded tree, which the walk never judges", () => {
    const result = checkImportBoundary(app({ ...SHOWCASE, "src/app.tsx": "export const a = 1;\n" }, ["src/showcase/mod.ts"]));

    expect(result.ok).toBe(false);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message).toBe("crossing `src/showcase/mod.ts` names no source the walk judges");
  });

  it("names the crossings in the finding a non-crossing file raises", () => {
    const result = checkImportBoundary(
      app(
        {
          ...SHOWCASE,
          "src/router.tsx": 'import { registerShowcase } from "./showcase/mod";\nexport const r = registerShowcase;\n',
          "src/views/layout.tsx": 'import { registerShowcase } from "../showcase/mod";\nexport const l = registerShowcase;\n',
        },
        ["src/router.tsx"],
      ),
    );

    expect(result.findings.map((finding) => [finding.file, finding.detail])).toEqual([
      [
        "src/views/layout.tsx",
        [
          "nothing outside `src/showcase`, or the named crossing(s) `src/router.tsx`, may import from inside them at value",
          "move the importing module inside the guarded tree, or drop the import",
        ],
      ],
    ]);
  });

  it("passes every file named as a crossing, and lists them all in the summary", () => {
    const importer = 'import { registerShowcase } from "./showcase/mod";\nexport const r = registerShowcase;\n';
    const result = checkImportBoundary(
      app({ ...SHOWCASE, "src/router.tsx": importer, "src/worker.ts": importer }, ["src/router.tsx", "src/worker.ts"]),
    );

    expect(result.ok).toBe(true);
    expect(result.summary).toBe("0 sources outside `src/showcase` import nothing inside them, save `src/router.tsx`, `src/worker.ts`");
  });

  it("reports a stale crossing as a finding on no file, with the spelling a crossing needs", () => {
    const result = checkImportBoundary(app({ ...SHOWCASE, "src/app.tsx": "export const a = 1;\n" }, ["src/router.tsx"]));

    expect(result.findings).toEqual([
      {
        level: "fail",
        message: "crossing `src/router.tsx` names no source the walk judges",
        detail: [
          "a crossing must be a scanned file outside every guarded path, spelled as the walk reports it — root-relative, with its extension",
        ],
      },
    ]);
  });

  it("does not exempt a crossing spelled with a leading `./`, and fails it as stale", () => {
    const result = checkImportBoundary(
      app({ ...SHOWCASE, "src/router.tsx": 'import { registerShowcase } from "./showcase/mod";\nexport const r = registerShowcase;\n' }, [
        "./src/router.tsx",
      ]),
    );

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["src/router.tsx", "import boundary crossed — `./showcase/mod` resolves to `src/showcase/mod.ts`"],
      [undefined, "crossing `./src/router.tsx` names no source the walk judges"],
    ]);
  });

  it("does not exempt a crossing spelled without its extension, and fails it as stale", () => {
    const result = checkImportBoundary(
      app({ ...SHOWCASE, "src/router.tsx": 'import { registerShowcase } from "./showcase/mod";\nexport const r = registerShowcase;\n' }, [
        "src/router",
      ]),
    );

    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["src/router.tsx", "import boundary crossed — `./showcase/mod` resolves to `src/showcase/mod.ts`"],
      [undefined, "crossing `src/router` names no source the walk judges"],
    ]);
  });

  it("does not stretch a crossing naming a directory over the files inside it", () => {
    const result = checkImportBoundary(
      app({ ...SHOWCASE, "src/views/layout.tsx": 'import { registerShowcase } from "../showcase/mod";\nexport const l = registerShowcase;\n' }, [
        "src/views",
      ]),
    );

    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["src/views/layout.tsx", "import boundary crossed — `../showcase/mod` resolves to `src/showcase/mod.ts`"],
      [undefined, "crossing `src/views` names no source the walk judges"],
    ]);
  });

  it("fails a crossing that names a spec, which the walk never scans", () => {
    const result = checkImportBoundary(
      app({ ...SHOWCASE, "src/router.tsx": "export const r = 1;\n", "src/router.test.tsx": "export const t = 1;\n" }, ["src/router.test.tsx"]),
    );

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["crossing `src/router.test.tsx` names no source the walk judges"]);
  });
});

describe("checkImportBoundary — a guarded entry that would guard nothing", () => {
  const VIEW_IMPORTS_SHOWCASE = {
    ...SHOWCASE,
    "src/views/x.ts": 'import { registerShowcase } from "../showcase/mod";\nexport const x = registerShowcase;\n',
  };

  function guarding(guarded: readonly string[]): ImportBoundaryCheckOptions {
    return { root: fixtureRoot(VIEW_IMPORTS_SHOWCASE, "forge-ib-guard-"), guarded };
  }

  const SPELLING = ["a guarded path must be root-relative, spelled as the walk reports it — no leading `./`, no trailing `/`, no `..`"];

  it("fails the outside import under the canonical spelling", () => {
    const result = checkImportBoundary(guarding(["src/showcase"]));

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["src/views/x.ts", "import boundary crossed — `../showcase/mod` resolves to `src/showcase/mod.ts`"],
    ]);
  });

  it("passes the outside import under the canonical spelling once it is named as a crossing", () => {
    const result = checkImportBoundary({ ...guarding(["src/showcase"]), crossings: reasoned(["src/views/x.ts"]) });

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it("fails a guarded entry with a trailing `/`", () => {
    const result = checkImportBoundary(guarding(["src/showcase/"]));

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      { level: "fail", message: "guarded `src/showcase/` is not spelled as the walk reports it", detail: SPELLING },
    ]);
  });

  it("fails a guarded entry with a leading `./`", () => {
    const result = checkImportBoundary(guarding(["./src/showcase"]));

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      { level: "fail", message: "guarded `./src/showcase` is not spelled as the walk reports it", detail: SPELLING },
    ]);
  });

  it("fails a guarded entry holding a `..` segment", () => {
    const result = checkImportBoundary(guarding(["src/views/../showcase"]));

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["guarded `src/views/../showcase` is not spelled as the walk reports it"]);
  });

  it("fails an absolute guarded entry, even one naming the right directory", () => {
    const config = guarding([]);
    const result = checkImportBoundary({ ...config, guarded: [`${config.root}/src/showcase`] });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual([
      `guarded \`${config.root}/src/showcase\` is not spelled as the walk reports it`,
    ]);
  });

  it("fails a guarded entry naming no directory under the root", () => {
    const result = checkImportBoundary(guarding(["src/showcas"]));

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      {
        level: "fail",
        message: "guarded `src/showcas` names no directory or source file under the root",
        detail: ["a guarded directory or source file must exist, or the boundary it declares holds nothing"],
      },
    ]);
  });

  it("fails an empty guarded list rather than passing a boundary that guards nothing", () => {
    const result = checkImportBoundary(guarding([]));

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      {
        level: "fail",
        message: "`guarded` names no path",
        detail: ["an import boundary that guards nothing holds nothing, so an empty list fails rather than passing"],
      },
    ]);
  });

  it("fails the outside import of a guarded source file", () => {
    const result = checkImportBoundary(guarding(["src/showcase/mod.ts"]));

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "import boundary crossed — `../showcase/mod` resolves to `src/showcase/mod.ts`",
    ]);
  });
});

describe("checkImportBoundary — a guarded top-level source file", () => {
  const LAYOUT = { "src/views/layout.tsx": "export const layout = 1;\n" };
  const ROUTER = { "src/router.tsx": 'import { layout } from "./views/layout";\nexport const router = layout;\n' };

  function guardingRouter(files: Record<string, string>): ImportBoundaryCheckOptions {
    return { root: fixtureRoot(files, "forge-ib-file-"), guarded: ["src/router.tsx"] };
  }

  it("accepts an existing source file as a guarded entry, naming it in the summary", () => {
    const result = checkImportBoundary(guardingRouter({ ...LAYOUT, "src/router.tsx": "export const router = 1;\n" }));

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.summary).toBe("1 sources outside `src/router.tsx` import nothing inside them");
  });

  const NOT_A_SOURCE_FILE = [
    { name: "a markdown file", guarded: "src/README.md", files: { ...LAYOUT, "src/README.md": "# router\n" } },
    { name: "a test file", guarded: "src/router.test.tsx", files: { ...LAYOUT, ...ROUTER, "src/router.test.tsx": "export const t = 1;\n" } },
    { name: "a missing file", guarded: "src/router.tsx", files: LAYOUT },
  ];

  for (const { name, guarded, files } of NOT_A_SOURCE_FILE) {
    it(`fails a guarded entry naming ${name}`, () => {
      const result = checkImportBoundary({ root: fixtureRoot(files, "forge-ib-file-"), guarded: [guarded] });

      expect(result.ok).toBe(false);
      expect(result.findings).toEqual([
        {
          level: "fail",
          message: `guarded \`${guarded}\` names no directory or source file under the root`,
          detail: ["a guarded directory or source file must exist, or the boundary it declares holds nothing"],
        },
      ]);
    });
  }

  it("reports an outside value import of the guarded file through its extensionless specifier", () => {
    const result = checkImportBoundary(
      guardingRouter({ ...LAYOUT, ...ROUTER, "src/worker.ts": 'import { router } from "./router";\nexport default router;\n' }),
    );

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      ["src/worker.ts", 1, "import boundary crossed — `./router` resolves to `src/router.tsx`"],
    ]);
  });

  it("passes the guarded file importing from outside it, because the boundary runs one way", () => {
    const result = checkImportBoundary(guardingRouter({ ...LAYOUT, ...ROUTER }));

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it("passes an outside module importing only a type from the guarded file", () => {
    const result = checkImportBoundary(
      guardingRouter({ ...LAYOUT, ...ROUTER, "src/worker.ts": 'import type { router } from "./router";\nexport type R = typeof router;\n' }),
    );

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });
});

describe("checkImportBoundary — feature slices under the feature graph", () => {
  const EMAIL = { "src/email/send.ts": "export const send = 1;\n" };
  const FORM = { "src/form/field.ts": "export const field = 1;\n" };

  function slice(dir: string, requires?: string[]): FeatureManifest["features"][string] {
    return { directories: [`${dir}/`], seams: [], ...(requires === undefined ? {} : { requires }) };
  }

  function sliced(
    files: Record<string, string>,
    features: FeatureManifest["features"],
    guarded: readonly string[] = [],
  ): ImportBoundaryCheckOptions {
    return { root: fixtureRoot(files, "forge-ib-slice-"), guarded, features };
  }

  const CONTACT_IMPORTS_EMAIL = { ...EMAIL, "src/contact/form.ts": 'import { send } from "../email/send";\nexport const form = send;\n' };

  it("passes a slice importing a feature it requires, and says so in the summary", () => {
    const result = checkImportBoundary(sliced(CONTACT_IMPORTS_EMAIL, { contact: slice("src/contact", ["email"]), email: slice("src/email") }));

    expect(result.findings).toEqual([]);
    expect(result.summary).toBe(
      "0 sources outside `src/contact`, `src/email` import nothing inside them; feature sources import only what they require",
    );
  });

  it("passes a slice importing a feature it requires only through another", () => {
    const files = { ...EMAIL, ...FORM, "src/contact/form.ts": 'import { field } from "../form/field";\nexport const form = field;\n' };
    const features = { contact: slice("src/contact", ["email"]), email: slice("src/email", ["form"]), form: slice("src/form") };

    expect(checkImportBoundary(sliced(files, features)).findings).toEqual([]);
  });

  it("reports a slice importing a feature it does not require, naming both and how to clear it", () => {
    const result = checkImportBoundary(sliced(CONTACT_IMPORTS_EMAIL, { contact: slice("src/contact"), email: slice("src/email") }));

    expect(result.findings).toEqual([
      {
        level: "fail",
        message:
          "slice boundary crossed — `../email/send` resolves to `src/email/send.ts`, inside feature `email`, which `contact` does not require",
        file: "src/contact/form.ts",
        line: 1,
        detail: [
          "a feature's directory may import only the features it requires, directly or through another",
          "add `email` to `contact`'s `requires` in the feature manifest, or drop the import",
        ],
      },
    ]);
  });

  it("reports a required feature importing the feature that requires it", () => {
    const files = {
      "src/contact/form.ts": "export const form = 1;\n",
      "src/email/send.ts": 'import { form } from "../contact/form";\nexport const send = form;\n',
    };
    const result = checkImportBoundary(sliced(files, { contact: slice("src/contact", ["email"]), email: slice("src/email") }));

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "slice boundary crossed — `../contact/form` resolves to `src/contact/form.ts`, inside feature `contact`, which `email` does not require",
    ]);
  });

  it("reports a slice reaching a feature it does not require through a `#` specifier", () => {
    const files = {
      ...EMAIL,
      "package.json": JSON.stringify({ imports: { "#email/*": "./src/email/*.ts" } }),
      "src/contact/form.ts": 'import { send } from "#email/send";\nexport const form = send;\n',
    };
    const result = checkImportBoundary(sliced(files, { contact: slice("src/contact"), email: slice("src/email") }));

    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      [
        "src/contact/form.ts",
        1,
        "slice boundary crossed — `#email/send` resolves to `src/email/send.ts`, inside feature `email`, which `contact` does not require",
      ],
    ]);
  });

  it("judges every target of a `#` specifier, reporting a later one the slice does not require", () => {
    const files = {
      ...EMAIL,
      ...FORM,
      "package.json": JSON.stringify({ imports: { "#x": { "forge-dev": "./src/email/send.ts", default: "./src/form/field.ts" } } }),
      "src/contact/form.ts": 'import { field } from "#x";\nexport const form = field;\n',
    };
    const features = { contact: slice("src/contact", ["email"]), email: slice("src/email"), form: slice("src/form") };
    const result = checkImportBoundary(sliced(files, features));

    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      [
        "src/contact/form.ts",
        1,
        "slice boundary crossed — `#x` resolves to `src/form/field.ts`, inside feature `form`, which `contact` does not require",
      ],
    ]);
  });

  it("reports a slice reaching a feature it does not require through a tsconfig `paths` alias", () => {
    const files = {
      ...EMAIL,
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@email/*": ["./src/email/*"] } } }),
      "src/contact/form.ts": 'import { send } from "@email/send";\nexport const form = send;\n',
    };
    const result = checkImportBoundary(sliced(files, { contact: slice("src/contact"), email: slice("src/email") }));

    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      [
        "src/contact/form.ts",
        1,
        "slice boundary crossed — `@email/send` resolves to `src/email/send.ts`, inside feature `email`, which `contact` does not require",
      ],
    ]);
  });

  it("passes a slice importing a feature it requires through a tsconfig `paths` alias", () => {
    const files = {
      ...EMAIL,
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@email/*": ["./src/email/*"] } } }),
      "src/contact/form.ts": 'import { send } from "@email/send";\nexport const form = send;\n',
    };

    expect(checkImportBoundary(sliced(files, { contact: slice("src/contact", ["email"]), email: slice("src/email") })).findings).toEqual([]);
  });

  it("passes a slice importing only a type from a feature it does not require", () => {
    const files = { ...EMAIL, "src/contact/form.ts": 'import type { send } from "../email/send";\nexport type Form = typeof send;\n' };

    expect(checkImportBoundary(sliced(files, { contact: slice("src/contact"), email: slice("src/email") })).findings).toEqual([]);
  });

  it("reports a slice importing a guarded tree no feature owns, exactly as it reports the core", () => {
    const files = {
      "src/showcase/mod.ts": "export const showcase = 1;\n",
      "src/contact/form.ts": 'import { showcase } from "../showcase/mod";\nexport const form = showcase;\n',
    };
    const result = checkImportBoundary(sliced(files, { contact: slice("src/contact") }, ["src/showcase"]));

    expect(result.findings).toEqual([
      {
        level: "fail",
        message: "import boundary crossed — `../showcase/mod` resolves to `src/showcase/mod.ts`",
        file: "src/contact/form.ts",
        line: 1,
        detail: [
          "nothing outside `src/showcase`, `src/contact` may import from inside them at value",
          "move the importing module inside the guarded tree, or drop the import",
        ],
      },
    ]);
  });

  it("passes a slice that sits inside a guarded tree importing that tree, as the core rule passes any guarded file", () => {
    const files = {
      "src/features/shared.ts": "export const shared = 1;\n",
      "src/features/contact/form.ts": 'import { shared } from "../shared";\nexport const form = shared;\n',
    };

    expect(checkImportBoundary(sliced(files, { contact: slice("src/features/contact") }, ["src/features"])).findings).toEqual([]);
  });

  it("guards a feature's directory against the core even when `guarded` names none", () => {
    const files = { ...EMAIL, "src/app.ts": 'import { send } from "./email/send";\nexport const app = send;\n' };
    const result = checkImportBoundary(sliced(files, { email: slice("src/email") }));

    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["src/app.ts", "import boundary crossed — `./email/send` resolves to `src/email/send.ts`"],
    ]);
  });

  it("leaves a feature directory outside `sources` unguarded, even one naming nothing on disk", () => {
    const features = { email: { directories: ["src/email/", "tests/email/"], seams: [] } };
    const result = checkImportBoundary(sliced({ ...EMAIL, "src/app.ts": "export const app = 1;\n" }, features));

    expect(result.findings).toEqual([]);
    expect(result.summary).toBe("1 sources outside `src/email` import nothing inside them; feature sources import only what they require");
  });

  it("fails once, with the graph's refusal, on features that require one another", () => {
    const result = checkImportBoundary(
      sliced(CONTACT_IMPORTS_EMAIL, { contact: slice("src/contact", ["email"]), email: slice("src/email", ["contact"]) }),
    );

    expect(result.findings).toEqual([
      {
        level: "fail",
        message:
          "features `contact` → `email` → `contact` require one another — a feature graph has no cycles; merge them, or move what they share into a feature both require",
      },
    ]);
  });
});
