import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { KEY_RING_KID_BYTES } from "../../crypto/keyring/ring";
import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlDecode, base64urlEncode } from "../../crypto/primitives/base64";
import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { convertBytesToUuid, convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import type { FakeD1Options } from "../../testing/types";
import { AUTH_FACTOR_GUESS_CEILING } from "../config";
import type { AuthSecondFactorKind } from "../factors/types";
import type { AuthFactorKind, AuthGuessBudget, AuthGuessSpent, AuthStoreResult, FactorStore } from "../types";
import { createAdminUserStore } from "./admin-users";
import { eventParams, securityEventText, squashSql } from "./events.fixture";
import { createFactorStore, purgeStaleTotpSecrets } from "./factors";
import { openAuthSqlite } from "./schema.fixture";
import type { AuthSqlite } from "./schema.fixture";
import { createAuthSessionStore } from "./sessions";
import { actingSession, seededSessions } from "./sessions.fixture";
import type { TotpSecretPurgeOptions } from "./types";

const DAY = 86_400_000;

const RING: KeyRing = { activeKeyId: "AAAAAAAA", keys: {} };

const REQUIRED_TOTP: TotpSecretPurgeOptions["factors"] = { offered: ["totp-app", "passkey"], mandatory: ["totp-app"] };

const fixedUserId = generateUuidv7();
const otherId = generateUuidv7();
const fixedKeep = new Uint8Array(32).fill(7);
const fixedFrame = new Uint8Array([9, 8, 7]);
const fixedKid = base64urlDecode("AAAAAAAA");
const KID_OF = `substr(secret, 1, ${KEY_RING_KID_BYTES})`;
const SEALED_ELSEWHERE =
  `SELECT id FROM auth_factors WHERE secret IS NOT NULL AND ${KID_OF} < ?` +
  ` UNION ALL SELECT id FROM auth_factors WHERE secret IS NOT NULL AND ${KID_OF} > ?`;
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
    const listed = await createFactorStore(client).listConfirmedKinds(fixedUserId, ["email-otp", "passkey", "totp-app"]);
    expect({ listed, calls: db.calls.map((call) => [squashSql(call.sql), call.params]) }).toEqual({
      listed: { ok: true, data: ["passkey"] },
      calls: [
        [
          "SELECT kind FROM auth_factors WHERE user_id = ? AND kind IN (SELECT value FROM json_each(?)) AND confirmed_at IS NOT NULL",
          [convertUuidToBytes(fixedUserId), '["email-otp","passkey","totp-app"]'],
        ],
      ],
    });
  });

  it("issues no statement at all for an empty kind list", async () => {
    const [client, db] = clientOf(() => []);
    expect(await createFactorStore(client).listConfirmedKinds(fixedUserId, [])).toEqual({ ok: true, data: [] });
    expect(db.calls).toHaveLength(0);
  });

  it("returns the enrolled factor it wrote, sealed secret included", async () => {
    const [client] = clientOf();
    const secret = new Uint8Array([1, 2, 3]);
    const enrolled = await createFactorStore(client).enroll({ userId: fixedUserId, kind: "totp-app", secret }, 5_000);
    expect(enrolled.ok && enrolled.data).toEqual({
      id: enrolled.ok ? enrolled.data.id : "",
      userId: fixedUserId,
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
        id: convertUuidToBytes(otherId),
        user_id: convertUuidToBytes(fixedUserId),
        kind: "totp-app",
        secret: [9, 8, 7],
        last_counter: 41,
        failed_attempts: 0,
        confirmed_at: 6_000,
        created_at: 1,
        updated_at: 2,
      },
    ]);
    const found = await createFactorStore(client).find(fixedUserId, "totp-app");
    expect(found.ok && found.data).toEqual({
      id: otherId,
      userId: fixedUserId,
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
        id: convertUuidToBytes(otherId),
        user_id: convertUuidToBytes(fixedUserId),
        kind: "email-otp",
        secret: null,
        last_counter: null,
        failed_attempts: 0,
        confirmed_at: null,
        created_at: 1,
        updated_at: 2,
      },
    ]);
    const found = await createFactorStore(client).find(fixedUserId, "email-otp");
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
      expect(squashSql(call.sql)).toContain(`stale.id IN (${SEALED_ELSEWHERE})`);
      expect(call.params.slice(0, 4)).toEqual(["totp-app", fixedKid, fixedKid, 1_000_000_000 - DAY]);
    }
  });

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
    await factors.recordVerification({ id: otherId, userId: fixedUserId, counter: 57, at: 4, frame: fixedFrame, guesses: null, origin: NO_ORIGIN });
    await factors.countAttempt(fixedUserId, "totp-app", 9, { maxAttempts: 5, lockoutMs: 60_000, ceiling: null }, NO_ORIGIN);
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
    await createFactorStore(client).recordVerification({
      id: otherId,
      userId: fixedUserId,
      counter: 57,
      at: 4,
      frame: fixedFrame,
      guesses: null,
      origin: NO_ORIGIN,
      resealed: secret,
    });
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0]?.sql).toContain(", secret = ?");
    expect(db.calls[0]?.sql).toContain("last_counter < ?");
    expect(db.calls[0]?.params).toContain(secret);
  });

  it("writes only to the row still holding the frame the code was checked against", async () => {
    let held: Uint8Array = fixedFrame;
    const [client, db] = writerOf((_sql, params) => (params.some((param) => sameBytes(param, held)) ? 1 : 0));
    const factors = createFactorStore(client);
    const resealed = new Uint8Array([7, 7, 7]) as Uint8Array<ArrayBuffer>;
    expect(
      await factors.recordVerification({
        id: otherId,
        userId: fixedUserId,
        counter: 57,
        at: 1,
        frame: fixedFrame,
        guesses: null,
        origin: NO_ORIGIN,
        resealed,
      }),
    ).toEqual({ ok: true, data: true });
    held = new Uint8Array([4, 4, 4]);
    expect(
      await factors.recordVerification({
        id: otherId,
        userId: fixedUserId,
        counter: 58,
        at: 2,
        frame: fixedFrame,
        guesses: null,
        origin: NO_ORIGIN,
        resealed,
      }),
    ).toEqual({ ok: true, data: false });
    expect(squashSql(db.calls[0]?.sql ?? "")).toEndWith(
      "WHERE id = ? AND user_id = ? AND secret = ? AND (last_counter IS NULL OR last_counter < ?)",
    );
    expect(db.calls[0]?.params.slice(-4)).toEqual([convertUuidToBytes(otherId), convertUuidToBytes(fixedUserId), fixedFrame, 57]);
  });

  it("records a guess count as one factor-guesses insert from the acting session behind the advance, guarded on that advance", async () => {
    const [client, db] = writerOf(() => 1);
    expect(
      await createFactorStore(client).recordVerification({
        id: otherId,
        userId: fixedUserId,
        counter: 57,
        at: 4,
        frame: fixedFrame,
        guesses: 6,
        origin: { sessionTokenHash: fixedKeep },
      }),
    ).toEqual({ ok: true, data: true });
    const [key, owner] = [convertUuidToBytes(otherId), convertUuidToBytes(fixedUserId)];
    expect({ sql: db.calls.map((call) => squashSql(call.sql)), params: eventParams(db.calls[1]?.params) }).toEqual({
      sql: [
        "UPDATE auth_factors SET last_counter = ?, failed_attempts = 0, failed_total = 0, locked_at = NULL, last_verified_at = ?, updated_at = ? " +
          "WHERE id = ? AND user_id = ? AND secret = ? AND (last_counter IS NULL OR last_counter < ?)",
        securityEventText({ kind: KIND_OF, session: true, guard: "changes() > 0" }),
      ],
      params: ["event-id", owner, "factor-guesses", key, owner, fixedKeep, null, 4],
    });
  });

  it("answers false from a counted verification whose advance wrote no row", async () => {
    const [client] = writerOf((sql) => (sql.includes("SET last_counter") ? 0 : 1));
    expect(
      await createFactorStore(client).recordVerification({
        id: otherId,
        userId: fixedUserId,
        counter: 57,
        at: 4,
        frame: fixedFrame,
        guesses: 6,
        origin: { sessionTokenHash: fixedKeep },
      }),
    ).toEqual({ ok: true, data: false });
  });

  it("writes no secret at all when none is handed to it, rather than writing null over one", async () => {
    const [client, db] = writerOf(() => 1);
    await createFactorStore(client).recordVerification({
      id: otherId,
      userId: fixedUserId,
      counter: 57,
      at: 4,
      frame: fixedFrame,
      guesses: null,
      origin: NO_ORIGIN,
    });
    expect(db.calls[0]?.sql).not.toContain(", secret = ?");
  });

  it("counts by the key id in the secret's own first bytes, so no second column can disagree", async () => {
    const [client, db] = clientOf(() => [{ held: 3 }]);
    expect(await createFactorStore(client).countSecretsNotUnder("totp-app", "AAAAAAAA")).toEqual({ ok: true, data: 3 });
    expect(squashSql(db.calls[0]?.sql ?? "")).toContain(`id IN (${SEALED_ELSEWHERE})`);
    expect(db.calls[0]?.params).toEqual(["totp-app", fixedKid, fixedKid]);
  });

  it("refuses a key id that is not the shape importAuthKeyRing derives, before any statement runs", async () => {
    const [client, db] = clientOf(() => [{ held: 0 }]);
    const refused: string[] = [];
    for (const kid of ["", "AAAA", "AAAAAAAAA", "AAAA/AAA"]) {
      refused.push(
        await createFactorStore(client)
          .countSecretsNotUnder("totp-app", kid)
          .then(
            () => `${kid}: counted`,
            (error: Error) => error.message,
          ),
      );
    }
    expect({ refused, calls: db.calls.length }).toEqual({
      refused: ["", "AAAA", "AAAAAAAAA", "AAAA/AAA"].map(
        (kid) => `countSecretsNotUnder: key id "${kid}" must be 8 base64url characters — use importAuthKeyRing to derive one`,
      ),
      calls: 0,
    });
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
    expect(
      await factors.recordVerification({
        id: otherId,
        userId: fixedUserId,
        counter: 57,
        at: 1,
        frame: fixedFrame,
        guesses: null,
        origin: NO_ORIGIN,
      }),
    ).toEqual({ ok: true, data: true });
    expect(
      await factors.recordVerification({
        id: otherId,
        userId: fixedUserId,
        counter: 57,
        at: 2,
        frame: fixedFrame,
        guesses: null,
        origin: NO_ORIGIN,
      }),
    ).toEqual({ ok: true, data: false });
    expect(
      await factors.recordVerification({
        id: otherId,
        userId: fixedUserId,
        counter: 56,
        at: 3,
        frame: fixedFrame,
        guesses: null,
        origin: NO_ORIGIN,
      }),
    ).toEqual({ ok: true, data: false });
    expect(
      await factors.recordVerification({
        id: otherId,
        userId: fixedUserId,
        counter: 58,
        at: 4,
        frame: fixedFrame,
        guesses: null,
        origin: NO_ORIGIN,
      }),
    ).toEqual({ ok: true, data: true });
    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toContain(
      "WHERE id = ? AND user_id = ? AND secret = ? AND (last_counter IS NULL OR last_counter < ?)",
    );
  });

  it("spends a guess and admits it in one statement, and clears the count on an accepted step", async () => {
    const [client, db] = writerOf(...spendingRow());
    const factors = createFactorStore(client);

    expect(await admits(factors.countAttempt(fixedUserId, "totp-app", 1, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(fixedUserId, "totp-app", 2, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(fixedUserId, "totp-app", 3, WINDOW_ONLY, NO_ORIGIN))).toBe(false);
    await factors.recordVerification({ id: otherId, userId: fixedUserId, counter: 57, at: 4, frame: fixedFrame, guesses: null, origin: NO_ORIGIN });
    expect(await admits(factors.countAttempt(fixedUserId, "totp-app", 5, WINDOW_ONLY, NO_ORIGIN))).toBe(true);

    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toContain("WHERE user_id = ? AND kind = ? AND (failed_attempts < ? OR updated_at <= ?)");
    expect(db.calls[0]?.params).toEqual([2, 1 - LOCKOUT, 1, convertUuidToBytes(fixedUserId), "totp-app", 2, 1 - LOCKOUT]);
    expect(db.calls[3]?.sql.replace(/\s+/g, " ")).toContain("SET last_counter = ?, failed_attempts = 0");
  });

  it("returns the factor the guess was spent against, through RETURNING", async () => {
    const [client, db] = writerOf(...spendingRow());
    const spent = await createFactorStore(client).countAttempt(fixedUserId, "totp-app", 1, WINDOW_ONLY, NO_ORIGIN);
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toContain("RETURNING *");
    expect(spent.ok && spent.data.factor).toEqual({
      id: otherId,
      userId: fixedUserId,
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

    expect(await admits(factors.countAttempt(fixedUserId, "totp-app", 1, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(fixedUserId, "totp-app", 2, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(fixedUserId, "totp-app", 2 + LOCKOUT - 1, WINDOW_ONLY, NO_ORIGIN))).toBe(false);
    expect(await admits(factors.countAttempt(fixedUserId, "totp-app", 2 + LOCKOUT, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(fixedUserId, "totp-app", 3 + LOCKOUT, WINDOW_ONLY, NO_ORIGIN))).toBe(true);
    expect(await admits(factors.countAttempt(fixedUserId, "totp-app", 4 + LOCKOUT, WINDOW_ONLY, NO_ORIGIN))).toBe(false);
  });
});

describe("createFactorStore — confirm", () => {
  const flat = (sql: string) => sql.replace(/\s+/g, " ").trim();

  it("confirms only an unconfirmed row, then records `factor-added` from the acting session and revokes every other session chained behind it, in one batch", async () => {
    const [client, db] = writerOf(() => 1);
    expect(
      await createFactorStore(client).confirm({ id: otherId, userId: fixedUserId, at: 9_000, origin: { sessionTokenHash: fixedKeep } }),
    ).toEqual({ ok: true, data: true });
    const owner = convertUuidToBytes(fixedUserId);
    const factor = convertUuidToBytes(otherId);
    expect(db.calls.map((call, index) => ({ sql: flat(call.sql), params: index === 1 ? eventParams(call.params) : call.params }))).toEqual([
      {
        sql: "UPDATE auth_factors SET confirmed_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND confirmed_at IS NULL AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash = ? AND user_id = ?)",
        params: [9_000, 9_000, factor, owner, fixedKeep, owner],
      },
      {
        sql: securityEventText({ kind: KIND_OF, session: true, guard: `changes() > 0 AND ${KIND_OF} != ?` }),
        params: ["event-id", owner, "factor-added", factor, owner, fixedKeep, null, 9_000, factor, owner, "passkey"],
      },
      { sql: "DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND changes() > 0", params: [owner, fixedKeep] },
    ]);
  });

  it("answers from the confirming UPDATE, so an already-confirmed row answers false", async () => {
    const [landed] = writerOf((sql) => (flat(sql).startsWith("UPDATE") ? 1 : 0));
    const [confirmedAlready] = writerOf((sql) => (flat(sql).startsWith("UPDATE") ? 0 : 1));
    expect([
      await createFactorStore(landed).confirm({ id: otherId, userId: fixedUserId, at: 9_000, origin: { sessionTokenHash: null } }),
      await createFactorStore(confirmedAlready).confirm({ id: otherId, userId: fixedUserId, at: 9_000, origin: { sessionTokenHash: null } }),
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
    await createFactorStore(client).confirm({ id: otherId, userId: fixedUserId, at: 9_000, origin: { sessionTokenHash: fixedKeep } });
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
      const seeded = await seededSessions(fixedUserId, (sql) =>
        sql.startsWith("UPDATE auth_factors") || sql.startsWith("INSERT INTO auth_security_events") ? unconfirmed : null,
      );
      await createFactorStore(seeded.client).confirm({ id: otherId, userId: fixedUserId, at: 9_000, origin: { sessionTokenHash: actingSession } });
      return seeded.live();
    };
    expect([await confirmedWith(1), await confirmedWith(0)]).toEqual([
      [true, false],
      [true, true],
    ]);
  });

  it("names no session on the event when none acted", async () => {
    const [client, db] = writerOf(() => 1);
    await createFactorStore(client).confirm({ id: otherId, userId: fixedUserId, at: 9_000, origin: { sessionTokenHash: null } });
    expect(flat(db.calls[1]?.sql ?? "")).toContain(", NULL, ?, ? WHERE changes() > 0");
  });

  it("reports a failing batch as `unavailable` under its own operation name", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network lost") });
    const confirmed = await createFactorStore(client).confirm({
      id: otherId,
      userId: fixedUserId,
      at: 9_000,
      origin: { sessionTokenHash: fixedKeep },
    });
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
  const TARGET = "id = ? AND user_id = ? AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash = ? AND user_id = ?)";
  const PROBE = `SELECT (SELECT COUNT(*) FROM auth_factors WHERE ${TARGET}) AS present`;

  function probed(present: number, removable: number): [D1Client, FakeDb] {
    return clientOf((sql) => (flat(sql).startsWith(PROBE) ? [{ present, removable }] : []), {
      rowsWritten: (sql) => (flat(sql).startsWith("DELETE FROM auth_factors WHERE id = ?") ? present * removable : 0),
    });
  }

  it("probes, then records the removal of a confirmed factor and revokes every other session only where the floor still holds, deletes it under the same guard, then the codes and the recovery-code row only where no confirmed totp-app or passkey remains, in one batch", async () => {
    const [client, db] = probed(1, 1);
    expect(
      await createFactorStore(client).remove({
        id: otherId,
        userId: fixedUserId,
        at: 8_000,
        origin: { sessionTokenHash: fixedKeep },
        floor: FLOOR,
      }),
    ).toEqual({ ok: true, data: "changed" });
    const owner = convertUuidToBytes(fixedUserId);
    const factor = convertUuidToBytes(otherId);
    const floor = '["totp-app","passkey"]';
    const remains = [owner, floor, factor];
    const target = [factor, owner, fixedKeep, owner];
    expect(db.calls.map((call, index) => ({ sql: flat(call.sql), params: index === 1 ? eventParams(call.params, 7) : call.params }))).toEqual([
      { sql: `${PROBE}, ${REMAINS} AS removable`, params: [...target, ...remains] },
      {
        sql: securityEventText({
          kind: KIND_OF,
          session: true,
          guard: `EXISTS (SELECT 1 FROM auth_factors WHERE ${TARGET} AND confirmed_at IS NOT NULL) AND ${REMAINS}`,
        }),
        params: ["event-id", owner, "factor-removed", factor, owner, fixedKeep, null, "now", ...target, ...remains],
      },
      { sql: "DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND changes() > 0", params: [owner, fixedKeep] },
      { sql: `DELETE FROM auth_factors WHERE ${TARGET} AND ${REMAINS}`, params: [...target, ...remains] },
      { sql: `DELETE FROM auth_recovery_codes WHERE user_id = ? AND NOT ${HOLDS_ANOTHER}`, params: [owner, owner, '["totp-app","passkey"]'] },
      {
        sql: `DELETE FROM auth_factors WHERE user_id = ? AND kind = ? AND NOT ${HOLDS_ANOTHER}`,
        params: [owner, "recovery-code", owner, '["totp-app","passkey"]'],
      },
    ]);
  });

  it("guards nothing under an empty floor, so a user whose second factors are all optional may remove their last", async () => {
    const [client, db] = probed(1, 1);
    await createFactorStore(client).remove({ id: otherId, userId: fixedUserId, at: 8_000, origin: { sessionTokenHash: fixedKeep }, floor: [] });
    expect([flat(db.calls[0]?.sql ?? ""), flat(db.calls[3]?.sql ?? "")]).toEqual([
      `${PROBE}, 1 AS removable`,
      `DELETE FROM auth_factors WHERE ${TARGET} AND 1`,
    ]);
  });

  it("answers `changed`, `not-found` and `second-factor-required` from the probe and the delete", async () => {
    const outcome = async (present: number, removable: number) => {
      const removed = await createFactorStore(probed(present, removable)[0]).remove({
        id: otherId,
        userId: fixedUserId,
        at: 8_000,
        origin: { sessionTokenHash: fixedKeep },
        floor: FLOOR,
      });
      return removed.ok ? removed.data : removed.error.code;
    };
    expect([await outcome(1, 1), await outcome(0, 1), await outcome(1, 0)]).toEqual(["changed", "not-found", "second-factor-required"]);
  });

  it("answers from the factor's own delete, not from the codes it may have cleared", async () => {
    const [client] = clientOf((sql) => (flat(sql).startsWith(PROBE) ? [{ present: 1, removable: 1 }] : []), {
      rowsWritten: (sql) => (flat(sql).startsWith("DELETE FROM auth_factors WHERE id = ?") ? 0 : 10),
    });
    const removed = await createFactorStore(client).remove({
      id: otherId,
      userId: fixedUserId,
      at: 8_000,
      origin: { sessionTokenHash: fixedKeep },
      floor: FLOOR,
    });
    expect(removed.ok === false && `${removed.error.code} ${removed.error.operation}`).toBe("unavailable factors.remove");
  });

  it("keeps every session when the floor refuses the removal, and signs the others out when it lets one through", async () => {
    const removedWith = async (removable: number) => {
      const seeded = await seededSessions(fixedUserId, (sql) => (sql.startsWith("INSERT INTO auth_security_events") ? removable : null));
      await createFactorStore(seeded.client).remove({
        id: otherId,
        userId: fixedUserId,
        at: 9_000,
        origin: { sessionTokenHash: actingSession },
        floor: FLOOR,
      });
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
      await factors.remove({ id: "nope", userId: fixedUserId, at: 8_000, origin: { sessionTokenHash: fixedKeep }, floor: FLOOR }),
      await factors.remove({ id: otherId, userId: "nope", at: 8_000, origin: { sessionTokenHash: fixedKeep }, floor: FLOOR }),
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
    const removed = await createFactorStore(client).remove({
      id: otherId,
      userId: fixedUserId,
      at: 8_000,
      origin: { sessionTokenHash: fixedKeep },
      floor: FLOOR,
    });
    expect(removed.ok === false && `${removed.error.code} ${removed.error.operation}`).toBe("unavailable factors.remove");
  });
});

describe("createFactorStore — replaceSecret", () => {
  const SECRET = new Uint8Array([5, 5, 5]) as Uint8Array<ArrayBuffer>;
  const TARGET =
    "id = ? AND user_id = ? AND kind = ? AND confirmed_at IS NOT NULL AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash = ? AND user_id = ?)";

  it("swaps the secret, records the confirming step, clears the guesses, then records `factor-replaced` and revokes every other session chained behind it, in one batch", async () => {
    const [client, db] = writerOf(() => 1);
    expect(
      await createFactorStore(client).replaceSecret({
        id: otherId,
        userId: fixedUserId,
        secret: SECRET,
        counter: 61,
        at: 9_000,
        origin: { sessionTokenHash: fixedKeep },
      }),
    ).toEqual({ ok: true, data: true });
    const owner = convertUuidToBytes(fixedUserId);
    const factor = convertUuidToBytes(otherId);
    expect(db.calls.map((call, index) => ({ sql: squashSql(call.sql), params: index === 1 ? eventParams(call.params) : call.params }))).toEqual([
      {
        sql: `UPDATE auth_factors SET secret = ?, last_counter = ?, failed_attempts = 0, failed_total = 0, locked_at = NULL, last_verified_at = ?, updated_at = ? WHERE ${TARGET}`,
        params: [SECRET, 61, 9_000, 9_000, factor, owner, "totp-app", fixedKeep, owner],
      },
      {
        sql: securityEventText({ session: true, guard: "changes() > 0" }),
        params: ["event-id", owner, "factor-replaced", "totp-app", fixedKeep, null, 9_000],
      },
      { sql: "DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND changes() > 0", params: [owner, fixedKeep] },
    ]);
  });

  async function landedOnReplace(row: { readonly owner: string; readonly confirmed: boolean } | null, userId = fixedUserId) {
    let changed = 0;
    const landed = { replaced: false, recorded: 0, revoked: 0 };
    const [client] = writerOf((sql, params) => {
      if (squashSql(sql).startsWith("UPDATE")) {
        const matches =
          row !== null && sameBytes(params[4], convertUuidToBytes(otherId)) && sameBytes(params[5], convertUuidToBytes(row.owner)) && row.confirmed;
        return (changed = Number(matches));
      }
      if (squashSql(sql).startsWith("DELETE FROM auth_sessions")) {
        landed.revoked += changed > 0 ? 2 : 0;
        return (changed = changed > 0 ? 2 : 0);
      }
      landed.recorded += changed;
      return changed;
    });
    const replaced = await createFactorStore(client).replaceSecret({
      id: otherId,
      userId,
      secret: SECRET,
      counter: 61,
      at: 9_000,
      origin: { sessionTokenHash: fixedKeep },
    });
    landed.replaced = replaced.ok && replaced.data;
    return landed;
  }

  it("records one event and revokes for a confirmed row of the user's, and answers false with neither for a missing, unconfirmed or other user's row", async () => {
    expect([
      await landedOnReplace({ owner: fixedUserId, confirmed: true }),
      await landedOnReplace(null),
      await landedOnReplace({ owner: fixedUserId, confirmed: false }),
      await landedOnReplace({ owner: fixedUserId, confirmed: true }, generateUuidv7()),
    ]).toEqual([
      { replaced: true, recorded: 1, revoked: 2 },
      { replaced: false, recorded: 0, revoked: 0 },
      { replaced: false, recorded: 0, revoked: 0 },
      { replaced: false, recorded: 0, revoked: 0 },
    ]);
  });

  it("signs every other session out once the secret is replaced, keeping the acting one, and none when no row matched", async () => {
    const replacedWith = async (matched: number) => {
      const seeded = await seededSessions(fixedUserId, (sql) =>
        sql.startsWith("UPDATE auth_factors") || sql.startsWith("INSERT INTO auth_security_events") ? matched : null,
      );
      await createFactorStore(seeded.client).replaceSecret({
        id: otherId,
        userId: fixedUserId,
        secret: SECRET,
        counter: 61,
        at: 9_000,
        origin: { sessionTokenHash: actingSession },
      });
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
      await factors.replaceSecret({
        id: "nope",
        userId: fixedUserId,
        secret: SECRET,
        counter: 61,
        at: 9_000,
        origin: { sessionTokenHash: fixedKeep },
      }),
      await factors.replaceSecret({ id: otherId, userId: "nope", secret: SECRET, counter: 61, at: 9_000, origin: { sessionTokenHash: fixedKeep } }),
      db.calls.length,
    ]).toEqual([{ ok: true, data: false }, { ok: true, data: false }, 0]);
  });

  it("reports a failing batch as `unavailable` under its own operation name", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network lost") });
    const replaced = await createFactorStore(client).replaceSecret({
      id: otherId,
      userId: fixedUserId,
      secret: SECRET,
      counter: 61,
      at: 9_000,
      origin: { sessionTokenHash: fixedKeep },
    });
    expect(replaced.ok === false && `${replaced.error.code} ${replaced.error.operation}`).toBe("unavailable factors.replaceSecret");
  });
});

const LOCKOUT = 900_000;
const WINDOW_ONLY: AuthGuessBudget = { maxAttempts: 2, lockoutMs: LOCKOUT, ceiling: null };
const NO_ORIGIN = { sessionTokenHash: null };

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
          id: convertUuidToBytes(otherId),
          user_id: convertUuidToBytes(fixedUserId),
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
    await sqlite.signUp(fixedUserId);
    await sqlite.signUp(SECOND_USER);
    await sqlite.signUpAdmin(ADMIN_ID);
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
    await enrolled(fixedUserId);
    expect(await spendGuesses(fixedUserId, CEILING)).toEqual(counting(1, CEILING));

    const store = createFactorStore(sqlite.client);
    const lockedAt = windowsAfterCeiling(1);
    expect(await store.countAttempt(fixedUserId, "totp-app", lockedAt, BUDGET, NO_ORIGIN)).toEqual({
      ok: true,
      data: { factor: null, lockStarted: true },
    });
    for (const windows of [2, 11, 101]) {
      expect(await store.countAttempt(fixedUserId, "totp-app", windowsAfterCeiling(windows), BUDGET, NO_ORIGIN)).toEqual({
        ok: true,
        data: { factor: null, lockStarted: false },
      });
    }
    expect(await lockOf(fixedUserId)).toEqual({ failed_total: CEILING, locked_at: lockedAt });
    expect(await lockEvents()).toEqual([
      { user_id: [...convertUuidToBytes(fixedUserId)], factor_kind: "totp-app", session_id: null, admin_id: null, at: lockedAt },
    ]);
  });

  it("admits the guess that reaches the ceiling and refuses the next, even with the window's own budget unspent", async () => {
    const wide: AuthGuessBudget = { maxAttempts: 20, lockoutMs: LOCKOUT, ceiling: CEILING };
    await enrolled(fixedUserId);
    expect(await spendGuesses(fixedUserId, CEILING, 0, wide)).toEqual(counting(1, CEILING));
    expect(await spendGuesses(fixedUserId, 1, CEILING, wide)).toEqual([null]);
    expect(await lockOf(fixedUserId)).toEqual({ failed_total: CEILING, locked_at: guessAt(CEILING, wide) });
  });

  it("names the acting session on the lock's event, and no session when none acted", async () => {
    await createAuthSessionStore(sqlite.client).create(
      { tokenHash: actingSession, userId: fixedUserId, signedInAt: 1, signedInWith: "email-otp" },
      null,
    );
    const session = await sqlite.d1.binding
      .prepare("SELECT id FROM auth_sessions WHERE token_hash = ?")
      .bind(actingSession)
      .first<Uint8Array>("id");
    expect(session).toHaveLength(16);
    const cases = [
      { sessionTokenHash: actingSession, sessionId: session },
      { sessionTokenHash: null, sessionId: null },
    ];
    const named: unknown[] = [];
    for (const { sessionTokenHash: keep } of cases) {
      await sqlite.d1.binding.prepare("DELETE FROM auth_factors").run();
      await sqlite.d1.binding.prepare("DELETE FROM auth_security_events").run();
      await enrolled(fixedUserId);
      await spendGuesses(fixedUserId, CEILING);
      await createFactorStore(sqlite.client).countAttempt(fixedUserId, "totp-app", windowsAfterCeiling(1), BUDGET, { sessionTokenHash: keep });
      named.push(...(await lockEvents()).map((event) => event.session_id));
    }
    expect(named).toEqual(cases.map((entry) => entry.sessionId));
  });

  it("starts the lock once when guesses at a full count race, writing one event", async () => {
    await enrolled(fixedUserId);
    await spendGuesses(fixedUserId, CEILING);
    const store = createFactorStore(sqlite.client);
    const racing = await Promise.all(
      counting(1, 5).map((offset) => store.countAttempt(fixedUserId, "totp-app", windowsAfterCeiling(1) + offset, BUDGET, NO_ORIGIN)),
    );
    expect(racing.map((spent) => spent.ok && spent.data.lockStarted)).toEqual([true, false, false, false, false]);
    expect(await lockEvents()).toHaveLength(1);
  });

  it("caps an unconfirmed row at the ceiling without locking it or recording an event", async () => {
    await enrolled(fixedUserId, "totp-app", null);
    expect(await spendGuesses(fixedUserId, CEILING)).toEqual(counting(1, CEILING));
    expect(await createFactorStore(sqlite.client).countAttempt(fixedUserId, "totp-app", windowsAfterCeiling(1), BUDGET, NO_ORIGIN)).toEqual({
      ok: true,
      data: { factor: null, lockStarted: false },
    });
    expect(await lockOf(fixedUserId)).toEqual({ failed_total: CEILING, locked_at: null });
    expect(await lockEvents()).toEqual([]);
  });

  async function guessEvents() {
    const listed = await sqlite.d1.binding
      .prepare(
        `SELECT user_id = ? AS owned, factor_kind, session_id IS NOT NULL AND session_id = (SELECT id FROM auth_sessions WHERE token_hash = ?) AS acting, at
         FROM auth_security_events WHERE type = 'factor-guesses'`,
      )
      .bind(convertUuidToBytes(fixedUserId), actingSession)
      .all<Record<string, unknown>>();
    return listed.results;
  }

  it("records one factor-guesses row from the acting session for an accepted code passed a count, none for its replay, and still clears the count", async () => {
    const id = await enrolled(fixedUserId);
    await spendGuesses(fixedUserId, 7);
    await createAuthSessionStore(sqlite.client).create(
      { tokenHash: actingSession, userId: fixedUserId, signedInAt: 1, signedInWith: "email-otp" },
      null,
    );
    const store = createFactorStore(sqlite.client);
    const at = guessAt(7);
    const accepted = await store.recordVerification({
      id,
      userId: fixedUserId,
      counter: 1,
      at,
      frame: SECRET,
      guesses: 6,
      origin: { sessionTokenHash: actingSession },
    });
    const replayed = await store.recordVerification({
      id,
      userId: fixedUserId,
      counter: 1,
      at: at + 1,
      frame: SECRET,
      guesses: 6,
      origin: { sessionTokenHash: actingSession },
    });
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
    const id = await enrolled(fixedUserId);
    await spendGuesses(fixedUserId, 7);
    expect(
      await createFactorStore(sqlite.client).recordVerification({
        id,
        userId: fixedUserId,
        counter: 1,
        at: guessAt(7),
        frame: SECRET,
        guesses: null,
        origin: NO_ORIGIN,
      }),
    ).toEqual({ ok: true, data: true });
    expect(await guessEvents()).toEqual([]);
  });

  it("clears the count on an accepted code, so a further ceiling of guesses is admitted", async () => {
    const id = await enrolled(fixedUserId);
    await spendGuesses(fixedUserId, CEILING - 1);
    const at = windowsAfterCeiling(1);
    expect(
      await createFactorStore(sqlite.client).recordVerification({
        id,
        userId: fixedUserId,
        counter: 1,
        at,
        frame: SECRET,
        guesses: null,
        origin: NO_ORIGIN,
      }),
    ).toEqual({ ok: true, data: true });
    expect(await lockOf(fixedUserId)).toEqual({ failed_total: 0, locked_at: null });
    expect(await spendGuesses(fixedUserId, CEILING, CEILING + BUDGET.maxAttempts)).toEqual(counting(1, CEILING));
  });

  it("clears a lock when the secret is replaced, admitting the next guess", async () => {
    const id = await enrolled(fixedUserId);
    await spendGuesses(fixedUserId, CEILING + 1);
    const at = windowsAfterCeiling(2);
    const store = createFactorStore(sqlite.client);
    expect(await store.replaceSecret({ id, userId: fixedUserId, secret: new Uint8Array([7, 7, 7]), counter: 1, at, origin: NO_ORIGIN })).toEqual({
      ok: true,
      data: true,
    });
    expect(await lockOf(fixedUserId)).toEqual({ failed_total: 0, locked_at: null });
    const next = await store.countAttempt(fixedUserId, "totp-app", at + 1, BUDGET, NO_ORIGIN);
    expect(next.ok && [next.data.factor?.failedTotal, next.data.lockStarted]).toEqual([1, false]);
  });

  it("never locks under no ceiling, admitting every window's budget however many windows pass", async () => {
    const open: AuthGuessBudget = { maxAttempts: 5, lockoutMs: LOCKOUT, ceiling: null };
    await enrolled(fixedUserId, "recovery-code");
    const totals = await spendGuesses(fixedUserId, 3 * CEILING, 0, open, "recovery-code");
    expect(totals.every((total) => total !== null)).toBe(true);
    const next = await createFactorStore(sqlite.client).countAttempt(fixedUserId, "recovery-code", guessAt(3 * CEILING, open), open, NO_ORIGIN);
    expect(next.ok && next.data.lockStarted).toBe(false);
    const row = await sqlite.d1.binding
      .prepare("SELECT locked_at FROM auth_factors WHERE kind = 'recovery-code'")
      .first<number | null>("locked_at");
    expect(row).toBeNull();
    expect(await lockEvents()).toEqual([]);
  });

  it("locks only the user whose guesses reached the ceiling", async () => {
    await enrolled(fixedUserId);
    await enrolled(SECOND_USER);
    await spendGuesses(fixedUserId, CEILING + 1);
    expect(await spendGuesses(SECOND_USER, 1, CEILING + 1)).toEqual([1]);
    expect(await lockOf(SECOND_USER)).toEqual({ failed_total: 1, locked_at: null });
  });

  it("answers the enrollment with the confirmation it stored, or none", async () => {
    const store = createFactorStore(sqlite.client);
    const answers = [];
    for (const [kind, confirmedAt] of [
      ["totp-app", 700],
      ["recovery-code", undefined],
    ] as const) {
      const written = await store.enroll({ userId: fixedUserId, kind, ...(confirmedAt === undefined ? {} : { confirmedAt }) }, 700);
      const stored = await store.find(fixedUserId, kind);
      answers.push([written.ok && written.data.confirmedAt, stored.ok && stored.data?.confirmedAt]);
    }
    expect(answers).toEqual([
      [700, 700],
      [null, null],
    ]);
  });

  it("locks only the acting user's factor where another user's stands at the ceiling too", async () => {
    for (const userId of [fixedUserId, SECOND_USER]) {
      await enrolled(userId);
      await spendGuesses(userId, CEILING);
    }
    await spendGuesses(fixedUserId, 1, CEILING);
    expect([await lockOf(fixedUserId), await lockOf(SECOND_USER)]).toEqual([
      { failed_total: CEILING, locked_at: guessAt(CEILING) },
      { failed_total: CEILING, locked_at: null },
    ]);
  });

  it("answers a guess against a row it cannot read as unavailable, never as no factor", async () => {
    await enrolled(fixedUserId);
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET id = X'00'").run();
    const counted = await createFactorStore(sqlite.client).countAttempt(fixedUserId, "totp-app", guessAt(0), BUDGET, NO_ORIGIN);
    expect(counted.ok ? counted.data : [counted.error.code, counted.error.operation]).toEqual(["unavailable", "factors.countAttempt"]);
  });

  it("accepts no guess against a locked factor whose count stands under the ceiling", async () => {
    await enrolled(fixedUserId);
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_total = 3, locked_at = 900").run();
    expect(await spendGuesses(fixedUserId, 1)).toEqual([null]);
    expect(await lockOf(fixedUserId)).toEqual({ failed_total: 3, locked_at: 900 });
  });

  it("leaves nothing to guess against after an administrator reset, and a fresh enrollment starts unlocked", async () => {
    await enrolled(fixedUserId);
    await spendGuesses(fixedUserId, CEILING + 1);
    expect(await createAdminUserStore(sqlite.client).resetFactors({ id: fixedUserId, at: windowsAfterCeiling(2), adminId: ADMIN_ID })).toEqual({
      ok: true,
      data: "changed",
    });
    const store = createFactorStore(sqlite.client);
    expect(await store.countAttempt(fixedUserId, "totp-app", windowsAfterCeiling(3), BUDGET, NO_ORIGIN)).toEqual({
      ok: true,
      data: { factor: null, lockStarted: false },
    });
    await enrolled(fixedUserId);
    const fresh = await store.countAttempt(fixedUserId, "totp-app", windowsAfterCeiling(4), BUDGET, NO_ORIGIN);
    expect(fresh.ok && [fresh.data.factor?.failedTotal, fresh.data.factor?.lockedAt]).toEqual([1, null]);
  });
});

describe("FactorStore writes naming a factor and its owner", () => {
  it("each take one named object, so a call swapping the factor and its owner or the step and the time does not type-check", () => {
    type Arity = [
      Parameters<FactorStore["recordVerification"]>["length"],
      Parameters<FactorStore["confirm"]>["length"],
      Parameters<FactorStore["replaceSecret"]>["length"],
      Parameters<FactorStore["remove"]>["length"],
    ];
    const arity: Arity = [1, 1, 1, 1];
    expect(arity).toEqual([1, 1, 1, 1]);
  });
});

describe("the secrets sealed under another key — against SQLite", () => {
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  it("counts and purges a frame whose key id sorts below or above the active one, and neither the active key's nor a row without a secret", async () => {
    const active = base64urlEncode(new Uint8Array(KEY_RING_KID_BYTES).fill(5));
    const store = createFactorStore(sqlite.client);
    const owners: Record<string, string> = {};
    for (const [name, fill] of [
      ["below", 4],
      ["active", 5],
      ["above", 6],
      ["secretless", null],
    ] as const) {
      const userId = generateUuidv7();
      owners[userId] = name;
      await sqlite.signUp(userId);
      const secret = fill === null ? null : new Uint8Array(40).fill(9).fill(fill, 0, KEY_RING_KID_BYTES);
      expect((await store.enroll({ userId, kind: "totp-app", secret }, 0)).ok).toBe(true);
    }
    const counted = await store.countSecretsNotUnder("totp-app", active);
    const purged = await purgeStaleTotpSecrets(sqlite.client, 2 * DAY, {
      keys: { activeKeyId: active, keys: {} },
      idleForMs: DAY,
      factors: REQUIRED_TOTP,
    });
    const left = await sqlite.d1.binding.prepare("SELECT user_id FROM auth_factors").all<{ user_id: ArrayBuffer }>();
    expect({ counted, purged, left: left.results.map((row) => owners[convertBytesToUuid(new Uint8Array(row.user_id))]).sort() }).toEqual({
      counted: { ok: true, data: 2 },
      purged: { ok: true, data: { purged: 2, kept: 0 } },
      left: ["active", "secretless"],
    });
  });
});
