import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { checkDevBoundary } from "./dev-boundary";
import { gateFixtureRoot } from "./gate.fixture";
import { relaxPair } from "./relax-pair";

const MANIFEST = JSON.stringify({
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
  const root = gateFixtureRoot({ "package.json": MANIFEST, "src/app/relax.strict.ts": STRICT, ...files }, "forge-relax-");
  roots.push(root);
  return checkDevBoundary({ root, sources: ["src"], workerConfig: null, relaxAlias: "#app/relax" }).findings.map((finding) => [
    finding.file,
    finding.line,
    finding.message,
  ]);
}

describe("relaxPair", () => {
  it("reads the strict file from the deploy target and the dev file from `forge-dev`", () => {
    expect(relaxPair(JSON.parse(MANIFEST).imports, "#app/relax")).toEqual({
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

  it("ignores a dev-only export the strict file does not declare", () => {
    expect(findings({ "src/app/relax.dev.ts": TYPED_DEV }).length).toBe(0);
  });

  it("says nothing when the dev file is absent, which the `forge cf dev` build reports", () => {
    expect(findings({})).toEqual([]);
  });
});
