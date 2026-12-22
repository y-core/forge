import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CliError } from "../../cli/errors";
import { SECRETS_MODULE_DEFAULT } from "./fixtures";
import { isRemoteTarget, locateSecretsConfig, refuseSandboxed, requireDeclaredSecrets } from "./resolve";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function appWithConfig(): string {
  const app = mkdtempSync(join(tmpdir(), "forge-secret-resolve-"));
  roots.push(app);
  writeFileSync(join(app, "wrangler.jsonc"), JSON.stringify({ name: "app", compatibility_date: "2026-01-01" }));
  return app;
}

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error instanceof CliError ? [error.kind, error.message] : error;
  }
  return undefined;
}

describe("isRemoteTarget()", () => {
  it("answers whether --env or --remote names a deployed Worker", () => {
    expect([isRemoteTarget({ remote: false }), isRemoteTarget({ env: "staging", remote: false }), isRemoteTarget({ remote: true })]).toEqual([
      false,
      true,
      true,
    ]);
  });

  it("refuses --env and --remote together", () => {
    expect(thrown(() => isRemoteTarget({ env: "staging", remote: true }))).toEqual([
      "invalid-args",
      "--env names an environment's Worker and --remote the top level's; pass one",
    ]);
  });
});

describe("refuseSandboxed()", () => {
  it("passes outside a workspace", () => {
    expect(thrown(() => refuseSandboxed({}, "done on the host"))).toBeUndefined();
  });

  it("refuses under IS_SANDBOX=1, naming where it is done and the local run a workspace may make", () => {
    expect([
      thrown(() => refuseSandboxed({ IS_SANDBOX: "1" }, "done on the host")),
      thrown(() => refuseSandboxed({ IS_SANDBOX: "1" }, "done on the host", "forge cf secret set NAME")),
    ]).toEqual([
      ["invalid-args", "done on the host, never in a workspace (IS_SANDBOX=1)"],
      ["invalid-args", "done on the host, never in a workspace (IS_SANDBOX=1); here only the local `forge cf secret set NAME` runs"],
    ]);
  });
});

describe("locateSecretsConfig()", () => {
  it("answers the config's absolute path and contents", () => {
    const app = appWithConfig();
    expect(locateSecretsConfig(app, undefined)).toEqual({
      configPath: join(app, "wrangler.jsonc"),
      config: { name: "app", compatibility_date: "2026-01-01" },
    });
  });
});

describe("requireDeclaredSecrets()", () => {
  it("refuses when no declaration sits beside the config, saying what the command lacks", async () => {
    const app = appWithConfig();
    const refused = await requireDeclaredSecrets(join(app, "wrangler.jsonc"), undefined, "nothing is declared").catch((error: CliError) => [
      error.kind,
      error.message,
    ]);
    expect(refused).toEqual(["invalid-args", `no secrets declaration at ${SECRETS_MODULE_DEFAULT} beside the config, so nothing is declared`]);
  });
});
