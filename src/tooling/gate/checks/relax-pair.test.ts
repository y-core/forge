import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { checkDevBoundary } from "./dev-boundary";
import { gateFixtureRoot } from "./gate.fixture";
import { relaxPair } from "./relax-pair";

const fixedManifest = JSON.stringify({
  name: "app",
  imports: { "#app/relax": { "forge-dev": "./src/app/relax.dev.ts", default: "./src/app/relax.strict.ts" } },
});

const STRICT = "export const debugBanner = (): string | undefined => undefined;\n";

const TYPED_DEV = [
  'import { isDevBuildArmed, whenArmed } from "@y-core/forge/relax";',
  'import { debugBanner as strictDebugBanner } from "./relax.strict";',
  'export const developmentBanner = (): string => "development build";',
  "export const debugBanner: typeof strictDebugBanner = whenArmed(isDevBuildArmed, developmentBanner, strictDebugBanner);",
  "",
].join("\n");

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function findings(files: Record<string, string>): [string | undefined, number | undefined, string][] {
  const root = gateFixtureRoot({ "package.json": fixedManifest, "src/app/relax.strict.ts": STRICT, ...files }, "forge-relax-");
  roots.push(root);
  return checkDevBoundary({ root, sources: ["src"], workerConfig: null, relaxAlias: "#app/relax" }).findings.map((finding) => [
    finding.file,
    finding.line,
    finding.message,
  ]);
}

describe("relaxPair", () => {
  it("reads the strict file from the deploy target and the dev file from `forge-dev`", () => {
    expect(relaxPair(JSON.parse(fixedManifest).imports, "#app/relax")).toEqual({
      alias: "#app/relax",
      strict: "src/app/relax.strict.ts",
      dev: "src/app/relax.dev.ts",
    });
  });

  it("returns null for an alias the manifest does not map", () => {
    expect(relaxPair({}, "#app/relax")).toBeNull();
  });
});

describe("checkDevBoundary — rule E, the strict file is reached through the alias", () => {
  it("passes a module importing the alias", () => {
    expect(
      findings({ "src/app/relax.dev.ts": TYPED_DEV, "src/worker.ts": 'import { debugBanner } from "#app/relax";\nexport default debugBanner;\n' }),
    ).toEqual([]);
  });

  it("fails a production module importing the strict file by path, naming the alias", () => {
    expect(
      findings({
        "src/app/relax.dev.ts": TYPED_DEV,
        "src/worker.ts": 'import { debugBanner } from "./app/relax.strict";\nexport default debugBanner;\n',
      }),
    ).toEqual([["src/worker.ts", 1, "`./app/relax.strict` imports `src/app/relax.strict.ts` by path, around the `#app/relax` alias"]]);
  });

  it("passes a type import of the strict file, which is erased and resolves the same shape", () => {
    expect(
      findings({
        "src/app/relax.dev.ts": TYPED_DEV,
        "src/worker.ts": 'import type { debugBanner } from "./app/relax.strict";\nexport type Banner = typeof debugBanner;\n',
      }),
    ).toEqual([]);
  });

  it("leaves the dev file's own import of its strict twin alone", () => {
    expect(findings({ "src/app/relax.dev.ts": TYPED_DEV })).toEqual([]);
  });
});

describe("checkDevBoundary — rule F, a dev export is typed as its strict twin", () => {
  it("fails a dev export with no annotation, on the dev file at its line", () => {
    const dev = TYPED_DEV.replace(": typeof strictDebugBanner", "");

    expect(findings({ "src/app/relax.dev.ts": dev })).toEqual([
      ["src/app/relax.dev.ts", 4, "dev export `debugBanner` is not annotated `typeof` its strict twin in `src/app/relax.strict.ts`"],
    ]);
  });

  it("fails an annotation naming something other than the strict export", () => {
    const dev = TYPED_DEV.replace("typeof strictDebugBanner =", "typeof developmentBanner =");

    expect(findings({ "src/app/relax.dev.ts": dev }).map(([, , message]) => message)).toEqual([
      "dev export `debugBanner` is not annotated `typeof` its strict twin in `src/app/relax.strict.ts`",
    ]);
  });

  it("fails a dev export declared as a function, which takes no annotation", () => {
    const dev = 'export function debugBanner(): string {\n  return "development build";\n}\n';

    expect(findings({ "src/app/relax.dev.ts": dev }).map(([, line]) => line)).toEqual([1]);
  });

  it("passes an operand spelled through a namespace import of the strict file", () => {
    const dev = ['import * as strict from "./relax.strict";', "export const debugBanner: typeof strict.debugBanner = () => undefined;", ""].join(
      "\n",
    );

    expect(findings({ "src/app/relax.dev.ts": dev })).toEqual([]);
  });

  it("fails a dev export named in an export list, at its declaration", () => {
    const dev = ['const debugBanner = (): string => "development build";', "", "export { debugBanner };", ""].join("\n");

    expect(findings({ "src/app/relax.dev.ts": dev })).toEqual([
      ["src/app/relax.dev.ts", 1, "dev export `debugBanner` is not annotated `typeof` its strict twin in `src/app/relax.strict.ts`"],
    ]);
  });

  it("passes an export list renaming an annotated binding, or re-exporting the strict twin's own import", () => {
    const renamed = TYPED_DEV.replace("export const debugBanner:", "const banner:").concat("export { banner as debugBanner };\n");
    const reexported = ['import { debugBanner } from "./relax.strict";', "export { debugBanner };", ""].join("\n");

    expect([findings({ "src/app/relax.dev.ts": renamed }), findings({ "src/app/relax.dev.ts": reexported })]).toEqual([[], []]);
  });

  it("holds a dev export to a strict twin the strict file exports through a list", () => {
    const strict = "const debugBanner = (): string | undefined => undefined;\nexport { debugBanner };\n";
    const dev = 'export const debugBanner = (): string => "development build";\n';

    expect(findings({ "src/app/relax.strict.ts": strict, "src/app/relax.dev.ts": dev }).map(([, line]) => line)).toEqual([1]);
  });

  const UNJUDGED = "dev export `debugBanner` is re-exported or destructured, so its shape is judged against no strict twin";
  const unread: readonly [string, string][] = [
    ["re-exported from another module", 'export { debugBanner } from "./other";\n'],
    ["re-exported under its name from the strict file's other export", 'export { other as debugBanner } from "./relax.strict";\n'],
    ["destructured from an object", "export const { debugBanner } = { debugBanner: 1 };\n"],
    ["destructured under a new name", "export const { a: debugBanner = 1 } = {};\n"],
    ["destructured from an array", "export const [debugBanner] = [1];\n"],
  ];
  for (const [how, dev] of unread) {
    it(`fails a dev export ${how}, at its line`, () => {
      expect(findings({ "src/app/relax.dev.ts": `\n${dev}` })).toEqual([["src/app/relax.dev.ts", 2, UNJUDGED]]);
    });
  }

  it("fails a dev file that exports no twin of a strict export, one the strict file re-exports included", () => {
    const missing = "strict export `debugBanner` of `src/app/relax.strict.ts` has no dev twin";
    const strict = 'export { debugBanner } from "./banner";\nexport type { Banner } from "./banner";\n';

    expect(findings({ "src/app/relax.dev.ts": "export const other = 1;\n" })).toEqual([["src/app/relax.dev.ts", undefined, missing]]);
    expect(findings({ "src/app/relax.dev.ts": "export const other = 1;\n", "src/app/relax.strict.ts": strict })).toEqual([
      ["src/app/relax.dev.ts", undefined, missing],
    ]);
  });

  it("passes a dev file that re-exports the strict twin itself", () => {
    expect(findings({ "src/app/relax.dev.ts": 'export { debugBanner } from "./relax.strict";\n' })).toEqual([]);
    expect(findings({ "src/app/relax.dev.ts": 'export * from "./relax.strict";\n' })).toEqual([]);
  });

  it("judges the dev file an object nested under `forge-dev` names", () => {
    const manifest = JSON.stringify({
      name: "app",
      imports: { "#app/relax": { "forge-dev": { default: "./src/app/relax.dev.ts" }, default: "./src/app/relax.strict.ts" } },
    });
    expect(findings({ "package.json": manifest, "src/app/relax.dev.ts": "export const debugBanner = 1;\n" }).map(([, line]) => line)).toEqual([1]);
  });

  it("ignores a dev-only export the strict file does not declare", () => {
    expect(findings({ "src/app/relax.dev.ts": TYPED_DEV }).length).toBe(0);
  });

  it("says nothing when the dev file is absent, which the `forge cf dev` build reports", () => {
    expect(findings({})).toEqual([]);
  });
});
