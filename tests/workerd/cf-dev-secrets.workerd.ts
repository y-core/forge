import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { expect, test } from "@playwright/test";
import { getPlatformProxy } from "wrangler";

import { defineSecrets } from "../../src/config/secrets";
import { repairSecretsConfig } from "../../src/tooling/cf/secrets/config";
import { emptyEnvFile } from "../../src/tooling/cf/secrets/env-file";
import { v } from "../../src/validation/validation";

const API_TOKEN = "api-token-local-value";
const ADMIN_APPROVAL_CODE = "c".repeat(32);

const { definitions } = defineSecrets({
  API_TOKEN: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
  ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.pipe(v.string(), v.minLength(32)) },
});

interface Bindings {
  API_TOKEN: string | undefined;
  ADMIN_APPROVAL_CODE: string | undefined;
  PHASE: string | undefined;
}

const SECRET_VALUES = { API_TOKEN, ADMIN_APPROVAL_CODE };

const roots: string[] = [];

test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function syncedApp(): { root: string; configPath: string } {
  const root = mkdtempSync(join(tmpdir(), "forge-cf-dev-secrets-"));
  roots.push(root);
  const config = repairSecretsConfig(
    {
      name: "cf-dev-secrets",
      main: "worker.js",
      compatibility_date: "2026-01-01",
      secrets: { required: [] },
      env: { dev: { secrets: { required: [] } }, test: { secrets: { required: [] }, vars: { PHASE: "test" } } },
    },
    definitions,
  );
  writeFileSync(join(root, "worker.js"), "export default { fetch: () => new Response(null, { status: 204 }) };\n");
  const configPath = join(root, "wrangler.json");
  writeFileSync(configPath, JSON.stringify(config));
  return { root, configPath };
}

async function boundEnv(environment: string | undefined, shell: Readonly<Record<string, string>> = SECRET_VALUES): Promise<Bindings> {
  const { root, configPath } = syncedApp();
  const saved = Object.fromEntries(Object.keys(shell).map((name) => [name, process.env[name]]));
  // `forge cf dev` hands wrangler each value through its process environment beside an empty env file.
  Object.assign(process.env, shell);
  try {
    const proxy = await getPlatformProxy<Bindings>({
      configPath,
      ...(environment === undefined ? {} : { environment }),
      envFiles: [emptyEnvFile(root)],
      persist: false,
      remoteBindings: false,
    });
    try {
      return { API_TOKEN: proxy.env.API_TOKEN, ADMIN_APPROVAL_CODE: proxy.env.ADMIN_APPROVAL_CODE, PHASE: proxy.env.PHASE };
    } finally {
      await proxy.dispose();
    }
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test.describe("wrangler binds the secrets of the block forge cf sync writes", () => {
  test("binds an optional secret served from env.dev, which lists it", async () => {
    expect(await boundEnv("dev")).toEqual({ API_TOKEN, ADMIN_APPROVAL_CODE, PHASE: undefined });
  });

  test("leaves an optional secret unbound at the top level, which lists only the required names", async () => {
    expect(await boundEnv(undefined)).toEqual({ API_TOKEN, ADMIN_APPROVAL_CODE: undefined, PHASE: undefined });
  });
});

test.describe("wrangler serves env.test, as forge cf dev --tests asks", () => {
  test("binds env.test's committed var with no settings file and no --var, and the optional secret it lists", async () => {
    expect(await boundEnv("test")).toEqual({ API_TOKEN, ADMIN_APPROVAL_CODE, PHASE: "test" });
  });

  test("binds a shell value named like an env.test var over the committed one, which is why forge cf dev withholds it", async () => {
    expect((await boundEnv("test", { ...SECRET_VALUES, PHASE: "shell" })).PHASE).toBe("shell");
  });
});
