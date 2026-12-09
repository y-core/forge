import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkPackaging, deriveFixtureName, listModuleImports } from "./packaging";
import type { ExportsMap, PackagingCheckOptions } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(tree: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "forge-packaging-"));
  roots.push(root);
  for (const [path, contents] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents, "utf-8");
  }
  return root;
}

const EXPORTS: ExportsMap = { "./ui": { import: "./src/ui/mod.ts", types: "./src/ui/mod.ts" } };

const FILES = ["src/ui/", "!**/*.test.ts"];

const run = (tree: Record<string, string>, overrides: Partial<PackagingCheckOptions> = {}) =>
  checkPackaging({ root: fixtureRoot({ "src/ui/README.md": "# ui\n", ...tree }), sources: ["src"], files: FILES, exports: EXPORTS, ...overrides });

const files = (tree: Record<string, string>, overrides: Partial<PackagingCheckOptions> = {}) =>
  run(tree, overrides).findings.map((finding) => finding.file);

describe("checkPackaging()", () => {
  it("passes a module the exports map reaches through its barrel", () => {
    expect(
      files({
        "src/ui/mod.ts": `export { button } from "./button";`,
        "src/ui/button.ts": "export const button = 1;",
        "src/ui/button.test.ts": `import { button } from "./button";`,
      }),
    ).toEqual([]);
  });

  it("passes a barrel that only a test imports, since the exports map still publishes it", () => {
    expect(files({ "src/ui/mod.ts": "export const ui = 1;", "src/ui/mod.test.ts": `import { ui } from "./mod";` })).toEqual([]);
  });

  it("reports a module only a test imports that the tarball still carries", () => {
    expect(
      files({
        "src/ui/mod.ts": "export const nothing = 1;",
        "src/ui/fixture.ts": "export const fixture = 1;",
        "src/ui/fixture.test.ts": `import { fixture } from "./fixture";`,
      }),
    ).toEqual(["src/ui/fixture.ts"]);
  });

  it("passes the same module once the `files` array excludes its tree", () => {
    expect(
      files(
        {
          "src/ui/mod.ts": "export const nothing = 1;",
          "src/ui/dev/fixture.ts": "export const fixture = 1;",
          "src/ui/dev/fixture.test.ts": `import { fixture } from "./fixture";`,
        },
        { files: [...FILES, "!src/ui/dev/"] },
      ),
    ).toEqual([]);
  });

  it("counts a dynamic import as reaching a module, since a lazy panel is reached by nothing else", () => {
    expect(
      files({
        "src/ui/mod.ts": `export const load = () => import("./panel");`,
        "src/ui/panel.ts": "export const panel = 1;",
        "src/ui/panel.test.ts": `import { panel } from "./panel";`,
      }),
    ).toEqual([]);
  });

  it("counts an `entries` module as an entry, since a bin script is reachable without being an export", () => {
    expect(
      files(
        {
          "src/ui/mod.ts": "export const nothing = 1;",
          "src/ui/cli.ts": `import { work } from "./work";`,
          "src/ui/work.ts": "export const work = 1;",
          "src/ui/work.test.ts": `import { work } from "./work";`,
        },
        { entries: ["./src/ui/cli.ts"] },
      ),
    ).toEqual([]);
  });

  it("counts a `types` target as an entry, since a bundled subpath publishes its source for the types alone", () => {
    expect(
      files(
        {
          "src/ui/mod.ts": "export const nothing = 1;",
          "src/ui/harness.ts": "export const harness = 1;",
          "src/ui/harness.mjs": "export const harness = 1;",
          "src/ui/harness.test.ts": `import { harness } from "./harness";`,
        },
        { exports: { ...EXPORTS, "./ui/harness": { types: "./src/ui/harness.ts", import: "./src/ui/harness.mjs" } } },
      ),
    ).toEqual([]);
  });

  describe("the `imports` map", () => {
    const RELAX = {
      "src/ui/mod.ts": "export const nothing = 1;",
      "src/ui/relax.dev.ts": `import { helper } from "./relax-helper";\nexport const relax = helper;`,
      "src/ui/relax-helper.ts": "export const helper = true;",
      "src/ui/relax.strict.ts": "export const relax = false;",
      "src/ui/relax.dev.test.ts": `import { relax } from "./relax.dev";\nimport { helper } from "./relax-helper";`,
      "src/ui/relax.strict.test.ts": `import { relax } from "./relax.strict";`,
    };

    it("counts every condition's target as an entry, and what each target imports as reached", () => {
      const manifest = { imports: { "#relax/ui": { "forge-dev": "./src/ui/relax.dev.ts", default: "./src/ui/relax.strict.ts" } } };
      expect(files({ ...RELAX, "package.json": JSON.stringify(manifest) })).toEqual([]);
    });

    it("counts a target written as a bare string as an entry", () => {
      expect(
        files({
          "src/ui/mod.ts": "export const nothing = 1;",
          "src/ui/relax.strict.ts": "export const relax = false;",
          "src/ui/relax.strict.test.ts": `import { relax } from "./relax.strict";`,
          "package.json": JSON.stringify({ imports: { "#relax/ui": "./src/ui/relax.strict.ts" } }),
        }),
      ).toEqual([]);
    });

    it("reports the same targets, and what they import, once no `imports` entry names them", () => {
      expect(files(RELAX).toSorted()).toEqual(["src/ui/relax-helper.ts", "src/ui/relax.dev.ts", "src/ui/relax.strict.ts"]);
    });
  });

  it("reports a fixture a published module imports, naming the library importer and not the test", () => {
    const result = run({
      "src/ui/mod.ts": `export { escape } from "./escape.fixture";`,
      "src/ui/escape.fixture.ts": "export const escape = 1;",
      "src/ui/escape.test.ts": `import { escape } from "./escape.fixture";`,
    });
    expect(result.findings.map((finding) => [finding.file, finding.detail?.[0]])).toEqual([
      ["src/ui/escape.fixture.ts", "imported by: src/ui/mod.ts"],
    ]);
  });

  it("passes a fixture only a test imports", () => {
    expect(
      files({
        "src/ui/mod.ts": "export const nothing = 1;",
        "src/ui/escape.fixture.ts": "export const escape = 1;",
        "src/ui/escape.test.ts": `import { escape } from "./escape.fixture";`,
      }),
    ).toEqual([]);
  });

  it("asks nothing of a module nothing imports at all — that is the exports check's subject", () => {
    expect(files({ "src/ui/mod.ts": "export const nothing = 1;", "src/ui/orphan.ts": "export const orphan = 1;" })).toEqual([]);
  });

  it("refuses to report green when it walked nothing", () => {
    const result = run({ "README.md": "" }, { sources: ["src"] });
    expect(result.ok).toBe(false);
    expect(result.findings[0]?.message).toContain("refusing to report a green packaging gate");
  });

  it("fails on a `sources` entry naming no directory, even beside one that finds files", () => {
    const result = run({ "src/ui/mod.ts": "export const nothing = 1;" }, { sources: ["src", "lib"] });
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["`sources` entry `lib` names no directory under the root"]);
  });

  it("names the exclusion to add in its remedy", () => {
    const result = run({
      "src/ui/mod.ts": "export const nothing = 1;",
      "src/ui/fixture.ts": "export const fixture = 1;",
      "src/ui/fixture.test.ts": `import { fixture } from "./fixture";`,
    });
    expect(result.findings[0]?.detail).toEqual([
      "imported by: src/ui/fixture.test.ts",
      "rename it `fixture.fixture.ts` — the `files` array excludes every `*.fixture.ts` and nothing else",
    ]);
  });

  describe("the `files` negations", () => {
    const TREE = { "src/ui/mod.ts": "export const nothing = 1;" };

    it("fails a negation naming a single file, at the manifest", () => {
      const result = run(TREE, { files: [...FILES, "!src/ui/gen.ts"] });
      expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
        ["package.json", "the `files` array negates `src/ui/gen.ts`, a single file"],
      ]);
    });

    it("passes a negated suffix class, at any depth or at the root, and a negated tree", () => {
      expect(files(TREE, { files: [...FILES, "!**/*.fixture.ts", "!*.md", "!src/ui/dev/"] })).toEqual([]);
    });
  });

  describe("the manifest's scripts and Bun floor", () => {
    const TREE = { "src/ui/mod.ts": "export const nothing = 1;" };
    const messages = (overrides: Partial<PackagingCheckOptions>) => run(TREE, overrides).findings.map((finding) => finding.message);

    it("fails a script reaching outside the checkout, and passes one that stays inside", () => {
      expect(messages({ scripts: { sync: "bun run ../forge/src/tooling/dev/sync.ts", test: "bun test ./src" } })).toEqual([
        "script `sync` reaches outside the checkout through `../`",
      ]);
    });

    it("passes a Bun floor equal to the pinned Bun, and fails one below it, one unset and a pin that is not exact", () => {
      expect(messages({ packageManager: "bun@1.4.5", engines: { bun: ">=1.4.5" } })).toEqual([]);
      expect(messages({ packageManager: "bun@1.4.5", engines: { bun: ">=1.3.0" } })).toEqual([
        "`engines.bun` is `>=1.3.0`, not `>=1.4.5`, the Bun `packageManager` pins",
      ]);
      expect(messages({ packageManager: "bun@1.4.5" })).toEqual(["`engines.bun` is `unset`, not `>=1.4.5`, the Bun `packageManager` pins"]);
      expect(messages({ packageManager: "bun@^1.4.5", engines: { bun: ">=1.4.5" } })).toEqual([
        "`packageManager` is `bun@^1.4.5`, not an exact `bun@x.y.z`",
      ]);
    });
  });

  describe("required", () => {
    const TREE = { "src/ui/mod.ts": "export const nothing = 1;", "CHANGELOG.md": "# Changelog" };

    it("fails a required file the `files` array leaves out, naming it", () => {
      const result = run(TREE, { required: ["CHANGELOG.md"] });
      expect(result.ok).toBe(false);
      expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
        ["CHANGELOG.md", "a file the tarball must carry is left out by the `files` array"],
      ]);
    });

    it("passes a required file the `files` array carries", () => {
      expect(files(TREE, { required: ["CHANGELOG.md"], files: [...FILES, "CHANGELOG.md"] })).toEqual([]);
    });

    it("fails a required file a later negation excludes", () => {
      expect(files(TREE, { required: ["CHANGELOG.md"], files: [...FILES, "CHANGELOG.md", "!*.md"] })).toEqual(["CHANGELOG.md"]);
    });

    it("fails a required file missing on disk, even when the `files` array names it", () => {
      const result = run({ "src/ui/mod.ts": "export const nothing = 1;" }, { required: ["CHANGELOG.md"], files: [...FILES, "CHANGELOG.md"] });
      expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
        ["CHANGELOG.md", "a file the tarball must carry does not exist"],
      ]);
    });
  });
});

describe("checkPackaging() — namespace READMEs", () => {
  const BARREL = "export const m = 1;";

  const bare = (tree: Record<string, string>, overrides: Partial<PackagingCheckOptions> = {}) =>
    checkPackaging({ root: fixtureRoot(tree), sources: ["src"], files: FILES, exports: EXPORTS, ...overrides });

  it("passes a namespace with a README in its own directory", () => {
    expect(bare({ "src/ui/mod.ts": BARREL, "src/ui/README.md": "# ui" }).findings).toEqual([]);
  });

  it("passes a nested namespace whose only README is in a directory containing it", () => {
    const result = bare({ "src/ui/core/mod.ts": BARREL, "src/ui/README.md": "# ui" }, { exports: { "./ui/core": "./src/ui/core/mod.ts" } });

    expect(result.findings).toEqual([]);
  });

  it("fails a namespace with no README at or above its directory, against its barrel", () => {
    const result = bare({ "src/ui/mod.ts": BARREL });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.file)).toEqual(["src/ui/mod.ts"]);
    expect(result.findings[0]?.message).toContain("`./ui`");
    expect(result.findings[0]?.message).toContain("no README");
  });

  it("fails a namespace whose only README is the source root's own", () => {
    expect(bare({ "src/ui/mod.ts": BARREL, "src/README.md": "# src" }).findings.map((finding) => finding.file)).toEqual(["src/ui/mod.ts"]);
  });

  it("fails a found README the `files` array leaves out, naming the entry to add", () => {
    const result = bare({ "src/ui/mod.ts": BARREL, "src/ui/README.md": "# ui" }, { files: ["src/ui/", "!**/*.md"] });

    expect(result.findings.map((finding) => [finding.file, finding.detail])).toEqual([["src/ui/README.md", ["add `src/ui/README.md` to `files`"]]]);
  });

  it("asks nothing of an export whose target is a file rather than a barrel", () => {
    const result = bare(
      { "src/ui/mod.ts": BARREL, "src/ui/README.md": "# ui", "src/render/htmx.ts": BARREL },
      { exports: { ...EXPORTS, "./render/htmx": "./src/render/htmx.ts" }, files: [...FILES, "src/html/"] },
    );

    expect(result.findings).toEqual([]);
  });

  it("asks nothing of a barrel outside `sources`", () => {
    const result = bare(
      { "src/ui/mod.ts": BARREL, "src/ui/README.md": "# ui", "warden/src/mod.ts": BARREL },
      { exports: { ...EXPORTS, "./warden": "./warden/src/mod.ts" } },
    );

    expect(result.findings).toEqual([]);
  });
});

describe("checkPackaging() — optional peers", () => {
  const PEER_EXPORTS: ExportsMap = {
    "./ui": { import: "./src/ui/mod.ts", types: "./src/ui/mod.ts" },
    "./ui/editor": { types: "./src/ui/editor/mod.ts", node: "./src/ui/editor/mod.node.mjs" },
  };
  const peers = (tree: Record<string, string>, overrides: Partial<PackagingCheckOptions> = {}) =>
    run(
      { "src/ui/editor/mod.ts": 'import { EditorView } from "@codemirror/view";\nexport const view = EditorView;\n', ...tree },
      { exports: PEER_EXPORTS, optionalPeers: ["@codemirror/view", "esbuild"], peerSubpaths: ["./ui/editor"], ...overrides },
    ).findings.map((finding) => [finding.file, finding.line, finding.message]);

  it("passes a barrel that loads its peer through a dynamic import, and a peer-only subpath that imports it statically", () => {
    expect(peers({ "src/ui/mod.ts": 'export const bundler = () => import("esbuild");\n' })).toEqual([]);
  });

  it("fails a static import of an optional peer that a wider subpath reaches, at the importing line", () => {
    expect(
      peers({
        "src/ui/mod.ts": 'export { build } from "./build";\n',
        "src/ui/build.ts": 'import type { Plugin } from "esbuild";\nimport { build } from "esbuild/lib/main";\nexport { build };\n',
      }),
    ).toEqual([["src/ui/build.ts", 2, "statically imports the optional peer `esbuild`, which `./ui` then loads"]]);
  });

  it("follows a subpath whose `node` target is prebuilt through its `types` source", () => {
    expect(peers({ "src/ui/mod.ts": "export const ui = 1;\n" }, { peerSubpaths: [] })).toEqual([
      ["src/ui/editor/mod.ts", 1, "statically imports the optional peer `@codemirror/view`, which `./ui/editor` then loads"],
    ]);
  });

  it("passes a type-only import and a package that is a required dependency", () => {
    expect(
      peers({
        "src/ui/mod.ts": 'import type { Plugin } from "esbuild";\nimport { v } from "valibot";\nexport type P = Plugin;\nexport const s = v;\n',
      }),
    ).toEqual([]);
  });

  it("asks nothing when no optional peer is named", () => {
    expect(peers({ "src/ui/mod.ts": 'import { build } from "esbuild";\nexport { build };\n' }, { optionalPeers: [] })).toEqual([]);
  });
});

describe("listModuleImports()", () => {
  it("resolves a directory specifier to its barrel", () => {
    const root = fixtureRoot({ "src/ui/mod.ts": `import { core } from "../core";`, "src/core/mod.ts": "export const core = 1;" });
    expect(listModuleImports(root, "src/ui/mod.ts", new Set(["src/ui/mod.ts", "src/core/mod.ts"]))).toEqual(["src/core/mod.ts"]);
  });

  it("follows a side-effect import, which loads its module as surely as a named one", () => {
    const root = fixtureRoot({ "src/ui/mod.ts": `import "./setup.fixture";\nexport const ui = 1;\n`, "src/ui/setup.fixture.ts": "export {};" });
    expect(listModuleImports(root, "src/ui/mod.ts", new Set(["src/ui/mod.ts", "src/ui/setup.fixture.ts"]))).toEqual(["src/ui/setup.fixture.ts"]);
  });

  it("reads no import out of a comment or a string, so a commented-out import keeps nothing reachable", () => {
    const root = fixtureRoot({ "src/ui/mod.ts": `// import "./setup.fixture";\nconst s = 'import "./setup.fixture"';\nexport const ui = s;\n` });
    expect(listModuleImports(root, "src/ui/mod.ts", new Set(["src/ui/mod.ts", "src/ui/setup.fixture.ts"]))).toEqual([]);
  });

  it("follows a dynamic import", () => {
    const root = fixtureRoot({ "src/ui/mod.ts": `export const load = () => import("./lazy");\n` });
    expect(listModuleImports(root, "src/ui/mod.ts", new Set(["src/ui/mod.ts", "src/ui/lazy.ts"]))).toEqual(["src/ui/lazy.ts"]);
  });

  it("drops a bare specifier, which no walked module answers", () => {
    const root = fixtureRoot({ "src/ui/mod.ts": `import * as v from "some-package";` });
    expect(listModuleImports(root, "src/ui/mod.ts", new Set(["src/ui/mod.ts"]))).toEqual([]);
  });
});

describe("deriveFixtureName()", () => {
  it("names the convention's spelling for a module, keeping a .tsx extension", () => {
    expect(deriveFixtureName("src/ui/gallery/coverage.ts")).toBe("coverage.fixture.ts");
    expect(deriveFixtureName("src/ui/gallery/demos.tsx")).toBe("demos.fixture.tsx");
  });
});
