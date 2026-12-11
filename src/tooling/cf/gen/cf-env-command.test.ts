import { afterAll, afterEach, describe, expect, it, mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RequestContext } from "@remix-run/fetch-router";

import { validateBindings } from "../../../context/env-validation";
import { EnvKey } from "../../../context/types";
import { execute } from "../../cli/execute";
import type { SpawnOptions, SpawnOutcome } from "../../cli/types";
import { parseWranglerConfig } from "../config/parse";
import { createGenEnvCommand, defaultEnvFlags, defineEnvConfig, loadOptions, regenerateCommand, renderEnvSchema } from "./cf-env-command";
import { collectBindings, collectSecretNames, collectVars, emit } from "./cf-env-gen";
import { DEFAULT_OPTIONS } from "./cf-env-registry";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const echoInput = (_cmd: string, _args: string[], opts: SpawnOptions): SpawnOutcome => ({ status: 0, stdout: opts.input });
// An injected seam, never `mock.module`: Bun never restores a module mock, so it leaks into every later file.
const mockSpawnSync = mock(echoInput);

function defaultFlags(): { wrangler: string; out: string; config?: string } {
  const { flags } = createGenEnvCommand();
  const out = flags["out"];
  return { wrangler: "wrangler.jsonc", out: out?.type === "string" && out.default !== undefined ? out.default : "" };
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cfgen-"));
  roots.push(dir);
  return dir;
}

describe("createGenEnvCommand", () => {
  it("declares path flags with sensible defaults and an optional --config", () => {
    const cmd = createGenEnvCommand();
    expect(cmd.name).toBe("env");
    expect(cmd.flags.wrangler).toEqual({
      type: "string",
      description: "Path to the wrangler config. Defaults to wrangler.json, else wrangler.jsonc, as wrangler reads",
    });
    expect(cmd.flags["dev-vars"]).toBeUndefined();
    expect(cmd.flags.out).toEqual({ type: "string", default: "src/app/env.schema.ts", description: "Output module path" });
    expect(cmd.flags.config).toEqual({
      type: "string",
      description: "Host-policy module exporting envConfig = defineEnvConfig({...}). Defaults to config/env.config.ts where present",
    });
  });
});

describe("loadOptions", () => {
  it("merges a host --config module over the defaults, inheriting unspecified fields", async () => {
    const dir = tempDir();
    const path = join(dir, "config.fixture.ts");
    writeFileSync(path, 'export const envConfig = { optional: new Set(["RATE_LIMITER"]), refinements: { SESSION_SECRET: { minLength: 32 } } };\n');
    const opts = await loadOptions(dir, path);
    expect([...opts.optional]).toEqual(["RATE_LIMITER"]);
    expect(opts.refinements).toEqual({ SESSION_SECRET: { minLength: 32 } });
    expect(opts.bindingCheck).toBe(DEFAULT_OPTIONS.bindingCheck);
  });

  it("rejects when the config module path does not exist", async () => {
    await expect(loadOptions(tempDir(), join(tempDir(), "nope.config.ts"))).rejects.toThrow();
  });

  it("returns DEFAULT_OPTIONS when no path is given", async () => {
    expect(await loadOptions(tempDir())).toBe(DEFAULT_OPTIONS);
  });

  it("refuses a module that still exports its options as a default", async () => {
    const configPath = join(tempDir(), "env.config.ts");
    writeFileSync(configPath, `export default { optional: new Set(["CACHE"]) };`);

    await expect(loadOptions(tempDir(), configPath)).rejects.toThrow("has no `envConfig` export");
  });
});

describe("defineEnvConfig()", () => {
  it("returns its argument unchanged", () => {
    const config = { optional: new Set(["CACHE"]) };

    expect(defineEnvConfig(config)).toBe(config);
  });
});

describe("regenerateCommand", () => {
  it("is the bare command when every flag holds its default", () => {
    expect(regenerateCommand(defaultFlags())).toBe("forge cf gen env");
  });

  it("names an --out that differs from the default", () => {
    expect(regenerateCommand({ ...defaultFlags(), out: "src/app/env-schema.ts" })).toBe("forge cf gen env --out src/app/env-schema.ts");
  });

  it("quotes a value a shell would split or reinterpret, so the command gives back the same arguments", () => {
    const out = "src/my app/it's env.ts";
    const command = regenerateCommand({ ...defaultFlags(), out });
    const rest = command.slice("forge cf gen env ".length);
    const argv = (spawnSync("sh", ["-c", `printf '%s\\0' ${rest}`], { encoding: "utf-8" }).stdout ?? "").split("\0").slice(0, -1);
    expect(argv).toEqual(["--out", out]);
  });

  it("leaves a plain path unquoted", () => {
    expect(regenerateCommand({ ...defaultFlags(), out: "src/app/env-schema.ts" })).not.toContain("'");
  });

  it("names every non-default flag in declaration order, whatever order the record holds them in", () => {
    const flags = { config: "config/prod.env.ts", out: "src/app/env-schema.ts", wrangler: "wrangler.prod.jsonc" };
    expect(regenerateCommand(flags)).toBe(
      "forge cf gen env --wrangler wrangler.prod.jsonc --out src/app/env-schema.ts --config config/prod.env.ts",
    );
  });
});

describe("createGenEnv — run handler end-to-end", () => {
  it("generates the schema module from wrangler.jsonc alone, a .dev.vars beside it notwithstanding (exact emit output)", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const devVarsPath = join(dir, ".dev.vars");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(
      wranglerPath,
      `{
        "name": "app",
        "vars": { "BASE_URL": "https://example.com" },
        "kv_namespaces": [{ "binding": "LOGS" }], // one KV binding
      }`,
    );
    writeFileSync(devVarsPath, "CSRF_SECRET=deadbeef\n");

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--out", outPath]);

    const cfg = parseWranglerConfig(wranglerPath);
    const expected = emit(
      [...collectBindings(cfg, DEFAULT_OPTIONS), ...collectVars(collectSecretNames(cfg), cfg.vars ?? {}, DEFAULT_OPTIONS)],
      `forge cf gen env --wrangler ${wranglerPath} --out ${outPath}`,
    );
    expect(readFileSync(outPath, "utf-8")).toBe(expected);
  });

  it("generates from wrangler.jsonc when no .dev.vars exists", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(wranglerPath, `{ "name": "app", "vars": { "BASE_URL": "https://example.com" } }`);

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--out", outPath]);

    const cfg = parseWranglerConfig(wranglerPath);
    const expected = emit(
      collectVars(collectSecretNames(cfg), cfg.vars ?? {}, DEFAULT_OPTIONS),
      `forge cf gen env --wrangler ${wranglerPath} --out ${outPath}`,
    );
    expect(readFileSync(outPath, "utf-8")).toBe(expected);
  });

  it("takes no secret name from a .dev.vars when the config declares no `secrets`", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(wranglerPath, `{ "name": "app" }`);
    writeFileSync(join(dir, ".dev.vars"), "CSRF_SECRET=x\nAPI_KEY=y\n");

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--out", outPath]);

    expect(readFileSync(outPath, "utf-8")).toBe(emit([], `forge cf gen env --wrangler ${wranglerPath} --out ${outPath}`));
  });

  it("refuses a --dev-vars flag and writes nothing", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(wranglerPath, `{ "name": "app" }`);
    const err: string[] = [];
    const exits: number[] = [];

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--dev-vars", join(dir, ".dev.vars"), "--out", outPath], {
      stdout: () => {},
      stderr: (msg) => err.push(msg),
      exit: ((code: number) => exits.push(code)) as (code: number) => never,
    });

    expect([exits, err, existsSync(outPath)]).toEqual([[1], ["Error: Unknown flag: --dev-vars."], false]);
  });

  it("takes secret names from `secrets.required` and stops reading .dev.vars for them", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const devVarsPath = join(dir, ".dev.vars");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(wranglerPath, `{ "name": "app", "secrets": { "required": ["API_KEY"] } }`);
    writeFileSync(devVarsPath, "CSRF_SECRET=x\n");

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--out", outPath]);

    const generated = readFileSync(outPath, "utf-8");
    expect([generated.includes("API_KEY: v.string()"), generated.includes("CSRF_SECRET")]).toEqual([true, false]);
  });

  it("applies a host-policy config module over the defaults", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const configPath = join(dir, "env.config.ts");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(wranglerPath, `{ "name": "app", "kv_namespaces": [{ "binding": "CACHE" }] }`);
    writeFileSync(configPath, `export const envConfig = { optional: new Set(["CACHE"]) };`);

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--out", outPath, "--config", configPath]);

    const generated = readFileSync(outPath, "utf-8");
    expect(generated).toContain("v.optional(");
    expect(generated).toContain("CACHE");
  });

  it("writes a module whose first line names the --out it was run with", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const outPath = join(dir, "env-schema.ts");
    writeFileSync(wranglerPath, `{ "name": "app" }`);
    const argv = ["--wrangler", wranglerPath, "--out", outPath];

    await execute(createGenEnvCommand(mockSpawnSync), argv);

    expect(readFileSync(outPath, "utf-8").split("\n")[0]).toBe(`// GENERATED — do not edit; run \`forge cf gen env ${argv.join(" ")}\`.`);
  });

  it("follows the top-level entries with named-env-only vars, then policy-only optional vars", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const configPath = join(dir, "env.config.ts");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(
      wranglerPath,
      `{
        "name": "app",
        "vars": { "LOG_LEVEL": "info" },
        "env": { "dev": { "vars": { "LOG_LEVEL": "debug", "SITE_ORIGIN": "http://localhost" } } },
      }`,
    );
    writeFileSync(configPath, `export const envConfig = { optional: new Set(["SITE_ORIGIN", "TURNSTILE_SITE_KEY"]) };`);

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--out", outPath, "--config", configPath]);

    expect(readFileSync(outPath, "utf-8")).toBe(
      emit(
        [
          { name: "LOG_LEVEL", expr: "v.string()" },
          { name: "SITE_ORIGIN", expr: "v.optional(v.string())" },
          { name: "TURNSTILE_SITE_KEY", expr: "v.optional(v.string())" },
        ],
        `forge cf gen env --wrangler ${wranglerPath} --out ${outPath} --config ${configPath}`,
      ),
    );
  });

  it("types an env-specific var type as the union and an env-only binding as optional, so validation passes in that environment", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(
      wranglerPath,
      `{
        "name": "app",
        "vars": { "PORT": "8080" },
        "env": { "production": { "vars": { "PORT": 8080 }, "kv_namespaces": [{ "binding": "PROD_KV", "id": "x" }] } },
      }`,
    );

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--out", outPath]);

    expect(readFileSync(outPath, "utf-8")).toBe(
      emit(
        [
          { name: "PORT", expr: "v.union([v.string(), v.number()])" },
          {
            name: "PROD_KV",
            expr: `v.optional(v.pipe(v.custom<KVNamespace>(() => true), createVouchedCheck(${DEFAULT_OPTIONS.bindingCheck}, "must be a KV namespace binding")))`,
          },
        ],
        `forge cf gen env --wrangler ${wranglerPath} --out ${outPath}`,
      ),
    );
  });

  it("writes a schema under which validateBindings names a wrong-shaped binding once, by its reason, and a missing one as missing", async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "wrangler.jsonc"),
      `{ "name": "app", "d1_databases": [{ "binding": "DB", "database_name": "app-db", "database_id": "x" }] }`,
    );
    const { text } = await renderEnvSchema(dir, defaultFlags(), mockSpawnSync);
    const module = join(dir, "env.schema.ts");
    writeFileSync(module, text.replace('"@y-core/forge/validation"', JSON.stringify(join(import.meta.dir, "../../../validation/mod.ts"))));
    const { EnvSchema } = (await import(module)) as { EnvSchema: Parameters<typeof validateBindings>[0] };
    const refusal = async (env: object): Promise<string> => {
      const context = new RequestContext(new Request("http://localhost/"));
      context.set(EnvKey, env, { property: "env" });
      try {
        await validateBindings(EnvSchema)(context, async () => new Response());
        return "passed";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };

    expect([await refusal({ DB: "not a binding" }), await refusal({ NOT_DB: {} })]).toEqual([
      "Invalid environment: DB: must be a D1 database binding",
      "Invalid environment: DB: missing",
    ]);
  });

  it("refuses an optional name that wrangler.jsonc's top-level vars also set, naming it", async () => {
    const dir = tempDir();
    const flags = { wrangler: join(dir, "wrangler.jsonc"), out: join(dir, "env.schema.ts"), config: join(dir, "env.config.ts") };
    writeFileSync(flags.wrangler, `{ "name": "app", "vars": { "ANALYTICS_ID": "placeholder" } }`);
    writeFileSync(flags.config, `export const envConfig = { optional: new Set(["ANALYTICS_ID"]) };`);

    await expect(renderEnvSchema(dir, flags, mockSpawnSync)).rejects.toThrow(
      `optional "ANALYTICS_ID" also in wrangler.jsonc's top-level vars — every deploy writes that value over the one set in the dashboard`,
    );
  });

  it("invokes bun fmt through the spawner it was given", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(wranglerPath, `{ "name": "app" }`);
    mockSpawnSync.mockClear();

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--out", outPath]);

    expect(mockSpawnSync).toHaveBeenCalled();
    const [cmd, args] = mockSpawnSync.mock.calls[0]!;
    expect(cmd).toBe(process.execPath);
    expect(args).toEqual(["fmt", "--no-script", "--stdin-filepath", outPath]);
  });
});

describe("createGenEnv — a worker config it cannot load", () => {
  it("refuses a config that names no Worker, exiting 1 and writing no schema", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(wranglerPath, `{ "vars": { "BASE_URL": "https://example.com" } }`);
    const err: string[] = [];
    const exits: number[] = [];

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--out", outPath], {
      stdout: () => {},
      stderr: (msg) => err.push(msg),
      exit: ((code: number) => exits.push(code)) as (code: number) => never,
    });

    expect([exits, err.length, existsSync(outPath)]).toEqual([[1], 1, false]);
    expect(err[0]?.startsWith(`Error: malformed wrangler config at ${wranglerPath}: name:`)).toBe(true);
  });
});

describe("createGenEnv — a bun fmt that never formatted", () => {
  const origLog = console.log;
  const origError = console.error;

  afterEach(() => {
    console.log = origLog;
    console.error = origError;
    mockSpawnSync.mockImplementation(echoInput);
  });

  it("reports the failure rather than swallowing it", async () => {
    const dir = tempDir();
    const wranglerPath = join(dir, "wrangler.jsonc");
    const outPath = join(dir, "env.schema.ts");
    writeFileSync(wranglerPath, `{ "name": "app" }`);
    mockSpawnSync.mockImplementation(() => ({ status: 1 }));
    mockSpawnSync.mockClear();
    const err: string[] = [];
    console.log = () => {};
    console.error = (msg: string) => err.push(msg);

    await execute(createGenEnvCommand(mockSpawnSync), ["--wrangler", wranglerPath, "--out", outPath]);

    expect(mockSpawnSync.mock.calls.map((call) => call[0])).toEqual([process.execPath]);
    expect(err).toEqual([`[cf gen env] bun fmt failed; ${outPath} is unformatted`]);
    expect(readFileSync(outPath, "utf-8")).toBe(emit([], `forge cf gen env --wrangler ${wranglerPath} --out ${outPath}`));
  });
});

describe("defaultEnvFlags()", () => {
  it("holds the flag defaults a bare `forge cf gen env` runs with", () => {
    expect(defaultEnvFlags()).toEqual(defaultFlags());
  });
});

describe("renderEnvSchema()", () => {
  const WRANGLER = `{ "name": "app", "vars": { "BASE_URL": "https://example.com" }, "secrets": { "required": ["API_KEY"] } }`;

  function fixtureFlags(dir: string): { wrangler: string; out: string; config?: string } {
    writeFileSync(join(dir, "wrangler.jsonc"), WRANGLER);
    return { wrangler: join(dir, "wrangler.jsonc"), out: join(dir, "env.schema.ts") };
  }

  it("renders exactly what the command writes for the same root and flags", async () => {
    const dir = tempDir();
    const flags = fixtureFlags(dir);
    await execute(
      createGenEnvCommand(),
      Object.entries(flags).flatMap(([name, value]) => [`--${name}`, value]),
    );

    expect((await renderEnvSchema(dir, flags)).text).toBe(readFileSync(flags.out, "utf-8"));
  });

  it("formats under the root's own formatter config", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, ".oxfmtrc.json"), `{ "singleQuote": true }`);
    const rendered = await renderEnvSchema(dir, fixtureFlags(dir));

    expect([rendered.formatted, rendered.text.split("\n")[2]]).toEqual([true, "import { v } from '@y-core/forge/validation';"]);
  });

  it("reports the entries it rendered, vars before secrets", async () => {
    const dir = tempDir();

    expect((await renderEnvSchema(dir, fixtureFlags(dir), mockSpawnSync)).entries).toEqual([
      { name: "BASE_URL", expr: "v.string()" },
      { name: "API_KEY", expr: "v.string()" },
    ]);
  });

  it("reports whether a host-policy module was found at the default --config", async () => {
    const dir = tempDir();
    const flags = fixtureFlags(dir);
    const absent = (await renderEnvSchema(dir, flags, mockSpawnSync)).configured;
    mkdirSync(join(dir, "config"));
    writeFileSync(join(dir, "config", "env.config.ts"), `export const envConfig = {};\n`);
    const present = (await renderEnvSchema(dir, flags, mockSpawnSync)).configured;

    expect([absent, present]).toEqual([false, true]);
  });

  it("refuses a --config it was given that does not exist, rather than dropping the host policy", async () => {
    const dir = tempDir();
    const flags = { ...fixtureFlags(dir), config: join(dir, "config", "prod.env.ts") };
    await expect(renderEnvSchema(dir, flags, mockSpawnSync)).rejects.toThrow(
      `--config ${flags.config} does not exist; name the host-policy module, or drop --config to use config/env.config.ts where present`,
    );
  });

  it("refuses a --config given on the command line that does not exist, even when it names the default path", async () => {
    const dir = tempDir();
    const { wrangler, out } = fixtureFlags(dir);
    const argv = ["--wrangler", wrangler, "--out", out, "--config", "config/env.config.ts"];

    const err: string[] = [];
    const exits: number[] = [];
    await execute(createGenEnvCommand(mockSpawnSync), argv, {
      stdout: () => {},
      stderr: (msg) => err.push(msg),
      exit: ((code: number) => exits.push(code)) as (code: number) => never,
    });

    expect([exits, err, existsSync(out)]).toEqual([
      [1],
      [
        "Error: --config config/env.config.ts does not exist; name the host-policy module, or drop --config to use config/env.config.ts where present",
      ],
      false,
    ]);
  });

  it("hands bun fmt the raw module on stdin, from the root, under the --out path", async () => {
    const dir = tempDir();
    const flags = fixtureFlags(dir);
    mockSpawnSync.mockClear();
    await renderEnvSchema(dir, flags, mockSpawnSync);
    const [cmd, args, opts] = mockSpawnSync.mock.calls[0]!;

    expect([cmd, args, opts.cwd, opts.input]).toEqual([
      process.execPath,
      ["fmt", "--no-script", "--stdin-filepath", flags.out],
      dir,
      emit(
        [
          { name: "BASE_URL", expr: "v.string()" },
          { name: "API_KEY", expr: "v.string()" },
        ],
        regenerateCommand(flags),
      ),
    ]);
  });

  function rateLimitFlags(dir: string, period: number, env = ""): { wrangler: string; out: string; config?: string } {
    const flags = fixtureFlags(dir);
    writeFileSync(
      flags.wrangler,
      `{
        "name": "app",
        "secrets": { "required": ["API_KEY"] },
        "ratelimits": [
          { "name": "LOGIN_LIMITER", "namespace_id": "1001", "simple": { "limit": 5, "period": ${period} } },
          { "name": "API_LIMITER", "namespace_id": "1002", "simple": { "limit": 100, "period": 10 } },
        ],${env}
      }`,
    );
    return flags;
  }

  const devLoginLimiter = (limit: number, period: number) =>
    ` "env": { "dev": { "ratelimits": [{ "name": "LOGIN_LIMITER", "namespace_id": "1001", "simple": { "limit": ${limit}, "period": ${period} } }] } },`;

  it("renders the top-level limit in RATELIMITS when env.dev sets its own", async () => {
    const dir = tempDir();
    const { text } = await renderEnvSchema(dir, rateLimitFlags(dir, 60, devLoginLimiter(500, 60)), mockSpawnSync);

    expect(text.slice(text.indexOf("export const RATELIMITS"), text.indexOf("declare module"))).toBe(`export const RATELIMITS = {
  LOGIN_LIMITER: { limit: 5, period: 60 },
  API_LIMITER: { limit: 100, period: 10 },
} as const;

`);
  });

  it("refuses an env.dev that changes a binding's period, naming the binding and the env", async () => {
    const dir = tempDir();

    await expect(renderEnvSchema(dir, rateLimitFlags(dir, 60, devLoginLimiter(5, 10)), mockSpawnSync)).rejects.toThrow(
      'ratelimits "LOGIN_LIMITER": env.dev declares period 10, the top level 60',
    );
  });

  it("renders RATELIMITS from wrangler.jsonc's ratelimits, both names with their limits and periods", async () => {
    const dir = tempDir();
    const { text } = await renderEnvSchema(dir, rateLimitFlags(dir, 60), mockSpawnSync);

    expect(text.slice(text.indexOf("export const RATELIMITS"), text.indexOf("declare module"))).toBe(`export const RATELIMITS = {
  LOGIN_LIMITER: { limit: 5, period: 60 },
  API_LIMITER: { limit: 100, period: 10 },
} as const;

`);
  });

  it("refuses a ratelimits period Cloudflare does not enforce, naming the binding", async () => {
    const dir = tempDir();

    await expect(renderEnvSchema(dir, rateLimitFlags(dir, 30), mockSpawnSync)).rejects.toThrow(
      'ratelimits "LOGIN_LIMITER": simple.period must be 10 or 60, got 30',
    );
  });

  const failures: { name: string; outcome: SpawnOutcome }[] = [
    { name: "exits non-zero", outcome: { status: 1, stdout: "partial" } },
    { name: "exits 0 with a spawn error", outcome: { status: 0, stdout: "partial", error: new Error("spawnSync bun ENOBUFS") } },
  ];
  for (const { name, outcome } of failures) {
    it(`falls back to the raw emit text, unformatted, when bun fmt ${name}`, async () => {
      const dir = tempDir();
      const flags = fixtureFlags(dir);
      const rendered = await renderEnvSchema(dir, flags, () => outcome);

      expect([rendered.formatted, rendered.text]).toEqual([
        false,
        emit(
          [
            { name: "BASE_URL", expr: "v.string()" },
            { name: "API_KEY", expr: "v.string()" },
          ],
          `forge cf gen env --wrangler ${flags.wrangler} --out ${flags.out}`,
        ),
      ]);
    });
  }
});

describe("renderEnvSchema() — an optional provided secret", () => {
  const secretsPath = join(import.meta.dir, "../../../config/secrets.ts");
  const validationPath = join(import.meta.dir, "../../../validation/validation.ts");
  const DECLARATION = `import { defineSecrets } from ${JSON.stringify(secretsPath)};
import { v } from ${JSON.stringify(validationPath)};
export const secrets = defineSecrets({
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
  ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.pipe(v.string(), v.minLength(32)) },
});
`;

  function app(wrangler: string): { dir: string; flags: { wrangler: string; out: string } } {
    const dir = tempDir();
    mkdirSync(join(dir, "src", "app"), { recursive: true });
    writeFileSync(join(dir, "src", "app", "secrets.ts"), DECLARATION);
    writeFileSync(join(dir, "wrangler.jsonc"), wrangler);
    return { dir, flags: { wrangler: join(dir, "wrangler.jsonc"), out: join(dir, "env.schema.ts") } };
  }

  it("types it v.optional from the declaration beside the wrangler config, with no env-config `optional` naming it", async () => {
    const { dir, flags } = app(`{ "name": "app", "vars": { "BASE_URL": "https://example.com" }, "secrets": { "required": ["API_KEY"] } }`);
    expect((await renderEnvSchema(dir, flags, mockSpawnSync)).entries).toEqual([
      { name: "BASE_URL", expr: "v.string()" },
      { name: "API_KEY", expr: "v.string()" },
      { name: "ADMIN_APPROVAL_CODE", expr: "v.optional(v.string())" },
    ]);
  });

  it("types it v.optional even where `secrets.required` lists it, which validate-secrets-config reports", async () => {
    const { dir, flags } = app(`{ "name": "app", "secrets": { "required": ["API_KEY", "ADMIN_APPROVAL_CODE"] } }`);
    expect((await renderEnvSchema(dir, flags, mockSpawnSync)).entries).toEqual([
      { name: "API_KEY", expr: "v.string()" },
      { name: "ADMIN_APPROVAL_CODE", expr: "v.optional(v.string())" },
    ]);
  });

  it("renders the same bytes whether or not env.dev lists it, keeping it v.optional", async () => {
    const config = (dev: readonly string[]) =>
      JSON.stringify({ name: "app", secrets: { required: ["API_KEY"] }, env: { dev: { secrets: { required: dev } } } });
    const { dir, flags } = app(config(["API_KEY"]));
    const without = await renderEnvSchema(dir, flags, mockSpawnSync);
    writeFileSync(flags.wrangler, config(["API_KEY", "ADMIN_APPROVAL_CODE"]));
    const withIt = await renderEnvSchema(dir, flags, mockSpawnSync);
    expect([withIt.text === without.text, withIt.entries.find((entry) => entry.name === "ADMIN_APPROVAL_CODE")]).toEqual([
      true,
      { name: "ADMIN_APPROVAL_CODE", expr: "v.optional(v.string())" },
    ]);
  });
});
