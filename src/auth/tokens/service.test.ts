import { describe, expect, it } from "bun:test";

import { bytesToHex } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { err, ok } from "../../result/result";
import { convertUuidToBytes } from "../../storage/db/uuid";
import { AUTH_ACCESS_TOKEN_MAX_LIFETIME_MS, AUTH_ACCESS_TOKEN_USE_INTERVAL_MS } from "../config";
import { AuthStoreError } from "../errors";
import { createAccessTokenStore } from "../stores/access-tokens";
import { createAdminUserStore } from "../stores/admin-users";
import { openAuthSqlite } from "../stores/schema.fixture";
import type { AccessTokenStore, AuthAccessToken, AuthAccessTokenInput } from "../types";
import { formatAccessToken } from "./codec";
import { createAccessTokenService } from "./service";

const AT = 1_700_000_000_000;
const DAY_MS = 86_400_000;
const USER_ID = "01a08574-257c-71bd-8eb7-f399ec130d31";

interface StoredToken {
  readonly record: AuthAccessToken;
  readonly input: AuthAccessTokenInput;
}

interface FakeTokenStore {
  readonly store: AccessTokenStore;
  readonly rows: StoredToken[];
  readonly calls: string[];
  readonly uses: [string, number, number][];
}

function createFakeTokenStore(fail: readonly (keyof AccessTokenStore)[] = [], recordUse = true): FakeTokenStore {
  const rows: StoredToken[] = [];
  const calls: string[] = [];
  const uses: [string, number, number][] = [];
  const outage = (operation: string) => Promise.resolve(err(new AuthStoreError("unavailable", operation)));
  const store: AccessTokenStore = {
    create(input, at) {
      calls.push("create");
      if (fail.includes("create")) return Promise.resolve(err(new AuthStoreError("conflict", "accessTokens.create", { constraint: "x" })));
      const record: AuthAccessToken = {
        id: `t${rows.length + 1}`,
        userId: input.userId,
        label: input.label,
        scopes: input.scopes,
        expiresAt: input.expiresAt,
        lastUsedAt: null,
        revokedAt: null,
        createdAt: at,
      };
      rows.push({ record, input });
      return Promise.resolve(ok(record));
    },
    findByHash(tokenHash) {
      calls.push("findByHash");
      if (fail.includes("findByHash")) return outage("accessTokens.findByHash");
      const found = rows.find((row) => bytesToHex(row.input.tokenHash) === bytesToHex(tokenHash));
      return Promise.resolve(ok(found?.record ?? null));
    },
    listByUser(userId) {
      calls.push("listByUser");
      if (fail.includes("listByUser")) return outage("accessTokens.listByUser");
      return Promise.resolve(ok(rows.filter((row) => row.record.userId === userId).map((row) => row.record)));
    },
    recordUse(id, at, intervalMs) {
      calls.push("recordUse");
      uses.push([id, at, intervalMs]);
      if (fail.includes("recordUse")) return outage("accessTokens.recordUse");
      return Promise.resolve(ok(recordUse));
    },
    revoke(id, userId, at) {
      calls.push(`revoke ${id} ${userId} ${at}`);
      return Promise.resolve(ok(true));
    },
  };
  return { store, rows, calls, uses };
}

const SCOPES = ["notes:read", "notes:write"] as const;

function serviceOver(fake: FakeTokenStore, overrides: { maxLifetimeMs?: number | null; useIntervalMs?: number } = {}) {
  return createAccessTokenService({ store: fake.store, prefix: "nt_", scopes: SCOPES, ...overrides });
}

async function issued(fake: FakeTokenStore, scopes: readonly (typeof SCOPES)[number][] = ["notes:read"], expiresAt: number | null = AT + DAY_MS) {
  const outcome = await serviceOver(fake).issue({ userId: USER_ID, label: "CLI", scopes, expiresAt }, AT);
  if (!outcome.ok) throw new Error(`issue failed: ${String(outcome.error)}`);
  return outcome.data;
}

function rewriteFirst(fake: FakeTokenStore, change: Partial<AuthAccessToken>): void {
  const [row] = fake.rows;
  if (row === undefined) throw new Error("no row to rewrite");
  fake.rows[0] = { ...row, record: { ...row.record, ...change } };
}

describe("createAccessTokenService — construction", () => {
  const build = (options: Record<string, unknown>) => () =>
    createAccessTokenService({ store: createFakeTokenStore().store, prefix: "nt_", scopes: SCOPES, ...options } as never);

  it("throws on a prefix a scanner cannot key on", () => {
    expect(build({ prefix: "NT_" })).toThrow('createAccessTokenService: prefix "NT_" must match');
  });

  it("throws on an empty, duplicated or unsayable scope list", () => {
    expect(build({ scopes: [] })).toThrow("createAccessTokenService: scopes is empty");
    expect(build({ scopes: ["notes:read", "notes:read"] })).toThrow('scope "notes:read" is listed more than once');
    for (const scope of ["notes read", 'notes"read', "notes\\read"]) {
      expect(build({ scopes: [scope] })).toThrow(`scope "${scope}" cannot be written in a WWW-Authenticate header`);
    }
  });

  it("throws on a lifetime under a minute or not whole, and on a negative use interval", () => {
    expect(build({ maxLifetimeMs: 59_999 })).toThrow("maxLifetimeMs is 59999, below the 60000-millisecond floor");
    expect(build({ maxLifetimeMs: 1.5 })).toThrow("maxLifetimeMs is 1.5, which is not a whole number");
    expect(build({ useIntervalMs: -1 })).toThrow("useIntervalMs is -1, below the 0-millisecond floor");
  });
});

describe("createAccessTokenService — issue", () => {
  it("returns a token in the wire shape and stores only its SHA-256", async () => {
    const fake = createFakeTokenStore();
    const { token } = await issued(fake);
    expect(token).toMatch(/^nt_[A-Z2-7]{46}$/);
    const stored = fake.rows[0]?.input;
    expect(stored?.tokenHash).toEqual(await sha256(token));
    expect(JSON.stringify({ ...stored, tokenHash: bytesToHex(stored?.tokenHash ?? new Uint8Array()) })).not.toContain(token.slice(3));
  });

  it("stores the scopes deduplicated and sorted", async () => {
    const fake = createFakeTokenStore();
    const { accessToken } = await issued(fake, ["notes:write", "notes:read", "notes:write"]);
    expect(fake.rows[0]?.input.scopes).toEqual(["notes:read", "notes:write"]);
    expect(accessToken.scopes).toEqual(["notes:read", "notes:write"]);
  });

  it("refuses no scope, a scope outside the configured set, and a missing expiry while one is bound", async () => {
    const service = serviceOver(createFakeTokenStore());
    const input = { userId: USER_ID, label: "CLI", expiresAt: AT + DAY_MS };
    expect(await service.issue({ ...input, scopes: [] }, AT)).toEqual({ ok: false, error: "no-scope" });
    for (const scopes of [["admin"], ["notes:read", "admin"]] as unknown as ["notes:read"][]) {
      expect(await service.issue({ ...input, scopes }, AT)).toEqual({ ok: false, error: "scope-unknown" });
    }
    expect(await service.issue({ ...input, scopes: ["notes:read"], expiresAt: null }, AT)).toEqual({ ok: false, error: "expiry-required" });
  });

  it("refuses an expiry that is not after now, past the ceiling, or not a whole number, and admits one at the ceiling", async () => {
    const service = serviceOver(createFakeTokenStore());
    const issueAt = (expiresAt: number) => service.issue({ userId: USER_ID, label: "CLI", scopes: ["notes:read"], expiresAt }, AT);
    for (const expiresAt of [AT, AT - 1, AT + AUTH_ACCESS_TOKEN_MAX_LIFETIME_MS + 1, Number.NaN]) {
      expect(`${expiresAt}: ${JSON.stringify(await issueAt(expiresAt))}`).toBe(`${expiresAt}: {"ok":false,"error":"expiry-out-of-range"}`);
    }
    expect((await issueAt(AT + AUTH_ACCESS_TOKEN_MAX_LIFETIME_MS)).ok).toBe(true);
  });

  it("admits a token with no expiry only once the ceiling is lifted", async () => {
    const outcome = await serviceOver(createFakeTokenStore(), { maxLifetimeMs: null }).issue(
      { userId: USER_ID, label: "CLI", scopes: ["notes:read"], expiresAt: null },
      AT,
    );
    expect(outcome.ok && outcome.data.accessToken.expiresAt).toBeNull();
  });

  it("admits any later expiry, and one it verifies a year on without one, once the ceiling is lifted", async () => {
    const YEAR_MS = 365 * DAY_MS;
    const fake = createFakeTokenStore();
    const service = serviceOver(fake, { maxLifetimeMs: null });
    const input = { userId: USER_ID, label: "CLI", scopes: ["notes:read"] as const };
    const distant = await service.issue({ ...input, expiresAt: AT + 10 * YEAR_MS }, AT);
    const endless = await service.issue({ ...input, expiresAt: null }, AT);
    if (!distant.ok || !endless.ok) throw new Error("issue refused");
    const verified = [await service.verify(distant.data.token, AT + YEAR_MS), await service.verify(endless.data.token, AT + YEAR_MS)];
    expect(verified.map((outcome) => outcome.ok && outcome.data.expiresAt)).toEqual([AT + 10 * YEAR_MS, null]);
  });

  it("returns the store's conflict rather than a token", async () => {
    const outcome = await serviceOver(createFakeTokenStore(["create"])).issue(
      { userId: USER_ID, label: "CLI", scopes: ["notes:read"], expiresAt: AT + DAY_MS },
      AT,
    );
    expect(!outcome.ok && outcome.error).toBeInstanceOf(AuthStoreError);
  });
});

describe("createAccessTokenService — verify", () => {
  it("refuses a malformed or checksum-mismatched token without asking the store", async () => {
    const fake = createFakeTokenStore();
    const service = serviceOver(fake);
    const token = formatAccessToken("nt_", new Uint8Array(24));
    const mismatched = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    expect(await service.verify("nt_short", AT)).toEqual({ ok: false, error: "malformed" });
    expect(await service.verify(mismatched, AT)).toEqual({ ok: false, error: "checksum-mismatch" });
    expect(fake.calls).toEqual([]);
  });

  it("refuses a well-formed token the store does not hold as unknown", async () => {
    expect(await serviceOver(createFakeTokenStore()).verify(formatAccessToken("nt_", new Uint8Array(24)), AT)).toEqual({
      ok: false,
      error: "unknown",
    });
  });

  it("refuses a revoked token", async () => {
    const fake = createFakeTokenStore();
    const { token } = await issued(fake);
    rewriteFirst(fake, { revokedAt: AT + 1 });
    expect(await serviceOver(fake).verify(token, AT + 2)).toEqual({ ok: false, error: "revoked" });
  });

  it("refuses a token from the instant it expires, and admits it the millisecond before", async () => {
    const fake = createFakeTokenStore();
    const { token } = await issued(fake);
    expect(await serviceOver(fake).verify(token, AT + DAY_MS)).toEqual({ ok: false, error: "expired" });
    expect((await serviceOver(fake).verify(token, AT + DAY_MS - 1)).ok).toBe(true);
  });

  it("refuses a token missing a required scope, and admits one holding it", async () => {
    const fake = createFakeTokenStore();
    const { token } = await issued(fake, ["notes:read"]);
    expect(await serviceOver(fake).verify(token, AT, ["notes:write"])).toEqual({ ok: false, error: "insufficient-scope" });
    expect((await serviceOver(fake).verify(token, AT, ["notes:read"])).ok).toBe(true);
  });

  it("requires every scope asked for, so a token holding one of two is refused", async () => {
    const fake = createFakeTokenStore();
    const { token: reader } = await issued(fake, ["notes:read"]);
    const { token: both } = await issued(fake, ["notes:read", "notes:write"]);
    const service = serviceOver(fake);
    expect(await service.verify(reader, AT, ["notes:read", "notes:write"])).toEqual({ ok: false, error: "insufficient-scope" });
    expect(await service.verify(reader, AT, ["notes:write", "notes:read"])).toEqual({ ok: false, error: "insufficient-scope" });
    expect((await service.verify(both, AT, ["notes:read", "notes:write"])).ok).toBe(true);
  });

  it("surfaces a lookup failure and a use-stamp failure as the store's error", async () => {
    const failing = createFakeTokenStore(["findByHash"]);
    const lookup = await serviceOver(failing).verify(formatAccessToken("nt_", new Uint8Array(24)), AT);
    expect(!lookup.ok && lookup.error).toBeInstanceOf(AuthStoreError);

    const fake = createFakeTokenStore(["recordUse"]);
    const { token } = await issued(fake);
    const stamp = await serviceOver(fake).verify(token, AT);
    expect(!stamp.ok && stamp.error).toBeInstanceOf(AuthStoreError);
  });

  it("stamps the use with the token id, the clock and the configured interval, and admits a throttled stamp", async () => {
    const fake = createFakeTokenStore([], false);
    const { token, accessToken } = await issued(fake);
    expect((await serviceOver(fake).verify(token, AT + 5)).ok).toBe(true);
    expect((await serviceOver(fake, { useIntervalMs: 30_000 }).verify(token, AT + 6)).ok).toBe(true);
    expect(fake.uses).toEqual([
      [accessToken.id, AT + 5, AUTH_ACCESS_TOKEN_USE_INTERVAL_MS],
      [accessToken.id, AT + 6, 30_000],
    ]);
  });

  it("drops a stored scope the service is no longer configured with", async () => {
    const fake = createFakeTokenStore();
    const { token } = await issued(fake);
    rewriteFirst(fake, { scopes: ["notes:read", "notes:delete"] });
    const outcome = await serviceOver(fake).verify(token, AT);
    expect(outcome.ok && outcome.data.scopes).toEqual(["notes:read"]);
  });

  it("throws when asked to require a scope outside the configured set", async () => {
    const service = serviceOver(createFakeTokenStore());
    await expect(service.verify("nt_x", AT, ["admin" as "notes:read"])).rejects.toThrow('verify was asked for scope "admin"');
  });
});

describe("createAccessTokenService — list and revoke", () => {
  it("lists the owner's tokens with scopes narrowed to the configured set", async () => {
    const fake = createFakeTokenStore();
    await issued(fake);
    rewriteFirst(fake, { scopes: ["notes:read", "notes:delete"] });
    const listed = await serviceOver(fake).list(USER_ID);
    expect(listed.ok && listed.data.map((token) => token.scopes)).toEqual([["notes:read"]]);
  });

  it("answers a failed listing with the store's error", async () => {
    const listed = await serviceOver(createFakeTokenStore(["listByUser"])).list(USER_ID);
    expect(!listed.ok && listed.error).toMatchObject({ code: "unavailable", operation: "accessTokens.listByUser" });
  });

  it("passes the owner through to the store's revoke", async () => {
    const fake = createFakeTokenStore();
    expect(await serviceOver(fake).revoke("t1", USER_ID, AT)).toEqual({ ok: true, data: true });
    expect(fake.calls).toEqual([`revoke t1 ${USER_ID} ${AT}`]);
  });
});

describe("createAccessTokenService — over the D1 stores, against SQLite", () => {
  const ADMIN_ID = "01a08574-257c-71bd-8eb7-f399ec130d32";

  it("stops verifying a token the moment its owner is deactivated, and never again, because the deactivation revoked it", async () => {
    const sqlite = await openAuthSqlite();
    try {
      await sqlite.signUp(USER_ID);
      await sqlite.signUp(ADMIN_ID);
      await sqlite.d1.binding.prepare("UPDATE auth_users SET is_admin = 1 WHERE id = ?").bind(convertUuidToBytes(ADMIN_ID)).run();
      const service = createAccessTokenService({ store: createAccessTokenStore(sqlite.client), prefix: "nt_", scopes: SCOPES });
      const admins = createAdminUserStore(sqlite.client);
      const minted = await service.issue({ userId: USER_ID, label: "CLI", scopes: ["notes:read"], expiresAt: AT + DAY_MS }, AT);
      if (!minted.ok) throw new Error(`issue failed: ${String(minted.error)}`);
      const verifiedAs = async (at: number) => {
        const outcome = await service.verify(minted.data.token, at, ["notes:read"]);
        return outcome.ok ? outcome.data.userId : outcome.error;
      };
      const setDeactivated = (deactivated: boolean, at: number) => admins.setDeactivated({ id: USER_ID, adminId: ADMIN_ID, deactivated, at });

      const before = await verifiedAs(AT + 1);
      const deactivation = await setDeactivated(true, AT + 2);
      const whileDeactivated = await verifiedAs(AT + 3);
      const reactivation = await setDeactivated(false, AT + 4);
      const after = await verifiedAs(AT + 5);

      expect({ before, deactivation, whileDeactivated, reactivation, after }).toEqual({
        before: USER_ID,
        deactivation: ok("changed"),
        whileDeactivated: "unknown",
        reactivation: ok("changed"),
        after: "revoked",
      });
    } finally {
      await sqlite.dispose();
    }
  });
});
