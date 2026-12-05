import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { gateFixtureRoot } from "./gate.fixture";
import { checkSecretsBoundary } from "./secrets-boundary";

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const RULE = "forge-secrets-dev-boundary";
const FIXTURES = { "src/app/secrets.fixtures.ts": "export default {};\n" };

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
      files: { ...FIXTURES, "src/app/keys.ts": 'export const a = 1;\nimport fixtures from "./secrets.fixtures";\n' },
      expected: [["src/app/keys.ts", 2, RULE, "`src/app/keys.ts` imports `./secrets.fixtures`, which Worker code may never reach"]],
    },
    {
      name: "an import of the fixtures module spelled with its extension, from another directory",
      files: { ...FIXTURES, "src/worker.ts": 'import fixtures from "./app/secrets.fixtures.ts";\n' },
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
        "src/app/keys.ts": 'import fixtures from "./secrets.fixtures";\nexport const store = ".forge/secrets/provided.json";\n',
      },
      expected: [
        ["src/app/keys.ts", 1, RULE, "`src/app/keys.ts` imports `./secrets.fixtures`, which Worker code may never reach"],
        ["src/app/keys.ts", 2, RULE, "`src/app/keys.ts` names `.forge/secrets`, the dev secrets store"],
      ],
    },
  ];

  for (const { name, files, expected } of cases) {
    it(`fails ${name}, naming the importing module and line`, () => {
      const result = checkSecretsBoundary({ root: root(files) });
      expect([result.ok, rows(result)]).toEqual([false, expected]);
    });
  }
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
      files: { ...FIXTURES, "src/app/keys.ts": 'import type fixtures from "./secrets.fixtures";\nexport type F = typeof fixtures;\n' },
    },
    {
      name: "a test importing the fixtures",
      files: { ...FIXTURES, "src/app/keys.ts": "export const ok = 1;\n", "src/app/keys.test.ts": 'import fixtures from "./secrets.fixtures";\n' },
    },
    {
      name: "the fixtures module itself",
      files: { "src/app/secrets.fixtures.ts": 'import { cli } from "../tooling/cli/mod";\nexport default { at: ".forge/secrets" };\n' },
    },
    {
      name: "tooling naming the store",
      files: { "src/app/keys.ts": "export const ok = 1;\n", "src/tooling/dev.ts": 'export const store = ".forge/secrets";\n' },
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
        "src/testing/fake.ts": 'import fixtures from "../app/secrets.fixtures";\n',
        "src/tooling/cli.ts": 'export const store = ".forge/secrets";\n',
      }),
      sources: ["src", "!src/tooling", "!src/relax", "!src/testing"],
    });
    expect(result.findings).toEqual([]);
  });

  it("refuses to pass when its sources match no file", () => {
    const result = checkSecretsBoundary({ root: root({ "lib/a.ts": "export const a = 1;\n" }) });
    expect([result.ok, result.findings.map((finding) => finding.message)]).toEqual([
      false,
      ["`src`, `!src/tooling` matched no source — refusing to report a green secrets-boundary gate that scanned nothing"],
    ]);
  });
});
