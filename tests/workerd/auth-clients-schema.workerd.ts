// `auth_client_sessions.parent_id` keys on `auth_sessions (id)` from another file, so every compose that rebuilds `auth_sessions` —
// the upgrade from v0.8.4, and any later one — copies rows into a replacement that a child table already references.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import {
  AUTH_FACTOR_GUESS_CEILING,
  AUTH_OTP_GUESS_CEILING,
  AUTH_OTP_MAX_ATTEMPTS,
  AUTH_OTP_MAX_PENDING,
  AUTH_TOTP_MAX_ATTEMPTS,
} from "../../src/auth/config";
import { createAdminUserStore } from "../../src/auth/stores/admin-users";
import { purgeAuthEphemera } from "../../src/auth/stores/ephemera";
import { createFactorStore } from "../../src/auth/stores/factors";
import { createOtpStateStore } from "../../src/auth/stores/otp-state";
import { createD1Client } from "../../src/storage/db/client";
import { convertBytesToUuid, convertUuidToBytes, generateUuidv7 } from "../../src/storage/db/uuid";
import type { TestD1 } from "../../src/testing/d1/types";
import { openAuthD1, signedUp } from "./auth-d1.fixture";
import { type CliRun, runForgeDb } from "./cli";
import { type D1Handle, openD1 } from "./d1";

const forgeRoot = fileURLToPath(new URL("../..", import.meta.url));
const read = (...path: string[]) => readFileSync(join(forgeRoot, ...path), "utf-8");
const fixedBase = read("src", "auth", "schema.sql");
const fixedIssuer = read("src", "auth", "issuer", "schema.sql");
const fixedRelying = read("src", "auth", "relying", "schema.sql");
const previousRelease = read("tests", "fixtures", "auth-d1", "schema-v0.8.4.sql");

const SESSION_CHECK = "CHECK (length(token_hash) = 32 AND expires_at > signed_in_at),";
const rebuiltBase = fixedBase.replace(SESSION_CHECK, "CHECK (length(token_hash) = 32 AND expires_at >= signed_in_at),");

test.describe.configure({ mode: "serial", timeout: 300_000 });

function freshRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-auth-clients-"));
  cpSync(join(forgeRoot, "tests", "fixtures", "db-compose", "wrangler.jsonc"), join(root, "wrangler.jsonc"));
  mkdirSync(join(root, "config"));
  return root;
}

const DIGEST = /--allow-destructive ([0-9a-f]{12})/;
const DROP_LINE = /^ {2}-- forge:drops .*$/gm;

function ran(result: CliRun, step: string): CliRun {
  if (result.code !== 0) throw new Error(`${step} failed (${result.code}):\n${result.stderr}\n${result.stdout}`);
  return result;
}

async function compose(
  root: string,
  schemas: Readonly<Record<string, string>>,
  name: string,
  approvedDrops: readonly string[] = [],
): Promise<string> {
  for (const [file, sql] of Object.entries(schemas)) writeFileSync(join(root, file), sql);
  writeFileSync(join(root, "config", "db.config.ts"), `export default { schemas: ${JSON.stringify(Object.keys(schemas))} };\n`);
  const first = await runForgeDb(root, ["migrate", "compose", name]);
  const digest = DIGEST.exec(first.stderr)?.[1];
  if (first.code !== 0 && digest !== undefined) {
    expect([...first.stderr.matchAll(DROP_LINE)].map((line) => line[0].trim())).toEqual(approvedDrops);
    ran(await runForgeDb(root, ["migrate", "compose", name, "--allow-destructive", digest]), `compose ${name} --allow-destructive`);
  } else {
    ran(first, `compose ${name}`);
  }
  const dir = join(root, "config", "db", "migrations");
  const file = readdirSync(dir).find((entry) => entry.endsWith(`_${name}.sql`));
  if (file === undefined) throw new Error(`compose ${name} wrote no migration`);
  return readFileSync(join(dir, file), "utf-8");
}

async function composeAndMigrate(
  root: string,
  schemas: Readonly<Record<string, string>>,
  name: string,
  approvedDrops: readonly string[] = [],
): Promise<string> {
  const sql = await compose(root, schemas, name, approvedDrops);
  ran(await runForgeDb(root, ["migrate", "--yes"]), `migrate ${name}`);
  return sql;
}

const key = () => convertUuidToBytes(generateUuidv7());
const hash = () => crypto.getRandomValues(new Uint8Array(32));

async function run(db: D1Handle, statement: string, ...params: unknown[]): Promise<void> {
  await db.binding
    .prepare(statement)
    .bind(...params)
    .run();
}

async function insertUser(db: D1Handle): Promise<Uint8Array<ArrayBuffer>> {
  const id = key();
  const email = `${generateUuidv7()}@example.com`;
  await run(db, "INSERT INTO auth_users (id, email, email_key, created_at, updated_at) VALUES (?, ?, ?, 1, 1)", id, email, email);
  return id;
}

async function insertClient(db: D1Handle): Promise<Uint8Array<ArrayBuffer>> {
  const id = key();
  await run(
    db,
    "INSERT INTO auth_clients (id, slug, name, redirect_uris, post_logout_uris, secret_hash, created_at, updated_at) VALUES (?, ?, 'App', '[]', '[]', ?, 1, 1)",
    id,
    generateUuidv7(),
    hash(),
  );
  return id;
}

async function insertGrant(db: D1Handle, userId: Uint8Array, clientId: Uint8Array): Promise<void> {
  await run(
    db,
    "INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at) VALUES (?, ?, 'member', 1, 1)",
    userId,
    clientId,
  );
}

async function insertSession(db: D1Handle, userId: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const id = key();
  await run(
    db,
    "INSERT INTO auth_sessions (id, token_hash, user_id, signed_in_at, last_seen_at, expires_at) VALUES (?, ?, ?, 1, 1, 2)",
    id,
    hash(),
    userId,
  );
  return id;
}

async function insertClientSession(db: D1Handle, parentId: Uint8Array, clientId: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const id = key();
  await run(
    db,
    "INSERT INTO auth_client_sessions (id, token_hash, client_id, parent_id, signed_in_at, last_seen_at) VALUES (?, ?, ?, ?, 1, 1)",
    id,
    hash(),
    clientId,
    parentId,
  );
  return id;
}

async function count(db: D1Handle, table: string, where: string, ...params: unknown[]): Promise<number> {
  const row = await db.binding
    .prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)
    .bind(...params)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

async function cascades(db: D1Handle) {
  const user = await insertUser(db);
  const [first, second] = [await insertClient(db), await insertClient(db)];
  await insertGrant(db, user, first);
  await insertGrant(db, user, second);

  const parent = await insertSession(db, user);
  const children = [await insertClientSession(db, parent, first), await insertClientSession(db, parent, second)];
  const bystander = await insertClientSession(db, await insertSession(db, user), first);
  await run(db, "DELETE FROM auth_sessions WHERE id = ?", parent);
  const afterParent = {
    children: await count(db, "auth_client_sessions", "id IN (?, ?)", ...children),
    bystander: await count(db, "auth_client_sessions", "id = ?", bystander),
  };

  const nextParent = await insertSession(db, user);
  const ofFirst = await insertClientSession(db, nextParent, first);
  const ofSecond = await insertClientSession(db, nextParent, second);
  await run(db, "DELETE FROM auth_clients WHERE id = ?", first);
  const afterClient = {
    grantOfFirst: await count(db, "auth_client_grants", "client_id = ?", first),
    sessionOfFirst: await count(db, "auth_client_sessions", "id = ?", ofFirst),
    grantOfSecond: await count(db, "auth_client_grants", "client_id = ?", second),
    sessionOfSecond: await count(db, "auth_client_sessions", "id = ?", ofSecond),
    parent: await count(db, "auth_sessions", "id = ?", nextParent),
  };
  return { afterParent, afterClient };
}

const EXPECTED = {
  afterParent: { children: 0, bystander: 1 },
  afterClient: { grantOfFirst: 0, sessionOfFirst: 0, grantOfSecond: 1, sessionOfSecond: 1, parent: 1 },
};

async function inRoot(body: (root: string, open: () => Promise<D1Handle>) => Promise<void>): Promise<void> {
  const root = freshRoot();
  const opened: { db?: D1Handle } = {};
  try {
    await body(root, async () => (opened.db ??= await openD1(root)));
  } finally {
    await opened.db?.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}

test("composes the base and issuer schemas onto an empty D1, where deleting a parent session or a client cascades to what hangs off it", async () => {
  await inRoot(async (root, open) => {
    await composeAndMigrate(root, { "schema.sql": fixedBase, "issuer.sql": fixedIssuer }, "auth");
    expect(await cascades(await open())).toEqual(EXPECTED);
  });
});

test("composes the base and issuer schemas over v0.8.4's, rebuilding auth_sessions under its new UNIQUE (id), keeping its rows, and cascading the same", async () => {
  await inRoot(async (root, open) => {
    await composeAndMigrate(root, { "schema.sql": previousRelease }, "v0_8_4");
    const db = await open();
    const user = await insertUser(db);
    const kept = await insertSession(db, user);

    const upgrade = await composeAndMigrate(root, { "schema.sql": fixedBase, "issuer.sql": fixedIssuer }, "central_auth", [
      '-- forge:drops column "auth_otp_state"."attempts"',
      '-- forge:drops column "auth_otp_state"."window_started_at"',
    ]);
    expect(upgrade.includes('CREATE TABLE "_forge_new_auth_sessions"')).toBe(true);
    expect(await count(db, "auth_sessions", "id = ?", kept)).toBe(1);
    expect(await cascades(db)).toEqual(EXPECTED);
  });
});

test("applies step 23 over v0.8.4's factor and code rows once the code with no binding is gone, and the stores run on what it kept", async () => {
  const BINDING = new Uint8Array(32).fill(4);
  const NO_ORIGIN = { sessionTokenHash: null };
  await inRoot(async (root, open) => {
    await composeAndMigrate(root, { "schema.sql": previousRelease }, "v0_8_4");
    const db = await open();
    const owner = await insertUser(db);
    const stranger = await insertUser(db);
    const userId = convertBytesToUuid(owner);
    await run(
      db,
      "INSERT INTO auth_factors (id, user_id, kind, secret, last_counter, failed_attempts, confirmed_at, created_at, updated_at) VALUES (?, ?, 'totp-app', ?, 5, 3, 1, 1, 1)",
      key(),
      owner,
      new Uint8Array([9]),
    );
    const code =
      "INSERT INTO auth_otp_state (user_id, token, attempts, issued_at, expires_at, window_started_at, binding) VALUES (?, ?, ?, 1, 4000000000000, ?, ?)";
    await run(db, code, owner, "kept", 2, 1, BINDING);
    await run(db, code, stranger, "unbound", 0, null, null);

    await compose(root, { "schema.sql": fixedBase }, "step_23", [
      '-- forge:drops column "auth_otp_state"."attempts"',
      '-- forge:drops column "auth_otp_state"."window_started_at"',
    ]);
    const refused = await runForgeDb(root, ["migrate", "--yes"]);
    expect(refused.code).not.toBe(0);
    expect(`${refused.stderr}${refused.stdout}`).toMatch(/NOT NULL constraint failed: _forge_new_auth_otp_state\.binding/);
    expect(await db.rows("SELECT name FROM pragma_table_info('auth_factors') WHERE name IN ('failed_total', 'locked_at')")).toEqual([]);
    expect(await db.rows("SELECT name FROM sqlite_master WHERE name = 'auth_otp_budget'")).toEqual([]);

    await run(db, "DELETE FROM auth_otp_state WHERE binding IS NULL");
    ran(await runForgeDb(root, ["migrate", "--yes"]), "migrate step_23");
    expect(await db.rows("SELECT token, length(binding) AS bytes FROM auth_otp_state")).toEqual([{ token: "kept", bytes: 32 }]);
    expect(await db.rows("SELECT * FROM auth_otp_budget")).toEqual([]);

    const client = createD1Client(db.binding);
    const factors = createFactorStore(client);
    const otp = createOtpStateStore(client);
    const found = await factors.find(userId, "totp-app");
    const factor = found.ok ? found.data : null;
    expect({
      failedAttempts: factor?.failedAttempts,
      failedTotal: factor?.failedTotal,
      lockedAt: factor?.lockedAt,
      lastCounter: factor?.lastCounter,
    }).toEqual({ failedAttempts: 3, failedTotal: 0, lockedAt: null, lastCounter: 5 });
    const spent = await factors.countAttempt(
      userId,
      "totp-app",
      2_000,
      { maxAttempts: AUTH_TOTP_MAX_ATTEMPTS, lockoutMs: 60_000, ceiling: AUTH_FACTOR_GUESS_CEILING },
      NO_ORIGIN,
    );
    expect(
      spent.ok
        ? { failedAttempts: spent.data.factor?.failedAttempts, failedTotal: spent.data.factor?.failedTotal, lockStarted: spent.data.lockStarted }
        : spent.error,
    ).toEqual({ failedAttempts: 4, failedTotal: 1, lockStarted: false });

    expect(await otp.read(userId, 2_000, BINDING)).toEqual({ ok: true, data: null });
    expect(
      await otp.issue(
        userId,
        { token: "fresh", attempts: 0, issuedAt: 3_000, expiresAt: 4_000_000_000_000 },
        60_000,
        BINDING,
        AUTH_OTP_MAX_PENDING,
      ),
    ).toEqual({ ok: true, data: { status: "issued" } });
    expect(
      await otp.countAttempt(
        userId,
        3_001,
        { maxAttempts: AUTH_OTP_MAX_ATTEMPTS, windowMs: 900_000, ceiling: AUTH_OTP_GUESS_CEILING },
        BINDING,
        NO_ORIGIN,
      ),
    ).toEqual({
      ok: true,
      data: { state: { token: "fresh", attempts: 1, issuedAt: 3_000, expiresAt: 4_000_000_000_000 }, lockStarted: false, lockedAt: null },
    });
  });
});

test("composes a later rebuild of auth_sessions while client sessions reference it, keeping every client session and cascading the same", async () => {
  expect(rebuiltBase).not.toBe(fixedBase);
  await inRoot(async (root, open) => {
    await composeAndMigrate(root, { "schema.sql": fixedBase, "issuer.sql": fixedIssuer }, "auth");
    const db = await open();
    const user = await insertUser(db);
    const client = await insertClient(db);
    const parent = await insertSession(db, user);
    const child = await insertClientSession(db, parent, client);

    const rebuild = await composeAndMigrate(root, { "schema.sql": rebuiltBase, "issuer.sql": fixedIssuer }, "rebuild");
    expect(rebuild.includes('CREATE TABLE "_forge_new_auth_sessions"')).toBe(true);
    expect(await count(db, "auth_client_sessions", "id = ? AND parent_id = ?", child, parent)).toBe(1);
    expect(await cascades(db)).toEqual(EXPECTED);
  });
});

test("composes the relying schema alone onto an empty D1, holding the deletion cursor and no other auth table", async () => {
  await inRoot(async (root, open) => {
    await composeAndMigrate(root, { "relying.sql": fixedRelying }, "relying");
    expect(await (await open()).rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'auth\\_%' ESCAPE '\\'")).toEqual([
      { name: "auth_deletion_cursor" },
    ]);
  });
});

test.describe("the base schema's deletion log, on a private real D1", () => {
  let d1: TestD1;

  test.beforeAll(async () => {
    d1 = await openAuthD1();
  });

  test.afterAll(async () => {
    await d1?.dispose();
  });

  test.beforeEach(() => d1.reset());

  const clock = { from: 0 };
  const hex = (id: string) => id.replaceAll("-", "");

  async function tombstones(): Promise<{ userId: string; inWindow: boolean }[]> {
    const rows = await d1.rows<{ user_id: string; deleted_at: number }>(
      "SELECT lower(hex(user_id)) AS user_id, deleted_at FROM auth_user_tombstones ORDER BY seq",
    );
    return rows.map((row) => ({ userId: row.user_id, inWindow: row.deleted_at >= clock.from && row.deleted_at <= Date.now() }));
  }

  test("writes one tombstone for the member an admin removes, and none when the last admin's removal is refused", async () => {
    const member = await signedUp(d1, 1, { verifiedAt: 1 });
    const admin = await signedUp(d1, 1, { verifiedAt: 1, isAdmin: true });
    const admins = createAdminUserStore(createD1Client(d1.binding));
    clock.from = Date.now();
    expect(await admins.remove(member)).toEqual({ ok: true, data: "changed" });
    expect(await admins.remove(admin)).toEqual({ ok: true, data: "last-admin-delete" });
    expect(await tombstones()).toEqual([{ userId: hex(member), inWindow: true }]);
  });

  test("writes one tombstone for each stale unverified account the purge deletes, and none for the accounts it keeps", async () => {
    const PURGE_AT = 4_000_000_000;
    const TTL_MS = 3_600_000;
    const EVENT_TTL_MS = 2_592_000_000;
    const stale = [await signedUp(d1, PURGE_AT - TTL_MS - 2), await signedUp(d1, PURGE_AT - TTL_MS - 1)];
    await signedUp(d1, PURGE_AT - TTL_MS - 1, { verifiedAt: 1 });
    await signedUp(d1, PURGE_AT);
    clock.from = Date.now();
    const purged = await purgeAuthEphemera(createD1Client(d1.binding), PURGE_AT, { unverifiedUserTtlMs: TTL_MS, securityEventTtlMs: EVENT_TTL_MS });
    expect(purged.ok && purged.data.deleted.find((entry) => entry.table === "users")?.rows).toBe(2);
    expect((await tombstones()).sort((a, b) => a.userId.localeCompare(b.userId))).toEqual(
      stale.map((id) => ({ userId: hex(id), inWindow: true })).sort((a, b) => a.userId.localeCompare(b.userId)),
    );
  });
});
