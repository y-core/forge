import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";

import { AUTH_RECOVERY_CODE_COUNT } from "../../auth/config";
import { createFakeChallengeStore, createFakeFactorCaller } from "../../auth/factors/factors.fixture";
import { createRecoveryCodeFactor, hashRecoveryCode } from "../../auth/factors/recovery-code";
import { deriveRecoveryCodesFromSecret } from "../../auth/factors/recovery-code-derivation";
import { openTotpSecret } from "../../auth/factors/totp-secret";
import { importAuthKeyRing } from "../../auth/keys/ring";
import { createFactorStore } from "../../auth/stores/factors";
import { createRecoveryCodeStore } from "../../auth/stores/recovery-codes";
import { bytesToHex } from "../../crypto/primitives/bytes";
import { createD1Client } from "../../storage/db/client";
import { convertBytesToUuid } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import type { TestD1 } from "../../testing/d1/bun";
import { deriveRecoveryCodes } from "../../testing/totp";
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

async function totpFactor(): Promise<Awaited<ReturnType<typeof factorRows>>[number] | undefined> {
  return (await factorRows()).find((row) => row.kind === "totp-app");
}

async function codeRows(): Promise<{ code_hash: string; staged: number; used_at: number | null }[]> {
  const rows = await d1.rows<{ code_hash: number[]; staged: number; used_at: number | null }>(
    "SELECT code_hash, staged, used_at FROM auth_recovery_codes",
  );
  return rows.map((row) => ({ code_hash: bytesToHex(new Uint8Array(row.code_hash)), staged: row.staged, used_at: row.used_at }));
}

async function derivedHashes(totpSecret: string): Promise<string[]> {
  const codes = await deriveRecoveryCodes(totpSecret);
  return Promise.all(codes.map(async (code) => bytesToHex(await hashRecoveryCode(code))));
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

      const factor = await totpFactor();
      expect([added.totp, factor?.user_id, factor?.kind, factor?.confirmed_at]).toEqual([true, added.id, "totp-app", run.io.now().getTime()]);
      expect(await openTotpSecret(fixtures, added.id, factor?.secret ?? new Uint8Array())).toEqual({
        ok: true,
        data: { secret: totpBytes, stale: false },
      });
    });

    it("stores the secret sealed, never its bytes", async () => {
      await addTestsUser(await runOn(), registration({ totpSecret: TOTP_BASE32 }));

      const factor = await totpFactor();
      const stored = factor?.secret ?? new Uint8Array();
      const carries = stored.some((_, start) => totpBytes.every((byte, offset) => stored[start + offset] === byte));
      expect([stored.byteLength > totpBytes.byteLength, carries]).toEqual([true, false]);
    });

    it.each([
      ["as written", TOTP_BASE32],
      ["lowercased and grouped as an app displays it", "jbsw y3dp ehpk 3pxp"],
    ])("confirms the recovery-code set derived from the secret, %s, with no session", async (_name, totpSecret) => {
      const run = await runOn();
      const at = run.io.now().getTime();

      const added = await addTestsUser(run, registration({ totpSecret }));

      const recovery = (await factorRows()).find((row) => row.kind === "recovery-code");
      const held = await codeRows();
      expect([recovery?.user_id, recovery?.confirmed_at]).toEqual([added.id, at]);
      expect([held.length, held.filter((row) => row.staged !== 0 || row.used_at !== null)]).toEqual([AUTH_RECOVERY_CODE_COUNT, []]);
      expect(held.map((row) => row.code_hash).toSorted()).toEqual((await derivedHashes(totpSecret)).toSorted());
      expect(await d1.rows("SELECT type, factor_kind, session_id, at FROM auth_security_events")).toEqual([
        { type: "recovery-codes-issued", factor_kind: "recovery-code", session_id: null, at },
      ]);
    });

    it("leaves each derived code redeemable once, refusing it the second time", async () => {
      const run = await runOn();
      const at = run.io.now().getTime();
      const added = await addTestsUser(run, registration({ totpSecret: TOTP_BASE32 }));
      const db = createD1Client(d1.binding, { logger: nullLogger });
      const factor = createRecoveryCodeFactor({
        factors: createFactorStore(db),
        codes: createRecoveryCodeStore(db),
        challenges: createFakeChallengeStore(),
      });

      const outcomes = [];
      for (const code of await deriveRecoveryCodesFromSecret(totpBytes)) {
        const first = await factor.verifyChallenge(added.id, code, at + 1, createFakeFactorCaller());
        const again = await factor.verifyChallenge(added.id, code, at + 2, createFakeFactorCaller());
        outcomes.push([first.ok, again]);
      }

      expect(outcomes).toEqual(Array.from({ length: AUTH_RECOVERY_CODE_COUNT }, () => [true, { ok: false, error: "unrecognized" }]));
    });

    it("reports the account without a code", async () => {
      const added = await addTestsUser(await runOn(), registration({ admin: true, totpSecret: TOTP_BASE32 }));
      expect(added).toEqual({ id: added.id, email: "ada@example.test", admin: true, totp: true });
    });
  });

  it("issues no recovery codes without an authenticator secret", async () => {
    await addTestsUser(await runOn(), registration());
    expect([await factorRows(), await codeRows()]).toEqual([[], []]);
  });

  describe("refuses, writing no account", () => {
    it.each([
      { name: "a secret that is not base32", totpSecret: "not-base32!0189", message: "the authenticator secret piped in is not base32" },
      { name: "an empty secret", totpSecret: "", message: "the authenticator secret piped in is empty" },
    ])("$name, without echoing it", async ({ totpSecret, message }) => {
      const refused = await refusalOf(addTestsUser(await runOn(), registration({ totpSecret })));
      expect([refused, await d1.rows(USERS), await factorRows(), await codeRows()]).toEqual([["invalid-args", message], [], [], []]);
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

      expect([refused, await d1.rows(USERS), await factorRows(), await codeRows()]).toEqual([
        ["invalid-args", `app-db (tests) already holds an account for ${email}`],
        before,
        [],
        [],
      ]);
    });

    it.each([
      { name: "no auth-domain root", shape: "none" as const },
      { name: "two auth-domain roots", shape: "two" as const },
    ])("a TOTP secret when the declaration holds $name, before anything is written", async ({ shape }) => {
      const refused = await refusalOf(addTestsUser(await runOn(testsAuthHostRoot(shape)), registration({ totpSecret: TOTP_BASE32 })));
      expect([refused?.[0], await d1.rows(USERS), await factorRows(), await codeRows()]).toEqual(["invalid-args", [], [], []]);
    });
  });

  describe("fails, rather than reporting the account, when a write does not land", () => {
    const CASES: { what: string; table: string; event: string; raise: string; failure: string }[] = [
      {
        what: "the account's insert is refused",
        table: "auth_users",
        event: "INSERT",
        raise: "ABORT, 'refused'",
        failure: "creating ada@example.test on app-db (tests) failed: ",
      },
      {
        what: "the authenticator's insert is refused",
        table: "auth_factors",
        event: "INSERT",
        raise: "ABORT, 'refused'",
        failure: "enrolling ada@example.test's authenticator app on app-db (tests) failed: ",
      },
      {
        what: "the recovery codes' insert is refused",
        table: "auth_recovery_codes",
        event: "INSERT",
        raise: "ABORT, 'refused'",
        failure: "staging ada@example.test's recovery codes on app-db (tests) failed: ",
      },
      {
        what: "the recovery codes' confirmation is refused",
        table: "auth_recovery_codes",
        event: "UPDATE",
        raise: "ABORT, 'refused'",
        failure: "confirming ada@example.test's recovery codes on app-db (tests) failed: ",
      },
      {
        what: "the recovery codes went before their confirmation",
        table: "auth_recovery_codes",
        event: "INSERT",
        raise: "IGNORE",
        failure: "confirming ada@example.test's recovery codes on app-db (tests) wrote nothing",
      },
    ];

    for (const { what, table, event, raise, failure } of CASES) {
      it(`where ${what}`, async () => {
        const run = await runOn();
        await d1.binding.prepare(`CREATE TRIGGER fail_write BEFORE ${event} ON ${table} BEGIN SELECT RAISE(${raise}); END`).run();
        const refused = await refusalOf(addTestsUser(run, registration({ totpSecret: TOTP_BASE32 })));
        expect(refused?.[0]).toBe("external");
        expect(refused?.[1]).toStartWith(failure);
      });
    }
  });
});
