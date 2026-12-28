import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { createD1Client } from "../../storage/db/client";
import type { D1Client, D1DatabaseLike, D1Result } from "../../storage/db/types";
import { convertUuidToBytes, createUuidv7Bytes, deriveUuidv7Floor, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import { captureLogs } from "../../testing/logs";
import type { FakeD1Options } from "../../testing/types";
import { AUTH_LAPSED_ACCESS_TOKEN_TTL_MS, AUTH_SECURITY_EVENT_TTL_MS, AUTH_UNVERIFIED_USER_TTL_MS, AUTH_USER_TOMBSTONE_TTL_MS } from "../config";
import { AuthStoreError } from "../errors";
import { createAdminUserStore } from "./admin-users";
import { purgeAuthEphemera } from "./ephemera";
import { createOtpStateStore } from "./otp-state";
import { openAuthSqlite } from "./schema.fixture";
import type { AuthSqlite } from "./schema.fixture";
import type { AuthEphemeraPurgeReport } from "./types";

const AT = 1_700_000_000_000;

type FakeDb = ReturnType<typeof createFakeD1>;

function clientOf(returned: (sql: string, params: unknown[]) => number = () => 0, options?: FakeD1Options): [D1Client, FakeDb] {
  const db = createFakeD1((sql, params) => Array.from({ length: returned(sql, params) }, (_, index) => ({ rowid: index + 1 })), options);
  return [createD1Client(db, { logger: nullLogger }), db];
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) if (a[index] !== b[index]) return (a[index] ?? 0) - (b[index] ?? 0);
  return a.length - b.length;
}

function normalized(sql: string | undefined): string {
  return (sql ?? "").replace(/\s+/g, " ").trim();
}

const CHALLENGES =
  "DELETE FROM auth_challenges WHERE rowid IN (SELECT rowid FROM auth_challenges WHERE expires_at <= ? ORDER BY expires_at LIMIT ?) RETURNING rowid";
const NONCES =
  "DELETE FROM auth_nonces WHERE rowid IN (SELECT rowid FROM auth_nonces WHERE expires_at <= ? ORDER BY expires_at LIMIT ?) RETURNING rowid";
const SESSIONS =
  "DELETE FROM auth_sessions WHERE rowid IN (SELECT rowid FROM auth_sessions WHERE expires_at <= ? ORDER BY expires_at LIMIT ?) RETURNING rowid";
const USERS =
  "DELETE FROM auth_users WHERE rowid IN (SELECT rowid FROM auth_users WHERE email_verified_at IS NULL AND is_admin = 0 AND created_at <= ? AND NOT EXISTS (SELECT 1 FROM auth_otp_state WHERE auth_otp_state.user_id = auth_users.id AND auth_otp_state.expires_at > ?) ORDER BY created_at LIMIT ?) RETURNING rowid";
const EVENTS =
  "DELETE FROM auth_security_events WHERE rowid IN (SELECT rowid FROM auth_security_events WHERE id < ? ORDER BY id LIMIT ?) RETURNING rowid";
const TOKENS =
  "DELETE FROM auth_access_tokens WHERE rowid IN (SELECT rowid FROM auth_access_tokens WHERE (revoked_at IS NOT NULL OR expires_at IS NOT NULL) AND COALESCE(revoked_at, expires_at) <= ? ORDER BY COALESCE(revoked_at, expires_at) LIMIT ?) RETURNING rowid";

const TOMBSTONES =
  "DELETE FROM auth_user_tombstones WHERE seq IN (SELECT seq FROM auth_user_tombstones WHERE seq < COALESCE((SELECT seq FROM auth_user_tombstones WHERE deleted_at >= ? ORDER BY seq LIMIT 1), (SELECT MAX(seq) FROM auth_user_tombstones)) ORDER BY seq LIMIT ?) RETURNING seq";

type PurgedTable = AuthEphemeraPurgeReport["deleted"][number]["table"];

const RUN_ORDER: readonly PurgedTable[] = ["challenges", "nonces", "sessions", "securityEvents", "accessTokens", "tombstones", "users"];

function deletedOf(rows: Partial<Record<PurgedTable, number>>): AuthEphemeraPurgeReport["deleted"] {
  return RUN_ORDER.map((table) => ({ table, rows: rows[table] ?? 0 }));
}

function rowsOf(report: AuthEphemeraPurgeReport, table: PurgedTable): number | undefined {
  return report.deleted.find((entry) => entry.table === table)?.rows;
}

const eventFloor = (cutoff: number) => deriveUuidv7Floor(cutoff + 1);

describe("purgeAuthEphemera", () => {
  it("deletes the dead challenge, nonce and session rows, the unverified accounts, the security events and the lapsed access tokens past their lifetimes, one bounded statement per table outside any batch", async () => {
    const [client, db] = clientOf();
    const batch = db.batch;
    let batched = 0;
    db.batch = (statements) => {
      batched += 1;
      return batch(statements);
    };
    expect(await purgeAuthEphemera(client, AT)).toEqual({ ok: true, data: { deleted: deletedOf({}), complete: true, blocked: [] } });
    expect(batched).toBe(0);
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([CHALLENGES, NONCES, SESSIONS, EVENTS, TOKENS, TOMBSTONES, USERS]);
    expect(db.calls.map((call) => call.params)).toEqual([
      [AT, 1000],
      [AT, 1000],
      [AT, 1000],
      [eventFloor(AT - AUTH_SECURITY_EVENT_TTL_MS), 1000],
      [AT - AUTH_LAPSED_ACCESS_TOKEN_TTL_MS, 1000],
      [AT - AUTH_USER_TOMBSTONE_TTL_MS, 1000],
      [AT - AUTH_UNVERIFIED_USER_TTL_MS, AT, 100],
    ]);
  });

  it("measures an unverified account's lifetime by the configured knob", async () => {
    const [client, db] = clientOf();
    await purgeAuthEphemera(client, AT, { unverifiedUserTtlMs: 3_600_000 });
    expect(db.calls.at(-1)?.params).toEqual([AT - 3_600_000, AT, 100]);
  });

  it("deletes a security event a year old when no lifetime is configured, and keeps one a moment newer", async () => {
    const YEAR_MS = 365 * 86_400_000;
    const mintedAt = (at: number) => createUuidv7Bytes({ now: () => at })();
    const events = [
      { name: "expired", id: mintedAt(AT - YEAR_MS) },
      { name: "kept", id: mintedAt(AT - YEAR_MS + 1) },
    ];
    let held = [...events];
    const [client] = clientOf((sql, params) => {
      if (normalized(sql) !== EVENTS) return 0;
      const kept = held.filter((event) => compareBytes(event.id, params[0] as Uint8Array) >= 0);
      const removed = held.length - kept.length;
      held = kept;
      return removed;
    });
    const outcome = await purgeAuthEphemera(client, AT);
    expect(held.map((event) => event.name)).toEqual(["kept"]);
    expect(outcome.ok && rowsOf(outcome.data, "securityEvents")).toBe(1);
  });

  it("measures a security event's lifetime by the configured knob, and refuses one under thirty days before any statement", async () => {
    const [client, db] = clientOf();
    await purgeAuthEphemera(client, AT, { securityEventTtlMs: 2_592_000_000 });
    expect(db.calls.at(-4)?.params).toEqual([eventFloor(AT - 2_592_000_000), 1000]);
    const [refusing, untouched] = clientOf();
    await expect(purgeAuthEphemera(refusing, AT, { securityEventTtlMs: 2_591_999_999 })).rejects.toThrow(
      "purgeAuthEphemera: securityEventTtlMs is 2591999999, below the 2592000000-millisecond floor — a record kept under thirty days is gone before most account holders notice a change they did not make.",
    );
    expect(untouched.calls).toEqual([]);
  });

  it("deletes an unverified account past its lifetime, and keeps one inside it and every verified account", async () => {
    const accounts = [
      { name: "stale-unverified", emailVerifiedAt: null, createdAt: AT - AUTH_UNVERIFIED_USER_TTL_MS },
      { name: "young-unverified", emailVerifiedAt: null, createdAt: AT - AUTH_UNVERIFIED_USER_TTL_MS + 1 },
      { name: "stale-verified", emailVerifiedAt: 1, createdAt: 1 },
    ];
    let held = [...accounts];
    const [client] = clientOf((sql, params) => {
      if (normalized(sql) !== USERS) return 0;
      const kept = held.filter((account) => account.emailVerifiedAt !== null || account.createdAt > Number(params[0]));
      const removed = held.length - kept.length;
      held = kept;
      return removed;
    });
    await purgeAuthEphemera(client, AT);
    expect(held.map((account) => account.name)).toEqual(["young-unverified", "stale-verified"]);
  });

  it("purges a backlog larger than one step in further steps of the same bound, until a step comes back short", async () => {
    let backlog = 2_500;
    const [client, db] = clientOf((sql, params) => {
      if (normalized(sql) !== SESSIONS) return 0;
      const removed = Math.min(backlog, Number(params.at(-1)));
      backlog -= removed;
      return removed;
    });
    expect(await purgeAuthEphemera(client, AT)).toEqual({
      ok: true,
      data: { deleted: deletedOf({ sessions: 2_500 }), complete: true, blocked: [] },
    });
    expect(backlog).toBe(0);
    expect(db.calls.filter((call) => normalized(call.sql) === SESSIONS).map((call) => call.params.at(-1))).toEqual([1000, 1000, 1000]);
  });

  it("logs every table's count under its own name through a logger's default redaction", async () => {
    const [client] = clientOf(() => 1);
    const purged = await purgeAuthEphemera(client, AT);
    const logs = captureLogs();
    if (purged.ok) logs.logger.info("auth.purge", { ...purged.data });
    expect(logs.records.map((record) => record.data?.deleted)).toEqual([
      [
        { table: "challenges", rows: 1 },
        { table: "nonces", rows: 1 },
        { table: "sessions", rows: 1 },
        { table: "securityEvents", rows: 1 },
        { table: "accessTokens", rows: 1 },
        { table: "tombstones", rows: 1 },
        { table: "users", rows: 1 },
      ],
    ]);
  });

  it("counts each account the users step returns rather than a change count its cascade inflates, and stops on that count", async () => {
    let backlog = 50;
    const [, db] = clientOf((sql, params) => {
      if (normalized(sql) !== USERS) return 0;
      const removed = Math.min(backlog, Number(params.at(-1)));
      backlog -= removed;
      return removed;
    });
    const inflated = (answer: D1Result<unknown>): D1Result<unknown> => ({
      ...answer,
      meta: { ...answer.meta, changes: answer.results.length * 3, rows_written: answer.results.length * 3 },
    });
    const cascading: D1DatabaseLike = {
      ...db,
      prepare: (text) => {
        const statement = db.prepare(text);
        return {
          ...statement,
          bind: (...values) => {
            const bound = statement.bind(...values);
            return { ...bound, run: async () => inflated(await bound.run()), all: async <T>() => inflated(await bound.all<T>()) as D1Result<T> };
          },
        };
      },
    };
    expect(await purgeAuthEphemera(createD1Client(cascading, { logger: nullLogger }), AT)).toEqual({
      ok: true,
      data: { deleted: deletedOf({ users: 50 }), complete: true, blocked: [] },
    });
    expect(db.calls.filter((call) => normalized(call.sql) === USERS)).toHaveLength(1);
  });

  const backlogs = [
    { table: "challenges", statement: CHALLENGES, backlog: 2_000, steps: [1000, 1000, 1000], expected: 2_000 },
    { table: "nonces", statement: NONCES, backlog: 1_001, steps: [1000, 1000], expected: 1_001 },
    { table: "sessions", statement: SESSIONS, backlog: 999, steps: [1000], expected: 999 },
    { table: "users", statement: USERS, backlog: 250, steps: [100, 100, 100], expected: 250 },
    { table: "securityEvents", statement: EVENTS, backlog: 0, steps: [1000], expected: 0 },
    { table: "accessTokens", statement: TOKENS, backlog: 1_500, steps: [1000, 1000], expected: 1_500 },
    { table: "tombstones", statement: TOMBSTONES, backlog: 1_200, steps: [1000, 1000], expected: 1_200 },
  ] as const;

  for (const { table, statement, backlog, steps, expected } of backlogs) {
    it(`counts a ${backlog}-row backlog of ${table} under its own key, in ${steps.length} step(s) of ${steps[0]}`, async () => {
      let left: number = backlog;
      const [client, db] = clientOf((sql, params) => {
        if (normalized(sql) !== statement) return 0;
        const removed = Math.min(left, Number(params.at(-1)));
        left -= removed;
        return removed;
      });
      expect(await purgeAuthEphemera(client, AT)).toEqual({
        ok: true,
        data: { deleted: deletedOf({ [table]: expected }), complete: true, blocked: [] },
      });
      expect(db.calls.filter((call) => normalized(call.sql) === statement).map((call) => call.params.at(-1))).toEqual([...steps]);
    });
  }

  it("reports the purge incomplete when one table alone hits its step ceiling, though every table after it finishes", async () => {
    const [client, db] = clientOf((sql, params) => (normalized(sql) === NONCES ? Number(params.at(-1)) : 0));
    expect(await purgeAuthEphemera(client, AT)).toEqual({
      ok: true,
      data: { deleted: deletedOf({ nonces: 8_000 }), complete: false, blocked: [] },
    });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([
      CHALLENGES,
      ...Array<string>(8).fill(NONCES),
      SESSIONS,
      EVENTS,
      TOKENS,
      TOMBSTONES,
      USERS,
    ]);
  });

  it("keeps the accounts a reference-refused step's earlier steps deleted, and issues no further step for that table", async () => {
    let userSteps = 0;
    const [client, db] = clientOf((sql, params) => (normalized(sql) === USERS ? Number(params.at(-1)) : 0), {
      failOn: (sql) => {
        if (normalized(sql) !== USERS) return null;
        userSteps += 1;
        return userSteps === 2 ? new Error("D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT") : null;
      },
    });
    expect(await purgeAuthEphemera(client, AT)).toEqual({
      ok: true,
      data: { deleted: deletedOf({ users: 100 }), complete: false, blocked: ["users"] },
    });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([CHALLENGES, NONCES, SESSIONS, EVENTS, TOKENS, TOMBSTONES, USERS, USERS]);
  });

  it("refuses an unverified-account lifetime a millisecond under its hour floor, before any statement and before a security-event lifetime under its own", async () => {
    const [client, db] = clientOf();
    await expect(purgeAuthEphemera(client, AT, { unverifiedUserTtlMs: 3_599_999, securityEventTtlMs: 2_591_999_999 })).rejects.toThrow(
      "purgeAuthEphemera: unverifiedUserTtlMs is 3599999, below the 3600000-millisecond floor — an account deleted inside an hour can lose the sign-up whose code is still on its way.",
    );
    expect(db.calls).toEqual([]);
  });

  it("stops each table at eight full steps, so a purge never issues more than fifty-six statements, and reports the rows left behind", async () => {
    const [client, db] = clientOf((_sql, params) => Number(params.at(-1)));
    expect(await purgeAuthEphemera(client, AT)).toEqual({
      ok: true,
      data: {
        deleted: deletedOf({
          challenges: 8_000,
          nonces: 8_000,
          sessions: 8_000,
          users: 800,
          securityEvents: 8_000,
          accessTokens: 8_000,
          tombstones: 8_000,
        }),
        complete: false,
        blocked: [],
      },
    });
    expect(db.calls).toHaveLength(56);
  });

  it("names users blocked when a foreign key refuses its first step, reports the purge incomplete, and still purges every other table", async () => {
    const [client, db] = clientOf((sql) => (normalized(sql) === USERS ? 0 : 3), {
      failOn: (sql) => (normalized(sql) === USERS ? new Error("D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT") : null),
    });
    expect(await purgeAuthEphemera(client, AT)).toEqual({
      ok: true,
      data: {
        deleted: deletedOf({ challenges: 3, nonces: 3, sessions: 3, securityEvents: 3, accessTokens: 3, tombstones: 3 }),
        complete: false,
        blocked: ["users"],
      },
    });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([CHALLENGES, NONCES, SESSIONS, EVENTS, TOKENS, TOMBSTONES, USERS]);
  });

  const refusals = [
    { rule: "NOT NULL", error: "D1_ERROR: NOT NULL constraint failed: app_devices.sid: SQLITE_CONSTRAINT" },
    { rule: "CHECK", error: "D1_ERROR: CHECK constraint failed: length(sid) = 16: SQLITE_CONSTRAINT" },
  ];

  for (const { rule, error } of refusals) {
    it(`names sessions blocked when a ${rule} constraint an app key's action raises refuses its step, and purges the events and accounts after it`, async () => {
      const [client, db] = clientOf((sql) => (normalized(sql) === SESSIONS ? 0 : 1), {
        failOn: (sql) => (normalized(sql) === SESSIONS ? new Error(error) : null),
      });
      expect(await purgeAuthEphemera(client, AT)).toEqual({
        ok: true,
        data: {
          deleted: deletedOf({ challenges: 1, nonces: 1, securityEvents: 1, accessTokens: 1, tombstones: 1, users: 1 }),
          complete: false,
          blocked: ["sessions"],
        },
      });
      expect(db.calls.map((call) => normalized(call.sql))).toEqual([CHALLENGES, NONCES, SESSIONS, EVENTS, TOKENS, TOMBSTONES, USERS]);
    });
  }

  it("errs on a UNIQUE refusal or an outage on the `sessions` step rather than reading either as a block", async () => {
    const failures = ["D1_ERROR: UNIQUE constraint failed: auth_sessions.id: SQLITE_CONSTRAINT", "D1_ERROR: Network connection lost."];
    const outcomes = await Promise.all(
      failures.map(async (failure) => {
        const [client] = clientOf(undefined, { failOn: (sql) => (normalized(sql) === SESSIONS ? new Error(failure) : null) });
        const outcome = await purgeAuthEphemera(client, AT);
        return outcome.ok ? null : outcome.error.operation;
      }),
    );
    expect(outcomes).toEqual(["ephemera.purge.sessions", "ephemera.purge.sessions"]);
  });

  it("names two blocked tables in the order they ran, and purges the tables between and around them", async () => {
    const refused = new Set([SESSIONS, USERS]);
    const [client, db] = clientOf(() => 2, {
      failOn: (sql) => (refused.has(normalized(sql)) ? new Error("D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT") : null),
    });
    expect(await purgeAuthEphemera(client, AT)).toEqual({
      ok: true,
      data: {
        deleted: deletedOf({ challenges: 2, nonces: 2, securityEvents: 2, accessTokens: 2, tombstones: 2 }),
        complete: false,
        blocked: ["sessions", "users"],
      },
    });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([CHALLENGES, NONCES, SESSIONS, EVENTS, TOKENS, TOMBSTONES, USERS]);
  });

  it("sets no ceiling on the lifetime, so a deployment may keep unverified accounts for a year", async () => {
    const [client, db] = clientOf();
    expect((await purgeAuthEphemera(client, AT, { unverifiedUserTtlMs: 31_536_000_000 })).ok).toBe(true);
    expect(db.calls.at(-1)?.params).toEqual([AT - 31_536_000_000, AT, 100]);
  });

  it("purges unverified accounts a week old when no lifetime is configured", async () => {
    const [client, db] = clientOf();
    await purgeAuthEphemera(client, AT);
    expect(db.calls.at(-1)?.params).toEqual([AT - 604_800_000, AT, 100]);
  });

  it("surfaces a failure as an AuthStoreError naming the table, rather than throwing into a scheduled handler", async () => {
    const [client] = clientOf(undefined, { failOn: () => new Error("D1_ERROR: database unreachable") });
    const outcome = await purgeAuthEphemera(client, AT);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.error).toBeInstanceOf(AuthStoreError);
    expect(outcome.ok === false && [outcome.error.code, outcome.error.operation]).toEqual(["unavailable", "ephemera.purge.challenges"]);
  });

  it("stops at a failure other than a reference, issuing nothing for the tables after it", async () => {
    const [client, db] = clientOf(undefined, {
      failOn: (sql) => (normalized(sql) === NONCES ? new Error("D1_ERROR: database unreachable") : null),
    });
    const outcome = await purgeAuthEphemera(client, AT);
    expect(outcome.ok === false && [outcome.error.code, outcome.error.operation]).toEqual(["unavailable", "ephemera.purge.nonces"]);
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([CHALLENGES, NONCES]);
  });

  it("measures a lapsed access token's retention by the configured knob, and refuses one under a day before any statement", async () => {
    const [client, db] = clientOf();
    await purgeAuthEphemera(client, AT, { lapsedAccessTokenTtlMs: 86_400_000 });
    expect(db.calls.at(-3)?.params).toEqual([AT - 86_400_000, 1000]);
    const [refusing, untouched] = clientOf();
    await expect(purgeAuthEphemera(refusing, AT, { lapsedAccessTokenTtlMs: 86_399_999 })).rejects.toThrow(
      "purgeAuthEphemera: lapsedAccessTokenTtlMs is 86399999, below the 86400000-millisecond floor — a token deleted inside a day of its revocation drops off its holder's list before they can see it was revoked.",
    );
    expect(untouched.calls).toEqual([]);
  });
});

describe("purgeAuthEphemera — against SQLite", () => {
  const USER_ID = generateUuidv7();
  const DAY_MS = 86_400_000;
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(USER_ID);
    await sqlite.d1.binding.prepare("UPDATE auth_users SET email_verified_at = 1").run();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  const run = async (sqlText: string, ...params: unknown[]) =>
    sqlite.d1.binding
      .prepare(sqlText)
      .bind(...params)
      .run();
  const labels = async (sqlText: string) => (await sqlite.d1.binding.prepare(sqlText).all<{ label: string }>()).results.map((row) => row.label);

  it("spares an unverified administrator, so a demotion the last-admin guard allowed never leaves the deployment without one", async () => {
    const unverified = generateUuidv7();
    await sqlite.signUp(unverified);
    const admins = createAdminUserStore(sqlite.client);
    await run("UPDATE auth_users SET is_admin = 1 WHERE id = ?", convertUuidToBytes(USER_ID));
    expect(await admins.setAdmin({ id: unverified, isAdmin: true, at: 10, adminId: USER_ID })).toEqual({ ok: true, data: "changed" });
    expect(await admins.setAdmin({ id: USER_ID, isAdmin: false, at: 20, adminId: USER_ID })).toEqual({ ok: true, data: "changed" });
    const purged = await purgeAuthEphemera(sqlite.client, AT);
    expect(purged.ok && rowsOf(purged.data, "users")).toBe(0);
    expect(await admins.countAdmins()).toEqual({ ok: true, data: 1 });
  });

  it("spares a stale unverified account whose emailed code is still live, and deletes one whose code expired or that holds none", async () => {
    const [live, expired, none] = [generateUuidv7(), generateUuidv7(), generateUuidv7()];
    for (const id of [live, expired, none]) await sqlite.signUp(id);
    const codes = createOtpStateStore(sqlite.client);
    const budget = { maxAttempts: 3, windowMs: 900_000, ceiling: 30, maxPending: 5 };
    const issue = (userId: string, issuedAt: number) =>
      codes.issue(userId, { token: "Y29kZQ", attempts: 0, issuedAt, expiresAt: issuedAt + 300_000 }, 60_000, new Uint8Array(32).fill(1), budget, {
        sessionTokenHash: null,
      });
    expect(await issue(live, AT - 60_000)).toEqual({ ok: true, data: { status: "issued" } });
    expect(await issue(expired, AT - 600_000)).toEqual({ ok: true, data: { status: "issued" } });

    const purged = await purgeAuthEphemera(sqlite.client, AT);
    const left = await labels("SELECT lower(hex(id)) AS label FROM auth_users WHERE email_verified_at IS NULL");
    expect({ users: purged.ok && rowsOf(purged.data, "users"), left }).toEqual({ users: 2, left: [live.replaceAll("-", "")] });
  });

  it("leaves expired emailed codes to the next issue, which prunes them", async () => {
    const codes = createOtpStateStore(sqlite.client);
    const budget = { maxAttempts: 3, windowMs: 900_000, ceiling: 30, maxPending: 5 };
    const issue = (token: string, at: number, fill: number) =>
      codes.issue(USER_ID, { token, attempts: 0, issuedAt: at, expiresAt: at + 600_000 }, 60_000, new Uint8Array(32).fill(fill), budget, {
        sessionTokenHash: null,
      });
    const tokens = async () => labels("SELECT token AS label FROM auth_otp_state ORDER BY token");
    await issue("ZXhwaXJlZA", AT, 1);

    const purged = await purgeAuthEphemera(sqlite.client, AT + DAY_MS);
    const afterPurge = await tokens();
    const reissued = await issue("ZnJlc2g", AT + DAY_MS, 2);
    expect({ purged: purged.ok, afterPurge, reissued, afterIssue: await tokens() }).toEqual({
      purged: true,
      afterPurge: ["ZXhwaXJlZA"],
      reissued: { ok: true, data: { status: "issued" } },
      afterIssue: ["ZnJlc2g"],
    });
  });

  it("deletes the security events minted at or before the cutoff by their id, and keeps a newer one", async () => {
    const cutoff = AT - AUTH_SECURITY_EVENT_TTL_MS;
    for (const [type, minted] of [
      ["old", cutoff - DAY_MS],
      ["edge", cutoff],
      ["new", cutoff + 1],
    ] as const) {
      await run(
        "INSERT INTO auth_security_events (id, user_id, type, at) VALUES (?, ?, ?, ?)",
        createUuidv7Bytes({ now: () => minted })(),
        convertUuidToBytes(USER_ID),
        type,
        minted,
      );
    }
    const purged = await purgeAuthEphemera(sqlite.client, AT);
    expect(purged.ok && rowsOf(purged.data, "securityEvents")).toBe(2);
    expect(await labels("SELECT type AS label FROM auth_security_events")).toEqual(["new"]);
  });

  it("deletes the tokens revoked or expired past their retention, and keeps the live, the recently lapsed and the never-expiring", async () => {
    const cutoff = AT - AUTH_LAPSED_ACCESS_TOKEN_TTL_MS;
    const tokens: [string, number | null, number | null][] = [
      ["revoked-long-ago", null, cutoff],
      ["expired-long-ago", cutoff - 1, null],
      ["revoked-recently", cutoff - DAY_MS, cutoff + 1],
      ["expired-recently", cutoff + 1, null],
      ["expires-later", AT + DAY_MS, null],
      ["never-expires", null, null],
    ];
    for (const [index, [label, expiresAt, revokedAt]] of tokens.entries()) {
      await run(
        "INSERT INTO auth_access_tokens (id, user_id, token_hash, label, scopes, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, '[]', ?, ?, 0)",
        convertUuidToBytes(generateUuidv7()),
        convertUuidToBytes(USER_ID),
        new Uint8Array(32).fill(index),
        label,
        expiresAt,
        revokedAt,
      );
    }
    const purged = await purgeAuthEphemera(sqlite.client, AT);
    expect(purged.ok && rowsOf(purged.data, "accessTokens")).toBe(2);
    expect(await labels("SELECT label FROM auth_access_tokens ORDER BY label")).toEqual([
      "expired-recently",
      "expires-later",
      "never-expires",
      "revoked-recently",
    ]);
  });
});
