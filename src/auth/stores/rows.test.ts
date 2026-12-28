import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import type { FakeD1Options } from "../../testing/types";
import { AUTH_FACTOR_GUESS_CEILING, AUTH_OTP_GUESS_CEILING } from "../config";
import { AuthStoreError } from "../errors";
import { createAccessTokenStore } from "./access-tokens";
import { createAdminUserStore } from "./admin-users";
import { createChallengeStore } from "./challenges";
import { createCredentialStore } from "./credentials";
import { purgeAuthEphemera } from "./ephemera";
import { createSecurityEventStore } from "./events";
import { createFactorStore } from "./factors";
import { createIdentityLinkStore } from "./identity-links";
import { createNonceStore } from "./nonces";
import { createOtpStateStore } from "./otp-state";
import { createRecoveryCodeStore } from "./recovery-codes";
import { authGuardedDeleteOutcome, blobBytes, isAppKeyDeleteRefusal, MAX_PAGE_LIMIT, readFactor, storeError } from "./rows";
import { createAuthSessionStore } from "./sessions";
import type { FactorRow } from "./types";
import { createUserStore } from "./users";

const fixedUserId = generateUuidv7();
const otherId = generateUuidv7();
const ORIGIN = { sessionTokenHash: new Uint8Array(32) };
const BUDGET = { maxAttempts: 5, lockoutMs: 900_000, ceiling: AUTH_FACTOR_GUESS_CEILING };
const OTP_BUDGET = { maxAttempts: 3, windowMs: 900_000, ceiling: AUTH_OTP_GUESS_CEILING, maxPending: 5 };
const fixedFrame = new Uint8Array([9, 8, 7]);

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

describe("blobBytes", () => {
  it("reads bytes, an ArrayBuffer and a number array as the same bytes", () => {
    const bytes = new Uint8Array([1, 2, 3]);
    for (const shape of [bytes, bytes.buffer, [1, 2, 3]]) expect(blobBytes(shape)).toEqual(bytes);
  });

  it("refuses any other shape rather than reading it as empty bytes, naming no one table's store", () => {
    expect(() => blobBytes("010203")).toThrow(new TypeError("auth store: expected a BLOB column to read back as bytes"));
  });
});

describe("readFactor", () => {
  const row = (failedTotal: number, lockedAt: number | null): FactorRow => ({
    id: convertUuidToBytes(otherId),
    user_id: convertUuidToBytes(fixedUserId),
    kind: "totp-app",
    secret: null,
    last_counter: null,
    last_verified_at: null,
    failed_attempts: 2,
    failed_total: failedTotal,
    locked_at: lockedAt,
    confirmed_at: 1,
    created_at: 1,
    updated_at: 3,
  });

  it("carries the cross-window guess count and the lock instant, apart from the window's own count", () => {
    const read = [row(12, 7_000), row(0, null)].map((factor) => readFactor(factor));
    expect(read.map((factor) => [factor.failedAttempts, factor.failedTotal, factor.lockedAt])).toEqual([
      [2, 12, 7_000],
      [2, 0, null],
    ]);
  });
});

describe("storeError", () => {
  it("names the index a unique-constraint failure violated, stopping at the second colon", () => {
    const error = storeError("users.create", new Error("UNIQUE constraint failed: auth_users.email_key: SQLITE_CONSTRAINT (extended: X)"));
    expect([error.code, error.operation, error.constraint]).toEqual(["conflict", "users.create", "auth_users.email_key"]);
  });

  it("reports a CHECK failure as invalid, not as unavailable", () => {
    const cause = new Error("D1_ERROR: CHECK constraint failed: auth_users: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_CHECK)");
    const error = storeError("users.create", cause);
    expect([error.code, error.operation, error.constraint, error.cause]).toEqual(["invalid", "users.create", undefined, cause]);
  });

  it("reports a foreign-key refusal as reference, not as unavailable", () => {
    const cause = new Error("D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)");
    const error = storeError("adminUsers.remove", cause);
    expect([error.code, error.operation, error.constraint, error.cause]).toEqual(["reference", "adminUsers.remove", undefined, cause]);
  });

  it("reports anything else as unavailable, carrying the cause", () => {
    const cause = new Error("D1_ERROR: network");
    const error = storeError("users.findById", cause);
    expect(error).toBeInstanceOf(AuthStoreError);
    expect([error.code, error.constraint, error.cause]).toEqual(["unavailable", undefined, cause]);
  });
});

describe("every write reports whether a row changed", () => {
  function everyWrite(client: D1Client): Promise<{ ok: boolean; data?: unknown }>[] {
    const users = createUserStore(client);
    const factors = createFactorStore(client);
    const credentials = createCredentialStore(client);
    const links = createIdentityLinkStore(client);
    return [
      users.markEmailVerified(fixedUserId, "a@b.test", 1),
      users.changeEmail(fixedUserId, "c@d.test", "c@d.test", 1, { emailKey: "a@b.test", requestedAt: 1 }),
      users.claimEmailChange(fixedUserId, 1, 60_000),
      factors.confirm({ id: otherId, userId: fixedUserId, at: 1, origin: ORIGIN }),
      factors.recordVerification({ id: otherId, userId: fixedUserId, counter: 57, at: 1, frame: fixedFrame, guesses: null, origin: ORIGIN }),
      factors.recordVerification({ id: otherId, userId: fixedUserId, counter: 57, at: 1, frame: fixedFrame, guesses: 6, origin: ORIGIN }),
      factors.replaceSecret({ id: otherId, userId: fixedUserId, secret: fixedFrame, counter: 57, at: 1, origin: ORIGIN }),
      credentials.recordUse(otherId, 1, false, 1, 5, ORIGIN).then((used) => (used.ok ? { ok: true, data: used.data.used } : used)),
      credentials.relabel(otherId, fixedUserId, "Work laptop", 1),
      links.unlink(otherId, fixedUserId),
    ];
  }

  it("reports false from every write against a missing id, rather than returning success", async () => {
    const [client] = writerOf(() => 0);
    for (const outcome of await Promise.all(everyWrite(client))) expect(outcome).toEqual({ ok: true, data: false });
  });

  it("reports true from every write that matched a row", async () => {
    const [client] = writerOf(() => 1);
    for (const outcome of await Promise.all(everyWrite(client))) expect(outcome).toEqual({ ok: true, data: true });
  });
});

describe("an id that is not a canonical UUID", () => {
  const BAD_IDS = ["u9", "", "01a08574-257c-71bd-8eb7-f399ec130d3", "'; DROP TABLE auth_users; --"];

  function everyIdMethod(client: D1Client, id: string): [string, Promise<unknown>, unknown][] {
    const users = createUserStore(client);
    const admins = createAdminUserStore(client);
    const factors = createFactorStore(client);
    const credentials = createCredentialStore(client);
    const links = createIdentityLinkStore(client);
    const otp = createOtpStateStore(client);
    const none = { ok: true, data: null };
    const empty = { ok: true, data: [] };
    const unchanged = { ok: true, data: false };
    const missing = { ok: true, data: "not-found" };
    return [
      ["users.findById", users.findById(id), none],
      ["users.setWebAuthnIdIfAbsent", users.setWebAuthnIdIfAbsent(id, new Uint8Array([1]), 1), none],
      ["users.markEmailVerified", users.markEmailVerified(id, "a@b.test", 1), unchanged],
      ["users.changeEmail", users.changeEmail(id, "c@d.test", "c@d.test", 1, { emailKey: "a@b.test", requestedAt: 1 }), unchanged],
      ["users.claimEmailChange", users.claimEmailChange(id, 1, 60_000), unchanged],
      ["adminUsers.findById", admins.findById(id), none],
      ["adminUsers.list", admins.list({ after: id }), empty],
      ["adminUsers.setAdmin", admins.setAdmin({ id, isAdmin: false, at: 1, adminId: otherId }), missing],
      ["adminUsers.setDeactivated", admins.setDeactivated({ id, deactivated: true, at: 1, adminId: otherId }), missing],
      [
        "adminUsers.setAdmin — actor",
        admins.setAdmin({ id: fixedUserId, isAdmin: true, at: 1, adminId: id }),
        { ok: true, data: "actor-not-admin" },
      ],
      ["adminUsers.remove", admins.remove({ id, adminId: otherId }), missing],
      ["adminUsers.resetFactors", admins.resetFactors({ id, at: 1, adminId: otherId }), missing],
      ["securityEvents.listByUser", createSecurityEventStore(client).listByUser(id), empty],
      ["securityEvents.list — cursor", createSecurityEventStore(client).list({ after: id }), empty],
      ["securityEvents.listByUser — cursor", createSecurityEventStore(client).listByUser(fixedUserId, { after: id }), empty],
      ["factors.listByUser", factors.listByUser(id), empty],
      ["factors.find", factors.find(id, "passkey"), none],
      ["factors.listConfirmedKinds", factors.listConfirmedKinds(id, ["passkey"]), empty],
      ["factors.confirm", factors.confirm({ id, userId: fixedUserId, at: 1, origin: ORIGIN }), unchanged],
      ["factors.confirm — owner", factors.confirm({ id: otherId, userId: id, at: 1, origin: ORIGIN }), unchanged],
      ["factors.countAttempt", factors.countAttempt(id, "totp-app", 1, BUDGET, ORIGIN), { ok: true, data: { factor: null, lockStarted: false } }],

      [
        "factors.recordVerification",
        factors.recordVerification({ id, userId: fixedUserId, counter: 57, at: 1, frame: fixedFrame, guesses: null, origin: ORIGIN }),
        unchanged,
      ],
      [
        "factors.recordVerification — owner",
        factors.recordVerification({ id: otherId, userId: id, counter: 57, at: 1, frame: fixedFrame, guesses: null, origin: ORIGIN }),
        unchanged,
      ],
      [
        "factors.replaceSecret",
        factors.replaceSecret({ id, userId: fixedUserId, secret: fixedFrame, counter: 57, at: 1, origin: ORIGIN }),
        unchanged,
      ],
      [
        "factors.replaceSecret — owner",
        factors.replaceSecret({ id: otherId, userId: id, secret: fixedFrame, counter: 57, at: 1, origin: ORIGIN }),
        unchanged,
      ],
      ["factors.remove", factors.remove({ id, userId: fixedUserId, at: 8_000, origin: ORIGIN, floor: [] }), missing],
      ["factors.remove — owner", factors.remove({ id: otherId, userId: id, at: 8_000, origin: ORIGIN, floor: [] }), missing],
      ["credentials.listByUser", credentials.listByUser(id), empty],
      ["credentials.recordUse", credentials.recordUse(id, 1, false, 1, 5, ORIGIN), { ok: true, data: { used: false, guesses: null } }],
      ["credentials.relabel", credentials.relabel(id, fixedUserId, "Work laptop", 1), unchanged],
      ["credentials.relabel — owner", credentials.relabel(otherId, id, "Work laptop", 1), unchanged],
      ["credentials.removeForUser", credentials.removeForUser(id, fixedUserId, 8_000, ORIGIN, []), missing],
      ["credentials.removeForUser — owner", credentials.removeForUser(otherId, id, 8_000, ORIGIN, []), missing],
      ["identityLinks.listByUser", links.listByUser(id), empty],
      ["identityLinks.unlink", links.unlink(id, fixedUserId), unchanged],
      ["identityLinks.unlink — owner", links.unlink(otherId, id), unchanged],
      [
        "otpState.issue",
        otp.issue(id, { token: "c2VhbGVk", attempts: 0, issuedAt: 1, expiresAt: 2 }, 60_000, new Uint8Array(32), OTP_BUDGET, ORIGIN),
        { ok: true, data: { status: "refused" } },
      ],
      [
        "otpState.countAttempt",
        otp.countAttempt(id, 1, OTP_BUDGET, new Uint8Array(32)),
        { ok: true, data: { state: null, ceilingReached: false } },
      ],
      ["otpState.read", otp.read(id, 1, new Uint8Array(32)), none],
      ["otpState.discard", otp.discard(id, "c2VhbGVk"), { ok: true, data: undefined }],
      ["otpState.clear", otp.clear(id, 1, 3, ORIGIN), none],
      ["otpState.unlock", otp.unlock(id, 1, 1), unchanged],
      ["sessions.listByUser", createAuthSessionStore(client).listByUser(id, 1), empty],
      ["sessions.revoke", createAuthSessionStore(client).revoke(id, otherId, 1, ORIGIN), unchanged],
      ["sessions.revoke — session", createAuthSessionStore(client).revoke(fixedUserId, id, 1, ORIGIN), unchanged],
      ["sessions.revokeOthers", createAuthSessionStore(client).revokeOthers(id, 1, ORIGIN), { ok: true, data: 0 }],
    ];
  }

  it("settles every id-taking method to its own not-found answer, rather than rejecting", async () => {
    for (const id of BAD_IDS) {
      const [client] = writerOf(
        () => 1,
        () => [{ id: 1 }],
      );
      for (const [operation, call, expected] of everyIdMethod(client, id)) {
        expect(`${operation}: ${JSON.stringify(await call)}`).toBe(`${operation}: ${JSON.stringify(expected)}`);
      }
    }
  });

  it("binds no statement at all, so a crafted id never reaches the database", async () => {
    const [client, db] = writerOf(
      () => 1,
      () => [{ id: 1 }],
    );
    await Promise.all(everyIdMethod(client, "u9").map(([, call]) => call));
    expect(db.calls).toEqual([]);
  });

  it("reports an insert against a malformed owner as reference, never as a throw", async () => {
    const [client] = writerOf(() => 1);
    const inserts = [
      createFactorStore(client).enroll({ userId: "u9", kind: "passkey" }, 1),
      createCredentialStore(client).create(
        { userId: "u9", credentialId: "Y3JlZA", publicKey: new Uint8Array([1]), algorithm: -7, signCount: 0 },
        1,
        ORIGIN,
      ),
      createIdentityLinkStore(client).link({ userId: "u9", provider: "github", subject: "42" }, 1),
      createAuthSessionStore(client).create({ tokenHash: new Uint8Array(32), userId: "u9", signedInAt: 1, signedInWith: "email-otp" }, null),
    ];
    for (const outcome of await Promise.all(inserts)) {
      expect(outcome.ok).toBe(false);
      const error = outcome.ok ? null : outcome.error;
      expect(error).toBeInstanceOf(AuthStoreError);
      expect((error as AuthStoreError).code).toBe("reference");
    }
  });
});

describe("a row that will not decode", () => {
  const CORRUPT = { id: "not-bytes", user_id: "not-bytes", public_key: "not-bytes", transports: null, kind: "passkey", algorithm: -7 };

  function everyReader(client: D1Client): [string, Promise<{ ok: boolean; error?: unknown }>][] {
    return [
      ["users.findById", createUserStore(client).findById(fixedUserId)],
      ["users.findByEmailKey", createUserStore(client).findByEmailKey("a@b.test")],
      ["adminUsers.findById", createAdminUserStore(client).findById(fixedUserId)],
      ["adminUsers.list", createAdminUserStore(client).list()],
      ["adminUsers.search", createAdminUserStore(client).search("ada")],
      ["factors.listByUser", createFactorStore(client).listByUser(fixedUserId)],
      ["factors.find", createFactorStore(client).find(fixedUserId, "passkey")],
      ["credentials.listByUser", createCredentialStore(client).listByUser(fixedUserId)],
      ["credentials.findByCredentialId", createCredentialStore(client).findByCredentialId("Y3JlZA")],
      ["identityLinks.find", createIdentityLinkStore(client).find("github", "42")],
      ["identityLinks.listByUser", createIdentityLinkStore(client).listByUser(fixedUserId)],
      ["sessions.resolve", createAuthSessionStore(client).resolve(new Uint8Array(32), 1)],
      ["sessions.listByUser", createAuthSessionStore(client).listByUser(fixedUserId, 1)],
      ["securityEvents.list", createSecurityEventStore(client).list()],
      ["securityEvents.listByUser", createSecurityEventStore(client).listByUser(fixedUserId)],
    ];
  }

  it("reports unavailable from every reader, rather than rejecting", async () => {
    const [client] = clientOf(() => [CORRUPT]);
    for (const [operation, call] of everyReader(client)) {
      const outcome = await call;
      expect(`${operation}: ${outcome.ok}`).toBe(`${operation}: false`);
      expect(outcome.error).toBeInstanceOf(AuthStoreError);
      expect((outcome.error as AuthStoreError).code).toBe("unavailable");
    }
  });

  it("reads transports that are not a JSON array as none, rather than throwing on the parse", async () => {
    const row = { id: new Uint8Array(16), user_id: new Uint8Array(16), public_key: new Uint8Array([1]), transports: '"usb"', algorithm: -7 };
    const [client] = clientOf(() => [row]);
    const outcome = await createCredentialStore(client).findByCredentialId("Y3JlZA");
    expect(outcome.ok && outcome.data?.transports).toEqual([]);
  });

  it("reads a credential with no public key as empty bytes, matching the columns that already guard null", async () => {
    const row = { id: new Uint8Array(16), user_id: new Uint8Array(16), public_key: null, transports: null, algorithm: -7 };
    const [client] = clientOf(() => [row]);
    const outcome = await createCredentialStore(client).findByCredentialId("Y3JlZA");
    expect(outcome.ok && outcome.data?.publicKey).toEqual(new Uint8Array());
  });
});

describe("a page limit outside the range a statement may bind", () => {
  async function limitBoundBy(limit: number | undefined, search = false): Promise<unknown> {
    const [client, db] = clientOf(() => []);
    const admins = createAdminUserStore(client);
    const page = limit === undefined ? undefined : { limit };
    if (search) await admins.search("ada", page);
    else await admins.list(page);
    return db.calls[0]?.params.at(-1);
  }

  it.each([
    { label: "listing", search: false },
    { label: "search", search: true },
  ])("binds 50 rows on $label when the caller names no limit, or one that is not finite", async ({ search }) => {
    const bound: Record<string, unknown> = {};
    for (const [name, limit] of [
      ["none", undefined],
      ["NaN", Number.NaN],
      ["Infinity", Number.POSITIVE_INFINITY],
    ] as const) {
      bound[name] = await limitBoundBy(limit, search);
    }
    expect(bound).toEqual({ none: 50, NaN: 50, Infinity: 50 });
  });

  it.each([
    { label: "listing", search: false },
    { label: "search", search: true },
  ])("binds at most 200 rows on $label: 200 binds whole, 201 is cut to 200", async ({ search }) => {
    expect([await limitBoundBy(200, search), await limitBoundBy(201, search)]).toEqual([200, 200]);
  });

  it("clamps a zero, a negative and a fractional limit up to one row", async () => {
    for (const limit of [0, -1, -1000, 0.5]) expect(`${limit} → ${await limitBoundBy(limit)}`).toBe(`${limit} → 1`);
  });

  it("clamps an oversized limit down to the ceiling, on both listing and search", async () => {
    expect(await limitBoundBy(1_000_000)).toBe(MAX_PAGE_LIMIT);
    expect(await limitBoundBy(1_000_000, true)).toBe(MAX_PAGE_LIMIT);
  });

  it("binds a limit already inside the range unchanged", async () => {
    expect(await limitBoundBy(25)).toBe(25);
  });
});

describe("schema drift", () => {
  const schema = readFileSync(new URL("../schema.sql", import.meta.url).pathname, "utf-8");

  function schemaColumns(ddl: string): Map<string, Set<string>> {
    const tables = new Map<string, Set<string>>();
    for (const match of ddl.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\) STRICT;/g)) {
      const [, table = "", body = ""] = match;
      const columns = new Set<string>();
      for (const line of body.split("\n")) {
        const bare = line.replace(/--.*$/, "").trim();
        const name = /^(\w+)\s+(BLOB|TEXT|INTEGER|REAL|ANY)\b/.exec(bare)?.[1];
        if (name) columns.add(name);
      }
      tables.set(table, columns);
    }
    return tables;
  }

  const TABLES = schemaColumns(schema);

  const KEYWORDS = new Set(
    `SELECT FROM WHERE AND OR NOT NULL IS INSERT INTO VALUES UPDATE SET DELETE ORDER BY ASC DESC LIMIT OFFSET COUNT AS IN ON JOIN LEFT INNER GROUP HAVING DISTINCT EXISTS LIKE ESCAPE EXCLUDED CHANGES ROWID SUBSTR JSON_GROUP_ARRAY`.split(
      " ",
    ),
  );

  function unknownColumns(statement: string): string[] {
    const named = [...statement.matchAll(/\bauth_\w+\b/g)].map((match) => match[0]);
    const allowed = new Set<string>();
    for (const table of named) for (const column of TABLES.get(table) ?? []) allowed.add(column);
    // A table alias qualifies columns, so it is a name of the statement's own.
    for (const [, alias = ""] of statement.matchAll(/\bauth_\w+ AS (\w+)/g)) allowed.add(alias);
    const missing: string[] = [];
    // An `AS` alias names a result column, not a stored one, so it is not the schema's to declare.
    const scanned = statement.replace(/\bAS\s+\w+/gi, "").replace(/\(SELECT (?:value|unhex\(value\)) FROM json_each\(\?\)\)/g, "(?)");
    for (const match of scanned.matchAll(/[a-z_][a-z0-9_]*/g)) {
      const word = match[0];
      if (KEYWORDS.has(word.toUpperCase()) || word.startsWith("auth_") || allowed.has(word)) continue;
      missing.push(word);
    }
    return missing;
  }

  const STALE_SESSION_ROW = {
    id: convertUuidToBytes(fixedUserId),
    email: "a@b.test",
    is_admin: 0,
    session_id: convertUuidToBytes(otherId),
    signed_in_at: 1,
    expires_at: 2,
    step_up_at: null,
    step_up_kind: null,
    last_seen_at: 1,
    device: null,
    factor_kinds: "[]",
  };

  interface Batched {
    readonly sql: string;
    readonly params: readonly unknown[];
  }

  async function everyStatement(): Promise<string[]> {
    return (await everyWrite()).statements;
  }

  interface Swept {
    readonly store: object;
    readonly calls: Readonly<Record<string, () => Promise<unknown>>>;
  }

  function swept<S extends object>(store: S, calls: NoInfer<{ readonly [K in keyof S]: (store: S) => Promise<unknown> }>): Swept {
    const entries = Object.entries(calls as Record<string, (store: S) => Promise<unknown>>);
    return { store, calls: Object.fromEntries(entries.map(([method, call]) => [method, () => call(store)])) };
  }

  function everyStore(client: D1Client): readonly Swept[] {
    return [
      swept(createUserStore(client), {
        findById: (users) => users.findById(fixedUserId),
        findByEmailKey: (users) => users.findByEmailKey("a@b.test"),
        findByWebAuthnId: (users) => users.findByWebAuthnId(new Uint8Array([1, 2])),
        create: (users) => users.create({ email: "a@b.test", emailKey: "a@b.test" }, 1),
        setWebAuthnIdIfAbsent: (users) => users.setWebAuthnIdIfAbsent(fixedUserId, new Uint8Array([1, 2]), 1),
        markEmailVerified: (users) => users.markEmailVerified(fixedUserId, "a@b.test", 1),
        changeEmail: (users) => users.changeEmail(fixedUserId, "c@d.test", "c@d.test", 1, { emailKey: "a@b.test", requestedAt: 1 }),
        claimEmailChange: (users) => users.claimEmailChange(fixedUserId, 1, 60_000),
      }),
      swept(createAdminUserStore(client), {
        findById: (admins) => admins.findById(fixedUserId),
        findByIds: (admins) => admins.findByIds([fixedUserId, otherId]),
        listLocks: (admins) => admins.listLocks(fixedUserId),
        list: async (admins) => {
          await admins.list();
          await admins.list({ after: otherId });
          for (const filter of ["admins", "deactivated", "locked", "unverified"] as const) {
            await admins.list({ filter });
            await admins.list({ filter, after: otherId });
          }
        },
        search: async (admins) => {
          await admins.search("a@b.test");
          await admins.search("a@b.test", { after: "a@b.test" });
        },
        countAdmins: (admins) => admins.countAdmins(),
        claimFirstAdmin: (admins) => admins.claimFirstAdmin(fixedUserId, 1, { replaces: new Uint8Array(32), tokenHash: new Uint8Array(32) }),
        setAdmin: async (admins) => {
          await admins.setAdmin({ id: fixedUserId, isAdmin: true, at: 1, adminId: otherId });
          await admins.setAdmin({ id: fixedUserId, isAdmin: false, at: 1, adminId: otherId });
        },
        setDeactivated: async (admins) => {
          await admins.setDeactivated({ id: fixedUserId, deactivated: true, at: 1, adminId: otherId });
          await admins.setDeactivated({ id: fixedUserId, deactivated: false, at: 1, adminId: otherId });
        },
        revokeSessions: async (admins) => {
          await admins.revokeSessions({ id: fixedUserId, at: 1, adminId: otherId });
          await admins.revokeSessions({ id: fixedUserId, sessionId: otherId, at: 1, adminId: otherId });
        },
        remove: (admins) => admins.remove({ id: fixedUserId, adminId: otherId }),
        resetFactors: (admins) => admins.resetFactors({ id: fixedUserId, at: 1, adminId: otherId }),
        clearLocks: (admins) => admins.clearLocks({ id: fixedUserId, at: 1, adminId: otherId }),
      }),
      swept(createFactorStore(client), {
        listByUser: (factors) => factors.listByUser(fixedUserId),
        find: (factors) => factors.find(fixedUserId, "passkey"),
        listConfirmedKinds: (factors) => factors.listConfirmedKinds(fixedUserId, ["passkey", "totp-app"]),
        enroll: (factors) => factors.enroll({ userId: fixedUserId, kind: "passkey" }, 1),
        confirm: (factors) => factors.confirm({ id: otherId, userId: fixedUserId, at: 1, origin: ORIGIN }),
        countAttempt: (factors) => factors.countAttempt(fixedUserId, "totp-app", 1, BUDGET, ORIGIN),
        recordVerification: async (factors) => {
          await factors.recordVerification({
            id: otherId,
            userId: fixedUserId,
            counter: 57,
            at: 1,
            frame: fixedFrame,
            guesses: null,
            origin: ORIGIN,
          });
          await factors.recordVerification({ id: otherId, userId: fixedUserId, counter: 57, at: 1, frame: fixedFrame, guesses: 6, origin: ORIGIN });
        },
        replaceSecret: (factors) =>
          factors.replaceSecret({ id: otherId, userId: fixedUserId, secret: fixedFrame, counter: 57, at: 1, origin: ORIGIN }),
        countSecretsNotUnder: (factors) => factors.countSecretsNotUnder("totp-app", "AAAAAAAA"),
        remove: (factors) => factors.remove({ id: otherId, userId: fixedUserId, at: 8_000, origin: ORIGIN, floor: [] }),
      }),
      swept(createCredentialStore(client), {
        listByUser: (credentials) => credentials.listByUser(fixedUserId),
        findByCredentialId: (credentials) => credentials.findByCredentialId("Y3JlZA"),
        create: (credentials) =>
          credentials.create(
            { userId: fixedUserId, credentialId: "Y3JlZA", publicKey: new Uint8Array([1]), algorithm: -7, signCount: 0 },
            1,
            ORIGIN,
          ),
        recordUse: (credentials) => credentials.recordUse(otherId, 1, false, 1, 5, ORIGIN),
        relabel: (credentials) => credentials.relabel(otherId, fixedUserId, "Work laptop", 1),
        removeForUser: async (credentials) => {
          await credentials.removeForUser(otherId, fixedUserId, 8_000, ORIGIN, []);
          await credentials.removeForUser(otherId, fixedUserId, 8_000, { sessionTokenHash: null }, []);
        },
      }),
      swept(createIdentityLinkStore(client), {
        find: (links) => links.find("github", "42"),
        listByUser: (links) => links.listByUser(fixedUserId),
        link: (links) => links.link({ userId: fixedUserId, provider: "github", subject: "42" }, 1),
        unlink: (links) => links.unlink(otherId, fixedUserId),
      }),
      swept(createOtpStateStore(client), {
        issue: (otp) =>
          otp.issue(fixedUserId, { token: "c2VhbGVk", attempts: 0, issuedAt: 1, expiresAt: 2 }, 60_000, new Uint8Array(32), OTP_BUDGET, ORIGIN),
        countAttempt: (otp) => otp.countAttempt(fixedUserId, 1, OTP_BUDGET, new Uint8Array(32)),
        read: (otp) => otp.read(fixedUserId, 1, new Uint8Array(32)),
        discard: (otp) => otp.discard(fixedUserId, "c2VhbGVk"),
        clear: (otp) => otp.clear(fixedUserId, 1, 3, ORIGIN),
        unlock: (otp) => otp.unlock(fixedUserId, 1, 1),
      }),
      swept(createChallengeStore(client), {
        put: (challenges) => challenges.put("k1", { challenge: "Y2g", sessionId: "s1" }, 300),
        take: (challenges) => challenges.take("k1"),
        peek: (challenges) => challenges.peek("k1"),
      }),
      swept(createNonceStore(client), { markConsumed: (nonces) => nonces.markConsumed("n1", 900) }),
      swept(createAccessTokenStore(client), {
        create: (tokens) =>
          tokens.create({ userId: fixedUserId, tokenHash: new Uint8Array(32), label: "CLI", scopes: ["notes:read"], expiresAt: 2 }, 1),
        findByHash: (tokens) => tokens.findByHash(new Uint8Array(32)),
        listByUser: (tokens) => tokens.listByUser(fixedUserId),
        recordUse: (tokens) => tokens.recordUse(otherId, 1, 60_000),
        revoke: (tokens) => tokens.revoke(otherId, fixedUserId, 1),
      }),
      swept(createRecoveryCodeStore(client), {
        stage: (codes) => codes.stage(fixedUserId, [new Uint8Array(32)], 1),
        holdsStaged: (codes) => codes.holdsStaged(fixedUserId, new Uint8Array(32)),
        commit: (codes) => codes.commit(fixedUserId, otherId, new Uint8Array(32), 1, ORIGIN),
        consume: (codes) => codes.consume(fixedUserId, otherId, new Uint8Array(32), 1, 5, ORIGIN),
        remaining: (codes) => codes.remaining(fixedUserId),
      }),
      swept(createAuthSessionStore(client), {
        create: (sessions) =>
          sessions.create(
            {
              tokenHash: new Uint8Array(32),
              userId: fixedUserId,
              signedInAt: 1,
              signedInWith: "email-otp",
              stepUp: { at: 1, kind: "passkey" },
              device: "Firefox on Linux",
            },
            new Uint8Array(32),
          ),
        resolve: (sessions) => sessions.resolve(new Uint8Array(32), 1),
        rotate: async (sessions) => {
          await sessions.rotate(new Uint8Array(32), new Uint8Array(32), { at: 1, kind: "recovery-code" });
          await sessions.rotate(new Uint8Array(32), new Uint8Array(32));
        },
        remove: (sessions) => sessions.remove(new Uint8Array(32)),
        listByUser: (sessions) => sessions.listByUser(fixedUserId, 1),
        revoke: (sessions) => sessions.revoke(fixedUserId, otherId, 1, ORIGIN),
        revokeOthers: async (sessions) => {
          await sessions.revokeOthers(fixedUserId, 1, ORIGIN);
          await sessions.revokeOthers(fixedUserId, 1, { sessionTokenHash: null });
        },
      }),
      swept(createSecurityEventStore(client), {
        list: async (events) => {
          await events.list();
          await events.list({ after: otherId, byAdmin: true });
        },
        listByUser: async (events) => {
          await events.listByUser(fixedUserId);
          await events.listByUser(fixedUserId, { after: otherId });
        },
      }),
    ];
  }

  async function everyWrite(): Promise<{ readonly statements: string[]; readonly batches: Batched[][] }> {
    const [client, db] = clientOf(() => []);
    const batches: Batched[][] = [];
    const batch = db.batch;
    db.batch = (statements) => {
      batches.push(statements.map((statement) => statement as unknown as Batched));
      return batch(statements);
    };
    for (const { calls } of everyStore(client)) for (const call of Object.values(calls)) await call();
    await purgeAuthEphemera(client, 1);
    const [seenClient, seenDb] = clientOf(() => [{ ...STALE_SESSION_ROW }]);
    await createAuthSessionStore(seenClient).resolve(new Uint8Array(32), 600_000);
    return { statements: [...db.calls, ...seenDb.calls].map((call) => call.sql), batches };
  }

  it("sweeps every method each store has, so a method added to a store joins both sweeps below", () => {
    for (const { store, calls } of everyStore(clientOf()[0])) expect(Object.keys(calls).sort()).toEqual(Object.keys(store).sort());
  });

  it("parses every table and its columns out of the DDL", () => {
    expect([...TABLES.keys()].sort()).toEqual([
      "auth_access_tokens",
      "auth_challenges",
      "auth_credentials",
      "auth_factors",
      "auth_identity_links",
      "auth_nonces",
      "auth_otp_budget",
      "auth_otp_state",
      "auth_recovery_codes",
      "auth_security_events",
      "auth_sessions",
      "auth_user_tombstones",
      "auth_users",
    ]);
    expect([...(TABLES.get("auth_users") ?? [])].sort()).toEqual([
      "created_at",
      "deactivated_at",
      "email",
      "email_change_requested_at",
      "email_key",
      "email_verified_at",
      "id",
      "is_admin",
      "updated_at",
      "webauthn_id",
    ]);
  });

  it("declares every auth table with a rowid, which the purge's bounded steps select by", () => {
    const tables = schema
      .replace(/--.*$/gm, "")
      .split(";")
      .map((statement) => statement.trim())
      .filter((statement) => statement.startsWith("CREATE TABLE"));
    expect(tables).toHaveLength(TABLES.size);
    expect(tables.filter((statement) => /\bWITHOUT\s+ROWID\b/i.test(statement))).toEqual([]);
  });

  it("gives a security event row exactly its type, factor kind, public session id, admin id and time beside its keys — no column for an address, a client detail or a secret", () => {
    expect([...(TABLES.get("auth_security_events") ?? [])].sort()).toEqual([
      "admin_id",
      "at",
      "factor_kind",
      "id",
      "session_id",
      "type",
      "user_id",
    ]);
  });

  it("names no column the schema lacks, across every adapter statement", async () => {
    const statements = await everyStatement();
    expect(statements.length).toBeGreaterThan(20);
    for (const statement of statements) {
      expect(`${statement.replace(/\s+/g, " ").slice(0, 60)} → ${unknownColumns(statement).join(", ")}`).toBe(
        `${statement.replace(/\s+/g, " ").slice(0, 60)} → `,
      );
    }
  });

  it("guards every `changes() > 0` on the write directly before it in its own batch, never on a read or on nothing", async () => {
    const { statements, batches } = await everyWrite();
    const squash = (sql: string) => sql.replace(/\s+/g, " ").trim();
    const guarded = batches.flatMap((carried) =>
      carried.flatMap((statement, index) =>
        statement.sql.includes("changes()")
          ? [/^(INSERT|UPDATE|DELETE) /.test(squash(carried[index - 1]?.sql ?? "")) ? "after a write" : squash(statement.sql)]
          : [],
      ),
    );
    expect({
      guarded: [...new Set(guarded)],
      outsideBatches: statements.filter((sql) => sql.includes("changes()")).length - guarded.length,
    }).toEqual({ guarded: ["after a write"], outsideBatches: 0 });
  });

  it("writes every security event type beside a change in its batch, from the owner, a factor kind, the acting session's public id, an admin id and the time alone", async () => {
    const EVENT =
      /^INSERT INTO auth_security_events \(id, user_id, type, factor_kind, session_id, admin_id, at\) SELECT \?, (\?|\(SELECT user_id FROM auth_sessions WHERE token_hash = \?\)|\(SELECT user_id FROM auth_credentials WHERE id = \?\)), \?, (\?|\(SELECT kind FROM auth_factors WHERE id = \? AND user_id = \?\)), (NULL|\(SELECT id FROM auth_sessions WHERE token_hash = \?\)), \?, \? WHERE .+$/;
    const bytesOf = (value: unknown) => (value instanceof Uint8Array ? [...value].join(",") : String(value));
    const ids = new Map([
      [bytesOf(convertUuidToBytes(fixedUserId)), "the account"],
      [bytesOf(convertUuidToBytes(otherId)), "another account"],
    ]);
    const ownerOf = (user: string | undefined) => (user?.includes("auth_credentials") ? "the credential's owner" : "the session's owner");
    const { batches } = await everyWrite();
    const events = batches.flatMap((carried) =>
      carried
        .filter((statement) => statement.sql.includes("INSERT INTO auth_security_events"))
        .map((statement) => {
          const shape = EVENT.exec(statement.sql.replace(/\s+/g, " ").trim());
          if (shape === null) {
            const unrecognized = `a statement of another shape: ${statement.sql}`;
            return {
              type: unrecognized,
              owner: unrecognized,
              kind: unrecognized,
              session: unrecognized,
              admin: unrecognized,
              at: unrecognized,
              batch: unrecognized,
            };
          }
          const [, user, kind, session] = shape;
          const kindParams = kind === "?" ? 1 : 2;
          const sessionParams = session === "NULL" ? 0 : 1;
          const admin = statement.params[3 + kindParams + sessionParams];
          const changes = carried.filter((other) => other !== statement && /^\s*(INSERT|UPDATE|DELETE) /.test(other.sql)).length;
          return {
            type: statement.params[2],
            owner: user === "?" ? (ids.get(bytesOf(statement.params[1])) ?? "a value that is no account id") : ownerOf(user),
            kind: kind === "?" ? statement.params[3] : "the factor row's kind",
            session: session === "NULL" ? "no session" : "the session's public id",
            admin: admin === null ? "no admin" : (ids.get(bytesOf(admin)) ?? "a value that is no account id"),
            at: typeof statement.params[4 + kindParams + sessionParams],
            batch: changes > 0 ? "beside a change" : "alone",
          };
        }),
    );
    const distinct = (field: keyof (typeof events)[number]) => [...new Set(events.map((event) => String(event[field])))].sort();
    expect({
      type: distinct("type"),
      owner: distinct("owner"),
      kind: distinct("kind"),
      session: distinct("session"),
      admin: distinct("admin"),
      at: distinct("at"),
      batch: distinct("batch"),
    }).toEqual({
      type: [
        "account-deactivated",
        "account-reactivated",
        "admin-granted",
        "admin-revoked",
        "email-changed",
        "factor-added",
        "factor-guesses",
        "factor-locked",
        "factor-removed",
        "factor-replaced",
        "factors-reset",
        "locks-cleared",
        "otp-locked",
        "recovery-code-used",
        "recovery-codes-issued",
        "sessions-revoked",
        "signed-in",
        "stepped-up",
      ],
      owner: ["the account", "the credential's owner", "the session's owner"],
      kind: ["email-otp", "null", "passkey", "recovery-code", "the factor row's kind", "totp-app"],
      session: ["no session", "the session's public id"],
      admin: ["another account", "no admin", "the account"],
      at: ["number"],
      batch: ["beside a change"],
    });
  });

  it("reports a column the schema lacks, so the check above can actually fail", () => {
    expect(unknownColumns("SELECT last_login FROM auth_users WHERE id = ?")).toEqual(["last_login"]);
    expect(unknownColumns("UPDATE auth_factors SET rotated_at = ? WHERE id = ?")).toEqual(["rotated_at"]);
  });

  it("reports a column that exists on another table but not the one being queried", () => {
    expect(unknownColumns("SELECT sign_count FROM auth_users WHERE id = ?")).toEqual(["sign_count"]);
  });
});

describe("isAppKeyDeleteRefusal", () => {
  it("is true for a foreign-key, NOT NULL or CHECK refusal, and false for a UNIQUE refusal, an outage or an unrecognized error", () => {
    const failures = [
      "D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT",
      "D1_ERROR: NOT NULL constraint failed: app_devices.sid: SQLITE_CONSTRAINT",
      "D1_ERROR: CHECK constraint failed: owner IS NOT NULL: SQLITE_CONSTRAINT",
      "D1_ERROR: UNIQUE constraint failed: app_archive.id: SQLITE_CONSTRAINT",
      "D1_ERROR: Network connection lost.",
      "something else",
    ];
    expect(failures.map((failure) => isAppKeyDeleteRefusal(new Error(failure)))).toEqual([true, true, true, false, false, false]);
  });
});

describe("authGuardedDeleteOutcome", () => {
  it("answers `not-found` for no probe row or a probe that found nothing, whatever the delete wrote", () => {
    expect([
      authGuardedDeleteOutcome("op.remove", undefined, 1, "refused"),
      authGuardedDeleteOutcome("op.remove", { present: 0, removable: 0 }, 1, "refused"),
    ]).toEqual([
      { ok: true, data: "not-found" },
      { ok: true, data: "not-found" },
    ]);
  });

  it("answers the caller's refusal where the row is present but not removable", () => {
    expect(authGuardedDeleteOutcome("op.remove", { present: 1, removable: 0 }, 0, "refused")).toEqual({ ok: true, data: "refused" });
  });

  it("answers `changed` where the delete removed the row the probe allowed", () => {
    expect(authGuardedDeleteOutcome("op.remove", { present: 1, removable: 1 }, 1, "refused")).toEqual({ ok: true, data: "changed" });
  });

  it("reports a delete that removed nothing after the probe allowed it as a store error naming the operation", () => {
    const outcome = authGuardedDeleteOutcome("op.remove", { present: 1, removable: 1 }, 0, "refused");
    expect(!outcome.ok && [outcome.error.code, outcome.error.operation]).toEqual(["unavailable", "op.remove"]);
  });
});
