import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlDecode } from "../../crypto/primitives/mod";
import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import type { FakeD1Options } from "../../testing/types";
import { AUTH_FACTOR_GUESS_CEILING } from "../config";
import type { AuthSecondFactorKind } from "../factors/types";
import type { AuthFactorKind, AuthGuessBudget, AuthGuessSpent, AuthStoreResult } from "../types";
import { createAdminUserStore } from "./admin-users";
import { eventParams, securityEventText, squashSql } from "./events.fixture";
import { createFactorStore, purgeStaleTotpSecrets } from "./factors";
import { openAuthSqlite } from "./schema.fixture";
import type { AuthSqlite } from "./schema.fixture";
import { createAuthSessionStore } from "./sessions";
import { ACTING_SESSION, seededSessions } from "./sessions.fixture";
import type { TotpSecretPurgeOptions } from "./types";

const DAY = 86_400_000;

const RING: KeyRing = { activeKeyId: "AAAAAAAA", keys: {} };

const REQUIRED_TOTP: TotpSecretPurgeOptions["factors"] = { offered: ["totp-app", "passkey"], mandatory: ["totp-app"] };

const USER_ID = generateUuidv7();
const OTHER_ID = generateUuidv7();
const KEEP = new Uint8Array(32).fill(7);
const FRAME = new Uint8Array([9, 8, 7]);
const KIND_OF = "(SELECT kind FROM auth_factors WHERE id = ? AND user_id = ?)";

type FakeDb = ReturnType<typeof createFakeD1>;

function clientOf(rows: (sql: string, params: unknown[]) => unknown[] = () => [], options?: FakeD1Options): [D1Client, FakeDb] {
  const db = createFakeD1(rows, options);
  return [createD1Client(db, { logger: nullLogger }), db];
}

function writerOf(
  rowsWritten: (sql: string, params: unknown[]) => number,
  rows?: (sql: string, params: unknown[]) => unknown[],
): [D1Client, FakeDb] {
  return clientOf(rows, { rowsWritten });
}

describe("createFactorStore", () => {
  it("lists the confirmed kinds of every offered kind in one statement selecting `kind` alone", async () => {
    const [client, db] = clientOf(() => [{ kind: "passkey", secret: new Uint8Array([1]) }]);
    const listed = await createFactorStore(client).listConfirmedKinds(USER_ID, ["email-otp", "passkey", "totp-app"]);
    expect({ listed, calls: db.calls.map((call) => [squashSql(call.sql), call.params]) }).toEqual({
      listed: { ok: true, data: ["passkey"] },
      calls: [
        [
          "SELECT kind FROM auth_factors WHERE user_id = ? AND kind IN (SELECT value FROM json_each(?)) AND confirmed_at IS NOT NULL",
          [convertUuidToBytes(USER_ID), '["email-otp","passkey","totp-app"]'],
        ],
      ],
    });
  });

  it("issues no statement at all for an empty kind list", async () => {
    const [client, db] = clientOf(() => []);
    expect(await createFactorStore(client).listConfirmedKinds(USER_ID, [])).toEqual({ ok: true, data: [] });
    expect(db.calls).toHaveLength(0);
  });

  it("returns the enrolled factor it wrote, sealed secret included", async () => {
    const [client] = clientOf();
    const secret = new Uint8Array([1, 2, 3]);
    const enrolled = await createFactorStore(client).enroll({ userId: USER_ID, kind: "totp-app", secret }, 5_000);
    expect(enrolled.ok && enrolled.data).toEqual({
      id: enrolled.ok ? enrolled.data.id : "",
      userId: USER_ID,
      kind: "totp-app",
      secret,
      lastCounter: null,
      failedAttempts: 0,
      failedTotal: 0,
      lockedAt: null,
      lastVerifiedAt: null,
      confirmedAt: null,
      createdAt: 5_000,
      updatedAt: 5_000,
    });
  });

  it("reads a factor row back with its secret as bytes and its kind narrowed", async () => {
    const [client] = clientOf(() => [
      {
        id: convertUuidToBytes(OTHER_ID),
        user_id: convertUuidToBytes(USER_ID),
        kind: "totp-app",
        secret: [9, 8, 7],
        last_counter: 41,
        failed_attempts: 0,
        confirmed_at: 6_000,
        created_at: 1,
        updated_at: 2,
      },
    ]);
    const found = await createFactorStore(client).find(USER_ID, "totp-app");
    expect(found.ok && found.data).toEqual({
      id: OTHER_ID,
      userId: USER_ID,
      kind: "totp-app",
      secret: new Uint8Array([9, 8, 7]),
      lastCounter: 41,
      failedAttempts: 0,
      confirmedAt: 6_000,
      createdAt: 1,
      updatedAt: 2,
    });
  });

  it("reads a null secret as null rather than as empty bytes", async () => {
    const [client] = clientOf(() => [
      {
        id: convertUuidToBytes(OTHER_ID),
        user_id: convertUuidToBytes(USER_ID),
        kind: "email-otp",
        secret: null,
        last_counter: null,
        failed_attempts: 0,
        confirmed_at: null,
        created_at: 1,
        updated_at: 2,
      },
    ]);
    const found = await createFactorStore(client).find(USER_ID, "email-otp");
    expect(found.ok && found.data?.secret).toBeNull();
    expect(found.ok && found.data?.lastCounter).toBeNull();
  });

  it("reports the rows its delete wrote as purged and the rows its count found as kept, from one batch", async () => {
    const [client, db] = writerOf(
      (text) => (text.startsWith("DELETE") ? 4 : 0),
      (text) => (text.startsWith("SELECT COUNT(*) AS kept") ? [{ kept: 2 }] : []),
    );
    const purged = await purgeStaleTotpSecrets(client, 1_000_000_000, { keys: RING, idleForMs: DAY, factors: REQUIRED_TOTP });
    expect(purged).toEqual({ ok: true, data: { purged: 4, kept: 2 } });
    expect(db.calls.map((call) => squashSql(call.sql).split(" WHERE ")[0])).toEqual([
      "SELECT COUNT(*) AS kept FROM auth_factors AS stale",
      "DELETE FROM auth_factors",
    ]);
    for (const call of db.calls) {
      expect(call.sql).toContain("substr(stale.secret, 1, ?) != ?");
      expect(call.params.slice(0, 4)).toEqual(["totp-app", 6, base64urlDecode("AAAAAAAA"), 1_000_000_000 - DAY]);
    }
  });

  // Dropping the row of a user with nothing else to step up with would let them re-enroll on their
  // mailbox alone, so the delete is gated per owner and the count is its exact complement.
  it("keeps a TOTP row whose owner holds no other confirmed offered second factor and no unused recovery code", async () => {
    const [client, db] = writerOf(() => 0);
    await purgeStaleTotpSecrets(client, 5 * DAY, { keys: RING, idleForMs: DAY, factors: REQUIRED_TOTP });
    const [count, purge] = db.calls.map((call) => squashSql(call.sql));
    const ownerHolds =
      "(stale.confirmed_at IS NULL" +
      " OR EXISTS (SELECT 1 FROM auth_factors WHERE user_id = stale.user_id AND confirmed_at IS NOT NULL AND kind IN (SELECT value FROM json_each(?)))" +
      " OR EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id = stale.user_id AND staged = 0 AND used_at IS NULL))";
    expect(count).toEndWith(`AND NOT ${ownerHolds}`);
    expect(purge).toEndWith(`AND ${ownerHolds})`);
    expect(db.calls[1]?.params.slice(4)).toEqual(['["passkey"]']);
  });

  it("counts a passkey toward the purge only through the deployment's offered kinds, so an unoffered one keeps the row", async () => {
    const [client, db] = writerOf(() => 0);
    await purgeStaleTotpSecrets(client, 5 * DAY, { keys: RING, idleForMs: DAY, factors: { offered: ["totp-app"], mandatory: ["totp-app"] } });
    expect(db.calls[1]?.params.slice(4)).toEqual(["[]"]);
  });

  it("measures the window back from the caller's own instant", async () => {
    const [client, db] = writerOf(() => 0);
    await purgeStaleTotpSecrets(client, 5 * DAY, { keys: RING, idleForMs: 2 * DAY, factors: REQUIRED_TOTP });
    expect(db.calls.map((call) => call.params[3])).toEqual([3 * DAY, 3 * DAY]);
  });

  // `updated_at` moves on a spent guess too, so a user whose app drifted and who keeps trying wrong
  // codes would hold their own row outside the window forever — the population the purge exists for.
  it("reads the accepted-code clock and not the last-touched one, so a wrong code does not defer the drop", async () => {
    const [client, db] = writerOf(() => 0);
    await purgeStaleTotpSecrets(client, 5 * DAY, { keys: RING, idleForMs: DAY, factors: REQUIRED_TOTP });
    for (const call of db.calls) {
      expect(call.sql).toContain("COALESCE(stale.last_verified_at, stale.created_at) <= ?");
      expect(call.sql).not.toContain("updated_at <=");
    }
  });

  it("answers a failed batch as a store error and reports nothing purged", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: database is locked") });
    const purged = await purgeStaleTotpSecrets(client, 5 * DAY, { keys: RING, idleForMs: DAY, factors: REQUIRED_TOTP });
    expect(purged.ok).toBe(false);
  });

  it("stamps that clock only on the statement that accepts a code, never on the one that spends a guess", async () => {
    const [client, db] = writerOf(() => 1);
    const factors = createFactorStore(client);
    await factors.recordVerification(OTHER_ID, USER_ID, 57, 4, FRAME, null, NO_ORIGIN);
    await factors.countAttempt(USER_ID, "totp-app", 9, { maxAttempts: 5, lockoutMs: 60_000, ceiling: null }, NO_ORIGIN);
    expect(db.calls[0]?.sql).toContain("last_verified_at = ?");
    expect(db.calls[1]?.sql).not.toContain("last_verified_at");
  });

  it("refuses a ring whose active key id is not the shape importAuthKeyRing derives, before any statement runs", async () => {
    const [client, db] = writerOf(() => 0);
    for (const activeKeyId of ["", "AAAA", "AAAAAAAAA", "AAAA/AAA"]) {
      const purge = () => purgeStaleTotpSecrets(client, DAY, { keys: { activeKeyId, keys: {} }, idleForMs: DAY, factors: REQUIRED_TOTP });
      expect(purge).toThrow("use importAuthKeyRing to derive one");
    }
    expect(db.calls).toHaveLength(0);
  });

  it("refuses a window shorter than a day, or longer than a year, naming the bound it broke", async () => {
    const [client] = writerOf(() => 0);
    const purge = (idleForMs: number) => purgeStaleTotpSecrets(client, DAY, { keys: RING, idleForMs, factors: REQUIRED_TOTP });
    expect(() => purge(DAY - 1)).toThrow("below the 86400000-millisecond floor");
    expect(() => purge(366 * DAY)).toThrow("above the 31536000000-millisecond ceiling");
  });

  // Dropping the row is graceful only because the user is then routed to re-enroll, and only a
  // mandatory authenticator app routes anyone back to it. Optional, it is a silent downgrade.
  it("refuses a deployment that does not make the authenticator app mandatory, or does not offer it", async () => {
    const [client, db] = writerOf(() => 0);
    const purge = (offered: readonly AuthSecondFactorKind[], mandatory: readonly AuthSecondFactorKind[]) => () =>
      purgeStaleTotpSecrets(client, DAY, { keys: RING, idleForMs: DAY, factors: { offered, mandatory } });
    expect(purge(["totp-app"], [])).toThrow('offers "totp-app" as optional');
    expect(purge(["totp-app", "passkey"], ["passkey"])).toThrow('offers "totp-app" as optional');
    expect(purge(["passkey"], ["passkey"])).toThrow('does not offer "totp-app" as a second factor');
    expect(purge([], [])).toThrow('does not offer "totp-app" as a second factor');
    expect(db.calls).toHaveLength(0);
  });

  it("refuses an offered kind listed twice, or one that is not a second factor, before any statement runs", async () => {
    const [client, db] = writerOf(() => 0);
    const purge = (kinds: readonly string[]) => () =>
      purgeStaleTotpSecrets(client, DAY, {
        keys: RING,
        idleForMs: DAY,
        factors: { offered: kinds as AuthSecondFactorKind[], mandatory: ["totp-app"] },
      });
    expect(purge(["totp-app", "passkey", "totp-app"])).toThrow('"totp-app" is offered twice');
    expect(purge(["totp-app", "email-otp"])).toThrow('"email-otp" is not a second factor');
    expect(db.calls).toHaveLength(0);
  });

  it("re-seals on the same statement that advances the counter, so the replay guard covers both", async () => {
    const [client, db] = writerOf(() => 1);
    const secret = new Uint8Array([7, 7, 7]) as Uint8Array<ArrayBuffer>;
    await createFactorStore(client).recordVerification(OTHER_ID, USER_ID, 57, 4, FRAME, null, NO_ORIGIN, secret);
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0]?.sql).toContain(", secret = ?");
    expect(db.calls[0]?.sql).toContain("last_counter < ?");
    expect(db.calls[0]?.params).toContain(secret);
  });

  // A replacement can commit between the read a code was checked against and this write. The frame
  // in the guard is what stops that code stepping up on, or re-sealing back, the secret it replaced.
  it("writes only to the row still holding the frame the code was checked against", async () => {
    let held: Uint8Array = FRAME;
    const [client, db] = writerOf((_sql, params) => (params.some((param) => sameBytes(param, held)) ? 1 : 0));
    const factors = createFactorStore(client);
    const resealed = new Uint8Array([7, 7, 7]) as Uint8Array<ArrayBuffer>;
    expect(await factors.recordVerification(OTHER_ID, USER_ID, 57, 1, FRAME, null, NO_ORIGIN, resealed)).toEqual({ ok: true, data: true });
    held = new Uint8Array([4, 4, 4]);
    expect(await factors.recordVerification(OTHER_ID, USER_ID, 58, 2, FRAME, null, NO_ORIGIN, resealed)).toEqual({ ok: true, data: false });
    expect(squashSql(db.calls[0]?.sql ?? "")).toEndWith(
      "WHERE id = ? AND user_id = ? AND secret = ? AND (last_counter IS NULL OR last_counter < ?)",
    );
    expect(db.calls[0]?.params.slice(-4)).toEqual([convertUuidToBytes(OTHER_ID), convertUuidToBytes(USER_ID), FRAME, 57]);
  });

  it("records a guess count as one factor-guesses insert from the acting session behind the advance, guarded on that advance", async () => {
    const [client, db] = writerOf(() => 1);
    expect(await createFactorStore(client).recordVerification(OTHER_ID, USER_ID, 57, 4, FRAME, 6, { keep: KEEP })).toEqual({
      ok: true,
      data: true,
    });
    const [key, owner] = [convertUuidToBytes(OTHER_ID), convertUuidToBytes(USER_ID)];
    expect({ sql: db.calls.map((call) => squashSql(call.sql)), params: eventParams(db.calls[1]?.params) }).toEqual({
      sql: [
        "UPDATE auth_factors SET last_counter = ?, failed_attempts = 0, failed_total = 0, locked_at = NULL, last_verified_at = ?, updated_at = ? " +
          "WHERE id = ? AND user_id = ? AND secret = ? AND (last_counter IS NULL OR last_counter < ?)",
        securityEventText({ kind: KIND_OF, session: true, guard: "changes() > 0" }),
      ],
      params: ["event-id", owner, "factor-guesses", key, owner, KEEP, null, 4],
    });
  });

  it("answers false from a counted verification whose advance wrote no row", async () => {
    const [client] = writerOf((sql) => (sql.includes("SET last_counter") ? 0 : 1));
    expect(await createFactorStore(client).recordVerification(OTHER_ID, USER_ID, 57, 4, FRAME, 6, { keep: KEEP })).toEqual({
      ok: true,
      data: false,
    });
  });

  it("writes no secret at all when none is handed to it, rather than writing null over one", async () => {
    const [client, db] = writerOf(() => 1);
    await createFactorStore(client).recordVerification(OTHER_ID, USER_ID, 57, 4, FRAME, null, NO_ORIGIN);
    expect(db.calls[0]?.sql).not.toContain(", secret = ?");
  });

  it("counts by the key id in the secret's own first bytes, so no second column can disagree", async () => {
    const [client, db] = clientOf(() => [{ held: 3 }]);
    expect(await createFactorStore(client).countSecretsNotUnder("totp-app", "AAAAAAAA")).toEqual({ ok: true, data: 3 });
    expect(db.calls[0]?.sql).toContain("substr(secret, 1, ?) != ?");
    expect(db.calls[0]?.params).toEqual(["totp-app", 6, base64urlDecode("AAAAAAAA")]);
  });

  it("advances the counter once, and reports no change on a replay at the same or a lower step", async () => {
    let accepted: number | null = null;
    const [client, db] = writerOf((sql, params) => {
      if (!sql.includes("SET last_counter = ?")) return 0;
      const counter = params[0] as number;
      if (accepted !== null && accepted >= counter) return 0;
      accepted = counter;
      return 1;
    });
    const factors = createFactorStore(client);
    expect(await factors.recordVerification(OTHER_ID, USER_ID, 57, 1, FRAME, null, NO_ORIGIN)).toEqual({ ok: true, data: true });
    expect(await factors.recordVerification(OTHER_ID, USER_ID, 57, 2, FRAME, null, NO_ORIGIN)).toEqual({ ok: true, data: false });
    expect(await factors.recordVerification(OTHER_ID, USER_ID, 56, 3, FRAME, null, NO_ORIGIN)).toEqual({ ok: true, data: false });
    expect(await factors.recordVerification(OTHER_ID, USER_ID, 58, 4, FRAME, null, NO_ORIGIN)).toEqual({ ok: true, data: true });
    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toContain(
      "WHERE id = ? AND user_id = ? AND secret = ? AND (last_counter IS NULL OR last_counter < ?)",
    );
  });

  it("spends a guess and admits it in one statement, and clears the count on an accepted step", async () => {
    const [client, db] = writerOf(...spendingRow());
    const factors = createFactorStore(client);

    expect(await admits(factors.countAttempt(USER_ID, "totp-app", 1, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(USER_ID, "totp-app", 2, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(USER_ID, "totp-app", 3, WINDOW_ONLY, NO_ORIGIN))).toBe(false);
    await factors.recordVerification(OTHER_ID, USER_ID, 57, 4, FRAME, null, NO_ORIGIN);
    expect(await admits(factors.countAttempt(USER_ID, "totp-app", 5, WINDOW_ONLY, NO_ORIGIN))).toBe(true);

    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toContain("WHERE user_id = ? AND kind = ? AND (failed_attempts < ? OR updated_at <= ?)");
    expect(db.calls[0]?.params).toEqual([2, 1 - LOCKOUT, 1, convertUuidToBytes(USER_ID), "totp-app", 2, 1 - LOCKOUT]);
    expect(db.calls[3]?.sql.replace(/\s+/g, " ")).toContain("SET last_counter = ?, failed_attempts = 0");
  });

  it("returns the factor the guess was spent against, through RETURNING", async () => {
    const [client, db] = writerOf(...spendingRow());
    const spent = await createFactorStore(client).countAttempt(USER_ID, "totp-app", 1, WINDOW_ONLY, NO_ORIGIN);
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toContain("RETURNING *");
    expect(spent.ok && spent.data.factor).toEqual({
      id: OTHER_ID,
      userId: USER_ID,
      kind: "totp-app",
      secret: new Uint8Array([9, 8, 7]),
      lastCounter: 41,
      failedAttempts: 1,
      confirmedAt: 6_000,
      createdAt: 1,
      updatedAt: 1,
    });
  });

  it("refuses a guess inside the lockout window and admits one after it, with the count reset to 1", async () => {
    const [client] = writerOf(...spendingRow());
    const factors = createFactorStore(client);

    expect(await admits(factors.countAttempt(USER_ID, "totp-app", 1, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(USER_ID, "totp-app", 2, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(USER_ID, "totp-app", 2 + LOCKOUT - 1, WINDOW_ONLY, NO_ORIGIN))).toBe(false);
    expect(await admits(factors.countAttempt(USER_ID, "totp-app", 2 + LOCKOUT, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(USER_ID, "totp-app", 3 + LOCKOUT, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(USER_ID, "totp-app", 4 + LOCKOUT, WINDOW_ONLY, NO_ORIGIN))).toBe(false);
  });
});

describe("createFactorStore — confirm", () => {
  const flat = (sql: string) => sql.replace(/\s+/g, " ").trim();

  it("confirms only an unconfirmed row, then records `factor-added` from the acting session and revokes every other session chained behind it, in one batch", async () => {
    const [client, db] = writerOf(() => 1);
    expect(await createFactorStore(client).confirm(OTHER_ID, USER_ID, 9_000, { keep: KEEP })).toEqual({ ok: true, data: true });
    const owner = convertUuidToBytes(USER_ID);
    const factor = convertUuidToBytes(OTHER_ID);
    expect(db.calls.map((call, index) => ({ sql: flat(call.sql), params: index === 1 ? eventParams(call.params) : call.params }))).toEqual([
      {
        sql: "UPDATE auth_factors SET confirmed_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND confirmed_at IS NULL",
        params: [9_000, 9_000, factor, owner],
      },
      {
        sql: securityEventText({ kind: KIND_OF, session: true, guard: `changes() > 0 AND ${KIND_OF} != ?` }),
        params: ["event-id", owner, "factor-added", factor, owner, KEEP, null, 9_000, factor, owner, "passkey"],
      },
      { sql: "DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND changes() > 0", params: [owner, KEEP] },
    ]);
  });

  it("answers from the confirming UPDATE, so an already-confirmed row answers false", async () => {
    const [landed] = writerOf((sql) => (flat(sql).startsWith("UPDATE") ? 1 : 0));
    const [confirmedAlready] = writerOf((sql) => (flat(sql).startsWith("UPDATE") ? 0 : 1));
    expect([
      await createFactorStore(landed).confirm(OTHER_ID, USER_ID, 9_000, { keep: null }),
      await createFactorStore(confirmedAlready).confirm(OTHER_ID, USER_ID, 9_000, { keep: null }),
    ]).toEqual([
      { ok: true, data: true },
      { ok: true, data: false },
    ]);
  });

  async function landedOnConfirm(kind: string, unconfirmed: boolean): Promise<{ recorded: number; revoked: number }> {
    let changed = 0;
    const landed = { recorded: 0, revoked: 0 };
    const [client] = writerOf((sql, params) => {
      if (flat(sql).startsWith("UPDATE")) return (changed = Number(unconfirmed));
      if (flat(sql).startsWith("DELETE FROM auth_sessions")) {
        landed.revoked += changed > 0 ? 2 : 0;
        return (changed = changed > 0 ? 2 : 0);
      }
      const excluded = flat(sql).includes(`AND ${KIND_OF} != ?`) && params.at(-1) === kind;
      changed = Number(changed > 0 && !excluded);
      landed.recorded += changed;
      return changed;
    });
    await createFactorStore(client).confirm(OTHER_ID, USER_ID, 9_000, { keep: KEEP });
    return landed;
  }

  it("records and revokes for a confirmed authenticator app once, and neither for a row that was already confirmed", async () => {
    expect([await landedOnConfirm("totp-app", true), await landedOnConfirm("totp-app", false)]).toEqual([
      { recorded: 1, revoked: 2 },
      { recorded: 0, revoked: 0 },
    ]);
  });

  it("records and revokes nothing when it confirms a passkey row, whose credential insert does both", async () => {
    expect(await landedOnConfirm("passkey", true)).toEqual({ recorded: 0, revoked: 0 });
  });

  it("signs every other session out once an authenticator app is confirmed, keeping the acting one, and none when the confirmation is refused", async () => {
    const confirmedWith = async (unconfirmed: number) => {
      const seeded = await seededSessions(USER_ID, (sql) =>
        sql.startsWith("UPDATE auth_factors") || sql.startsWith("INSERT INTO auth_security_events") ? unconfirmed : null,
      );
      await createFactorStore(seeded.client).confirm(OTHER_ID, USER_ID, 9_000, { keep: ACTING_SESSION });
      return seeded.live();
    };
    expect([await confirmedWith(1), await confirmedWith(0)]).toEqual([
      [true, false],
      [true, true],
    ]);
  });

  it("names no session on the event when none acted", async () => {
    const [client, db] = writerOf(() => 1);
    await createFactorStore(client).confirm(OTHER_ID, USER_ID, 9_000, { keep: null });
    expect(flat(db.calls[1]?.sql ?? "")).toContain(", NULL, ?, ? WHERE changes() > 0");
  });

  it("reports a failing batch as `unavailable` under its own operation name", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network lost") });
    const confirmed = await createFactorStore(client).confirm(OTHER_ID, USER_ID, 9_000, { keep: KEEP });
    expect(confirmed.ok === false && `${confirmed.error.code} ${confirmed.error.operation}`).toBe("unavailable factors.confirm");
  });
});

describe("createFactorStore — remove", () => {
  const flat = (sql: string) => sql.replace(/\s+/g, " ").trim();
  const HOLDS_ANOTHER =
    "EXISTS (SELECT 1 FROM auth_factors WHERE user_id = ? AND kind IN (SELECT value FROM json_each(?)) AND confirmed_at IS NOT NULL)";
  const FLOOR = ["totp-app", "passkey"] as const;
  const REMAINS =
    "NOT EXISTS (SELECT 1 FROM auth_factors WHERE user_id = ? AND confirmed_at IS NOT NULL AND kind IN (SELECT value FROM json_each(?)) AND (id = ?))";
  const TARGET = "id = ? AND user_id = ?";
  const PROBE = "SELECT (SELECT COUNT(*) FROM auth_factors WHERE id = ? AND user_id = ?) AS present";

  function probed(present: number, removable: number): [D1Client, FakeDb] {
    return clientOf((sql) => (flat(sql).startsWith(PROBE) ? [{ present, removable }] : []), {
      rowsWritten: (sql) => (flat(sql).startsWith("DELETE FROM auth_factors WHERE id = ?") ? present * removable : 0),
    });
  }

  it("probes, then records the removal of a confirmed factor and revokes every other session only where the floor still holds, deletes it under the same guard, then the codes and the recovery-code row only where no confirmed totp-app or passkey remains, in one batch", async () => {
    const [client, db] = probed(1, 1);
    expect(await createFactorStore(client).remove(OTHER_ID, USER_ID, 8_000, { keep: KEEP }, FLOOR)).toEqual({ ok: true, data: "changed" });
    const owner = convertUuidToBytes(USER_ID);
    const factor = convertUuidToBytes(OTHER_ID);
    const floor = '["totp-app","passkey"]';
    const remains = [owner, floor, factor];
    expect(db.calls.map((call, index) => ({ sql: flat(call.sql), params: index === 1 ? eventParams(call.params, 7) : call.params }))).toEqual([
      { sql: `${PROBE}, ${REMAINS} AS removable`, params: [factor, owner, ...remains] },
      {
        sql: securityEventText({
          kind: KIND_OF,
          session: true,
          guard: `EXISTS (SELECT 1 FROM auth_factors WHERE ${TARGET} AND confirmed_at IS NOT NULL) AND ${REMAINS}`,
        }),
        params: ["event-id", owner, "factor-removed", factor, owner, KEEP, null, "now", factor, owner, ...remains],
      },
      { sql: "DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND changes() > 0", params: [owner, KEEP] },
      { sql: `DELETE FROM auth_factors WHERE ${TARGET} AND ${REMAINS}`, params: [factor, owner, ...remains] },
      { sql: `DELETE FROM auth_recovery_codes WHERE user_id = ? AND NOT ${HOLDS_ANOTHER}`, params: [owner, owner, '["totp-app","passkey"]'] },
      {
        sql: `DELETE FROM auth_factors WHERE user_id = ? AND kind = ? AND NOT ${HOLDS_ANOTHER}`,
        params: [owner, "recovery-code", owner, '["totp-app","passkey"]'],
      },
    ]);
  });

  it("guards nothing under an empty floor, so a user whose second factors are all optional may remove their last", async () => {
    const [client, db] = probed(1, 1);
    await createFactorStore(client).remove(OTHER_ID, USER_ID, 8_000, { keep: KEEP }, []);
    expect([flat(db.calls[0]?.sql ?? ""), flat(db.calls[3]?.sql ?? "")]).toEqual([
      `${PROBE}, 1 AS removable`,
      `DELETE FROM auth_factors WHERE ${TARGET} AND 1`,
    ]);
  });

  it("answers `changed`, `not-found` and `second-factor-required` from the probe and the delete", async () => {
    const outcome = async (present: number, removable: number) => {
      const removed = await createFactorStore(probed(present, removable)[0]).remove(OTHER_ID, USER_ID, 8_000, { keep: KEEP }, FLOOR);
      return removed.ok ? removed.data : removed.error.code;
    };
    expect([await outcome(1, 1), await outcome(0, 1), await outcome(1, 0)]).toEqual(["changed", "not-found", "second-factor-required"]);
  });

  it("answers from the factor's own delete, not from the codes it may have cleared", async () => {
    const [client] = clientOf((sql) => (flat(sql).startsWith(PROBE) ? [{ present: 1, removable: 1 }] : []), {
      rowsWritten: (sql) => (flat(sql).startsWith("DELETE FROM auth_factors WHERE id = ?") ? 0 : 10),
    });
    const removed = await createFactorStore(client).remove(OTHER_ID, USER_ID, 8_000, { keep: KEEP }, FLOOR);
    expect(removed.ok === false && `${removed.error.code} ${removed.error.operation}`).toBe("unavailable factors.remove");
  });

  it("keeps every session when the floor refuses the removal, and signs the others out when it lets one through", async () => {
    const removedWith = async (removable: number) => {
      const seeded = await seededSessions(USER_ID, (sql) => (sql.startsWith("INSERT INTO auth_security_events") ? removable : null));
      await createFactorStore(seeded.client).remove(OTHER_ID, USER_ID, 9_000, { keep: ACTING_SESSION }, FLOOR);
      return seeded.live();
    };
    expect([await removedWith(0), await removedWith(1)]).toEqual([
      [true, true],
      [true, false],
    ]);
  });

  it("answers `not-found` for an id or owner that is not a UUID, without a statement", async () => {
    const [client, db] = writerOf(() => 1);
    const factors = createFactorStore(client);
    const outcomes = [
      await factors.remove("nope", USER_ID, 8_000, { keep: KEEP }, FLOOR),
      await factors.remove(OTHER_ID, "nope", 8_000, { keep: KEEP }, FLOOR),
    ];
    expect({ outcomes, calls: db.calls.length }).toEqual({
      outcomes: [
        { ok: true, data: "not-found" },
        { ok: true, data: "not-found" },
      ],
      calls: 0,
    });
  });

  it("reports a failing batch as `unavailable` under its own operation name", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network lost") });
    const removed = await createFactorStore(client).remove(OTHER_ID, USER_ID, 8_000, { keep: KEEP }, FLOOR);
    expect(removed.ok === false && `${removed.error.code} ${removed.error.operation}`).toBe("unavailable factors.remove");
  });
});

describe("createFactorStore — replaceSecret", () => {
  const SECRET = new Uint8Array([5, 5, 5]) as Uint8Array<ArrayBuffer>;
  const TARGET = "id = ? AND user_id = ? AND kind = ? AND confirmed_at IS NOT NULL";

  it("swaps the secret, records the confirming step, clears the guesses, then records `factor-replaced` and revokes every other session chained behind it, in one batch", async () => {
    const [client, db] = writerOf(() => 1);
    expect(await createFactorStore(client).replaceSecret(OTHER_ID, USER_ID, SECRET, 61, 9_000, { keep: KEEP })).toEqual({ ok: true, data: true });
    const owner = convertUuidToBytes(USER_ID);
    const factor = convertUuidToBytes(OTHER_ID);
    expect(db.calls.map((call, index) => ({ sql: squashSql(call.sql), params: index === 1 ? eventParams(call.params) : call.params }))).toEqual([
      {
        sql: `UPDATE auth_factors SET secret = ?, last_counter = ?, failed_attempts = 0, failed_total = 0, locked_at = NULL, last_verified_at = ?, updated_at = ? WHERE ${TARGET}`,
        params: [SECRET, 61, 9_000, 9_000, factor, owner, "totp-app"],
      },
      {
        sql: securityEventText({ session: true, guard: "changes() > 0" }),
        params: ["event-id", owner, "factor-replaced", "totp-app", KEEP, null, 9_000],
      },
      { sql: "DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND changes() > 0", params: [owner, KEEP] },
    ]);
  });

  async function landedOnReplace(row: { readonly owner: string; readonly confirmed: boolean } | null, userId = USER_ID) {
    let changed = 0;
    const landed = { replaced: false, recorded: 0, revoked: 0 };
    const [client] = writerOf((sql, params) => {
      if (squashSql(sql).startsWith("UPDATE")) {
        const matches =
          row !== null &&
          sameBytes(params[4], convertUuidToBytes(OTHER_ID)) &&
          sameBytes(params[5], convertUuidToBytes(row.owner)) &&
          row.confirmed;
        return (changed = Number(matches));
      }
      if (squashSql(sql).startsWith("DELETE FROM auth_sessions")) {
        landed.revoked += changed > 0 ? 2 : 0;
        return (changed = changed > 0 ? 2 : 0);
      }
      landed.recorded += changed;
      return changed;
    });
    const replaced = await createFactorStore(client).replaceSecret(OTHER_ID, userId, SECRET, 61, 9_000, { keep: KEEP });
    landed.replaced = replaced.ok && replaced.data;
    return landed;
  }

  it("records one event and revokes for a confirmed row of the user's, and answers false with neither for a missing, unconfirmed or other user's row", async () => {
    expect([
      await landedOnReplace({ owner: USER_ID, confirmed: true }),
      await landedOnReplace(null),
      await landedOnReplace({ owner: USER_ID, confirmed: false }),
      await landedOnReplace({ owner: USER_ID, confirmed: true }, generateUuidv7()),
    ]).toEqual([
      { replaced: true, recorded: 1, revoked: 2 },
      { replaced: false, recorded: 0, revoked: 0 },
      { replaced: false, recorded: 0, revoked: 0 },
      { replaced: false, recorded: 0, revoked: 0 },
    ]);
  });

  it("signs every other session out once the secret is replaced, keeping the acting one, and none when no row matched", async () => {
    const replacedWith = async (matched: number) => {
      const seeded = await seededSessions(USER_ID, (sql) =>
        sql.startsWith("UPDATE auth_factors") || sql.startsWith("INSERT INTO auth_security_events") ? matched : null,
      );
      await createFactorStore(seeded.client).replaceSecret(OTHER_ID, USER_ID, SECRET, 61, 9_000, { keep: ACTING_SESSION });
      return seeded.live();
    };
    expect([await replacedWith(1), await replacedWith(0)]).toEqual([
      [true, false],
      [true, true],
    ]);
  });

  it("answers false for an id or owner that is not a UUID, without a statement", async () => {
    const [client, db] = writerOf(() => 1);
    const factors = createFactorStore(client);
    expect([
      await factors.replaceSecret("nope", USER_ID, SECRET, 61, 9_000, { keep: KEEP }),
      await factors.replaceSecret(OTHER_ID, "nope", SECRET, 61, 9_000, { keep: KEEP }),
      db.calls.length,
    ]).toEqual([{ ok: true, data: false }, { ok: true, data: false }, 0]);
  });

  it("reports a failing batch as `unavailable` under its own operation name", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network lost") });
    const replaced = await createFactorStore(client).replaceSecret(OTHER_ID, USER_ID, SECRET, 61, 9_000, { keep: KEEP });
    expect(replaced.ok === false && `${replaced.error.code} ${replaced.error.operation}`).toBe("unavailable factors.replaceSecret");
  });
});

const LOCKOUT = 900_000;
const WINDOW_ONLY: AuthGuessBudget = { maxAttempts: 2, lockoutMs: LOCKOUT, ceiling: null };
const NO_ORIGIN = { keep: null };

function sameBytes(value: unknown, bytes: Uint8Array): boolean {
  return value instanceof Uint8Array && value.length === bytes.length && value.every((byte, index) => byte === bytes[index]);
}

async function admits(spent: Promise<AuthStoreResult<AuthGuessSpent>>): Promise<boolean> {
  const outcome = await spent;
  return outcome.ok && outcome.data.factor !== null;
}

function spendingRow(): [(sql: string, params: unknown[]) => number, (sql: string, params: unknown[]) => unknown[]] {
  let failed = 0;
  let updatedAt = 0;
  return [
    (sql) => {
      if (!sql.includes("SET failed_attempts = CASE")) failed = 0;
      return 1;
    },
    (sql, params) => {
      if (!sql.includes("SET failed_attempts = CASE")) return [];
      const [maxAttempts, lockedUntil, at] = params as [number, number, number];
      if (!(failed < maxAttempts || updatedAt <= lockedUntil)) return [];
      failed = failed >= maxAttempts && updatedAt <= lockedUntil ? 1 : failed + 1;
      updatedAt = at;
      return [
        {
          id: convertUuidToBytes(OTHER_ID),
          user_id: convertUuidToBytes(USER_ID),
          kind: "totp-app",
          secret: [9, 8, 7],
          last_counter: 41,
          failed_attempts: failed,
          confirmed_at: 6_000,
          created_at: 1,
          updated_at: at,
        },
      ];
    },
  ];
}

describe("createFactorStore — the guess ceiling, against SQLite", () => {
  const CEILING = AUTH_FACTOR_GUESS_CEILING;
  const BUDGET: AuthGuessBudget = { maxAttempts: 5, lockoutMs: LOCKOUT, ceiling: CEILING };
  const SECRET = new Uint8Array([4, 5, 6]);
  const SECOND_USER = generateUuidv7();
  const ADMIN_ID = generateUuidv7();
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(USER_ID);
    await sqlite.signUp(SECOND_USER);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  const guessAt = (index: number, budget: AuthGuessBudget = BUDGET) =>
    1_000 + Math.floor(index / budget.maxAttempts) * 2 * budget.lockoutMs + (index % budget.maxAttempts);
  const windowsAfterCeiling = (windows: number) => guessAt(CEILING - 1) + windows * LOCKOUT;

  async function enrolled(userId: string, kind: "totp-app" | "recovery-code" = "totp-app", confirmedAt: number | null = 500) {
    const factor = await createFactorStore(sqlite.client).enroll({ userId, kind, secret: SECRET, confirmedAt }, 500);
    if (!factor.ok) throw new Error("enroll failed");
    return factor.data.id;
  }

  async function spendGuesses(userId: string, count: number, from = 0, budget: AuthGuessBudget = BUDGET, kind: AuthFactorKind = "totp-app") {
    const store = createFactorStore(sqlite.client);
    const totals: (number | null)[] = [];
    for (let index = from; index < from + count; index++) {
      const spent = await store.countAttempt(userId, kind, guessAt(index, budget), budget, NO_ORIGIN);
      if (!spent.ok) throw new Error("countAttempt failed");
      totals.push(spent.data.factor?.failedTotal ?? null);
    }
    return totals;
  }

  const counting = (from: number, count: number) => Array.from({ length: count }, (_, index) => from + index);

  async function lockOf(userId: string) {
    return sqlite.d1.binding
      .prepare("SELECT failed_total, locked_at FROM auth_factors WHERE user_id = ? AND kind = 'totp-app'")
      .bind(convertUuidToBytes(userId))
      .first<Record<string, unknown>>();
  }

  async function lockEvents() {
    const rows = await sqlite.d1.binding
      .prepare("SELECT user_id, factor_kind, session_id, admin_id, at FROM auth_security_events WHERE type = 'factor-locked'")
      .all<Record<string, unknown>>();
    return rows.results;
  }

  it("admits every guess up to the ceiling across windows, locks on the first refused one and holds the lock through later windows, recording one event", async () => {
    await enrolled(USER_ID);
    expect(await spendGuesses(USER_ID, CEILING)).toEqual(counting(1, CEILING));

    const store = createFactorStore(sqlite.client);
    const lockedAt = windowsAfterCeiling(1);
    expect(await store.countAttempt(USER_ID, "totp-app", lockedAt, BUDGET, NO_ORIGIN)).toEqual({
      ok: true,
      data: { factor: null, lockStarted: true },
    });
    for (const windows of [2, 11, 101]) {
      expect(await store.countAttempt(USER_ID, "totp-app", windowsAfterCeiling(windows), BUDGET, NO_ORIGIN)).toEqual({
        ok: true,
        data: { factor: null, lockStarted: false },
      });
    }
    expect(await lockOf(USER_ID)).toEqual({ failed_total: CEILING, locked_at: lockedAt });
    expect(await lockEvents()).toEqual([
      { user_id: [...convertUuidToBytes(USER_ID)], factor_kind: "totp-app", session_id: null, admin_id: null, at: lockedAt },
    ]);
  });

  it("admits the guess that reaches the ceiling and refuses the next, even with the window's own budget unspent", async () => {
    const wide: AuthGuessBudget = { maxAttempts: 20, lockoutMs: LOCKOUT, ceiling: CEILING };
    await enrolled(USER_ID);
    expect(await spendGuesses(USER_ID, CEILING, 0, wide)).toEqual(counting(1, CEILING));
    expect(await spendGuesses(USER_ID, 1, CEILING, wide)).toEqual([null]);
    expect(await lockOf(USER_ID)).toEqual({ failed_total: CEILING, locked_at: guessAt(CEILING, wide) });
  });

  it("names the acting session on the lock's event, and no session when none acted", async () => {
    await createAuthSessionStore(sqlite.client).create(
      { tokenHash: ACTING_SESSION, userId: USER_ID, signedInAt: 1, signedInWith: "email-otp" },
      null,
    );
    const session = await sqlite.d1.binding
      .prepare("SELECT id FROM auth_sessions WHERE token_hash = ?")
      .bind(ACTING_SESSION)
      .first<Uint8Array>("id");
    expect(session).toHaveLength(16);
    const cases = [
      { keep: ACTING_SESSION, sessionId: session },
      { keep: null, sessionId: null },
    ];
    const named: unknown[] = [];
    for (const { keep } of cases) {
      await sqlite.d1.binding.prepare("DELETE FROM auth_factors").run();
      await sqlite.d1.binding.prepare("DELETE FROM auth_security_events").run();
      await enrolled(USER_ID);
      await spendGuesses(USER_ID, CEILING);
      await createFactorStore(sqlite.client).countAttempt(USER_ID, "totp-app", windowsAfterCeiling(1), BUDGET, { keep });
      named.push(...(await lockEvents()).map((event) => event.session_id));
    }
    expect(named).toEqual(cases.map((entry) => entry.sessionId));
  });

  it("starts the lock once when guesses at a full count race, writing one event", async () => {
    await enrolled(USER_ID);
    await spendGuesses(USER_ID, CEILING);
    const store = createFactorStore(sqlite.client);
    const racing = await Promise.all(
      counting(1, 5).map((offset) => store.countAttempt(USER_ID, "totp-app", windowsAfterCeiling(1) + offset, BUDGET, NO_ORIGIN)),
    );
    expect(racing.map((spent) => spent.ok && spent.data.lockStarted)).toEqual([true, false, false, false, false]);
    expect(await lockEvents()).toHaveLength(1);
  });

  it("caps an unconfirmed row at the ceiling without locking it or recording an event", async () => {
    await enrolled(USER_ID, "totp-app", null);
    expect(await spendGuesses(USER_ID, CEILING)).toEqual(counting(1, CEILING));
    expect(await createFactorStore(sqlite.client).countAttempt(USER_ID, "totp-app", windowsAfterCeiling(1), BUDGET, NO_ORIGIN)).toEqual({
      ok: true,
      data: { factor: null, lockStarted: false },
    });
    expect(await lockOf(USER_ID)).toEqual({ failed_total: CEILING, locked_at: null });
    expect(await lockEvents()).toEqual([]);
  });

  async function guessEvents() {
    const listed = await sqlite.d1.binding
      .prepare(
        `SELECT user_id = ? AS owned, factor_kind, session_id IS NOT NULL AND session_id = (SELECT id FROM auth_sessions WHERE token_hash = ?) AS acting, at
         FROM auth_security_events WHERE type = 'factor-guesses'`,
      )
      .bind(convertUuidToBytes(USER_ID), ACTING_SESSION)
      .all<Record<string, unknown>>();
    return listed.results;
  }

  it("records one factor-guesses row from the acting session for an accepted code passed a count, none for its replay, and still clears the count", async () => {
    const id = await enrolled(USER_ID);
    await spendGuesses(USER_ID, 7);
    await createAuthSessionStore(sqlite.client).create(
      { tokenHash: ACTING_SESSION, userId: USER_ID, signedInAt: 1, signedInWith: "email-otp" },
      null,
    );
    const store = createFactorStore(sqlite.client);
    const at = guessAt(7);
    const accepted = await store.recordVerification(id, USER_ID, 1, at, SECRET, 6, { keep: ACTING_SESSION });
    const replayed = await store.recordVerification(id, USER_ID, 1, at + 1, SECRET, 6, { keep: ACTING_SESSION });
    const row = await sqlite.d1.binding
      .prepare("SELECT failed_total, failed_attempts, locked_at FROM auth_factors WHERE id = ?")
      .bind(convertUuidToBytes(id))
      .first<Record<string, unknown>>();
    expect({ accepted, replayed, events: await guessEvents(), row }).toEqual({
      accepted: { ok: true, data: true },
      replayed: { ok: true, data: false },
      events: [{ owned: 1, factor_kind: "totp-app", acting: 1, at }],
      row: { failed_total: 0, failed_attempts: 0, locked_at: null },
    });
  });

  it("records nothing for an accepted code passed no count", async () => {
    const id = await enrolled(USER_ID);
    await spendGuesses(USER_ID, 7);
    expect(await createFactorStore(sqlite.client).recordVerification(id, USER_ID, 1, guessAt(7), SECRET, null, NO_ORIGIN)).toEqual({
      ok: true,
      data: true,
    });
    expect(await guessEvents()).toEqual([]);
  });

  it("clears the count on an accepted code, so a further ceiling of guesses is admitted", async () => {
    const id = await enrolled(USER_ID);
    await spendGuesses(USER_ID, CEILING - 1);
    const at = windowsAfterCeiling(1);
    expect(await createFactorStore(sqlite.client).recordVerification(id, USER_ID, 1, at, SECRET, null, NO_ORIGIN)).toEqual({
      ok: true,
      data: true,
    });
    expect(await lockOf(USER_ID)).toEqual({ failed_total: 0, locked_at: null });
    expect(await spendGuesses(USER_ID, CEILING, CEILING + BUDGET.maxAttempts)).toEqual(counting(1, CEILING));
  });

  it("clears a lock when the secret is replaced, admitting the next guess", async () => {
    const id = await enrolled(USER_ID);
    await spendGuesses(USER_ID, CEILING + 1);
    const at = windowsAfterCeiling(2);
    const store = createFactorStore(sqlite.client);
    expect(await store.replaceSecret(id, USER_ID, new Uint8Array([7, 7, 7]), 1, at, NO_ORIGIN)).toEqual({ ok: true, data: true });
    expect(await lockOf(USER_ID)).toEqual({ failed_total: 0, locked_at: null });
    const next = await store.countAttempt(USER_ID, "totp-app", at + 1, BUDGET, NO_ORIGIN);
    expect(next.ok && [next.data.factor?.failedTotal, next.data.lockStarted]).toEqual([1, false]);
  });

  it("never locks under no ceiling, admitting every window's budget however many windows pass", async () => {
    const open: AuthGuessBudget = { maxAttempts: 5, lockoutMs: LOCKOUT, ceiling: null };
    await enrolled(USER_ID, "recovery-code");
    const totals = await spendGuesses(USER_ID, 3 * CEILING, 0, open, "recovery-code");
    expect(totals.every((total) => total !== null)).toBe(true);
    const row = await sqlite.d1.binding
      .prepare("SELECT locked_at FROM auth_factors WHERE kind = 'recovery-code'")
      .first<number | null>("locked_at");
    expect(row).toBeNull();
    expect(await lockEvents()).toEqual([]);
  });

  it("locks only the user whose guesses reached the ceiling", async () => {
    await enrolled(USER_ID);
    await enrolled(SECOND_USER);
    await spendGuesses(USER_ID, CEILING + 1);
    expect(await spendGuesses(SECOND_USER, 1, CEILING + 1)).toEqual([1]);
    expect(await lockOf(SECOND_USER)).toEqual({ failed_total: 1, locked_at: null });
  });

  it("leaves nothing to guess against after an administrator reset, and a fresh enrollment starts unlocked", async () => {
    await enrolled(USER_ID);
    await spendGuesses(USER_ID, CEILING + 1);
    expect(await createAdminUserStore(sqlite.client).resetFactors(USER_ID, windowsAfterCeiling(2), ADMIN_ID)).toEqual({
      ok: true,
      data: "changed",
    });
    const store = createFactorStore(sqlite.client);
    expect(await store.countAttempt(USER_ID, "totp-app", windowsAfterCeiling(3), BUDGET, NO_ORIGIN)).toEqual({
      ok: true,
      data: { factor: null, lockStarted: false },
    });
    await enrolled(USER_ID);
    const fresh = await store.countAttempt(USER_ID, "totp-app", windowsAfterCeiling(4), BUDGET, NO_ORIGIN);
    expect(fresh.ok && [fresh.data.factor?.failedTotal, fresh.data.factor?.lockedAt]).toEqual([1, null]);
  });
});
