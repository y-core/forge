import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineSecrets } from "../../../config/secrets";
import { v } from "../../../validation/validation";
import type { WranglerConfig } from "../types";
import { detectStraySecretFiles } from "./stray";
import type { StraySecretFile } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const { definitions } = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_TOKEN: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});

const CONFIG: WranglerConfig = { name: "app", vars: { MODE: "prod" }, env: { staging: { vars: { STAGING_ONLY: "1" } } } };

function configDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "forge-stray-"));
  roots.push(dir);
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(dir, name), contents);
  return dir;
}

describe("detectStraySecretFiles", () => {
  const cases: { name: string; files: Record<string, string>; expected: StraySecretFile[] }[] = [
    {
      name: "flags .dev.vars outright, whatever it holds",
      files: { ".dev.vars": "ANYTHING=1\n" },
      expected: [{ file: ".dev.vars", key: null, reason: "dev-vars" }],
    },
    { name: "flags an empty .dev.vars", files: { ".dev.vars": "" }, expected: [{ file: ".dev.vars", key: null, reason: "dev-vars" }] },
    {
      name: "flags an environment's .dev.vars.staging outright",
      files: { ".dev.vars.staging": "MODE=x\n" },
      expected: [{ file: ".dev.vars.staging", key: null, reason: "dev-vars" }],
    },
    {
      name: "flags .secrets.local.json outright",
      files: { ".secrets.local.json": "{}" },
      expected: [{ file: ".secrets.local.json", key: null, reason: "secrets-local-json" }],
    },
    {
      name: "flags a .env line holding a root's slot",
      files: { ".env": "APP_KEY_B=slot-value\n" },
      expected: [{ file: ".env", key: "APP_KEY_B", reason: "env-holds-slot" }],
    },
    {
      name: "flags a .env.local line holding a provided secret",
      files: { ".env.local": "API_TOKEN=token-value\n" },
      expected: [{ file: ".env.local", key: "API_TOKEN", reason: "env-holds-secret" }],
    },
    {
      name: "flags a .env line holding a top-level var",
      files: { ".env": "MODE=dev\n" },
      expected: [{ file: ".env", key: "MODE", reason: "env-holds-var" }],
    },
    {
      name: "flags a .env line holding a var only an environment sets",
      files: { ".env.production": "STAGING_ONLY=0\n" },
      expected: [{ file: ".env.production", key: "STAGING_ONLY", reason: "env-holds-var" }],
    },
    {
      name: "flags each offending line of a .env and passes the rest",
      files: { ".env": "UNRELATED=1\nAPP_KEY_A=slot-value\nMODE=dev\n" },
      expected: [
        { file: ".env", key: "APP_KEY_A", reason: "env-holds-slot" },
        { file: ".env", key: "MODE", reason: "env-holds-var" },
      ],
    },
    { name: "passes a .env holding only keys neither declared nor a var", files: { ".env": "DATABASE_URL=postgres://x\nDEBUG=1\n" }, expected: [] },
    { name: "passes a .env line naming a selector the config does not set", files: { ".env": "APP_KEY_ACTIVE=B\n" }, expected: [] },
    { name: "passes a directory with no secret file", files: { "wrangler.jsonc": "{}", "README.md": "API_TOKEN=x\n" }, expected: [] },
    { name: "passes a file merely named like .dev.vars", files: { ".dev.varsity": "API_TOKEN=x\n" }, expected: [] },
    { name: "passes an upper-case file merely named like .dev.vars", files: { ".DEV.VARSITY": "API_TOKEN=x\n" }, expected: [] },
    { name: "passes dev.vars without its leading dot", files: { "dev.vars": "API_TOKEN=x\n" }, expected: [] },
    { name: "flags an upper-case .DEV.VARS", files: { ".DEV.VARS": "" }, expected: [{ file: ".DEV.VARS", key: null, reason: "dev-vars" }] },
    {
      name: "flags a mixed-case environment's .Dev.Vars.Staging",
      files: { ".Dev.Vars.Staging": "MODE=x\n" },
      expected: [{ file: ".Dev.Vars.Staging", key: null, reason: "dev-vars" }],
    },
    {
      name: "flags an upper-case .SECRETS.LOCAL.JSON",
      files: { ".SECRETS.LOCAL.JSON": "{}" },
      expected: [{ file: ".SECRETS.LOCAL.JSON", key: null, reason: "secrets-local-json" }],
    },
    {
      name: "flags each declared line of an upper-case .ENV.LOCAL, a provided secret apart from a root's slot",
      files: { ".ENV.LOCAL": "API_TOKEN=x\nAPP_KEY_B=y\n" },
      expected: [
        { file: ".ENV.LOCAL", key: "API_TOKEN", reason: "env-holds-secret" },
        { file: ".ENV.LOCAL", key: "APP_KEY_B", reason: "env-holds-slot" },
      ],
    },
    {
      name: "reports every stray file in name order",
      files: { ".secrets.local.json": "{}", ".env": "API_TOKEN=x\n", ".dev.vars": "" },
      expected: [
        { file: ".dev.vars", key: null, reason: "dev-vars" },
        { file: ".env", key: "API_TOKEN", reason: "env-holds-secret" },
        { file: ".secrets.local.json", key: null, reason: "secrets-local-json" },
      ],
    },
  ];

  for (const { name, files, expected } of cases) {
    it(name, () => {
      const dir = configDir(files);
      expect(detectStraySecretFiles(dir, definitions, CONFIG)).toEqual(expected.map((stray) => ({ ...stray, file: join(dir, stray.file) })));
    });
  }

  it("passes a directory named .dev.vars, which wrangler does not read", () => {
    const dir = configDir({});
    mkdirSync(join(dir, ".dev.vars"));
    expect(detectStraySecretFiles(dir, definitions, CONFIG)).toEqual([]);
  });

  it("flags a .dev.vars and a .env symlinked to files outside the config directory as it would regular files", () => {
    const shared = configDir({ "dev.vars": "APP_KEY_A=linked-value\n", env: "API_TOKEN=linked-value\n" });
    const dir = configDir({});
    symlinkSync(join(shared, "dev.vars"), join(dir, ".dev.vars"));
    symlinkSync(join(shared, "env"), join(dir, ".env"));
    const strays = detectStraySecretFiles(dir, definitions, CONFIG);
    expect(strays).toEqual([
      { file: join(dir, ".dev.vars"), key: null, reason: "dev-vars" },
      { file: join(dir, ".env"), key: "API_TOKEN", reason: "env-holds-secret" },
    ]);
    expect(JSON.stringify(strays).includes("linked-value")).toBe(false);
  });

  it("fails closed on a dangling symlink, reporting a dangling .env under its own reason", () => {
    const dir = configDir({});
    const missing = join(configDir({}), "gone");
    for (const name of [".dev.vars", ".secrets.local.json", ".env"]) symlinkSync(missing, join(dir, name));
    expect(detectStraySecretFiles(dir, definitions, CONFIG)).toEqual([
      { file: join(dir, ".dev.vars"), key: null, reason: "dev-vars" },
      { file: join(dir, ".env"), key: null, reason: "env-unreadable" },
      { file: join(dir, ".secrets.local.json"), key: null, reason: "secrets-local-json" },
    ]);
  });

  it("passes a symlink to a directory named .dev.vars", () => {
    const target = configDir({});
    const dir = configDir({});
    symlinkSync(target, join(dir, ".dev.vars"));
    expect(detectStraySecretFiles(dir, definitions, CONFIG)).toEqual([]);
  });

  it("carries no value from any file it reads", () => {
    const dir = configDir({ ".dev.vars": "APP_KEY_A=devvars-value\n", ".env": "API_TOKEN=env-value\nMODE=mode-value\n" });
    const printed = JSON.stringify(detectStraySecretFiles(dir, definitions, CONFIG));
    expect(["devvars-value", "env-value", "mode-value"].filter((value) => printed.includes(value))).toEqual([]);
  });

  it("judges a .env by its vars alone when nothing is declared", () => {
    const dir = configDir({ ".env": "API_TOKEN=x\nMODE=dev\n" });
    expect(detectStraySecretFiles(dir, {}, CONFIG)).toEqual([{ file: join(dir, ".env"), key: "MODE", reason: "env-holds-var" }]);
  });
});

describe("detectStraySecretFiles — an optional provided secret", () => {
  it("flags a .env line holding it, as it does a required one", () => {
    const withOptional = defineSecrets({
      ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.string() },
    }).definitions;
    const dir = configDir({ ".env": "ADMIN_APPROVAL_CODE=code-value\n" });
    expect(detectStraySecretFiles(dir, withOptional, CONFIG)).toEqual([
      { file: join(dir, ".env"), key: "ADMIN_APPROVAL_CODE", reason: "env-holds-secret" },
    ]);
  });
});
