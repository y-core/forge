import { afterAll, describe, expect, it } from "bun:test";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { gitWorkTree } from "../../cli/worktree.fixture";
import { gateFixtureRoot } from "./gate.fixture";
import { checkStraySecretFiles } from "./stray-secret-files";

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const defineSecretsPath = resolve(import.meta.dir, "../../../config/secrets.ts");
const validationPath = resolve(import.meta.dir, "../../../validation/validation.ts");
const DECLARATION = `import { defineSecrets } from ${JSON.stringify(defineSecretsPath)};
import { v } from ${JSON.stringify(validationPath)};
export const secrets = defineSecrets({ APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] }, API_TOKEN: { kind: "provided", source: "the provider's dashboard", schema: v.string() } });
`;
const WRANGLER = '{ "name": "app", "vars": { "MODE": "prod" } }';
const RULE = "forge-secrets-no-stray-file";

function root(files: Record<string, string>): string {
  const dir = gateFixtureRoot(files, "forge-stray-");
  roots.push(dir);
  return dir;
}

type Row = [file: string | undefined, rule: string | undefined, message: string, detail: readonly string[] | undefined];

function rows(result: { findings: readonly { file?: string; rule?: string; message: string; detail?: readonly string[] }[] }): Row[] {
  return result.findings.map((finding) => [finding.file, finding.rule, finding.message, finding.detail]);
}

describe("checkStraySecretFiles", () => {
  const cases: { name: string; files: Record<string, string>; expected: Row[] }[] = [
    {
      name: ".dev.vars",
      files: { ".dev.vars": "TOKEN=hunter2-devvars\n" },
      expected: [
        [
          ".dev.vars",
          RULE,
          "`.dev.vars` is a second source of secret values — `wrangler dev` reads it in place of the environment",
          ["move any value it holds to `.forge/secrets/provided.json`, then delete the file or link"],
        ],
      ],
    },
    {
      name: ".dev.vars.staging",
      files: { ".dev.vars.staging": "TOKEN=hunter2-devvars\n" },
      expected: [
        [
          ".dev.vars.staging",
          RULE,
          "`.dev.vars.staging` is a second source of secret values — `wrangler dev` reads it in place of the environment",
          ["move any value it holds to `.forge/secrets/provided.json`, then delete the file or link"],
        ],
      ],
    },
    {
      name: ".secrets.local.json",
      files: { ".secrets.local.json": '{ "APP_KEY_A": "hunter2-json" }' },
      expected: [
        [
          ".secrets.local.json",
          RULE,
          "`.secrets.local.json` is a second source of secret values, from forge's earlier design",
          ["move any value it holds to `.forge/secrets/provided.json`, then delete the file or link"],
        ],
      ],
    },
    {
      name: "a .env holding a root's slot",
      files: { ".env": "APP_KEY_A=hunter2-env\n" },
      expected: [
        [".env", RULE, "`.env` holds `APP_KEY_A`, a slot of a declared key root", ["delete the `APP_KEY_A` line: `forge cf dev` generates it"]],
      ],
    },
    {
      name: "a .env holding a provided secret",
      files: { ".env": "API_TOKEN=hunter2-env\n" },
      expected: [
        [
          ".env",
          RULE,
          "`.env` holds `API_TOKEN`, a declared secret",
          ["move the value to `.forge/secrets/provided.json`, then delete the `API_TOKEN` line"],
        ],
      ],
    },
    {
      name: "a .env holding a vars name",
      files: { ".env.local": "MODE=hunter2-env\n" },
      expected: [
        [
          ".env.local",
          RULE,
          "`.env.local` holds `MODE`, a var the wrangler config sets",
          ["delete the `MODE` line: `vars` in the wrangler config supplies it"],
        ],
      ],
    },
    {
      name: "an upper-case .DEV.VARS",
      files: { ".DEV.VARS": "TOKEN=hunter2-devvars\n" },
      expected: [
        [
          ".DEV.VARS",
          RULE,
          "`.DEV.VARS` is a second source of secret values — `wrangler dev` reads it in place of the environment",
          ["move any value it holds to `.forge/secrets/provided.json`, then delete the file or link"],
        ],
      ],
    },
  ];

  for (const { name, files, expected } of cases) {
    it(`fails ${name}, naming the file and printing no value`, async () => {
      const result = await checkStraySecretFiles({ root: root({ "src/app/secrets.ts": DECLARATION, "wrangler.jsonc": WRANGLER, ...files }) });
      expect([result.ok, rows(result), JSON.stringify(result).includes("hunter2")]).toEqual([false, expected, false]);
    });
  }

  it("fails a dangling .env link, saying it resolves to nothing and naming no key and no value to move", async () => {
    const dir = root({ "src/app/secrets.ts": DECLARATION, "wrangler.jsonc": WRANGLER });
    symlinkSync(join(dir, "nowhere"), join(dir, ".env"));
    const result = await checkStraySecretFiles({ root: dir });
    expect([result.ok, rows(result)]).toEqual([
      false,
      [
        [
          ".env",
          RULE,
          "`.env` is a link that resolves to nothing, so forge cannot read whether it holds a secret",
          ["remove the link or repoint it"],
        ],
      ],
    ]);
  });

  it("passes a .env holding only keys neither declared nor a var", async () => {
    const result = await checkStraySecretFiles({
      root: root({ "src/app/secrets.ts": DECLARATION, "wrangler.jsonc": WRANGLER, ".env": "DATABASE_URL=postgres://x\n" }),
    });
    expect([result.ok, result.findings]).toEqual([true, []]);
  });

  it("passes a directory holding no secret file", async () => {
    const result = await checkStraySecretFiles({ root: root({ "src/app/secrets.ts": DECLARATION, "wrangler.jsonc": WRANGLER }) });
    expect(result).toEqual({
      ok: true,
      findings: [],
      summary: "no file beside `wrangler.jsonc` holds a value of the 2 declared secrets, and none under `.forge/secrets` can be committed",
    });
  });

  it("still refuses .dev.vars when no declaration exists at the default path", async () => {
    const result = await checkStraySecretFiles({ root: root({ "wrangler.jsonc": WRANGLER, ".dev.vars": "TOKEN=hunter2-devvars\n" }) });
    expect([result.ok, rows(result).map(([file, rule]) => [file, rule])]).toEqual([false, [[".dev.vars", RULE]]]);
  });

  it("still refuses a .env holding a vars name when no declaration exists, and passes one holding an undeclared name", async () => {
    const result = await checkStraySecretFiles({ root: root({ "wrangler.jsonc": WRANGLER, ".env": "APP_KEY_A=hunter2-env\nMODE=dev\n" }) });
    expect(rows(result).map(([file, , message]) => [file, message])).toEqual([[".env", "`.env` holds `MODE`, a var the wrangler config sets"]]);
  });

  it("seeks stray files beside the worker config it is pointed at, naming them from the root", async () => {
    const result = await checkStraySecretFiles({
      root: root({ "deploy/wrangler.jsonc": WRANGLER, "deploy/.dev.vars": "TOKEN=hunter2-devvars\n", ".dev.vars": "TOKEN=hunter2-devvars\n" }),
      workerConfig: "deploy/wrangler.jsonc",
    });
    expect(rows(result).map(([file]) => file)).toEqual(["deploy/.dev.vars"]);
  });

  it("fails a declaration defineSecrets refuses, on the module", async () => {
    const broken = `export const secrets = { definitions: { APP_KEY: { kind: "root", domain: "app" } } };\n`;
    const result = await checkStraySecretFiles({ root: root({ "src/app/secrets.ts": broken, "wrangler.jsonc": WRANGLER }) });
    expect(rows(result)).toEqual([["src/app/secrets.ts", undefined, "defineSecrets: APP_KEY declares no rotation guard", undefined]]);
  });
});

describe("checkStraySecretFiles — a `.forge/secrets` file git could commit", () => {
  const GITIGNORED = "forge-local-secrets-gitignored";
  const PROVIDED = { ".forge/secrets/provided.json": '{ "TOKEN": "hunter2-provided" }\n' };
  const unignored = (file: string): Row => [
    file,
    GITIGNORED,
    `\`${file}\` is not ignored by git, so \`git add -A\` would commit the secret values forge writes there`,
    ["add `.forge/` to `.gitignore`"],
  ];

  function repo(files: Record<string, string>, options: Parameters<typeof gitWorkTree>[1]): string {
    const dir = root({ "src/app/secrets.ts": DECLARATION, "wrangler.jsonc": WRANGLER, ...files });
    gitWorkTree(dir, options);
    return dir;
  }

  it("fails a tracked provided.json, naming the untrack step and no value", async () => {
    const result = await checkStraySecretFiles({ root: repo(PROVIDED, { ignore: ".forge/\n", track: [".forge/secrets/provided.json"] }) });
    expect([result.ok, rows(result), JSON.stringify(result).includes("hunter2")]).toEqual([
      false,
      [
        [
          ".forge/secrets/provided.json",
          GITIGNORED,
          "`.forge/secrets/provided.json` is tracked by git, so the secret values in it are committed",
          ["run `git rm --cached .forge/secrets/provided.json`, then add `.forge/` to `.gitignore`"],
        ],
      ],
      false,
    ]);
  });

  it("fails each value file git does not ignore, existing or not", async () => {
    const result = await checkStraySecretFiles({ root: repo(PROVIDED, { ignore: "node_modules/\n" }) });
    expect([result.ok, rows(result)]).toEqual([false, [unignored(".forge/secrets/generated.json"), unignored(".forge/secrets/provided.json")]]);
  });

  it("names the files from the root when the worker config sits in a subdirectory", async () => {
    const dir = root({ "deploy/wrangler.jsonc": WRANGLER });
    gitWorkTree(dir, { ignore: "node_modules/\n" });
    const result = await checkStraySecretFiles({ root: dir, workerConfig: "deploy/wrangler.jsonc" });
    expect(rows(result)).toEqual([unignored("deploy/.forge/secrets/generated.json"), unignored("deploy/.forge/secrets/provided.json")]);
  });

  it("fails closed when git cannot list a work tree, as with a corrupt index, rather than passing on no answer", async () => {
    const dir = repo(PROVIDED, { ignore: ".forge/\n", track: [".forge/secrets/provided.json"] });
    writeFileSync(join(dir, ".git", "index"), "garbage");
    const result = await checkStraySecretFiles({ root: dir });

    expect([result.ok, rows(result)]).toEqual([
      false,
      [
        [
          ".forge/secrets",
          GITIGNORED,
          "git could not list `.forge/secrets`, so whether it commits the secret values there is unknown",
          ["fatal: .git/index: index file smaller than expected", "repair the repository, then run the gate again"],
        ],
      ],
    ]);
  });

  it("passes when `.forge/` is ignored and nothing under it is tracked", async () => {
    expect(await checkStraySecretFiles({ root: repo(PROVIDED, { ignore: ".forge/\n" }) })).toEqual({
      ok: true,
      findings: [],
      summary: "no file beside `wrangler.jsonc` holds a value of the 2 declared secrets, and none under `.forge/secrets` can be committed",
    });
  });

  it("passes a subdirectory app under a `.forge/` rule at the repository root", async () => {
    const dir = root({ "deploy/wrangler.jsonc": WRANGLER });
    gitWorkTree(dir, { ignore: ".forge/\n" });
    const result = await checkStraySecretFiles({ root: dir, workerConfig: "deploy/wrangler.jsonc" });
    expect([result.ok, result.findings]).toEqual([true, []]);
  });
});
