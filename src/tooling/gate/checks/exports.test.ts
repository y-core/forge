import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { checkExports, isPublished, parseSubpathPatterns } from "./exports";
import { gateFixtureRoot } from "./gate.fixture";
import type { ExportsCheckOptions, ExportsMap } from "./types";

const TYPE_BARREL = 'export type { Thing } from "./thing";\n';

const VALUE_BARREL = 'export { thing } from "./thing";\n';

const THING = "export interface Thing {\n  a: number;\n}\n";

const PUBLIC_ALPHA = "/** A thing. @public */\nexport function alpha(): void {}\n";

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const root = (tree: Record<string, string>): string => {
  const dir = gateFixtureRoot(tree, "forge-exports-check-");
  roots.push(dir);
  return dir;
};

function run(tree: Record<string, string>, extra: Partial<ExportsCheckOptions> = {}): Promise<CheckResult> {
  return checkExports({ root: root({ "src/.keep": "", ...tree }), packageName: "@fixture/absent", exports: {}, files: [], ...extra });
}

async function messages(tree: Record<string, string>, extra: Partial<ExportsCheckOptions> = {}): Promise<string[]> {
  return (await run(tree, extra)).findings.map((finding) => finding.message);
}

function only(findings: readonly Finding[], file: string): Finding[] {
  return findings.filter((finding) => finding.file === file);
}

describe("parseSubpathPatterns()", () => {
  it("splits a pattern into its key and target halves", () => {
    const result = parseSubpathPatterns({ "./css/*": "./src/css/*" });

    expect(result.findings).toEqual([]);
    expect(result.patterns.map((pattern) => pattern.specifier)).toEqual(["./css/*"]);
  });

  it("reads the conditional form's import target", () => {
    const result = parseSubpathPatterns({ "./css/*": { import: "./src/css/*", types: "./types/css/*" } });

    expect(result.patterns.map((pattern) => pattern.specifier)).toEqual(["./css/*"]);
  });

  it("refuses a key carrying two stars", () => {
    const result = parseSubpathPatterns({ "./css/*/*": "./src/css/*" });

    expect(result.patterns).toEqual([]);
    expect(result.findings.map((finding) => finding.message)).toEqual([
      "./css/*/*: a subpath pattern may contain exactly one `*` in the key and one in the target",
    ]);
  });

  it("refuses a target carrying two stars", () => {
    const result = parseSubpathPatterns({ "./css/*": "./src/*/css/*" });

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "./css/*: a subpath pattern may contain exactly one `*` in the key and one in the target",
    ]);
  });

  it("passes over a key with no star and an entry with no import target", () => {
    const result = parseSubpathPatterns({ "./x": "./src/x/mod.ts", "./css/*": {} });

    expect({ patterns: result.patterns, findings: result.findings }).toEqual({ patterns: [], findings: [] });
  });
});

describe("isPublished()", () => {
  it("accepts a path equal to a files entry", () => {
    expect(isPublished("src", ["src"])).toBe(true);
  });

  it("accepts a path inside a files entry, with or without its leading dot-slash", () => {
    expect([isPublished("src/x/mod.ts", ["src"]), isPublished("./src/x/mod.ts", ["src"])]).toEqual([true, true]);
  });

  it("accepts a files entry written with a trailing slash", () => {
    expect(isPublished("src/x/mod.ts", ["src/"])).toBe(true);
  });

  it("rejects a path merely sharing a name prefix with a files entry", () => {
    expect(isPublished("srcery/x.ts", ["src"])).toBe(false);
  });

  it("never publishes on the strength of a negated entry", () => {
    expect(isPublished("src/x/mod.ts", ["!src"])).toBe(false);
  });

  it("rejects a path no entry covers", () => {
    expect(isPublished("dist/index.js", ["src"])).toBe(false);
  });

  it("excludes a path a later negation covers, by directory or by glob", () => {
    const files = ["src/", "!src/tooling/dev/", "!**/*.test.ts"];

    expect(isPublished("./src/tooling/dev/sync.ts", files)).toBe(false);
    expect(isPublished("src/a/b.test.ts", files)).toBe(false);
    expect(isPublished("src/a/b.ts", files)).toBe(true);
  });

  it("lets the last matching entry decide, so an inclusion after a negation includes again", () => {
    expect(isPublished("src/dev/keep.ts", ["src/", "!src/dev/", "src/dev/keep.ts"])).toBe(true);
  });
});

describe("checkExports() — the passing tree", () => {
  it("passes a published, type-only barrel and counts the subpaths it resolved", async () => {
    const result = await run({ "src/x/mod.ts": TYPE_BARREL, "src/x/thing.ts": THING }, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"] });

    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.summary).toBe("1 export subpaths resolve, and every barrel, files[] entry and asset is reachable.");
  });

  it("refuses an empty exports map, rather than reporting a green run that verified nothing", async () => {
    const result = await run({});

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      createFailure("`@fixture/absent` resolved no export subpath — refusing to report a green exports gate that verified nothing"),
    ]);
    expect(result.summary).toBe("");
  });

  it("keeps the explanation when a map resolves nothing but reported why", async () => {
    const result = await run({}, { exports: { ".": {} } });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual([".: no import path in package.json"]);
  });
});

describe("checkExports() — one entry against the source tree", () => {
  it("reports an entry with no import path", async () => {
    expect(await messages({}, { exports: { "./x": {} } })).toEqual(["./x: no import path in package.json"]);
  });

  it("reports a barrel the map names and the tree does not have", async () => {
    expect(await messages({}, { exports: { "./x": "./src/x/mod.ts" } })).toEqual(["./x: barrel file not found at ./src/x/mod.ts"]);
  });

  it("reports a barrel that exists but ships to nobody", async () => {
    const tree = { "src/x/mod.ts": TYPE_BARREL, "src/x/thing.ts": THING, "dist/index.js": "\n" };

    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["dist"] })).toEqual([
      "./x: ./src/x/mod.ts is not covered by package.json files",
    ]);
  });

  it("reports a banned star re-export instead of importing the barrel", async () => {
    const tree = { "src/x/mod.ts": 'export * from "./thing";\n', "src/x/thing.ts": THING };

    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"] })).toEqual([
      "./x: contains a banned star re-export (`export *`, `export * as ns`, or `export type *`) — use explicit named exports",
    ]);
  });

  it("reports a barrel exporting neither a value nor a type", async () => {
    const tree = { "src/x/mod.ts": "const internal = 1;\n", "src/x/thing.ts": THING };

    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"] })).toEqual(["./x: no value exports found in barrel"]);
  });

  it("accepts a file export target that declares only types", async () => {
    const tree = {
      "src/x/mod.ts": 'export type { Mode, Thing } from "./types";\n',
      "src/x/types.ts": `${THING}export type Mode = "quick" | "full";\n`,
    };
    const exports = { "./x": "./src/x/mod.ts", "./x/types": "./src/x/types.ts" };

    expect(await messages(tree, { exports, files: ["src"] })).toEqual([]);
  });

  it("still reports a file export target that exports nothing at all", async () => {
    const tree = { "src/x/mod.ts": TYPE_BARREL, "src/x/thing.ts": THING, "src/x/types.ts": "interface Local {}\nconst internal = 1;\n" };
    const exports = { "./x": "./src/x/mod.ts", "./x/types": "./src/x/types.ts" };

    expect(await messages(tree, { exports, files: ["src"] })).toEqual(["./x/types: no value exports found in barrel"]);
  });

  it("reports the failure when a value-exporting barrel cannot be imported as a consumer would", async () => {
    const tree = { "src/x/mod.ts": VALUE_BARREL, "src/x/thing.ts": "export const thing = 1;\n" };

    const [message = ""] = await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"] });
    expect(message.startsWith("./x: import failed — ")).toBe(true);
  });

  it("imports no browser-only barrel, whose module scope touches DOM globals", async () => {
    const tree = { "src/x/mod.ts": VALUE_BARREL, "src/x/thing.ts": "export const thing = 1;\n" };

    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"], browserOnly: ["./x"] })).toEqual([]);
  });

  it("accepts a side-effect-only barrel exporting nothing at all", async () => {
    const tree = { "src/x/mod.ts": "globalThis.registered = true;\n" };

    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"], sideEffectOnly: ["./x"] })).toEqual([]);
  });

  it("accepts a types-only `.d.ts` target, which has no runtime to import", async () => {
    const tree = { "src/x/ambient.d.ts": 'declare module "node:os" {\n  export function tmpdir(): string;\n}\n' };

    expect(await messages(tree, { exports: { "./x": { types: "./src/x/ambient.d.ts" } }, files: ["src"] })).toEqual([]);
  });

  for (const condition of ["types", "workerd"]) {
    const tree = { "src/x/mod.ts": TYPE_BARREL, "src/x/thing.ts": THING };
    const judge = (target: string, files = ["src"]): Promise<string[]> =>
      messages({ ...tree, "lib/x.ts": THING }, { exports: { "./x": { [condition]: target, import: "./src/x/mod.ts" } }, files });

    it(`reports a missing \`${condition}\` target beside an existing import, and one that ships to nobody`, async () => {
      expect(await judge("./src/x/gone.ts")).toEqual([`./x: the \`${condition}\` target ./src/x/gone.ts does not exist on disk`]);
      expect(await judge("./lib/x.ts")).toEqual([`./x: the \`${condition}\` target ./lib/x.ts is not covered by package.json files — lib/x.ts`]);
      expect(await judge("./src/x/thing.ts")).toEqual([]);
    });
  }

  it("reports a missing target under a nested condition, and a pattern's condition that matches no file", async () => {
    const tree = { "src/x/mod.ts": TYPE_BARREL, "src/x/thing.ts": THING };
    const nested = { "./x": { node: { types: "./src/x/gone.ts" }, import: "./src/x/mod.ts" } } as unknown as ExportsMap;
    expect(await messages(tree, { exports: nested, files: ["src"] })).toEqual([
      "./x: the `node.types` target ./src/x/gone.ts does not exist on disk",
    ]);

    const [first] = await messages(
      { "src/css/a.css": "\n" },
      { exports: { "./*": { import: "./src/css/*", types: "./types/*" } }, files: ["src"] },
    );
    expect(first).toBe("./*: the `types` target ./types/* matches no file on disk");
  });

  it("refuses a `sourceDir` that is no directory, whose barrels it would never walk", async () => {
    const tree = { "src/x/mod.ts": TYPE_BARREL, "src/x/thing.ts": THING };
    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"], sourceDir: "scr" })).toEqual([
      "`sourceDir` entry `scr` names no directory under the root",
    ]);
  });

  it("still reports a `.d.ts` target the tree does not have", async () => {
    expect(await messages({}, { exports: { "./x": { types: "./src/x/ambient.d.ts" } } })).toEqual([
      "./x: barrel file not found at ./src/x/ambient.d.ts",
    ]);
  });

  it("resolves a library other than forge from its own root, a value barrel and a stylesheet alike", async () => {
    const exports = { "./a": { import: "./src/a/mod.ts", types: "./src/a/mod.ts" }, "./theme.css": "./src/css/theme.css" };
    const tree = {
      "package.json": JSON.stringify({ name: "@acme/lib", exports }),
      "src/a/mod.ts": "/** The one value. @public */\nexport const a = 1;\n",
      "src/css/theme.css": ":root {}\n",
    };

    expect(await messages(tree, { packageName: "@acme/lib", exports, files: ["src"] })).toEqual([]);
  });

  it("reports a non-module target that ships but does not resolve for a consumer", async () => {
    const [message = ""] = await messages(
      { "src/css/theme.css": ":root {}\n" },
      { exports: { "./theme.css": "./src/css/theme.css" }, files: ["src"] },
    );

    expect(message.startsWith("./theme.css: published but unresolvable as @fixture/absent/theme.css — ")).toBe(true);
  });
});

describe("checkExports() — the browser-only convention and the escapes it holds", () => {
  const tree = { "src/x/client/mod.ts": VALUE_BARREL, "src/x/client/thing.ts": "export const thing = 1;\n" };

  it("imports no subpath under a `client` segment, with no entry configured", async () => {
    expect(await messages(tree, { exports: { "./x/client": "./src/x/client/mod.ts" }, files: ["src"] })).toEqual([]);
  });

  it("reports an explicit entry the convention already derives — a redundant escape is a drift surface", async () => {
    expect(await messages(tree, { exports: { "./x/client": "./src/x/client/mod.ts" }, files: ["src"], browserOnly: ["./x/client"] })).toEqual([
      "browserOnly: ./x/client sits under a `client` segment, which is browser-only already — delete the entry",
    ]);
  });

  it("reports a `browserOnly` entry naming a subpath the map does not have", async () => {
    expect(await messages(tree, { exports: { "./x/client": "./src/x/client/mod.ts" }, files: ["src"], browserOnly: ["./gone"] })).toEqual([
      "browserOnly: ./gone is not a subpath of the exports map — delete the entry",
    ]);
  });

  it("reports a `sideEffectOnly` entry naming a subpath the map does not have", async () => {
    expect(await messages(tree, { exports: { "./x/client": "./src/x/client/mod.ts" }, files: ["src"], sideEffectOnly: ["./gone"] })).toEqual([
      "sideEffectOnly: ./gone is not a subpath of the exports map — delete the entry",
    ]);
  });

  it("reports a `sealedInternal` entry naming a barrel that is not there", async () => {
    expect(
      await messages(tree, { exports: { "./x/client": "./src/x/client/mod.ts" }, files: ["src"], sealedInternal: ["src/gone/mod.ts"] }),
    ).toEqual(["sealedInternal: src/gone/mod.ts is not a barrel this check walks — delete the entry"]);
  });

  it("reports a `sealedInternal` entry naming a barrel the map publishes", async () => {
    expect(
      await messages(tree, { exports: { "./x/client": "./src/x/client/mod.ts" }, files: ["src"], sealedInternal: ["src/x/client/mod.ts"] }),
    ).toEqual(["sealedInternal: src/x/client/mod.ts is a published exports target — delete the entry"]);
  });
});

describe("checkExports() — @public symbols against their barrel", () => {
  it("reports every public symbol the barrel does not name, sorted", async () => {
    const tree = {
      "src/x/mod.ts": TYPE_BARREL,
      "src/x/thing.ts": `${THING}${PUBLIC_ALPHA}`,
      "src/x/nested/other.ts": "/** Another. @public */\nexport const beta = 2;\n",
    };

    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"] })).toEqual([
      "./x: @public symbols missing from barrel: alpha, beta",
    ]);
  });

  it("accepts the same tree once the barrel names them", async () => {
    const tree = {
      "src/x/mod.ts": 'export { alpha } from "./thing";\nexport { beta } from "./nested/other";\n',
      "src/x/thing.ts": PUBLIC_ALPHA,
      "src/x/nested/other.ts": "/** Another. @public */\nexport const beta = 2;\n",
    };

    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"], browserOnly: ["./x"] })).toEqual([]);
  });

  it("asks no barrel to name a public symbol of a fixture or a browser spec, neither of which ships", async () => {
    const tree = {
      "src/x/mod.ts": TYPE_BARREL,
      "src/x/thing.ts": THING,
      "src/x/thing.fixture.ts": PUBLIC_ALPHA,
      "src/x/thing.browser.ts": "/** Another. @public */\nexport const beta = 2;\n",
    };

    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"] })).toEqual([]);
  });

  it("stops at a nested directory that is a registered barrel of its own", async () => {
    const tree = {
      "src/x/mod.ts": TYPE_BARREL,
      "src/x/thing.ts": THING,
      "src/x/y/mod.ts": TYPE_BARREL,
      "src/x/y/thing.ts": `${THING}${PUBLIC_ALPHA}`,
    };

    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts", "./x/y": "./src/x/y/mod.ts" }, files: ["src"] })).toEqual([
      "./x/y: @public symbols missing from barrel: alpha",
    ]);
  });

  const RECEIPT = "/** A receipt. @public */\nexport interface Receipt {\n  ok: boolean;\n}\n";
  const GATE_TYPES_EXPORTS = { "./gate": "./src/gate/mod.ts", "./gate/types": "./src/gate/types.ts" };

  it("holds a file export target its barrel re-exports from to the barrel", async () => {
    const tree = { "src/gate/mod.ts": 'export type { Thing } from "./types";\n', "src/gate/types.ts": `${THING}${RECEIPT}` };

    expect(await messages(tree, { exports: GATE_TYPES_EXPORTS, files: ["src"] })).toEqual(["./gate: @public symbols missing from barrel: Receipt"]);
  });

  it("accepts that file export target once the barrel names every public symbol in it", async () => {
    const tree = { "src/gate/mod.ts": 'export type { Receipt, Thing } from "./types";\n', "src/gate/types.ts": `${THING}${RECEIPT}` };

    expect(await messages(tree, { exports: GATE_TYPES_EXPORTS, files: ["src"] })).toEqual([]);
  });

  it("reads a multi-line re-export carrying the file's extension", async () => {
    const tree = { "src/gate/mod.ts": 'export type {\n  Thing,\n} from "./types.ts";\n', "src/gate/types.ts": `${THING}${RECEIPT}` };

    expect(await messages(tree, { exports: GATE_TYPES_EXPORTS, files: ["src"] })).toEqual(["./gate: @public symbols missing from barrel: Receipt"]);
  });

  it("leaves out a file export target its barrel never re-exports from", async () => {
    const tree = {
      "src/testing/mod.ts": TYPE_BARREL,
      "src/testing/thing.ts": THING,
      "src/testing/snapshot.ts": PUBLIC_ALPHA,
      "src/render/jsx/mod.ts": TYPE_BARREL,
      "src/render/jsx/thing.ts": THING,
      "src/render/jsx/jsx-runtime.ts": "/** Runtime. @public */\nexport const jsx = 1;\n",
    };
    const exports = {
      "./testing": "./src/testing/mod.ts",
      "./testing/snapshot": "./src/testing/snapshot.ts",
      "./jsx": "./src/render/jsx/mod.ts",
      "./jsx/jsx-runtime": "./src/render/jsx/jsx-runtime.ts",
    };

    const found = await messages(tree, { exports, files: ["src"], browserOnly: ["./testing/snapshot", "./jsx/jsx-runtime"] });
    expect(found.filter((message) => message.includes("missing from barrel"))).toEqual([]);
  });

  it("leaves out a bundled subpath's types source its barrel never re-exports from", async () => {
    const tree = {
      "src/testing/mod.ts": TYPE_BARREL,
      "src/testing/thing.ts": THING,
      "src/testing/harness.ts": PUBLIC_ALPHA,
      "src/testing/harness.mjs": "export const alpha = 1;\n",
    };
    const exports = {
      "./testing": "./src/testing/mod.ts",
      "./testing/harness": { types: "./src/testing/harness.ts", import: "./src/testing/harness.mjs" },
    };

    const found = await messages(tree, { exports, files: ["src"] });
    expect(found.filter((message) => message.includes("missing from barrel"))).toEqual([]);
  });

  it("does not count a commented-out re-export as naming the file", async () => {
    const tree = {
      "src/testing/mod.ts": `${TYPE_BARREL}// export { alpha } from "./snapshot";\n`,
      "src/testing/thing.ts": THING,
      "src/testing/snapshot.ts": PUBLIC_ALPHA,
    };
    const exports = { "./testing": "./src/testing/mod.ts", "./testing/snapshot": "./src/testing/snapshot.ts" };

    const found = await messages(tree, { exports, files: ["src"], browserOnly: ["./testing/snapshot"] });
    expect(found.filter((message) => message.includes("missing from barrel"))).toEqual([]);
  });
});

describe("checkExports() — barrels, files[] and assets the map never names", () => {
  it("reports a barrel that is neither an exports target nor sealed internal", async () => {
    const tree = { "src/x/mod.ts": TYPE_BARREL, "src/x/thing.ts": THING, "src/y/mod.ts": TYPE_BARREL, "src/y/thing.ts": THING };

    expect(await run(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"] }).then((result) => result.findings)).toEqual([
      { level: "fail", message: "barrel is not a package.json exports target and not on the sealed-internal allowlist", file: "src/y/mod.ts" },
    ]);
  });

  it("accepts that barrel once the allowlist names it", async () => {
    const tree = { "src/x/mod.ts": TYPE_BARREL, "src/x/thing.ts": THING, "src/y/mod.ts": TYPE_BARREL, "src/y/thing.ts": THING };

    expect(await messages(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"], sealedInternal: ["src/y/mod.ts"] })).toEqual([]);
  });

  it.each([
    ["export *", 'export * from "./thing";\n'],
    ["export type *", 'export type * from "./thing";\n'],
  ])("reports a star re-export (`%s`) in a sealed-internal barrel, against that barrel", async (_kind, barrel) => {
    const tree = { "src/x/mod.ts": TYPE_BARREL, "src/x/thing.ts": THING, "src/y/mod.ts": barrel, "src/y/thing.ts": THING };

    expect((await run(tree, { exports: { "./x": "./src/x/mod.ts" }, files: ["src"], sealedInternal: ["src/y/mod.ts"] })).findings).toEqual([
      createFailure("contains a banned star re-export (`export *`, `export * as ns`, or `export type *`) — use explicit named exports", {
        file: "src/y/mod.ts",
      }),
    ]);
  });

  it("reports a files entry that is not on disk, and passes over a negated one", async () => {
    expect(await messages({ "src/x/thing.ts": THING }, { files: ["src", "!src/**/*.test.ts", "dist"] })).toEqual([
      "files[]: dist does not exist on disk",
    ]);
  });

  it("reports an asset directory that is not on disk", async () => {
    expect(await messages({}, { assetDirs: [{ dir: "src/fonts", extension: ".woff2" }] })).toEqual(["assetDirs: src/fonts does not exist on disk"]);
  });

  it("reports an asset no key and no pattern reaches", async () => {
    const result = await run({ "src/css/theme.css": ":root {}\n" }, { assetDirs: [{ dir: "src/css", extension: ".css" }] });

    expect(result.findings).toEqual([
      { level: "fail", message: "no exports key or pattern covers it — consumers cannot import it", file: "src/css/theme.css" },
    ]);
  });

  it("reports an asset the map covers but the resolver cannot reach", async () => {
    const result = await run(
      { "src/css/theme.css": ":root {}\n" },
      { exports: { "./theme.css": "./src/css/theme.css" }, files: ["src"], assetDirs: [{ dir: "src/css", extension: ".css" }] },
    );

    const [finding] = only(result.findings, "src/css/theme.css");
    expect(finding?.message.startsWith("covered by the exports map but unresolvable as @fixture/absent/theme.css — ")).toBe(true);
  });
});

describe("checkExports() — a subpath pattern against the files it expands to", () => {
  it("reports a pattern matching nothing on disk rather than passing it as covered", async () => {
    expect(await messages({ "src/x/thing.ts": THING }, { exports: { "./css/*": "./src/css/*" }, files: ["src"] })).toEqual([
      "./css/*: pattern matches no file on disk — nothing is reachable under it",
    ]);
  });

  it("reports a pattern that swallows a module, which needs a key of its own", async () => {
    expect(await messages({ "src/css/a.ts": "export const a = 1;\n" }, { exports: { "./css/*": "./src/css/*" }, files: ["src"] })).toEqual([
      "./css/*: expands to the module src/css/a.ts — patterns are for assets; give a module its own key",
    ]);
  });

  it("reports a matched asset the files list does not ship", async () => {
    const tree = { "src/css/a.css": ":root {}\n", "dist/index.js": "\n" };

    expect(await messages(tree, { exports: { "./css/*": "./src/css/*" }, files: ["dist"] })).toEqual([
      "./css/*: src/css/a.css is not covered by package.json files",
    ]);
  });

  it("reports a matched asset that ships but does not resolve under the specifier it expands to", async () => {
    const [message = ""] = await messages({ "src/css/a.css": ":root {}\n" }, { exports: { "./css/*": "./src/css/*" }, files: ["src"] });

    expect(message.startsWith("./css/*: src/css/a.css is published but unresolvable as @fixture/absent/css/a.css — ")).toBe(true);
  });
});
