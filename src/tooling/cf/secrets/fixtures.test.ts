import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deriveSecretFixturesPath, loadSecretFixtures } from "./fixtures";

const authWeb = join(import.meta.dir, "../../../../tests/fixtures/auth-web/wrangler.jsonc");

describe("deriveSecretFixturesPath", () => {
  it("names the fixtures module beside the default declaration, or beside the one given", () => {
    expect([deriveSecretFixturesPath(), deriveSecretFixturesPath("app/secrets.ts")]).toEqual([
      "src/app/secrets.fixtures.ts",
      "app/secrets.fixtures.ts",
    ]);
  });
});

describe("loadSecretFixtures", () => {
  it("loads the committed secrets.fixtures.ts beside the default declaration", async () => {
    expect(Object.keys((await loadSecretFixtures(authWeb)) ?? {})).toEqual(["APP_KEY_A", "APP_KEY_B", "AUTH_KEY_A", "AUTH_KEY_B"]);
  });
});

const FIXTURE_A = "0123456789abcdef".repeat(4);
const FIXTURE_B = "fedcba9876543210".repeat(4);

const apps: string[] = [];

afterEach(() => {
  for (const root of apps.splice(0)) rmSync(root, { recursive: true, force: true });
});

function app(source: string | null, path = "src/app/secrets.fixtures.ts"): string {
  const root = mkdtempSync(join(tmpdir(), "forge-secret-fixtures-"));
  apps.push(root);
  writeFileSync(join(root, "wrangler.jsonc"), "{}\n", "utf-8");
  if (source !== null) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), source, "utf-8");
  }
  return join(root, "wrangler.jsonc");
}

async function refusal(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected loadSecretFixtures to refuse, and it resolved");
}

describe("loadSecretFixtures — what it loads", () => {
  it("returns the fixtures module's `fixtures` export, value for value", async () => {
    const config = app(`export const fixtures = { APP_KEY_A: "${FIXTURE_A}", APP_KEY_B: "${FIXTURE_B}" };\n`);
    expect(await loadSecretFixtures(config)).toEqual({ APP_KEY_A: FIXTURE_A, APP_KEY_B: FIXTURE_B });
  });

  it("returns undefined when no fixtures module sits beside the declaration", async () => {
    expect(await loadSecretFixtures(app(null))).toBeUndefined();
  });

  it("looks beside the module `module` names, not beside the default", async () => {
    const config = app(`export const fixtures = { APP_KEY_A: "${FIXTURE_A}" };\n`, "lib/secrets.fixtures.ts");
    expect([await loadSecretFixtures(config, "lib/declared.ts"), await loadSecretFixtures(config)]).toEqual([{ APP_KEY_A: FIXTURE_A }, undefined]);
  });

  it("reads an edited fixtures module afresh on the next load", async () => {
    const config = app(`export const fixtures = { APP_KEY_A: "${FIXTURE_A}" };\n`);
    await loadSecretFixtures(config);
    writeFileSync(join(config, "../src/app/secrets.fixtures.ts"), `export const fixtures = { APP_KEY_A: "${FIXTURE_B}" };\n`, "utf-8");
    expect(await loadSecretFixtures(config)).toEqual({ APP_KEY_A: FIXTURE_B });
  });
});

describe("loadSecretFixtures — refusals", () => {
  const refused: { name: string; source: string; expected: string }[] = [
    {
      name: "a `fixtures` export that is an array",
      source: `export const fixtures = ["${FIXTURE_A}"];\n`,
      expected: "`src/app/secrets.fixtures.ts` does not export an object of fixture values as `fixtures`.",
    },
    {
      name: "a `fixtures` export that is a string",
      source: `export const fixtures = "${FIXTURE_A}";\n`,
      expected: "`src/app/secrets.fixtures.ts` does not export an object of fixture values as `fixtures`.",
    },
    {
      name: "a fixture that is not a string",
      source: `export const fixtures = { APP_KEY_A: "${FIXTURE_A}", APP_KEY_B: 123456789 };\n`,
      expected: "`src/app/secrets.fixtures.ts` holds a fixture for `APP_KEY_B` that is not a string.",
    },
    {
      name: "a module that still exports its fixtures as a default",
      source: `export default { APP_KEY_A: "${FIXTURE_A}" };\n`,
      expected: "`src/app/secrets.fixtures.ts` has no `fixtures` export — a secrets fixtures module must export the value it holds as `fixtures`.",
    },
  ];

  for (const { name, source, expected } of refused) {
    it(`refuses ${name}, quoting no value`, async () => {
      const message = await refusal(loadSecretFixtures(app(source)));
      expect([message, [FIXTURE_A, "123456789"].filter((value) => message.includes(value))]).toEqual([expected, []]);
    });
  }
});
