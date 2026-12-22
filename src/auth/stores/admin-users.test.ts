import { afterAll, beforeAll, describe, expect, it } from "bun:test";

import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import type { FakeD1Options } from "../../testing/types";
import { AUTH_OTP_GUESS_CEILING } from "../config";
import type { AdminUserStore } from "../types";
import { createAdminUserStore } from "./admin-users";
import { eventParams, securityEventText, squashSql } from "./events.fixture";
import { openAuthSqlite } from "./schema.fixture";
import type { AuthSqlite } from "./schema.fixture";

const fixedUserId = generateUuidv7();
const otherId = generateUuidv7();
const fixedAdminId = generateUuidv7();
const GUARD = "(is_admin = 0 OR deactivated_at IS NOT NULL OR (SELECT COUNT(*) FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL) > 1)";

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

function batchesOf(db: FakeDb): string[][] {
  const batches: string[][] = [];
  const batch = db.batch;
  db.batch = (statements) => {
    batches.push(statements.map((statement) => squashSql((statement as unknown as { sql: string }).sql)));
    return batch(statements);
  };
  return batches;
}

function removerOf(deleted: number): [D1Client, FakeDb] {
  return clientOf((sql) => (sql.includes("AS present") ? [{ present: 1, removable: 1 }] : []), {
    rowsWritten: (sql) => (sql.includes("DELETE FROM auth_users") ? deleted : 0),
  });
}

function userRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: convertUuidToBytes(fixedUserId),
    email: "Aurora@Example.test",
    email_key: "aurora@example.test",
    email_verified_at: null,
    webauthn_id: null,
    is_admin: 0,
    deactivated_at: null,
    created_at: 1_000,
    updated_at: 2_000,
    ...overrides,
  };
}

describe("createAdminUserStore", () => {
  it("pages newest-first off the time-ordered primary key, with no created_at index", async () => {
    const [client, db] = clientOf(() => []);
    await createAdminUserStore(client).list({ limit: 10, after: otherId });
    expect(db.calls[0]?.sql).toContain("ORDER BY id DESC");
    expect(db.calls[0]?.sql).not.toContain("created_at");
    expect(db.calls[0]?.params).toEqual([convertUuidToBytes(otherId), 10]);
  });

  it("counts admins in one statement", async () => {
    const [client, db] = clientOf(() => [{ total: 2 }]);
    expect(await createAdminUserStore(client).countAdmins()).toEqual({ ok: true, data: 2 });
    expect(db.calls).toHaveLength(1);
  });

  it("counts only admins who could still sign in, so it agrees with the guard behind the writes", async () => {
    const [client, db] = clientOf(() => [{ total: 1 }]);
    await createAdminUserStore(client).countAdmins();
    expect(db.calls[0]?.sql).toContain("is_admin = 1 AND deactivated_at IS NULL");
  });

  it("reports zero admins when the count query returns no row", async () => {
    const [client] = clientOf(() => []);
    expect(await createAdminUserStore(client).countAdmins()).toEqual({ ok: true, data: 0 });
  });

  it("deletes only the user in one batch beside its probe, leaving the children to the schema's cascade", async () => {
    const [client, db] = removerOf(1);
    const batches = batchesOf(db);
    expect(await createAdminUserStore(client).remove(fixedUserId)).toEqual({ ok: true, data: "changed" });
    expect(batches.map((batch) => batch.map((statement) => /^(SELECT|DELETE FROM \w+)/.exec(statement)?.[1]))).toEqual([
      ["SELECT", "DELETE FROM auth_users"],
    ]);
  });

  it("searches on the normalized key, so one mixed-case spelling of a mailbox matches", async () => {
    const [client, db] = clientOf(() => [userRow()]);
    const found = await createAdminUserStore(client).search("  AURORA@Example.TEST ");
    expect(found.ok && found.data.map((user) => user.emailKey)).toEqual(["aurora@example.test"]);
    expect(db.calls[0]?.sql).toContain("email_key >= ? AND email_key < ?");
    expect(db.calls[0]?.params).toEqual(["aurora@example.test", "aurora@example.tesu", 50]);
  });

  it("bounds the search to keys starting with the term, so a mid-address substring is outside the range", async () => {
    const [client, db] = clientOf(() => []);
    await createAdminUserStore(client).search("aurora");
    expect(db.calls[0]?.params).toEqual(["aurora", "aurorb", 50]);
  });

  it("treats `%` and `_` as literal characters", async () => {
    const [client, db] = clientOf(() => []);
    await createAdminUserStore(client).search("100%_a");
    expect(db.calls[0]?.params).toEqual(["100%_a", "100%_b", 50]);
    expect(db.calls[0]?.sql).not.toContain("LIKE");
  });

  it("carries past U+10FFFF into the code point before it", async () => {
    const [client, db] = clientOf(() => []);
    await createAdminUserStore(client).search("a\u{10FFFF}");
    expect(db.calls[0]?.params).toEqual(["a\u{10FFFF}", "b", 50]);
  });

  it("steps over the surrogate gap from U+D7FF to U+E000", async () => {
    const [client, db] = clientOf(() => []);
    await createAdminUserStore(client).search("\u{D7FF}");
    expect(db.calls[0]?.params).toEqual(["\u{D7FF}", "\u{E000}", 50]);
  });

  it("drops the upper bound for an empty term, which every key starts with", async () => {
    const [client, db] = clientOf(() => []);
    await createAdminUserStore(client).search("");
    expect(db.calls[0]?.sql).toContain("WHERE email_key >= ? ORDER BY email_key LIMIT");
    expect(db.calls[0]?.params).toEqual(["", 50]);
  });

  it("keeps the range under a cursor, paging past the last email key shown in key order", async () => {
    const [client, db] = clientOf(() => []);
    await createAdminUserStore(client).search("ada", { after: "ada@example.test" });
    expect(db.calls[0]?.sql).toContain("email_key >= ? AND email_key < ? AND email_key > ? ORDER BY email_key LIMIT ?");
    expect(db.calls[0]?.params).toEqual(["ada", "adb", "ada@example.test", 50]);
  });
});

describe("createAdminUserStore — resetFactors", () => {
  const flat = (sql: string) => sql.replace(/\s+/g, " ").trim();

  function resetterOf(present: number): [D1Client, FakeDb] {
    return clientOf((sql) => (sql.includes("AS present") ? [{ present }] : []), { rowsWritten: () => 1 });
  }

  it("probes, records the reset under the acting admin, deletes every credential, factor and recovery code, clears the email-code lock, revokes the access tokens, and deletes the sessions, in one batch", async () => {
    const [client, db] = resetterOf(1);
    expect(await createAdminUserStore(client).resetFactors({ id: fixedUserId, at: 9_000, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "changed",
    });
    const key = convertUuidToBytes(fixedUserId);
    expect(db.calls.map((call, index) => ({ sql: flat(call.sql), params: index === 1 ? eventParams(call.params) : call.params }))).toEqual([
      { sql: "SELECT COUNT(*) AS present FROM auth_users WHERE id = ?", params: [key] },
      {
        sql: securityEventText({ guard: "EXISTS (SELECT 1 FROM auth_users WHERE id = ?)" }),
        params: ["event-id", key, "factors-reset", null, convertUuidToBytes(fixedAdminId), 9_000, key],
      },
      { sql: "DELETE FROM auth_credentials WHERE user_id = ?", params: [key] },
      { sql: "DELETE FROM auth_factors WHERE user_id = ?", params: [key] },
      { sql: "DELETE FROM auth_recovery_codes WHERE user_id = ?", params: [key] },
      { sql: "UPDATE auth_otp_budget SET failed_total = 0, locked_at = NULL WHERE user_id = ?", params: [key] },
      { sql: "UPDATE auth_access_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", params: [9_000, key] },
      { sql: "DELETE FROM auth_sessions WHERE user_id = ?", params: [key] },
    ]);
  });

  it("leaves the identity links and one-time codes alone, touching the email-code budget only to clear its lock", async () => {
    const [client, db] = resetterOf(1);
    await createAdminUserStore(client).resetFactors({ id: fixedUserId, at: 9_000, adminId: fixedAdminId });
    const touched = db.calls.filter((call) => /(?:FROM|UPDATE) (auth_identity_links|auth_otp_state|auth_otp_budget)\b/.test(call.sql));
    expect(touched.map((call) => flat(call.sql))).toEqual(["UPDATE auth_otp_budget SET failed_total = 0, locked_at = NULL WHERE user_id = ?"]);
  });

  it("answers `not-found` when the probe finds no such user", async () => {
    const [client] = resetterOf(0);
    expect(await createAdminUserStore(client).resetFactors({ id: fixedUserId, at: 9_000, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "not-found",
    });
  });

  it("answers `not-found` for an id that is not a UUID, without a statement", async () => {
    const [client, db] = resetterOf(1);
    expect({
      outcome: await createAdminUserStore(client).resetFactors({ id: "nope", at: 9_000, adminId: fixedAdminId }),
      calls: db.calls.length,
    }).toEqual({ outcome: { ok: true, data: "not-found" }, calls: 0 });
  });

  it("reports a failing batch as `unavailable` under its own operation name", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network lost") });
    const outcome = await createAdminUserStore(client).resetFactors({ id: fixedUserId, at: 9_000, adminId: fixedAdminId });
    expect(outcome.ok === false && `${outcome.error.code} ${outcome.error.operation}`).toBe("unavailable adminUsers.resetFactors");
  });
});

describe("createAdminUserStore — clearLocks", () => {
  const LOCKED =
    "(EXISTS (SELECT 1 FROM auth_factors WHERE user_id = ? AND locked_at IS NOT NULL) OR EXISTS (SELECT 1 FROM auth_otp_budget WHERE user_id = ? AND (locked_at IS NOT NULL OR failed_total >= ?)))";

  function clearerOf(present: number, recorded: number): [D1Client, FakeDb] {
    return clientOf((sql) => (sql.includes("AS present") ? [{ present }] : []), {
      rowsWritten: (sql) => (sql.includes("INSERT INTO auth_security_events") ? recorded : 1),
    });
  }

  it("probes, records guarded on a locked row, then clears only locked rows, in that order", async () => {
    const [client, db] = clearerOf(1, 1);
    expect(await createAdminUserStore(client).clearLocks({ id: fixedUserId, at: 9_000, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "changed",
    });
    const key = convertUuidToBytes(fixedUserId);
    expect(db.calls.map((call, index) => ({ sql: squashSql(call.sql), params: index === 1 ? eventParams(call.params) : call.params }))).toEqual([
      { sql: "SELECT COUNT(*) AS present FROM auth_users WHERE id = ?", params: [key] },
      {
        sql: securityEventText({ guard: LOCKED }),
        params: ["event-id", key, "locks-cleared", null, convertUuidToBytes(fixedAdminId), 9_000, key, key, AUTH_OTP_GUESS_CEILING],
      },
      { sql: "UPDATE auth_factors SET failed_total = 0, locked_at = NULL WHERE user_id = ? AND locked_at IS NOT NULL", params: [key] },
      {
        sql: "UPDATE auth_otp_budget SET failed_total = 0, locked_at = NULL WHERE user_id = ? AND (locked_at IS NOT NULL OR failed_total >= ?)",
        params: [key, AUTH_OTP_GUESS_CEILING],
      },
    ]);
  });

  it("answers `unchanged` when the guarded event wrote no row, and `not-found` when the probe finds no such user", async () => {
    const [unlocked] = clearerOf(1, 0);
    const [absent] = clearerOf(0, 0);
    expect({
      unlocked: await createAdminUserStore(unlocked).clearLocks({ id: fixedUserId, at: 9_000, adminId: fixedAdminId }),
      absent: await createAdminUserStore(absent).clearLocks({ id: fixedUserId, at: 9_000, adminId: fixedAdminId }),
    }).toEqual({ unlocked: { ok: true, data: "unchanged" }, absent: { ok: true, data: "not-found" } });
  });

  it("answers `not-found` for an id or an acting admin that is not a UUID, without a statement", async () => {
    const [client, db] = clearerOf(1, 1);
    const admins = createAdminUserStore(client);
    expect({
      user: await admins.clearLocks({ id: "nope", at: 9_000, adminId: fixedAdminId }),
      admin: await admins.clearLocks({ id: fixedUserId, at: 9_000, adminId: "nope" }),
      calls: db.calls.length,
    }).toEqual({ user: { ok: true, data: "not-found" }, admin: { ok: true, data: "not-found" }, calls: 0 });
  });

  it("reports a failing batch as `unavailable` under its own operation name", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network lost") });
    const outcome = await createAdminUserStore(client).clearLocks({ id: fixedUserId, at: 9_000, adminId: fixedAdminId });
    expect(outcome.ok === false && `${outcome.error.code} ${outcome.error.operation}`).toBe("unavailable adminUsers.clearLocks");
  });
});

describe("createAdminUserStore — the sessions and access tokens a deactivation ends", () => {
  it("records the deactivation under the acting admin directly after the state change, then deletes the user's sessions and revokes their access tokens, in one batch", async () => {
    const [client, db] = writerOf(() => 1);
    const batches = batchesOf(db);
    expect(await createAdminUserStore(client).setDeactivated({ id: fixedUserId, deactivated: true, at: 9_000, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "changed",
    });
    const key = convertUuidToBytes(fixedUserId);
    expect({ batches, event: eventParams(db.calls[1]?.params), deleted: db.calls[2]?.params, revoked: db.calls[3]?.params }).toEqual({
      batches: [
        [
          `UPDATE auth_users SET deactivated_at = ?, updated_at = ? WHERE id = ? AND deactivated_at IS NULL AND ${GUARD}`,
          securityEventText({ guard: "changes() > 0" }),
          "DELETE FROM auth_sessions WHERE user_id = ? AND user_id IN (SELECT id FROM auth_users WHERE id = ? AND deactivated_at IS NOT NULL)",
          "UPDATE auth_access_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND user_id IN (SELECT id FROM auth_users WHERE id = ? AND deactivated_at IS NOT NULL)",
        ],
      ],
      event: ["event-id", key, "account-deactivated", null, convertUuidToBytes(fixedAdminId), 9_000],
      deleted: [key, key],
      revoked: [9_000, key, key],
    });
  });

  it("records the reactivation under the acting admin directly after the state change, in one batch that ends no session", async () => {
    const [client, db] = writerOf(() => 1);
    const batches = batchesOf(db);
    expect(await createAdminUserStore(client).setDeactivated({ id: fixedUserId, deactivated: false, at: 9_000, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "changed",
    });
    expect({ batches, event: eventParams(db.calls[1]?.params) }).toEqual({
      batches: [
        [
          "UPDATE auth_users SET deactivated_at = NULL, updated_at = ? WHERE id = ? AND deactivated_at IS NOT NULL",
          securityEventText({ guard: "changes() > 0" }),
        ],
      ],
      event: ["event-id", convertUuidToBytes(fixedUserId), "account-reactivated", null, convertUuidToBytes(fixedAdminId), 9_000],
    });
  });

  it("matches only an account not already in the asked-for state, so a no-op changes no row, records no event and answers `unchanged`", async () => {
    let changed = 0;
    let recorded = 0;
    const [client, db] = writerOf(
      (sql) => {
        if (!sql.includes("auth_security_events")) return (changed = 0);
        const lands = Number(!sql.includes("changes() > 0") || changed > 0);
        recorded += lands;
        return lands;
      },
      (sql) => (sql.includes("AS held") ? [{ held: 1 }] : []),
    );
    const admins = createAdminUserStore(client);
    expect({
      outcomes: [
        await admins.setDeactivated({ id: fixedUserId, deactivated: true, at: 9_000, adminId: fixedAdminId }),
        await admins.setDeactivated({ id: fixedUserId, deactivated: false, at: 9_000, adminId: fixedAdminId }),
        await admins.setAdmin({ id: fixedUserId, isAdmin: true, at: 9_000, adminId: fixedAdminId }),
        await admins.setAdmin({ id: fixedUserId, isAdmin: false, at: 9_000, adminId: fixedAdminId }),
      ].map((outcome) => outcome.ok && outcome.data),
      recorded,
    }).toEqual({ outcomes: ["unchanged", "unchanged", "unchanged", "unchanged"], recorded: 0 });
    expect(db.calls.filter((call) => call.sql.startsWith("UPDATE auth_users")).map((call) => squashSql(call.sql))).toEqual([
      `UPDATE auth_users SET deactivated_at = ?, updated_at = ? WHERE id = ? AND deactivated_at IS NULL AND ${GUARD}`,
      "UPDATE auth_users SET deactivated_at = NULL, updated_at = ? WHERE id = ? AND deactivated_at IS NOT NULL",
      "UPDATE auth_users SET is_admin = 1, updated_at = ? WHERE id = ? AND is_admin = 0",
      `UPDATE auth_users SET is_admin = 0, updated_at = ? WHERE id = ? AND is_admin = 1 AND ${GUARD}`,
    ]);
  });

  it("reads whether a declined write found the state already held, asking the question its own direction asks", async () => {
    const [client, db] = writerOf(
      () => 0,
      () => [{ held: 0 }],
    );
    const admins = createAdminUserStore(client);
    await admins.setDeactivated({ id: fixedUserId, deactivated: true, at: 1, adminId: fixedAdminId });
    await admins.setDeactivated({ id: fixedUserId, deactivated: false, at: 1, adminId: fixedAdminId });
    await admins.setAdmin({ id: fixedUserId, isAdmin: true, at: 1, adminId: fixedAdminId });
    await admins.setAdmin({ id: fixedUserId, isAdmin: false, at: 1, adminId: fixedAdminId });
    expect(db.calls.filter((call) => call.sql.startsWith("SELECT")).map((call) => squashSql(call.sql))).toEqual([
      "SELECT (deactivated_at IS NOT NULL) AS held FROM auth_users WHERE id = ? LIMIT 1",
      "SELECT (deactivated_at IS NULL) AS held FROM auth_users WHERE id = ? LIMIT 1",
      "SELECT (is_admin = 1) AS held FROM auth_users WHERE id = ? LIMIT 1",
      "SELECT (is_admin = 0) AS held FROM auth_users WHERE id = ? LIMIT 1",
    ]);
  });

  it("tells a refused deactivation from one already in place, reading the row only once the guarded write has declined", async () => {
    const outcomeWith = async (row: Record<string, unknown> | null) => {
      const [client] = writerOf(
        () => 0,
        () => (row === null ? [] : [row]),
      );
      return createAdminUserStore(client).setDeactivated({ id: fixedUserId, deactivated: true, at: 9_000, adminId: fixedAdminId });
    };
    expect([await outcomeWith({ held: 0 }), await outcomeWith({ held: 1 }), await outcomeWith(null)]).toEqual([
      { ok: true, data: "last-admin-deactivate" },
      { ok: true, data: "unchanged" },
      { ok: true, data: "not-found" },
    ]);
  });

  it("reads the outcome off the deactivating statement, not off how many sessions went", async () => {
    const [none] = writerOf((sql) => (sql.startsWith("UPDATE") ? 1 : 0));
    const [refused] = writerOf(
      (sql) => (sql.startsWith("DELETE") ? 3 : 0),
      () => [{ held: 0 }],
    );
    expect([
      await createAdminUserStore(none).setDeactivated({ id: fixedUserId, deactivated: true, at: 9_000, adminId: fixedAdminId }),
      await createAdminUserStore(refused).setDeactivated({ id: fixedUserId, deactivated: true, at: 9_000, adminId: fixedAdminId }),
    ]).toEqual([
      { ok: true, data: "changed" },
      { ok: true, data: "last-admin-deactivate" },
    ]);
  });

  it("issues no session statement on reactivation, so nothing a deactivation ended comes back", async () => {
    const [client, db] = writerOf(() => 1);
    await createAdminUserStore(client).setDeactivated({ id: fixedUserId, deactivated: false, at: 9_000, adminId: fixedAdminId });
    expect(db.calls.filter((call) => call.sql.includes("auth_sessions"))).toEqual([]);
  });

  it("reports a failing deactivation batch as `unavailable` under its own operation name", async () => {
    const [client] = clientOf(undefined, { failOn: () => new Error("D1_ERROR: network connection lost") });
    const outcome = await createAdminUserStore(client).setDeactivated({ id: fixedUserId, deactivated: true, at: 9_000, adminId: fixedAdminId });
    expect(!outcome.ok && [outcome.error.code, outcome.error.operation]).toEqual(["unavailable", "adminUsers.setDeactivated"]);
  });
});

describe("createAdminUserStore — the last-admin guard", () => {
  it("carries the guard in the demoting statement's own WHERE, never in a read before it", async () => {
    const [client, db] = clientOf(() => [userRow({ is_admin: 1 })]);
    expect(await createAdminUserStore(client).setAdmin({ id: fixedUserId, isAdmin: false, at: 9_000, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "last-admin-demote",
    });
    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toBe(
      `UPDATE auth_users SET is_admin = 0, updated_at = ? WHERE id = ? AND is_admin = 1 AND ${GUARD}`,
    );
  });

  it("refuses to deactivate the last admin, under a reason of its own", async () => {
    const [client, db] = clientOf(() => [userRow({ is_admin: 1 })]);
    expect(await createAdminUserStore(client).setDeactivated({ id: fixedUserId, deactivated: true, at: 9_000, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "last-admin-deactivate",
    });
    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toBe(
      `UPDATE auth_users SET deactivated_at = ?, updated_at = ? WHERE id = ? AND deactivated_at IS NULL AND ${GUARD}`,
    );
  });

  it("reactivates without the guard, because restoring an admin cannot leave a deployment with none", async () => {
    const [client, db] = writerOf(() => 1);
    expect(await createAdminUserStore(client).setDeactivated({ id: fixedUserId, deactivated: false, at: 9_000, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "changed",
    });
    expect(db.calls[0]?.sql).toContain("deactivated_at = NULL");
    expect(db.calls[0]?.sql).not.toContain("COUNT(*)");
  });

  it("exempts a deactivated admin from every guarded write, since one who cannot sign in cannot be the last standing", async () => {
    const [client, db] = writerOf(() => 1);
    const admins = createAdminUserStore(client);
    await admins.setAdmin({ id: fixedUserId, isAdmin: false, at: 1, adminId: fixedAdminId });
    await admins.setDeactivated({ id: fixedUserId, deactivated: true, at: 1, adminId: fixedAdminId });
    const writes = db.calls.filter((call) => call.sql.startsWith("UPDATE auth_users"));
    expect(writes).toHaveLength(2);
    for (const call of writes) expect(call.sql.replace(/\s+/g, " ")).toContain(GUARD);
  });

  it("refuses to delete the last admin, under a third reason, through the one guarded delete", async () => {
    const [client, db] = clientOf((sql) => (sql.includes("AS present") ? [{ present: 1, removable: 0 }] : []));
    expect(await createAdminUserStore(client).remove(fixedUserId)).toEqual({ ok: true, data: "last-admin-delete" });
    const deletes = db.calls.filter((call) => call.sql.includes("DELETE FROM"));
    expect(deletes.map((call) => /DELETE FROM (\w+)/.exec(call.sql)?.[1])).toEqual(["auth_users"]);
    expect(deletes[0]?.sql.replace(/\s+/g, " ")).toContain(GUARD);
  });

  it("decides a delete on the DELETE's own rows-affected, not on the probe that named the refusal", async () => {
    const [client] = removerOf(0);
    const outcome = await createAdminUserStore(client).remove(fixedUserId);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.error.code).toBe("unavailable");
    expect(outcome.ok === false && outcome.error.operation).toBe("adminUsers.remove");
  });

  const appKeyRefusals = [
    { rule: "foreign key", error: "D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT" },
    { rule: "NOT NULL", error: "D1_ERROR: NOT NULL constraint failed: app_devices.sid: SQLITE_CONSTRAINT" },
    { rule: "CHECK", error: "D1_ERROR: CHECK constraint failed: owner IS NOT NULL: SQLITE_CONSTRAINT" },
  ];

  for (const { rule, error } of appKeyRefusals) {
    it(`answers referenced, not an error, when a ${rule} constraint an app key's action raises refuses the user row`, async () => {
      const [client] = clientOf((sql) => (sql.includes("AS present") ? [{ present: 1, removable: 1 }] : []), {
        failOn: (sql) => (sql.includes("DELETE FROM auth_users") ? new Error(error) : null),
      });
      expect(await createAdminUserStore(client).remove(fixedUserId)).toEqual({ ok: true, data: "referenced" });
    });
  }

  it("reports a UNIQUE refusal of the delete batch as an AuthStoreError, not as referenced", async () => {
    const [client] = clientOf((sql) => (sql.includes("AS present") ? [{ present: 1, removable: 1 }] : []), {
      failOn: (sql) =>
        sql.includes("DELETE FROM auth_users") ? new Error("D1_ERROR: UNIQUE constraint failed: app_archive.id: SQLITE_CONSTRAINT") : null,
    });
    const outcome = await createAdminUserStore(client).remove(fixedUserId);
    expect(outcome.ok === false && `${outcome.error.code} ${outcome.error.operation}`).toBe("conflict adminUsers.remove");
  });

  it("reports any other failure of the delete batch as unavailable", async () => {
    const [client] = clientOf((sql) => (sql.includes("AS present") ? [{ present: 1, removable: 1 }] : []), {
      failOn: (sql) => (sql.includes("DELETE FROM auth_users") ? new Error("D1_ERROR: network lost") : null),
    });
    const outcome = await createAdminUserStore(client).remove(fixedUserId);
    expect(outcome.ok === false && `${outcome.error.code} ${outcome.error.operation}`).toBe("unavailable adminUsers.remove");
  });

  it("carries the first-admin guard in the claiming statement's own WHERE, never in a read before it", async () => {
    const [client, db] = clientOf(() => [userRow()]);
    expect(await createAdminUserStore(client).claimFirstAdmin(fixedUserId, 9_000)).toEqual({ ok: true, data: "admin-exists" });
    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toBe(
      "UPDATE auth_users SET is_admin = 1, updated_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL)",
    );
  });

  it("records the grant, then moves the claimant's session onto the new token, in the claim's own batch, each only after the one before it landed", async () => {
    const [client, db] = writerOf(() => 1);
    const rotation = { replaces: new Uint8Array(32).fill(1), tokenHash: new Uint8Array(32).fill(2) };
    expect(await createAdminUserStore(client).claimFirstAdmin(fixedUserId, 9_000, rotation)).toEqual({ ok: true, data: "changed" });
    const key = convertUuidToBytes(fixedUserId);
    expect(db.calls.map((call, index) => [squashSql(call.sql), index === 1 ? eventParams(call.params) : call.params])).toEqual([
      [
        "UPDATE auth_users SET is_admin = 1, updated_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL)",
        [9_000, key],
      ],
      [securityEventText({ session: true, guard: "changes() > 0" }), ["event-id", key, "admin-granted", null, rotation.replaces, key, 9_000]],
      ["UPDATE auth_sessions SET token_hash = ? WHERE token_hash = ? AND changes() > 0", [rotation.tokenHash, rotation.replaces]],
    ]);
  });

  it("gives a second claimer neither an event nor a rotation, since each guard reads a write that changed nothing", async () => {
    let changed = 0;
    let rotated = 0;
    const [client] = writerOf(
      (sql) => {
        const written = sql.includes("SET is_admin = 1") ? 0 : sql.includes("changes() > 0") ? Number(changed > 0) : 0;
        if (sql.startsWith("UPDATE auth_sessions")) rotated += written;
        changed = written;
        return written;
      },
      () => [userRow()],
    );
    const rotation = { replaces: new Uint8Array(32).fill(1), tokenHash: new Uint8Array(32).fill(2) };
    expect({ outcome: await createAdminUserStore(client).claimFirstAdmin(fixedUserId, 9_000, rotation), rotated }).toEqual({
      outcome: { ok: true, data: "admin-exists" },
      rotated: 0,
    });
  });

  it("names no session on a claim made without a rotation", async () => {
    const [client, db] = writerOf(() => 1);
    await createAdminUserStore(client).claimFirstAdmin(fixedUserId, 9_000);
    expect(db.calls.map((call) => squashSql(call.sql))[1]).toBe(securityEventText({ guard: "changes() > 0" }));
  });

  it("records a grant or a revocation under the acting admin directly after the role change, in one batch", async () => {
    const [client, db] = writerOf(() => 1);
    const batches = batchesOf(db);
    const admins = createAdminUserStore(client);
    await admins.setAdmin({ id: fixedUserId, isAdmin: true, at: 9_000, adminId: fixedAdminId });
    await admins.setAdmin({ id: fixedUserId, isAdmin: false, at: 9_000, adminId: fixedAdminId });
    const events = db.calls.filter((call) => call.sql.includes("auth_security_events")).map((call) => eventParams(call.params));
    expect({ batches: batches.map((batch) => batch[1]), events }).toEqual({
      batches: [securityEventText({ guard: "changes() > 0" }), securityEventText({ guard: "changes() > 0" })],
      events: [
        ["event-id", convertUuidToBytes(fixedUserId), "admin-granted", null, convertUuidToBytes(fixedAdminId), 9_000],
        ["event-id", convertUuidToBytes(fixedUserId), "admin-revoked", null, convertUuidToBytes(fixedAdminId), 9_000],
      ],
    });
  });

  it("refuses an acting admin id that is not a UUID without a statement, on every write that records one", async () => {
    const [client, db] = writerOf(() => 1);
    const admins = createAdminUserStore(client);
    const outcomes = [
      await admins.setAdmin({ id: fixedUserId, isAdmin: true, at: 1, adminId: "nope" }),
      await admins.setDeactivated({ id: fixedUserId, deactivated: true, at: 1, adminId: "nope" }),
      await admins.resetFactors({ id: fixedUserId, at: 1, adminId: "nope" }),
    ];
    expect({ outcomes: outcomes.map((outcome) => outcome.ok && outcome.data), calls: db.calls.length }).toEqual({
      outcomes: ["not-found", "not-found", "not-found"],
      calls: 0,
    });
  });

  it("reports a failing role-change batch as `unavailable`, issuing no refusal read after it", async () => {
    const [client, db] = clientOf(() => [], {
      failOn: (sql) => (sql.includes("auth_security_events") ? new Error("D1_ERROR: network lost") : null),
    });
    const outcome = await createAdminUserStore(client).setAdmin({ id: fixedUserId, isAdmin: false, at: 9_000, adminId: fixedAdminId });
    expect({ failure: outcome.ok === false && outcome.error.operation, reads: db.calls.filter((call) => call.sql.startsWith("SELECT")) }).toEqual({
      failure: "adminUsers.setAdmin",
      reads: [],
    });
  });

  it("answers by the claim's own write, so a rotation statement reporting a row cannot turn a refused claim into a landed one", async () => {
    const [client] = writerOf(
      (sql) => (sql.includes("SET is_admin = 1") ? 0 : 1),
      () => [userRow()],
    );
    const rotation = { replaces: new Uint8Array(32).fill(1), tokenHash: new Uint8Array(32).fill(2) };
    expect(await createAdminUserStore(client).claimFirstAdmin(fixedUserId, 9_000, rotation)).toEqual({ ok: true, data: "admin-exists" });
  });

  it("surfaces a failed rotation as the claim's own failure, never as a landed claim", async () => {
    const [client] = clientOf(() => [userRow()], {
      failOn: (sql) => (sql.includes("UPDATE auth_sessions") ? new Error("D1_ERROR: network lost") : null),
    });
    const rotation = { replaces: new Uint8Array(32).fill(1), tokenHash: new Uint8Array(32).fill(2) };
    const outcome = await createAdminUserStore(client).claimFirstAdmin(fixedUserId, 9_000, rotation);
    expect(outcome.ok === false && `${outcome.error.code} ${outcome.error.operation}`).toBe("unavailable adminUsers.claimFirstAdmin");
  });

  it("tells a refused claim from a row that is gone, rather than reporting both as one", async () => {
    const [client] = writerOf(
      () => 0,
      () => [],
    );
    expect(await createAdminUserStore(client).claimFirstAdmin(fixedUserId, 1)).toEqual({ ok: true, data: "not-found" });
  });

  it("elevates without the guard, and reports a missing id on every write rather than success", async () => {
    const [client] = writerOf(() => 0);
    const admins = createAdminUserStore(client);
    expect(await admins.setAdmin({ id: fixedUserId, isAdmin: true, at: 1, adminId: fixedAdminId })).toEqual({ ok: true, data: "not-found" });
    expect(await admins.setAdmin({ id: fixedUserId, isAdmin: false, at: 1, adminId: fixedAdminId })).toEqual({ ok: true, data: "not-found" });
    expect(await admins.setDeactivated({ id: fixedUserId, deactivated: true, at: 1, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "not-found",
    });
    expect(await admins.setDeactivated({ id: fixedUserId, deactivated: false, at: 1, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "not-found",
    });
    expect(await admins.remove(fixedUserId)).toEqual({ ok: true, data: "not-found" });
  });

  it("promotes a second admin through `setAdmin`, which the first-admin guard must not reach", async () => {
    const [client, db] = writerOf(() => 1);
    expect(await createAdminUserStore(client).setAdmin({ id: otherId, isAdmin: true, at: 1, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "changed",
    });
    expect(db.calls[0]?.sql).not.toContain("NOT EXISTS");
  });

  it("changes what it was asked to change when the guard is satisfied", async () => {
    const [client] = writerOf(() => 1);
    const admins = createAdminUserStore(client);
    expect(await admins.setAdmin({ id: fixedUserId, isAdmin: false, at: 1, adminId: fixedAdminId })).toEqual({ ok: true, data: "changed" });
    expect(await admins.setDeactivated({ id: fixedUserId, deactivated: true, at: 1, adminId: fixedAdminId })).toEqual({
      ok: true,
      data: "changed",
    });
  });
});

describe("createAdminUserStore — the admin guards against SQLite", () => {
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  async function signedUp(admins: boolean): Promise<[string, string]> {
    await sqlite.d1.reset();
    const ids: [string, string] = [generateUuidv7(), generateUuidv7()];
    for (const id of ids) {
      await sqlite.signUp(id);
      if (admins) await sqlite.d1.binding.prepare("UPDATE auth_users SET is_admin = 1 WHERE id = ?").bind(convertUuidToBytes(id)).run();
    }
    return ids;
  }

  async function adminsStanding(): Promise<number | undefined> {
    const row = await sqlite.d1.binding
      .prepare("SELECT COUNT(*) AS total FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL")
      .first<{ total: number }>();
    return row?.total;
  }

  it("lets exactly one of two concurrent demotions of the last two admins through", async () => {
    const [alice, bob] = await signedUp(true);
    const admins = createAdminUserStore(sqlite.client);
    const outcomes = await Promise.all([
      admins.setAdmin({ id: alice, isAdmin: false, at: 1, adminId: bob }),
      admins.setAdmin({ id: bob, isAdmin: false, at: 1, adminId: alice }),
    ]);
    expect({ outcomes: outcomes.map((outcome) => outcome.ok && outcome.data).sort(), standing: await adminsStanding() }).toEqual({
      outcomes: ["changed", "last-admin-demote"],
      standing: 1,
    });
  });

  it("lets exactly one of two concurrent first-admin claims through", async () => {
    const [alice, bob] = await signedUp(false);
    const admins = createAdminUserStore(sqlite.client);
    const outcomes = await Promise.all([admins.claimFirstAdmin(alice, 1), admins.claimFirstAdmin(bob, 1)]);
    expect({ outcomes: outcomes.map((outcome) => outcome.ok && outcome.data).sort(), standing: await adminsStanding() }).toEqual({
      outcomes: ["admin-exists", "changed"],
      standing: 1,
    });
  });
});

describe("createAdminUserStore — setDeactivated against SQLite", () => {
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  it("revokes the deactivated user's live access tokens, which stay revoked on reactivation, and leaves another user's alone", async () => {
    await sqlite.d1.reset();
    const [target, other] = [generateUuidv7(), generateUuidv7()];
    for (const [userId, fill] of [
      [target, 1],
      [other, 2],
    ] as const) {
      await sqlite.signUp(userId);
      await sqlite.d1.binding
        .prepare("INSERT INTO auth_access_tokens (id, user_id, token_hash, label, scopes, created_at) VALUES (?, ?, ?, 'cli', '[]', 1)")
        .bind(convertUuidToBytes(generateUuidv7()), convertUuidToBytes(userId), new Uint8Array(32).fill(fill))
        .run();
    }
    const revokedAtOf = async (userId: string) =>
      (
        await sqlite.d1.binding
          .prepare("SELECT revoked_at FROM auth_access_tokens WHERE user_id = ?")
          .bind(convertUuidToBytes(userId))
          .first<{ revoked_at: number | null }>()
      )?.revoked_at;
    const admins = createAdminUserStore(sqlite.client);
    const deactivated = await admins.setDeactivated({ id: target, deactivated: true, at: 9_000, adminId: fixedAdminId });
    const reactivated = await admins.setDeactivated({ id: target, deactivated: false, at: 9_500, adminId: fixedAdminId });
    expect({ deactivated, reactivated, target: await revokedAtOf(target), other: await revokedAtOf(other) }).toEqual({
      deactivated: { ok: true, data: "changed" },
      reactivated: { ok: true, data: "changed" },
      target: 9_000,
      other: null,
    });
  });
});

describe("createAdminUserStore — resetFactors against SQLite", () => {
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  it("zeroes a locked user's email-code guess count and lock, and leaves another user's budget row as it was", async () => {
    await sqlite.d1.reset();
    const [locked, other] = [generateUuidv7(), generateUuidv7()];
    for (const [userId, failed, lockedAt] of [
      [locked, 30, 5_000],
      [other, 30, 6_000],
    ] as const) {
      await sqlite.signUp(userId);
      await sqlite.d1.binding
        .prepare("INSERT INTO auth_otp_budget (user_id, last_issued_at, failed_total, locked_at) VALUES (?, 1, ?, ?)")
        .bind(convertUuidToBytes(userId), failed, lockedAt)
        .run();
    }
    const budgetOf = (userId: string) =>
      sqlite.d1.binding
        .prepare("SELECT last_issued_at, failed_total, locked_at FROM auth_otp_budget WHERE user_id = ?")
        .bind(convertUuidToBytes(userId))
        .first();
    const untouched = await budgetOf(other);
    const outcome = await createAdminUserStore(sqlite.client).resetFactors({ id: locked, at: 9_000, adminId: fixedAdminId });
    expect({ outcome, locked: await budgetOf(locked), other: await budgetOf(other) }).toEqual({
      outcome: { ok: true, data: "changed" },
      locked: { last_issued_at: 1, failed_total: 0, locked_at: null },
      other: untouched,
    });
  });
});

describe("createAdminUserStore — clearLocks against SQLite", () => {
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  async function seed(userId: string, totp: { failed: number; lockedAt: number | null }, budget: { failed: number; lockedAt: number | null }) {
    const key = convertUuidToBytes(userId);
    await sqlite.signUp(userId);
    await sqlite.d1.binding
      .prepare(
        "INSERT INTO auth_factors (id, user_id, kind, failed_attempts, confirmed_at, created_at, updated_at, failed_total, locked_at) VALUES (?, ?, 'totp-app', 2, 1, 1, 1, ?, ?)",
      )
      .bind(convertUuidToBytes(generateUuidv7()), key, totp.failed, totp.lockedAt)
      .run();
    await sqlite.d1.binding
      .prepare("INSERT INTO auth_otp_budget (user_id, last_issued_at, failed_total, locked_at) VALUES (?, 1, ?, ?)")
      .bind(key, budget.failed, budget.lockedAt)
      .run();
  }

  async function stateOf(userId: string) {
    const key = convertUuidToBytes(userId);
    const all = async (query: string) => (await sqlite.d1.binding.prepare(query).bind(key).all()).results;
    return {
      totp: await sqlite.d1.binding
        .prepare("SELECT failed_attempts, failed_total, locked_at FROM auth_factors WHERE user_id = ? AND kind = 'totp-app'")
        .bind(key)
        .first(),
      budget: await sqlite.d1.binding.prepare("SELECT failed_total, locked_at FROM auth_otp_budget WHERE user_id = ?").bind(key).first(),
      credentials: await all("SELECT id FROM auth_credentials WHERE user_id = ?"),
      codes: await all("SELECT id FROM auth_recovery_codes WHERE user_id = ?"),
      sessions: await all("SELECT id FROM auth_sessions WHERE user_id = ?"),
      events: await all("SELECT type, factor_kind, admin_id, at FROM auth_security_events WHERE user_id = ? ORDER BY id"),
    };
  }

  async function holdEverything(userId: string) {
    const key = convertUuidToBytes(userId);
    await sqlite.d1.binding
      .prepare(
        "INSERT INTO auth_credentials (id, user_id, credential_id, public_key, algorithm, created_at, updated_at) VALUES (?, ?, ?, x'01', -7, 1, 1)",
      )
      .bind(convertUuidToBytes(generateUuidv7()), key, `cred-${userId}`)
      .run();
    await sqlite.d1.binding
      .prepare("INSERT INTO auth_recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, 1)")
      .bind(convertUuidToBytes(generateUuidv7()), key, new Uint8Array(32).fill(7))
      .run();
    await sqlite.d1.binding
      .prepare("INSERT INTO auth_sessions (id, token_hash, user_id, signed_in_at, last_seen_at, expires_at) VALUES (?, ?, ?, 1, 1, 99)")
      .bind(convertUuidToBytes(generateUuidv7()), crypto.getRandomValues(new Uint8Array(32)), key)
      .run();
  }

  it("clears both locks and their counts in one event naming the administrator, keeping every factor, passkey, code and session", async () => {
    await sqlite.d1.reset();
    const [owner, admin] = [generateUuidv7(), generateUuidv7()];
    await sqlite.signUp(admin);
    await seed(owner, { failed: 30, lockedAt: 5_000 }, { failed: 30, lockedAt: 5_000 });
    await holdEverything(owner);
    const outcome = await createAdminUserStore(sqlite.client).clearLocks({ id: owner, at: 9_000, adminId: admin });
    const after = await stateOf(owner);
    expect({ outcome, ...after, credentials: after.credentials.length, codes: after.codes.length, sessions: after.sessions.length }).toEqual({
      outcome: { ok: true, data: "changed" },
      totp: { failed_attempts: 2, failed_total: 0, locked_at: null },
      budget: { failed_total: 0, locked_at: null },
      credentials: 1,
      codes: 1,
      sessions: 1,
      events: [{ type: "locks-cleared", factor_kind: null, admin_id: [...convertUuidToBytes(admin)], at: 9_000 }],
    });
  });

  it("writes exactly one event whichever of the two locks alone is held, and clears only that one", async () => {
    await sqlite.d1.reset();
    const [appLocked, codesLocked, admin] = [generateUuidv7(), generateUuidv7(), generateUuidv7()];
    await seed(appLocked, { failed: 30, lockedAt: 5_000 }, { failed: 12, lockedAt: null });
    await seed(codesLocked, { failed: 12, lockedAt: null }, { failed: 30, lockedAt: 5_000 });
    const store = createAdminUserStore(sqlite.client);
    const outcomes = [
      await store.clearLocks({ id: appLocked, at: 9_000, adminId: admin }),
      await store.clearLocks({ id: codesLocked, at: 9_000, adminId: admin }),
    ];
    const [app, codes] = [await stateOf(appLocked), await stateOf(codesLocked)];
    expect({
      outcomes,
      app: { totp: app.totp, budget: app.budget, events: app.events.length },
      codes: { totp: codes.totp, budget: codes.budget, events: codes.events.length },
    }).toEqual({
      outcomes: [
        { ok: true, data: "changed" },
        { ok: true, data: "changed" },
      ],
      app: { totp: { failed_attempts: 2, failed_total: 0, locked_at: null }, budget: { failed_total: 12, locked_at: null }, events: 1 },
      codes: { totp: { failed_attempts: 2, failed_total: 12, locked_at: null }, budget: { failed_total: 0, locked_at: null }, events: 1 },
    });
  });

  it("clears emailed codes whose count reached the ceiling before any request stamped the lock, resetting the count in one event", async () => {
    await sqlite.d1.reset();
    const [owner, admin] = [generateUuidv7(), generateUuidv7()];
    await sqlite.signUp(admin);
    await seed(owner, { failed: 12, lockedAt: null }, { failed: 30, lockedAt: null });
    const outcome = await createAdminUserStore(sqlite.client).clearLocks({ id: owner, at: 9_000, adminId: admin });
    const after = await stateOf(owner);
    expect({ outcome, totp: after.totp, budget: after.budget, events: after.events }).toEqual({
      outcome: { ok: true, data: "changed" },
      totp: { failed_attempts: 2, failed_total: 12, locked_at: null },
      budget: { failed_total: 0, locked_at: null },
      events: [{ type: "locks-cleared", factor_kind: null, admin_id: [...convertUuidToBytes(admin)], at: 9_000 }],
    });
  });

  it("writes nothing for emailed codes one guess below the ceiling with no lock stamped", async () => {
    await sqlite.d1.reset();
    const [owner, admin] = [generateUuidv7(), generateUuidv7()];
    await seed(owner, { failed: 12, lockedAt: null }, { failed: 29, lockedAt: null });
    const before = await stateOf(owner);
    const outcome = await createAdminUserStore(sqlite.client).clearLocks({ id: owner, at: 9_000, adminId: admin });
    expect({ outcome, after: await stateOf(owner) }).toEqual({ outcome: { ok: true, data: "unchanged" }, after: before });
  });

  it("writes nothing for an account holding guesses but no lock, and nothing for an unknown id", async () => {
    await sqlite.d1.reset();
    const [counted, admin] = [generateUuidv7(), generateUuidv7()];
    await seed(counted, { failed: 12, lockedAt: null }, { failed: 12, lockedAt: null });
    const before = await stateOf(counted);
    const store = createAdminUserStore(sqlite.client);
    const unchanged = await store.clearLocks({ id: counted, at: 9_000, adminId: admin });
    const missing = await store.clearLocks({ id: generateUuidv7(), at: 9_000, adminId: admin });
    const events = await sqlite.d1.binding.prepare("SELECT COUNT(*) AS total FROM auth_security_events").first();
    expect({ unchanged, missing, after: await stateOf(counted), events }).toEqual({
      unchanged: { ok: true, data: "unchanged" },
      missing: { ok: true, data: "not-found" },
      after: before,
      events: { total: 0 },
    });
  });

  it("leaves every other user's locks, counts and events exactly as they were", async () => {
    await sqlite.d1.reset();
    const [target, lockedOther, countedOther, admin] = [generateUuidv7(), generateUuidv7(), generateUuidv7(), generateUuidv7()];
    await seed(target, { failed: 30, lockedAt: 5_000 }, { failed: 30, lockedAt: 5_000 });
    await seed(lockedOther, { failed: 30, lockedAt: 6_000 }, { failed: 30, lockedAt: 6_000 });
    await seed(countedOther, { failed: 12, lockedAt: null }, { failed: 12, lockedAt: null });
    const before = { locked: await stateOf(lockedOther), counted: await stateOf(countedOther) };
    expect(await createAdminUserStore(sqlite.client).clearLocks({ id: target, at: 9_000, adminId: admin })).toEqual({ ok: true, data: "changed" });
    expect({ locked: await stateOf(lockedOther), counted: await stateOf(countedOther) }).toEqual(before);
  });
});

describe("createAdminUserStore — search against SQLite", () => {
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  it("walks every match once across pages in key order, each page starting past the last key shown", async () => {
    await sqlite.d1.reset();
    const keys = ["ada1@x.test", "ada2@x.test", "ada3@x.test", "ada4@x.test", "ada5@x.test", "bob@x.test"];
    for (const key of [...keys].reverse()) {
      await sqlite.d1.binding
        .prepare("INSERT INTO auth_users (id, email, email_key, created_at, updated_at) VALUES (?, ?, ?, 0, 0)")
        .bind(convertUuidToBytes(generateUuidv7()), key, key)
        .run();
    }
    const store = createAdminUserStore(sqlite.client);
    const pages: string[][] = [];
    let after: string | undefined;
    for (let index = 0; index < 4; index++) {
      const found = await store.search("ada", after === undefined ? { limit: 2 } : { limit: 2, after });
      const page = found.ok ? found.data.map((user) => user.emailKey) : [];
      pages.push(page);
      after = page.at(-1);
      if (after === undefined) break;
    }
    expect(pages).toEqual([["ada1@x.test", "ada2@x.test"], ["ada3@x.test", "ada4@x.test"], ["ada5@x.test"], []]);
  });
});

describe("AdminUserStore writes an administrator makes", () => {
  it("each take one named object, so a call swapping the subject and the acting administrator does not type-check", () => {
    type Arity = [
      Parameters<AdminUserStore["setAdmin"]>["length"],
      Parameters<AdminUserStore["setDeactivated"]>["length"],
      Parameters<AdminUserStore["resetFactors"]>["length"],
      Parameters<AdminUserStore["clearLocks"]>["length"],
    ];
    const arity: Arity = [1, 1, 1, 1];
    expect(arity).toEqual([1, 1, 1, 1]);
  });
});
