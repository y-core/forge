import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { loadFixtureEnv } from "./fixture-env";

const authWeb = join(import.meta.dir, "../../../../tests/fixtures/auth-web/wrangler.jsonc");

describe("loadFixtureEnv", () => {
  it("returns every fixture with each root's selector, and an empty --env-file", async () => {
    const { env, args } = await loadFixtureEnv(authWeb);
    expect([Object.keys(env), args[0]]).toEqual([
      ["APP_KEY_A", "APP_KEY_B", "AUTH_KEY_A", "AUTH_KEY_B", "APP_KEY_ACTIVE", "AUTH_KEY_ACTIVE"],
      "--env-file",
    ]);
  });
});

const secretsSource = join(import.meta.dir, "../../../config/secrets.ts");
const validationSource = join(import.meta.dir, "../../../validation/validation.ts");

const FIXTURE_A = "0123456789abcdef".repeat(4);
const FIXTURE_B = "fedcba9876543210".repeat(4);
const FIXTURE_TURNSTILE = "turnstile-fixture";
const LOCAL_A = "a1b2c3d4e5f60718".repeat(4);
const LOCAL_B = "5a5a5a5a0f0f0f0f".repeat(4);
const LOCAL_TURNSTILE = "turnstile-local-value";
const DEV_VARS_TURNSTILE = "turnstile-dev-vars-value";
const NOT_FIXTURES = [LOCAL_A, LOCAL_B, LOCAL_TURNSTILE, DEV_VARS_TURNSTILE];

const DECLARATION = `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};

export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  TURNSTILE_SECRET_KEY: { kind: "provided", source: "the Turnstile widget's settings page", schema: v.pipe(v.string(), v.minLength(1)) },
});
`;

const FIXTURES = { APP_KEY_A: FIXTURE_A, APP_KEY_B: FIXTURE_B, TURNSTILE_SECRET_KEY: FIXTURE_TURNSTILE };

const apps: string[] = [];

afterEach(() => {
  for (const root of apps.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface AppShape {
  fixtures?: Record<string, unknown> | null;
  vars?: Record<string, unknown>;
  env?: Record<string, unknown>;
  module?: string;
  declared?: boolean;
  declaration?: string;
}

const optionalDeclaration = DECLARATION.replace(
  "});\n",
  '  ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.pipe(v.string(), v.minLength(32)) },\n});\n',
);

function app(shape: AppShape = {}): string {
  const {
    fixtures = FIXTURES,
    vars = { APP_KEY_ACTIVE: "B" },
    env,
    module = "src/app/secrets.ts",
    declared = true,
    declaration = DECLARATION,
  } = shape;
  const root = mkdtempSync(join(tmpdir(), "forge-fixture-env-"));
  apps.push(root);
  writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify({ name: "app", vars, ...(env === undefined ? {} : { env }) }), "utf-8");
  const moduleDir = join(root, module, "..");
  mkdirSync(moduleDir, { recursive: true });
  if (declared) writeFileSync(join(root, module), declaration, "utf-8");
  if (fixtures !== null) writeFileSync(join(moduleDir, "secrets.fixtures.ts"), `export const fixtures = ${JSON.stringify(fixtures)};\n`, "utf-8");
  return root;
}

async function refusal(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected loadFixtureEnv to refuse, and it resolved");
}

describe("loadFixtureEnv — what it returns", () => {
  it("returns every fixture, both slots and the provided value, with the root's selector from the config's vars", async () => {
    const root = app();
    expect((await loadFixtureEnv(join(root, "wrangler.jsonc"))).env).toEqual({ ...FIXTURES, APP_KEY_ACTIVE: "B" });
  });

  it("returns `--env-file` naming an absolute, empty, owner-only file beside the config", async () => {
    const root = app();
    const { args } = await loadFixtureEnv(join(root, "wrangler.jsonc"));
    const [, file] = args;
    expect([args, readFileSync(file, "utf-8"), statSync(file).mode & 0o777]).toEqual([["--env-file", join(root, ".forge/empty.env")], "", 0o600]);
  });

  it("empties an env file a previous run or a person left content in", async () => {
    const root = app();
    mkdirSync(join(root, ".forge"), { recursive: true });
    writeFileSync(join(root, ".forge/empty.env"), `TURNSTILE_SECRET_KEY=${DEV_VARS_TURNSTILE}\n`);
    const [, file] = (await loadFixtureEnv(join(root, "wrangler.jsonc"))).args;
    expect(readFileSync(file, "utf-8")).toBe("");
  });

  it("takes the fixtures beside the module `module` names", async () => {
    const root = app({ module: "lib/declared.ts" });
    expect((await loadFixtureEnv(join(root, "wrangler.jsonc"), { module: "lib/declared.ts" })).env).toEqual({ ...FIXTURES, APP_KEY_ACTIVE: "B" });
  });

  it("returns no env, and still the empty --env-file, for an app that declares no secret", async () => {
    const root = app({ declared: false, fixtures: null });
    expect(await loadFixtureEnv(join(root, "wrangler.jsonc"))).toEqual({ env: {}, args: ["--env-file", join(root, ".forge/empty.env")] });
  });
});

describe("loadFixtureEnv — nothing but the fixtures reaches it", () => {
  it("takes nothing from a .dev.vars, .forge/secrets or the shell, whichever names they set", async () => {
    const root = app();
    writeFileSync(join(root, ".dev.vars"), `APP_KEY_A=${LOCAL_A}\nTURNSTILE_SECRET_KEY=${DEV_VARS_TURNSTILE}\nAPP_KEY_ACTIVE=A\nEXTRA=1\n`);
    mkdirSync(join(root, ".forge/secrets"), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, ".forge/secrets/generated.json"), JSON.stringify({ APP_KEY_A: LOCAL_A, APP_KEY_B: LOCAL_B }), {
      encoding: "utf-8",
      mode: 0o600,
    });
    writeFileSync(join(root, ".forge/secrets/provided.json"), JSON.stringify({ TURNSTILE_SECRET_KEY: LOCAL_TURNSTILE }), {
      encoding: "utf-8",
      mode: 0o600,
    });
    process.env.APP_KEY_B = LOCAL_B;
    try {
      const { env } = await loadFixtureEnv(join(root, "wrangler.jsonc"));
      const printed = JSON.stringify(env);
      expect([env, NOT_FIXTURES.filter((value) => printed.includes(value))]).toEqual([{ ...FIXTURES, APP_KEY_ACTIVE: "B" }, []]);
    } finally {
      delete process.env.APP_KEY_B;
    }
  });

  it("neither reads nor writes .forge/secrets", async () => {
    const root = app();
    await loadFixtureEnv(join(root, "wrangler.jsonc"));
    expect(existsSync(join(root, ".forge/secrets"))).toBe(false);
  });
});

describe("loadFixtureEnv — refusals name the key, never a value", () => {
  it("refuses a missing slot fixture, naming it", async () => {
    const root = app({ fixtures: { APP_KEY_A: FIXTURE_A, TURNSTILE_SECRET_KEY: FIXTURE_TURNSTILE } });
    const message = await refusal(loadFixtureEnv(join(root, "wrangler.jsonc")));
    expect([message, [FIXTURE_A, FIXTURE_TURNSTILE].filter((value) => message.includes(value))]).toEqual([
      "loadFixtureEnv: the secrets fixtures are incomplete — APP_KEY_B: missing",
      [],
    ]);
  });

  it("refuses a missing provided fixture, naming it", async () => {
    const root = app({ fixtures: { APP_KEY_A: FIXTURE_A, APP_KEY_B: FIXTURE_B } });
    expect(await refusal(loadFixtureEnv(join(root, "wrangler.jsonc")))).toBe(
      "loadFixtureEnv: the secrets fixtures are incomplete — TURNSTILE_SECRET_KEY: missing",
    );
  });

  it("refuses a slot fixture that is no hex key, naming the slot and not the value", async () => {
    const bad = "not-a-hex-key-fixture";
    const root = app({ fixtures: { ...FIXTURES, APP_KEY_A: bad } });
    const message = await refusal(loadFixtureEnv(join(root, "wrangler.jsonc")));
    expect([message, message.includes(bad)]).toEqual([
      "loadFixtureEnv: the secrets fixtures are incomplete — APP_KEY_A: must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values",
      false,
    ]);
  });

  it("refuses an app with no secrets.fixtures.ts beside its declaration", async () => {
    const root = app({ fixtures: null });
    expect(await refusal(loadFixtureEnv(join(root, "wrangler.jsonc")))).toBe(
      "loadFixtureEnv: no `secrets.fixtures.ts` beside `src/app/secrets.ts`, so no declared secret has a fixture.",
    );
  });

  const SYNC = "run `forge cf sync --commit`, which sets it";
  const BY_HAND = 'set the top level\'s var `APP_KEY_ACTIVE` to "A" or "B"';
  const selectors: { name: string; vars: Record<string, unknown>; fix: string }[] = [
    { name: "absent from vars", vars: {}, fix: SYNC },
    { name: "neither A nor B", vars: { APP_KEY_ACTIVE: "C" }, fix: BY_HAND },
    { name: "lower-case", vars: { APP_KEY_ACTIVE: "b" }, fix: BY_HAND },
  ];

  for (const { name, vars, fix } of selectors) {
    it(`refuses a selector ${name}, naming it and the fix`, async () => {
      const root = app({ vars });
      const message = await refusal(loadFixtureEnv(join(root, "wrangler.jsonc")));
      expect([message, [FIXTURE_A, FIXTURE_B, FIXTURE_TURNSTILE].filter((value) => message.includes(value))]).toEqual([
        `loadFixtureEnv: the top level does not set the var \`APP_KEY_ACTIVE\` to "A" or "B": ${fix}.`,
        [],
      ]);
    });
  }
});

describe("loadFixtureEnv — a config that declares env.test", () => {
  it("takes each selector from env.test's vars, and returns `--env test` so `wrangler dev` serves the block they came from", async () => {
    const root = app({ vars: { APP_KEY_ACTIVE: "B" }, env: { dev: { vars: { APP_KEY_ACTIVE: "B" } }, test: { vars: { APP_KEY_ACTIVE: "A" } } } });
    expect(await loadFixtureEnv(join(root, "wrangler.jsonc"))).toEqual({
      env: { ...FIXTURES, APP_KEY_ACTIVE: "A" },
      args: ["--env-file", join(root, ".forge/empty.env"), "--env", "test"],
    });
  });

  it("returns `--env test` for an app that declares no secret, so its launch script serves env.test all the same", async () => {
    const root = app({ declared: false, fixtures: null, env: { test: {} } });
    expect((await loadFixtureEnv(join(root, "wrangler.jsonc"))).args).toEqual(["--env-file", join(root, ".forge/empty.env"), "--env", "test"]);
  });

  it("takes the top-level selector, and returns no `--env`, where only another environment is declared", async () => {
    const root = app({ vars: { APP_KEY_ACTIVE: "B" }, env: { dev: { vars: { APP_KEY_ACTIVE: "A" } } } });
    expect(await loadFixtureEnv(join(root, "wrangler.jsonc"))).toEqual({
      env: { ...FIXTURES, APP_KEY_ACTIVE: "B" },
      args: ["--env-file", join(root, ".forge/empty.env")],
    });
  });

  it("refuses a selector env.test leaves unset, though the top level sets it, naming env.test", async () => {
    const root = app({ vars: { APP_KEY_ACTIVE: "B" }, env: { test: { vars: {} } } });
    expect(await refusal(loadFixtureEnv(join(root, "wrangler.jsonc")))).toBe(
      'loadFixtureEnv: `env.test` does not set the var `APP_KEY_ACTIVE` to "A" or "B": run `forge cf sync --commit`, which sets it.',
    );
  });
});

describe("loadFixtureEnv — an optional provided secret", () => {
  it("demands no fixture for it", async () => {
    const root = app({ declaration: optionalDeclaration });
    const { env } = await loadFixtureEnv(join(root, "wrangler.jsonc"));
    expect(Object.keys(env)).toEqual(["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY", "APP_KEY_ACTIVE"]);
  });

  it("refuses a fixture for it that fails its schema", async () => {
    const root = app({ declaration: optionalDeclaration, fixtures: { ...FIXTURES, ADMIN_APPROVAL_CODE: "too-short" } });
    expect(await refusal(loadFixtureEnv(join(root, "wrangler.jsonc")))).toBe(
      "loadFixtureEnv: the secrets fixtures are incomplete — ADMIN_APPROVAL_CODE: min_length",
    );
  });
});
