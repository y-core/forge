import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

import { gateFixtureRoot } from "./gate.fixture";
import { checkSecretsConfig } from "./secrets-config";

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const DEFINE_SECRETS = resolve(import.meta.dir, "../../../config/secrets.ts");
const VALIDATION = resolve(import.meta.dir, "../../../validation/validation.ts");
const DECLARATION = `import { defineSecrets } from ${JSON.stringify(DEFINE_SECRETS)};
import { v } from ${JSON.stringify(VALIDATION)};
export default defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_TOKEN: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});
`;
const IN_STEP = '"secrets": { "required": ["APP_KEY_A", "APP_KEY_B", "API_TOKEN"] }, "vars": { "APP_KEY_ACTIVE": "A" }';
const SYNC_FIX = "run `forge cf sync --commit`, which writes `secrets.required` and each missing selector into the config";

function root(files: Record<string, string>): string {
  const dir = gateFixtureRoot(files, "forge-secrets-config-");
  roots.push(dir);
  return dir;
}

type Row = [file: string | undefined, rule: string | undefined, message: string, detail: readonly string[] | undefined];

function rows(result: { findings: readonly { file?: string; rule?: string; message: string; detail?: readonly string[] }[] }): Row[] {
  return result.findings.map((finding) => [finding.file, finding.rule, finding.message, finding.detail]);
}

describe("checkSecretsConfig — findings", () => {
  const cases: { name: string; wrangler: string; expected: Row[] }[] = [
    {
      name: "an environment with no secrets block",
      wrangler: `{ "name": "app", ${IN_STEP}, "env": { "staging": { "vars": { "APP_KEY_ACTIVE": "A" } } } }`,
      expected: [
        [
          "wrangler.jsonc",
          "forge-secrets-required-match",
          "`env.staging` has no `secrets` block — wrangler does not inherit one into an environment",
          [SYNC_FIX],
        ],
      ],
    },
    {
      name: "an unrequired provided secret, an undeclared name and a root missing a slot, each named",
      wrangler: `{ "name": "app", "secrets": { "required": ["APP_KEY_A", "OLD_SECRET"] }, "vars": { "APP_KEY_ACTIVE": "A" } }`,
      expected: [
        [
          "wrangler.jsonc",
          "forge-secrets-required-match",
          "the top level does not list `APP_KEY_B`, a slot of the key root `APP_KEY`, in `secrets.required`",
          [SYNC_FIX],
        ],
        [
          "wrangler.jsonc",
          "forge-secrets-required-match",
          "the top level does not list the declared secret `API_TOKEN` in `secrets.required`",
          [SYNC_FIX],
        ],
        [
          "wrangler.jsonc",
          "forge-secrets-required-match",
          "the top level lists `OLD_SECRET` in `secrets.required`, which the secrets declaration does not declare",
          [SYNC_FIX],
        ],
      ],
    },
    {
      name: "a bad selector",
      wrangler: `{ "name": "app", "secrets": { "required": ["APP_KEY_A", "APP_KEY_B", "API_TOKEN"] }, "vars": { "APP_KEY_ACTIVE": "C" } }`,
      expected: [["wrangler.jsonc", "forge-secrets-selector-var", 'the top level does not set the var `APP_KEY_ACTIVE` to "A" or "B"', [SYNC_FIX]]],
    },
    {
      name: "a declared name in an environment's vars",
      wrangler: `{ "name": "app", ${IN_STEP}, "env": { "prod": { ${IN_STEP.replace('"A" }', '"A", "API_TOKEN": "vars-token-value" }')} } } }`,
      expected: [
        [
          "wrangler.jsonc",
          "forge-secrets-no-var-shadow",
          "`env.prod` declares `API_TOKEN` in `vars`, which Cloudflare would write over the secret of that name",
          ["remove `API_TOKEN` from `vars`: Cloudflare deletes a secret when a var takes its name"],
        ],
      ],
    },
  ];

  for (const { name, wrangler, expected } of cases) {
    it(`fails ${name}`, async () => {
      const result = await checkSecretsConfig({ root: root({ "src/app/secrets.ts": DECLARATION, "wrangler.jsonc": wrangler }) });
      expect([result.ok, rows(result)]).toEqual([false, expected]);
    });
  }

  it("prints no var value", async () => {
    const wrangler = `{ "name": "app", "secrets": { "required": ["APP_KEY_A", "APP_KEY_B", "API_TOKEN"] }, "vars": { "APP_KEY_ACTIVE": "A", "API_TOKEN": "vars-token-value" } }`;
    const result = await checkSecretsConfig({ root: root({ "src/app/secrets.ts": DECLARATION, "wrangler.jsonc": wrangler }) });
    expect([result.findings.length, JSON.stringify(result).includes("vars-token-value")]).toEqual([1, false]);
  });
});

describe("checkSecretsConfig — passes", () => {
  it("passes a config requiring exactly the declared names with a valid selector", async () => {
    const result = await checkSecretsConfig({
      root: root({ "src/app/secrets.ts": DECLARATION, "wrangler.jsonc": `{ "name": "app", ${IN_STEP} }` }),
    });
    expect([result.ok, result.findings]).toEqual([true, []]);
  });

  it("passes when no declaration exists at the default path, saying what it skipped", async () => {
    const result = await checkSecretsConfig({ root: root({ "wrangler.jsonc": '{ "name": "app" }' }) });
    expect(result).toEqual({
      ok: true,
      findings: [],
      summary: "no secrets declaration at `src/app/secrets.ts`, so no `secrets.required` is held to one",
    });
  });

  it("reads the declaration module and worker config it is pointed at", async () => {
    const result = await checkSecretsConfig({
      root: root({ "config/secrets.ts": DECLARATION, "deploy/wrangler.jsonc": `{ "name": "app", "secrets": { "required": [] } }` }),
      module: "config/secrets.ts",
      workerConfig: "deploy/wrangler.jsonc",
    });
    expect(rows(result).map(([file, rule]) => [file, rule])).toEqual([
      ["deploy/wrangler.jsonc", "forge-secrets-required-match"],
      ["deploy/wrangler.jsonc", "forge-secrets-required-match"],
      ["deploy/wrangler.jsonc", "forge-secrets-required-match"],
      ["deploy/wrangler.jsonc", "forge-secrets-selector-var"],
    ]);
  });
});

describe("checkSecretsConfig — what it cannot judge", () => {
  it("fails an explicit module that does not exist, on that module", async () => {
    const result = await checkSecretsConfig({ root: root({ "wrangler.jsonc": '{ "name": "app" }' }), module: "src/app/missing.ts" });
    expect([result.ok, result.findings.map((finding) => finding.file)]).toEqual([false, ["src/app/missing.ts"]]);
  });

  it("fails a declaration defineSecrets refuses, on the module, with the refusal", async () => {
    const broken = `export default { definitions: { APP_KEY: { kind: "root", domain: "app" } } };\n`;
    const result = await checkSecretsConfig({ root: root({ "src/app/secrets.ts": broken, "wrangler.jsonc": '{ "name": "app" }' }) });
    expect(rows(result)).toEqual([["src/app/secrets.ts", undefined, "defineSecrets: APP_KEY declares no rotation guard", undefined]]);
  });

  it("fails a declaration with no worker config to hold to it", async () => {
    const result = await checkSecretsConfig({ root: root({ "src/app/secrets.ts": DECLARATION }) });
    expect(rows(result)).toEqual([["wrangler.jsonc", undefined, "`wrangler.jsonc` not found", undefined]]);
  });
});
