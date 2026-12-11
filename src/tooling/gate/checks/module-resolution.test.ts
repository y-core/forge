import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

import { gateFixtureRoot } from "./gate.fixture";
import { resolveModuleResolution } from "./module-resolution";
import { resolveSpecifierFiles } from "./namespace-graph-parse";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(files: Record<string, string>): string {
  const root = gateFixtureRoot(files, "forge-module-resolution-");
  roots.push(root);
  return root;
}

const HIDES = "hide an import of an export";

describe("resolveModuleResolution()", () => {
  it("reads the `imports` map, the tsconfig `paths` and the published subpaths, with the root made absolute", () => {
    const root = fixtureRoot({
      "package.json": JSON.stringify({ name: "@scope/pkg", imports: { "#relax": "./src/relax.ts" } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "~lib/*": ["./src/lib/*"] } } }),
      "src/relax.ts": "",
      "src/lib/a.ts": "",
      "src/mod.ts": "",
    });
    const read = resolveModuleResolution(`${root}/./`, { packageName: "@scope/pkg", exports: { ".": "./src/mod.ts" } }, HIDES);
    if (!read.ok) throw new Error(read.error.message);
    const resolution = read.data;
    const files = (specifier: string): readonly string[] => resolveSpecifierFiles(resolution, { file: "src/x.ts", specifier });

    expect([isAbsolute(resolution.root), resolution.root]).toEqual([true, resolve(root)]);
    expect([files("#relax"), files("~lib/a"), files("@scope/pkg")]).toEqual([["src/relax.ts"], ["src/lib/a.ts"], ["src/mod.ts"]]);
  });

  it("fails at `tsconfig.json`, saying what an unread alias may hide, when it does not parse", () => {
    const read = resolveModuleResolution(fixtureRoot({ "tsconfig.json": "{ nope" }), {}, HIDES);
    if (read.ok) throw new Error("read an unparsable tsconfig.json");

    expect([read.error.file, read.error.detail]).toEqual(["tsconfig.json", [`an alias the gate cannot read may ${HIDES} unseen`]]);
  });

  it("fails at `package.json` with the unread-imports detail when the manifest does not parse", () => {
    const read = resolveModuleResolution(fixtureRoot({ "package.json": "{ nope" }), {}, HIDES);
    if (read.ok) throw new Error("read an unparsable package.json");

    expect([read.error.file, read.error.detail]).toEqual(["package.json", [`an \`imports\` entry the gate cannot read may ${HIDES} unseen`]]);
  });
});
