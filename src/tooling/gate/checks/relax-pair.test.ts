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

  it("ignores a dev-only export the strict file does not declare", () => {
    expect(findings({ "src/app/relax.dev.ts": TYPED_DEV }).length).toBe(0);
  });

  it("says nothing when the dev file is absent, which the `forge cf dev` build reports", () => {
    expect(findings({})).toEqual([]);
  });
});
