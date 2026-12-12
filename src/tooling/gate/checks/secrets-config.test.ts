import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

import { gateFixtureRoot } from "./gate.fixture";
import { checkSecretsConfig } from "./secrets-config";

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const defineSecretsPath = resolve(import.meta.dir, "../../../config/secrets.ts");
const validationPath = resolve(import.meta.dir, "../../../validation/validation.ts");
const DECLARATION = `import { defineSecrets } from ${JSON.stringify(defineSecretsPath)};
import { v } from ${JSON.stringify(validationPath)};
export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_TOKEN: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});
`;
const IN_STEP = '"secrets": { "required": ["APP_KEY_A", "APP_KEY_B", "API_TOKEN"] }, "vars": { "APP_KEY_ACTIVE": "A" }';
const SYNC_FIX = "or run `forge cf sync --commit`, which writes `secrets.required` into the config and also reconciles the Cloudflare account";
const fix = (edit: string): string[] => [`${edit}; ${SYNC_FIX}`];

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
          fix("give `env.staging` a `secrets` block whose `required` lists every declared secret not marked optional"),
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
          fix("add `APP_KEY_B` to the top level's `secrets.required`"),
        ],
        [
          "wrangler.jsonc",
          "forge-secrets-required-match",
          "the top level does not list the declared secret `API_TOKEN` in `secrets.required`",
          fix("add `API_TOKEN` to the top level's `secrets.required`"),
        ],
        [
          "wrangler.jsonc",
          "forge-secrets-required-match",
          "the top level lists `OLD_SECRET` in `secrets.required`, which the secrets declaration does not declare",
          fix("remove `OLD_SECRET` from the top level's `secrets.required`, or declare it"),
        ],
      ],
    },
    {
      name: "a bad selector",
      wrangler: `{ "name": "app", "secrets": { "required": ["APP_KEY_A", "APP_KEY_B", "API_TOKEN"] }, "vars": { "APP_KEY_ACTIVE": "C" } }`,
      expected: [
        [
          "wrangler.jsonc",
          "forge-secrets-selector-var",
          'the top level does not set the var `APP_KEY_ACTIVE` to "A" or "B"',
          ['set the top level\'s var `APP_KEY_ACTIVE` to "A" or "B"'],
        ],
      ],
    },
    {
      name: "a declared name in an environment's vars",
      wrangler: `{ "name": "app", ${IN_STEP}, "env": { "prod": { ${IN_STEP.replace('"A" }', '"A", "API_TOKEN": "vars-token-value" }')} } } }`,
      expected: [
        [
          "wrangler.jsonc",
          "forge-secrets-no-var-shadow",
          "`env.prod` declares `API_TOKEN` in `vars`, which Cloudflare would write over the secret of that name",
          ["remove `API_TOKEN` from `env.prod`'s `vars`: Cloudflare deletes a secret when a var takes its name"],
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
    expect(result).toEqual({
      ok: true,
      findings: [],
      summary: "all 1 deployments in `wrangler.jsonc` require exactly the secrets `src/app/secrets.ts` declares",
    });
  });

  it("passes when no declaration exists and no deployment lists `secrets.required`", async () => {
    const result = await checkSecretsConfig({
      root: root({ "wrangler.jsonc": '{ "name": "app", "secrets": { "required": [] }, "env": { "staging": {} } }' }),
    });
    expect(result).toEqual({
      ok: true,
      findings: [],
      summary: "no secrets declaration at `src/app/secrets.ts`, and none of the 2 deployments in `wrangler.jsonc` lists `secrets.required`",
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

describe("checkSecretsConfig — an optional provided secret", () => {
  const OPTIONAL_DECLARATION = DECLARATION.replace(
    "});\n",
    '  ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.pipe(v.string(), v.minLength(32)) },\n});\n',
  );

  it("passes a config that leaves it out of `secrets.required`", async () => {
    const result = await checkSecretsConfig({
      root: root({ "src/app/secrets.ts": OPTIONAL_DECLARATION, "wrangler.jsonc": `{ "name": "app", ${IN_STEP} }` }),
    });
    expect([result.ok, rows(result)]).toEqual([true, []]);
  });

  it("fails a config that lists it in `secrets.required`, where a deploy would fail once it is retired", async () => {
    const wrangler = `{ "name": "app", "secrets": { "required": ["APP_KEY_A", "APP_KEY_B", "API_TOKEN", "ADMIN_APPROVAL_CODE"] }, "vars": { "APP_KEY_ACTIVE": "A" } }`;
    const result = await checkSecretsConfig({ root: root({ "src/app/secrets.ts": OPTIONAL_DECLARATION, "wrangler.jsonc": wrangler }) });
    expect([result.ok, rows(result)]).toEqual([
      false,
      [
        [
          "wrangler.jsonc",
          "forge-secrets-required-match",
          "the top level lists `ADMIN_APPROVAL_CODE` in `secrets.required`, which the secrets declaration marks optional — a deploy would fail once it is retired",
          fix("remove `ADMIN_APPROVAL_CODE` from the top level's `secrets.required`"),
        ],
      ],
    ]);
  });

  it("fails an env.dev that leaves it out of `secrets.required`, since wrangler binds a local value only for a listed name", async () => {
    const wrangler = `{ "name": "app", ${IN_STEP}, "env": { "dev": { ${IN_STEP} } } }`;
    const result = await checkSecretsConfig({ root: root({ "src/app/secrets.ts": OPTIONAL_DECLARATION, "wrangler.jsonc": wrangler }) });
    expect([result.ok, rows(result)]).toEqual([
      false,
      [
        [
          "wrangler.jsonc",
          "forge-secrets-required-match",
          "`env.dev` does not list the declared secret `ADMIN_APPROVAL_CODE` in `secrets.required`",
          fix("add `ADMIN_APPROVAL_CODE` to `env.dev`'s `secrets.required`"),
        ],
      ],
    ]);
  });

  it("passes an env.dev that lists it beside a top level that does not", async () => {
    const dev = IN_STEP.replace('"API_TOKEN"]', '"API_TOKEN", "ADMIN_APPROVAL_CODE"]');
    const wrangler = `{ "name": "app", ${IN_STEP}, "env": { "dev": { ${dev} } } }`;
    const result = await checkSecretsConfig({ root: root({ "src/app/secrets.ts": OPTIONAL_DECLARATION, "wrangler.jsonc": wrangler }) });
    expect([result.ok, rows(result)]).toEqual([true, []]);
  });
});

describe("checkSecretsConfig — no declaration", () => {
  const UNDECLARED = "export a `defineSecrets` declaration from `src/app/secrets.ts`, or point the row at the module that holds it";

  it("fails the top level listing `secrets.required`", async () => {
    const result = await checkSecretsConfig({ root: root({ "wrangler.jsonc": '{ "name": "app", "secrets": { "required": ["API_TOKEN"] } }' }) });
    expect([result.ok, rows(result)]).toEqual([
      false,
      [
        [
          "wrangler.jsonc",
          "forge-secrets-required-match",
          "the top level lists `secrets.required`, but no secrets declaration exists at `src/app/secrets.ts`",
          [UNDECLARED],
        ],
      ],
    ]);
  });

  it("fails only the environment that lists it", async () => {
    const wrangler = '{ "name": "app", "env": { "staging": { "secrets": { "required": ["APP_KEY_A"] } } } }';
    const result = await checkSecretsConfig({ root: root({ "wrangler.jsonc": wrangler }) });
    expect([result.ok, rows(result)]).toEqual([
      false,
      [
        [
          "wrangler.jsonc",
          "forge-secrets-required-match",
          "`env.staging` lists `secrets.required`, but no secrets declaration exists at `src/app/secrets.ts`",
          [UNDECLARED],
        ],
      ],
    ]);
  });

  it("fails a module it was pointed at that does not exist on that module, not as a missing declaration", async () => {
    const result = await checkSecretsConfig({
      root: root({ "wrangler.jsonc": '{ "name": "app", "secrets": { "required": ["API_TOKEN"] } }' }),
      module: "config/secrets.ts",
    });
    expect([result.ok, rows(result)]).toEqual([
      false,
      [
        [
          "config/secrets.ts",
          undefined,
          "No secrets declaration at `config/secrets.ts` — --secrets names a module that does not exist.",
          undefined,
        ],
      ],
    ]);
  });

  it("fails a missing worker config before reading the declaration", async () => {
    const result = await checkSecretsConfig({ root: root({}) });
    expect([result.ok, result.findings.map((finding) => finding.message)]).toEqual([false, ["`wrangler.jsonc` not found"]]);
  });
});

describe("checkSecretsConfig — what it cannot judge", () => {
  it("fails an explicit module that does not exist, on that module", async () => {
    const result = await checkSecretsConfig({ root: root({ "wrangler.jsonc": '{ "name": "app" }' }), module: "src/app/missing.ts" });
    expect([result.ok, result.findings.map((finding) => finding.file)]).toEqual([false, ["src/app/missing.ts"]]);
  });

  it("fails a declaration defineSecrets refuses, on the module, with the refusal", async () => {
    const broken = `export const secrets = { definitions: { APP_KEY: { kind: "root", domain: "app" } } };\n`;
    const result = await checkSecretsConfig({ root: root({ "src/app/secrets.ts": broken, "wrangler.jsonc": '{ "name": "app" }' }) });
    expect(rows(result)).toEqual([["src/app/secrets.ts", undefined, "defineSecrets: APP_KEY declares no rotation guard", undefined]]);
  });

  it("fails a declaration with no worker config to hold to it", async () => {
    const result = await checkSecretsConfig({ root: root({ "src/app/secrets.ts": DECLARATION }) });
    expect(rows(result)).toEqual([["wrangler.jsonc", undefined, "`wrangler.jsonc` not found", undefined]]);
  });
});
