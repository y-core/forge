import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { loadSecretDeclaration } from "./declaration";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const defineSecretsPath = resolve(import.meta.dir, "../../../config/secrets.ts");

function appRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-secrets-decl-"));
  roots.push(root);
  return root;
}

describe("loadSecretDeclaration", () => {
  it("answers undefined when the default module is absent", async () => {
    expect(await loadSecretDeclaration(appRoot())).toBeUndefined();
  });

  it("reads the definitions a defineSecrets `secrets` export holds", async () => {
    const root = appRoot();
    mkdirSync(join(root, "src/app"), { recursive: true });
    writeFileSync(
      join(root, "src/app/secrets.ts"),
      `import { defineSecrets } from ${JSON.stringify(defineSecretsPath)};\nexport const secrets = defineSecrets({ APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] } });\n`,
    );
    expect(Object.keys((await loadSecretDeclaration(root)) ?? {})).toEqual(["APP_KEY"]);
  });

  it("reads a module an explicit path names in place of the default", async () => {
    const root = appRoot();
    mkdirSync(join(root, "config"), { recursive: true });
    writeFileSync(
      join(root, "config/secrets.ts"),
      `import { defineSecrets } from ${JSON.stringify(defineSecretsPath)};\nexport const secrets = defineSecrets({ AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "at-rest" }] } });\n`,
    );
    expect(Object.keys((await loadSecretDeclaration(root, "config/secrets.ts")) ?? {})).toEqual(["AUTH_KEY"]);
  });

  it("re-checks a `secrets` export built without defineSecrets, refusing a root with no guard", async () => {
    const root = appRoot();
    mkdirSync(join(root, "src/app"), { recursive: true });
    writeFileSync(join(root, "src/app/secrets.ts"), `export const secrets = { definitions: { APP_KEY: { kind: "root", domain: "app" } } };\n`);
    await expect(loadSecretDeclaration(root)).rejects.toThrow(new Error("defineSecrets: APP_KEY declares no rotation guard"));
  });

  it("refuses a module whose `secrets` export is no defineSecrets result", async () => {
    const root = appRoot();
    mkdirSync(join(root, "src/app"), { recursive: true });
    writeFileSync(join(root, "src/app/secrets.ts"), "export const secrets = 42;\n");
    await expect(loadSecretDeclaration(root)).rejects.toThrow(
      new Error("`src/app/secrets.ts` does not export a `defineSecrets(…)` result as `secrets`, so it declares no secrets."),
    );
  });

  it("refuses a module that still exports its declaration as a default", async () => {
    const root = appRoot();
    mkdirSync(join(root, "src/app"), { recursive: true });
    writeFileSync(join(root, "src/app/secrets.ts"), `export default { definitions: { APP_KEY: { kind: "root", domain: "app" } } };\n`);
    await expect(loadSecretDeclaration(root)).rejects.toThrow("has no `secrets` export");
  });

  it("refuses an explicit path naming no module", async () => {
    await expect(loadSecretDeclaration(appRoot(), "src/app/missing.ts")).rejects.toThrow("--secrets names a module that does not exist");
  });
});
