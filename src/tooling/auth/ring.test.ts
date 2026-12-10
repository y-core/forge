import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { openTotpSecret, sealTotpSecret } from "../../auth/factors/totp-secret";
import { importAuthKeyRing } from "../../auth/keys/ring";
import { CliError } from "../cli/errors";
import { authHostRoot, removeAuthRoots, TESTS_AUTH_KEY_SLOTS, testsAuthHostRoot } from "./auth.fixture";
import { loadTestsAuthKeyRing } from "./ring";

const USER_ID = "01920000-0000-7000-8000-0000000000a1";
const totpBytes = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x21, 0xde, 0xad, 0xbe, 0xef]);

afterAll(removeAuthRoots);

async function refusalOf(load: Promise<unknown>): Promise<[string, string] | null> {
  try {
    await load;
    return null;
  } catch (cause) {
    return cause instanceof CliError ? [cause.kind, cause.message] : ["not a CliError", String(cause)];
  }
}

describe("loadTestsAuthKeyRing()", () => {
  it("answers the ring of the auth root's committed fixtures, its A slot active, which seals what that ring opens", async () => {
    const root = testsAuthHostRoot();
    const ring = await loadTestsAuthKeyRing(join(root, "wrangler.jsonc"), undefined);
    const fixtures = await importAuthKeyRing([TESTS_AUTH_KEY_SLOTS.AUTH_KEY_A, TESTS_AUTH_KEY_SLOTS.AUTH_KEY_B]);

    const sealed = await sealTotpSecret(ring, USER_ID, totpBytes);

    expect([ring.activeKeyId, await openTotpSecret(fixtures, USER_ID, sealed)]).toEqual([
      fixtures.activeKeyId,
      { ok: true, data: { secret: totpBytes, stale: false } },
    ]);
  });

  it("reads the declaration at the module path it is given", async () => {
    const root = testsAuthHostRoot();
    mkdirSync(join(root, "config"));
    renameSync(join(root, "src", "app", "secrets.ts"), join(root, "config", "secrets.ts"));
    renameSync(join(root, "src", "app", "secrets.fixtures.ts"), join(root, "config", "secrets.fixtures.ts"));
    const fixtures = await importAuthKeyRing([TESTS_AUTH_KEY_SLOTS.AUTH_KEY_A, TESTS_AUTH_KEY_SLOTS.AUTH_KEY_B]);

    const ring = await loadTestsAuthKeyRing(join(root, "wrangler.jsonc"), "config/secrets.ts");

    expect(ring.activeKeyId).toBe(fixtures.activeKeyId);
  });

  it.each([
    {
      name: "a root with no secrets declaration",
      root: () => authHostRoot(),
      message: "forge auth user add --totp seals under the auth host's key root, and src/app/secrets.ts declares no secrets",
    },
    {
      name: "a declaration holding no auth-domain root",
      root: () => testsAuthHostRoot("none"),
      message: "forge auth user add --totp seals under the auth host's key root, and src/app/secrets.ts declares no root in the auth domain",
    },
    {
      name: "a declaration holding two auth-domain roots",
      root: () => testsAuthHostRoot("two"),
      message:
        "src/app/secrets.ts declares 2 roots in the auth domain (AUTH_KEY, SESSION_KEY); forge auth user add --totp cannot tell which one seals",
    },
    {
      name: "a declaration with no fixtures beside it",
      root: () => {
        const root = testsAuthHostRoot();
        rmSync(join(root, "src", "app", "secrets.fixtures.ts"));
        return root;
      },
      message: "loadFixtureEnv: no `secrets.fixtures.ts` beside `src/app/secrets.ts`, so no declared secret has a fixture.",
    },
  ])("refuses $name as invalid arguments", async ({ root, message }) => {
    expect(await refusalOf(loadTestsAuthKeyRing(join(root(), "wrangler.jsonc"), undefined))).toEqual(["invalid-args", message]);
  });
});
