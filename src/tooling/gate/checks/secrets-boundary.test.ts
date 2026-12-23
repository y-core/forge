import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { gateFixtureRoot } from "./gate.fixture";
import { checkSecretsBoundary } from "./secrets-boundary";

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const RULE = "forge-secrets-dev-boundary";
const FIXTURES = { "src/app/secrets.fixtures.ts": "export const fixtures = {};\n" };
const TOOLING = { "src/tooling/cli/mod.ts": "export const cli = 1;\n" };
const crossing = (file: string, line: number, specifier: string): Row => [
  file,
  line,
  RULE,
  `\`${file}\` imports \`${specifier}\`, which Worker code may never reach`,
];

const tsconfigPaths = (paths: Record<string, string[]>): string => JSON.stringify({ compilerOptions: { paths } });

function root(files: Record<string, string>): string {
  const dir = gateFixtureRoot(files, "forge-secrets-boundary-");
  roots.push(dir);
  return dir;
}

type Row = [file: string | undefined, line: number | undefined, rule: string | undefined, message: string];

function rows(result: { findings: readonly { file?: string; line?: number; rule?: string; message: string }[] }): Row[] {
  return result.findings.map((finding) => [finding.file, finding.line, finding.rule, finding.message]);
}

describe("checkSecretsBoundary — what it fails", () => {
  const cases: { name: string; files: Record<string, string>; expected: Row[] }[] = [
    {
      name: "a static import of the fixtures module",
      files: { ...FIXTURES, "src/app/keys.ts": 'export const a = 1;\nimport { fixtures } from "./secrets.fixtures";\n' },
      expected: [["src/app/keys.ts", 2, RULE, "`src/app/keys.ts` imports `./secrets.fixtures`, which Worker code may never reach"]],
    },
    {
      name: "an import of the fixtures module spelled with its extension, from another directory",
      files: { ...FIXTURES, "src/worker.ts": 'import { fixtures } from "./app/secrets.fixtures.ts";\n' },
      expected: [["src/worker.ts", 1, RULE, "`src/worker.ts` imports `./app/secrets.fixtures.ts`, which Worker code may never reach"]],
    },
    {
      name: "a dynamic import of the fixtures module",
      files: { ...FIXTURES, "src/app/keys.ts": 'export async function load() {\n  return import("./secrets.fixtures");\n}\n' },
      expected: [["src/app/keys.ts", 2, RULE, "`src/app/keys.ts` imports `./secrets.fixtures`, which Worker code may never reach"]],
    },
    {
      name: "a re-export of the fixtures module",
      files: { ...FIXTURES, "src/app/mod.ts": 'export * from "./secrets.fixtures";\n' },
      expected: [["src/app/mod.ts", 1, RULE, "`src/app/mod.ts` imports `./secrets.fixtures`, which Worker code may never reach"]],
    },
    {
      name: "an import into src/tooling/",
      files: { "src/tooling/cli/mod.ts": "export const cli = 1;\n", "src/app/keys.ts": 'import { cli } from "../tooling/cli/mod";\n' },
      expected: [["src/app/keys.ts", 1, RULE, "`src/app/keys.ts` imports `../tooling/cli/mod`, which Worker code may never reach"]],
    },
    {
      name: "a string naming .forge/secrets",
      files: { "src/app/keys.ts": 'export const a = 1;\nexport const store = ".forge/secrets/provided.json";\n' },
      expected: [["src/app/keys.ts", 2, RULE, "`src/app/keys.ts` names `.forge/secrets`, the dev secrets store"]],
    },
    {
      name: "a template literal naming .forge/secrets",
      files: { "src/app/keys.ts": "export const store = (root: string) => `${root}/.forge/secrets`;\n" },
      expected: [["src/app/keys.ts", 1, RULE, "`src/app/keys.ts` names `.forge/secrets`, the dev secrets store"]],
    },
    {
      name: "each crossing in a module, at its own line",
      files: {
        ...FIXTURES,
        "src/app/keys.ts": 'import { fixtures } from "./secrets.fixtures";\nexport const store = ".forge/secrets/provided.json";\n',
      },
      expected: [
        ["src/app/keys.ts", 1, RULE, "`src/app/keys.ts` imports `./secrets.fixtures`, which Worker code may never reach"],
        ["src/app/keys.ts", 2, RULE, "`src/app/keys.ts` names `.forge/secrets`, the dev secrets store"],
      ],
    },
    {
      name: "a require() of the fixtures module",
      files: { ...FIXTURES, "src/app/keys.ts": 'const f = require("./secrets.fixtures");\n' },
      expected: [crossing("src/app/keys.ts", 1, "./secrets.fixtures")],
    },
    {
      name: "a require() with single quotes into src/tooling/",
      files: { ...TOOLING, "src/app/keys.ts": "export const a = 1;\nconst cli = require('../tooling/cli/mod');\n" },
      expected: [crossing("src/app/keys.ts", 2, "../tooling/cli/mod")],
    },
    {
      name: "a #imports alias that reaches the fixtures under any condition",
      files: {
        ...FIXTURES,
        "package.json": JSON.stringify({
          name: "app",
          imports: { "#fx": { "forge-dev": "./src/app/secrets.fixtures.ts", default: "./src/app/none.ts" } },
        }),
        "src/app/none.ts": "export default {};\n",
        "src/app/keys.ts": 'import fx from "#fx";\n',
      },
      expected: [crossing("src/app/keys.ts", 1, "#fx")],
    },
    {
      name: "a #imports alias whose target is a forge tooling package specifier, exact and by wildcard",
      files: {
        "package.json": JSON.stringify({
          name: "app",
          imports: { "#t": "@y-core/forge/tooling/gate", "#tools/*": { default: "@y-core/forge/tooling/*" } },
        }),
        "src/app/keys.ts": 'import t from "#t";\nimport cf from "#tools/cf";\n',
      },
      expected: [crossing("src/app/keys.ts", 1, "#t"), crossing("src/app/keys.ts", 2, "#tools/cf")],
    },
    {
      name: "an import of @y-core/forge/tooling, each subpath and the root at its own line",
      files: { "src/app/keys.ts": 'import { cf } from "@y-core/forge/tooling/cf";\nimport t from "@y-core/forge/tooling";\n' },
      expected: [crossing("src/app/keys.ts", 1, "@y-core/forge/tooling/cf"), crossing("src/app/keys.ts", 2, "@y-core/forge/tooling")],
    },
    {
      name: "an import and a require in one module, in line order",
      files: { ...FIXTURES, ...TOOLING, "src/app/keys.ts": 'const f = require("./secrets.fixtures");\nimport "../tooling/cli/mod";\n' },
      expected: [crossing("src/app/keys.ts", 1, "./secrets.fixtures"), crossing("src/app/keys.ts", 2, "../tooling/cli/mod")],
    },
    {
      name: "a tsconfig `paths` wildcard alias into src/tooling/, declared in JSONC",
      files: {
        ...TOOLING,
        "tsconfig.json": '{\n  // aliases\n  "compilerOptions": { "paths": { "~tooling/*": ["./src/tooling/*"], }, },\n}\n',
        "src/app/keys.ts": 'import { cli } from "~tooling/cli/mod";\n',
      },
      expected: [crossing("src/app/keys.ts", 1, "~tooling/cli/mod")],
    },
    {
      name: "a `.js`-suffixed tsconfig `paths` alias into src/tooling/, which the bundler resolves to the .ts source",
      files: {
        ...TOOLING,
        "tsconfig.json": tsconfigPaths({ "~tooling/*": ["./src/tooling/*"] }),
        "src/app/keys.ts": 'export const k = 1;\nimport { cli } from "~tooling/cli/mod.js";\n',
      },
      expected: [crossing("src/app/keys.ts", 2, "~tooling/cli/mod.js")],
    },
    {
      name: "a tsconfig `paths` exact alias to the fixtures module",
      files: {
        ...FIXTURES,
        "tsconfig.json": tsconfigPaths({ "@fx": ["./src/app/secrets.fixtures.ts"] }),
        "src/app/keys.ts": 'import f from "@fx";\n',
      },
      expected: [crossing("src/app/keys.ts", 1, "@fx")],
    },
    {
      name: "a tsconfig `paths` alias one of whose existing targets is in src/tooling/",
      files: {
        ...TOOLING,
        "src/lib/cli/mod.ts": "export const cli = 0;\n",
        "tsconfig.json": tsconfigPaths({ "@lib/*": ["./src/lib/*", "./src/tooling/*"] }),
        "src/app/keys.ts": 'import { cli } from "@lib/cli/mod";\n',
      },
      expected: [crossing("src/app/keys.ts", 1, "@lib/cli/mod")],
    },
    {
      name: "a tsconfig `paths` alias inherited through `extends`",
      files: {
        ...TOOLING,
        "tsconfig.json": JSON.stringify({ extends: "./config/base.json" }),
        "config/base.json": tsconfigPaths({ "~tooling/*": ["../src/tooling/*"] }),
        "src/app/keys.ts": 'import { cli } from "~tooling/cli/mod";\n',
      },
      expected: [crossing("src/app/keys.ts", 1, "~tooling/cli/mod")],
    },
    {
      name: "a `${configDir}` tsconfig `paths` alias to the fixtures module",
      files: {
        ...FIXTURES,
        "tsconfig.json": tsconfigPaths({ "@fx": ["${configDir}/src/app/secrets.fixtures.ts"] }),
        "src/app/keys.ts": 'import { f } from "@fx";\n',
      },
      expected: [crossing("src/app/keys.ts", 1, "@fx")],
    },
    {
      name: "a `${configDir}` tsconfig `paths` alias inherited through `extends`",
      files: {
        ...FIXTURES,
        "tsconfig.json": JSON.stringify({ extends: "./config/base.json" }),
        "config/base.json": tsconfigPaths({ "@fx": ["${configDir}/src/app/secrets.fixtures.ts"] }),
        "src/app/keys.ts": 'import { f } from "@fx";\n',
      },
      expected: [crossing("src/app/keys.ts", 1, "@fx")],
    },
    {
      name: "a bare specifier resolved through tsconfig `baseUrl` alone",
      files: {
        ...TOOLING,
        "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: "./src" } }),
        "src/app/keys.ts": 'import "tooling/cli/mod";\n',
      },
      expected: [crossing("src/app/keys.ts", 1, "tooling/cli/mod")],
    },
    {
      name: "a require() through a tsconfig `paths` alias",
      files: {
        ...FIXTURES,
        "tsconfig.json": tsconfigPaths({ "@fx": ["./src/app/secrets.fixtures.ts"] }),
        "src/app/keys.ts": 'const f = require("@fx");\n',
      },
      expected: [crossing("src/app/keys.ts", 1, "@fx")],
    },
  ];

  for (const { name, files, expected } of cases) {
    it(`fails ${name}, naming the importing module and line`, () => {
      const result = checkSecretsBoundary({ root: root(files) });
      expect([result.ok, rows(result)]).toEqual([false, expected]);
    });
  }

  it("fails a self-import by the package's own name that reaches the fixtures", () => {
    const result = checkSecretsBoundary({
      root: root({ ...FIXTURES, "src/app/keys.ts": 'import f from "app/fixtures";\n' }),
      packageName: "app",
      exports: { "./fixtures": "./src/app/secrets.fixtures.ts" },
    });
    expect([result.ok, rows(result)]).toEqual([false, [crossing("src/app/keys.ts", 1, "app/fixtures")]]);
  });

  it("fails a self-import read from the root's own package.json when the config names no package", () => {
    const manifest = {
      name: "app",
      exports: { "./fixtures": { types: "./src/app/secrets.fixtures.ts", import: "./src/app/secrets.fixtures.ts" } },
    };
    const result = checkSecretsBoundary({
      root: root({ ...FIXTURES, "package.json": JSON.stringify(manifest), "src/app/keys.ts": 'import f from "app/fixtures";\n' }),
    });
    expect([result.ok, rows(result)]).toEqual([false, [crossing("src/app/keys.ts", 1, "app/fixtures")]]);
  });

  it("fails a self-import through a bare string `exports`, the `.` subpath", () => {
    const manifest = { name: "app", exports: "./src/app/secrets.fixtures.ts" };
    const result = checkSecretsBoundary({
      root: root({ ...FIXTURES, "package.json": JSON.stringify(manifest), "src/app/keys.ts": 'import f from "app";\n' }),
    });
    expect([result.ok, rows(result)]).toEqual([false, [crossing("src/app/keys.ts", 1, "app")]]);
  });

  it("prefers the config's package name and exports over the manifest's", () => {
    const manifest = { name: "app", exports: { "./fixtures": "./src/app/secrets.fixtures.ts" } };
    const files = { ...FIXTURES, "package.json": JSON.stringify(manifest), "src/app/keys.ts": 'import f from "app/fixtures";\n' };
    const result = checkSecretsBoundary({ root: root(files), packageName: "other", exports: {} });
    expect([result.ok, rows(result)]).toEqual([true, []]);
  });
});

describe("checkSecretsBoundary — what it passes", () => {
  const cases: { name: string; files: Record<string, string> }[] = [
    {
      name: "clean Worker source",
      files: { "src/app/keys.ts": 'import { v } from "./validation";\nexport const ok = v;\n', "src/app/validation.ts": "export const v = 1;\n" },
    },
    {
      name: "a line comment naming the store and the fixtures",
      files: { "src/app/keys.ts": "// fixtures live in ./secrets.fixtures and values in .forge/secrets\nexport const ok = 1;\n" },
    },
    { name: "a block comment naming the store", files: { "src/app/keys.ts": "/** Never reads `.forge/secrets`. */\nexport const ok = 1;\n" } },
    {
      name: "a type-only import of the fixtures, which erases",
      files: { ...FIXTURES, "src/app/keys.ts": 'import type { fixtures } from "./secrets.fixtures";\nexport type F = typeof fixtures;\n' },
    },
    {
      name: "a test importing the fixtures",
      files: {
        ...FIXTURES,
        "src/app/keys.ts": "export const ok = 1;\n",
        "src/app/keys.test.ts": 'import { fixtures } from "./secrets.fixtures";\n',
      },
    },
    {
      name: "the fixtures module itself",
      files: { "src/app/secrets.fixtures.ts": 'import { cli } from "../tooling/cli/mod";\nexport const fixtures = { at: ".forge/secrets" };\n' },
    },
    {
      name: "a require() named in a comment",
      files: { ...FIXTURES, "src/app/keys.ts": '// const f = require("./secrets.fixtures");\nexport const ok = 1;\n' },
    },
    {
      name: "a #imports alias whose every target is clean",
      files: {
        "package.json": JSON.stringify({ name: "app", imports: { "#ok": "./src/app/none.ts" } }),
        "src/app/none.ts": "export default {};\n",
        "src/app/keys.ts": 'import ok from "#ok";\nexport const k = ok;\n',
      },
    },
    {
      name: "a #imports alias whose target is a package outside forge's tooling, or a `#` target node refuses",
      files: {
        "package.json": JSON.stringify({ name: "app", imports: { "#v": "valibot", "#ui": "@y-core/forge/ui", "#loop": "#loop" } }),
        "src/app/keys.ts": 'import v from "#v";\nimport ui from "#ui";\nimport l from "#loop";\nexport const k = [v, ui, l];\n',
      },
    },
    {
      name: "a package merely prefixed like forge's tooling",
      files: { "src/app/keys.ts": 'import x from "@y-core/forge/toolingx";\nexport const k = x;\n' },
    },
    {
      name: "a type-only import of @y-core/forge/tooling, which erases",
      files: { "src/app/keys.ts": 'import type { X } from "@y-core/forge/tooling/cf";\nexport type K = X;\n' },
    },
    {
      name: "tooling naming the store",
      files: { "src/app/keys.ts": "export const ok = 1;\n", "src/tooling/dev.ts": 'export const store = ".forge/secrets";\n' },
    },
    {
      name: "a tsconfig `paths` alias to an allowed module",
      files: {
        "tsconfig.json": tsconfigPaths({ "@lib/*": ["./src/lib/*"] }),
        "src/lib/util.ts": "export const u = 1;\n",
        "src/app/keys.ts": 'import { u } from "@lib/util";\nexport const k = u;\n',
      },
    },
    { name: "a package import with no tsconfig.json", files: { "src/app/keys.ts": 'import { v } from "valibot";\nexport const k = v;\n' } },
    {
      name: "an import no declared tsconfig `paths` key matches",
      files: {
        ...TOOLING,
        "tsconfig.json": tsconfigPaths({ "~tooling/*": ["./src/tooling/*"] }),
        "src/lib/util.ts": "export const u = 1;\n",
        "src/app/keys.ts": 'import { u } from "@lib/util";\nexport const k = u;\n',
      },
    },
    {
      name: "a type-only import through a tsconfig `paths` alias into src/tooling/, which erases",
      files: {
        ...TOOLING,
        "tsconfig.json": tsconfigPaths({ "~tooling/*": ["./src/tooling/*"] }),
        "src/app/keys.ts": 'import type { cli } from "~tooling/cli/mod";\nexport type K = typeof cli;\n',
      },
    },
    {
      name: "a package import under a bare `*` tsconfig `paths` key, which reaches no module",
      files: { "tsconfig.json": tsconfigPaths({ "*": ["./src/*"] }), "src/app/keys.ts": 'import { v } from "valibot";\nexport const k = v;\n' },
    },
    { name: "an empty tsconfig.json", files: { "tsconfig.json": "{}", "src/app/keys.ts": "export const ok = 1;\n" } },
    {
      name: "a tsconfig `paths` alias into src/tooling/ whose target module does not exist",
      files: {
        "tsconfig.json": tsconfigPaths({ "~tooling/*": ["./src/tooling/*"] }),
        "src/app/keys.ts": 'import { cli } from "~tooling/cli/mod";\nexport const k = cli;\n',
      },
    },
  ];

  for (const { name, files } of cases) {
    it(`passes ${name}`, () => {
      const result = checkSecretsBoundary({ root: root({ "src/keep.ts": "export const k = 1;\n", ...files }) });
      expect([result.ok, result.findings]).toEqual([true, []]);
    });
  }

  it("skips every directory a `!` entry excludes, as forge's own row excludes relax and testing", () => {
    const result = checkSecretsBoundary({
      root: root({
        "src/app/keys.ts": "export const ok = 1;\n",
        "src/relax/dev.ts": 'export const store = ".forge/secrets";\n',
        "src/testing/fake.ts": 'import { fixtures } from "../app/secrets.fixtures";\n',
        "src/tooling/cli.ts": 'export const store = ".forge/secrets";\n',
      }),
      sources: ["src", "!src/tooling", "!src/relax", "!src/testing"],
    });
    expect(result.findings).toEqual([]);
  });

  it("fails on a tsconfig.json that does not parse, since an alias it hides cannot be judged", () => {
    const result = checkSecretsBoundary({ root: root({ "tsconfig.json": '{ "compilerOptions": ', "src/app/keys.ts": "export const ok = 1;\n" }) });
    const prefix = "`tsconfig.json` does not parse as JSONC";

    expect([
      result.ok,
      result.findings.map((finding) => [finding.file, finding.rule, finding.message.slice(0, prefix.length), finding.detail]),
    ]).toEqual([false, [["tsconfig.json", RULE, prefix, ["an alias the gate cannot read may reach a secret fixture or tooling unseen"]]]]);
  });

  it("fails on a `sources` entry naming no directory, even beside one that finds files", () => {
    const result = checkSecretsBoundary({ root: root({ "src/a.ts": "export const a = 1;\n" }), sources: ["src", "srcc"] });
    expect([result.ok, result.findings.map((finding) => finding.message)]).toEqual([
      false,
      ["`sources` entry `srcc` names no directory under the root"],
    ]);
  });

  it("refuses to pass when its sources match no file", () => {
    const result = checkSecretsBoundary({ root: root({ "lib/a.ts": "export const a = 1;\n" }) });
    expect([result.ok, result.findings.map((finding) => finding.message)]).toEqual([
      false,
      ["`src`, `!src/tooling` matched no source — refusing to report a green secrets-boundary gate that scanned nothing"],
    ]);
  });
});
