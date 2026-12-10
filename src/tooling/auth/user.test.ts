import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";

import { openTotpSecret } from "../../auth/factors/totp-secret";
import { importAuthKeyRing } from "../../auth/keys/ring";
import { convertBytesToUuid } from "../../storage/db/uuid";
import type { TestD1 } from "../../testing/d1/bun";
import { CliError } from "../cli/errors";
import { resolveDbContext } from "../db/context";
import type { DbRunContext } from "../db/types";
import { authIo, openIssuerD1, removeAuthRoots, TESTS_AUTH_KEY_SLOTS, testsAuthHostRoot } from "./auth.fixture";
import type { UserRegistration } from "./types";
import { addTestsUser } from "./user";

// RFC 4648 §6: "JBSWY3DPEHPK3PXP" is the base32 of these ten bytes, "Hello!" then 0xDEADBEEF.
const TOTP_BASE32 = "JBSWY3DPEHPK3PXP";
const totpBytes = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x21, 0xde, 0xad, 0xbe, 0xef]);

let d1: TestD1;

beforeAll(async () => {
  d1 = await openIssuerD1();
});

afterAll(async () => {
  await d1.dispose();
  removeAuthRoots();
});

afterEach(() => d1.reset());

function runOn(root = testsAuthHostRoot()): Promise<DbRunContext> {
  return resolveDbContext(
    { target: "local", db: undefined, config: "wrangler.jsonc", env: undefined, root, json: false, yes: false, tests: true },
    undefined,
    { io: authIo(d1) },
  );
}

function registration(over: Partial<UserRegistration> = {}): UserRegistration {
  return { email: "ada@example.test", admin: false, totpSecret: undefined, secretsModule: undefined, ...over };
}

async function refusalOf(add: Promise<unknown>): Promise<[string, string] | null> {
  try {
    await add;
    return null;
  } catch (cause) {
    return cause instanceof CliError ? [cause.kind, cause.message] : ["not a CliError", String(cause)];
  }
}

const USERS = "SELECT email, email_key, email_verified_at, is_admin, deactivated_at FROM auth_users";

async function factorRows(): Promise<{ user_id: string; kind: string; secret: Uint8Array<ArrayBuffer>; confirmed_at: number | null }[]> {
  const rows = await d1.rows<{ user_id: number[]; kind: string; secret: number[]; confirmed_at: number | null }>(
    "SELECT user_id, kind, secret, confirmed_at FROM auth_factors",
  );
  return rows.map((row) => ({
    user_id: convertBytesToUuid(new Uint8Array(row.user_id)),
    kind: row.kind,
    secret: new Uint8Array(row.secret),
    confirmed_at: row.confirmed_at,
  }));
}

describe("addTestsUser()", () => {
  it("creates a verified account under its normalized key, no admin and no factor, reporting it", async () => {
    const run = await runOn();
    const at = run.io.now().getTime();

    const added = await addTestsUser(run, registration({ email: "Ada.Lovelace@Example.TEST" }));

    const [row] = await d1.rows<{ id: number[] }>("SELECT id FROM auth_users");
    expect([await d1.rows(USERS), await factorRows()]).toEqual([
      [{ email: "Ada.Lovelace@Example.TEST", email_key: "ada.lovelace@example.test", email_verified_at: at, is_admin: 0, deactivated_at: null }],
      [],
    ]);
    expect(added).toEqual({ id: convertBytesToUuid(new Uint8Array(row?.id ?? [])), email: "Ada.Lovelace@Example.TEST", admin: false, totp: false });
  });

  it.each([
    { admin: true, isAdmin: 1 },
    { admin: false, isAdmin: 0 },
  ])("stores is_admin $isAdmin when admin is $admin", async ({ admin, isAdmin }) => {
    const added = await addTestsUser(await runOn(), registration({ admin }));
    expect([added.admin, await d1.rows("SELECT is_admin FROM auth_users")]).toEqual([admin, [{ is_admin: isAdmin }]]);
  });

  describe("with an authenticator secret", () => {
    it.each([
      ["as written", TOTP_BASE32],
      ["lowercased and grouped as an app displays it", "jbsw y3dp ehpk 3pxp"],
    ])("enrolls a confirmed authenticator app whose secret, %s, opens under the fixtures' auth root", async (_name, totpSecret) => {
      const run = await runOn();
      const fixtures = await importAuthKeyRing([TESTS_AUTH_KEY_SLOTS.AUTH_KEY_A, TESTS_AUTH_KEY_SLOTS.AUTH_KEY_B]);

      const added = await addTestsUser(run, registration({ totpSecret }));

      const [factor] = await factorRows();
      expect([added.totp, factor?.user_id, factor?.kind, factor?.confirmed_at]).toEqual([true, added.id, "totp-app", run.io.now().getTime()]);
      expect(await openTotpSecret(fixtures, added.id, factor?.secret ?? new Uint8Array())).toEqual({
        ok: true,
        data: { secret: totpBytes, stale: false },
      });
    });

    it("stores the secret sealed, never its bytes", async () => {
      await addTestsUser(await runOn(), registration({ totpSecret: TOTP_BASE32 }));

      const [factor] = await factorRows();
      const stored = factor?.secret ?? new Uint8Array();
      const carries = stored.some((_, start) => totpBytes.every((byte, offset) => stored[start + offset] === byte));
      expect([stored.byteLength > totpBytes.byteLength, carries]).toEqual([true, false]);
    });
  });

  describe("refuses, writing no account", () => {
    it.each([
      { name: "a secret that is not base32", totpSecret: "not-base32!0189", message: "the authenticator secret piped in is not base32" },
      { name: "an empty secret", totpSecret: "", message: "the authenticator secret piped in is empty" },
    ])("$name, without echoing it", async ({ totpSecret, message }) => {
      const refused = await refusalOf(addTestsUser(await runOn(), registration({ totpSecret })));
      expect([refused, await d1.rows(USERS), await factorRows()]).toEqual([["invalid-args", message], [], []]);
    });

    it.each(["not-an-address", "ada@localhost", "", `${"a".repeat(250)}@example.test`])(
      "the address %p, which createAuthSignupSchema rejects",
      async (email) => {
        const refused = await refusalOf(addTestsUser(await runOn(), registration({ email })));
        expect([refused, await d1.rows(USERS)]).toEqual([
          ["invalid-args", `${JSON.stringify(email)} is not an email address an account can hold`],
          [],
        ]);
      },
    );

    it.each(["ada@example.test", "ADA@Example.Test"])("a second account whose address normalizes to a held one, given as %p", async (email) => {
      const run = await runOn();
      await addTestsUser(run, registration());
      const before = await d1.rows(USERS);

      const refused = await refusalOf(addTestsUser(run, registration({ email, admin: true, totpSecret: TOTP_BASE32 })));

      expect([refused, await d1.rows(USERS), await factorRows()]).toEqual([
        ["invalid-args", `app-db (tests) already holds an account for ${email}`],
        before,
        [],
      ]);
    });

    it.each([
      { name: "no auth-domain root", shape: "none" as const },
      { name: "two auth-domain roots", shape: "two" as const },
    ])("a TOTP secret when the declaration holds $name, before anything is written", async ({ shape }) => {
      const refused = await refusalOf(addTestsUser(await runOn(testsAuthHostRoot(shape)), registration({ totpSecret: TOTP_BASE32 })));
      expect([refused?.[0], await d1.rows(USERS), await factorRows()]).toEqual(["invalid-args", [], []]);
    });
  });
});
