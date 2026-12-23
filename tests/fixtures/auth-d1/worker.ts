import { Forge } from "../../../src/app/forge-app";
import {
  AUTH_FACTOR_GUESS_CEILING,
  AUTH_OTP_GUESS_CEILING,
  AUTH_OTP_MAX_ATTEMPTS,
  AUTH_OTP_MAX_PENDING,
  AUTH_TOTP_MAX_ATTEMPTS,
} from "../../../src/auth/config";
import { createEmailChangeFlow } from "../../../src/auth/flows/email-change";
import { importAuthKeyRing } from "../../../src/auth/keys/ring";
import { createAccessTokenStore } from "../../../src/auth/stores/access-tokens";
import { createAdminUserStore } from "../../../src/auth/stores/admin-users";
import { createChallengeStore } from "../../../src/auth/stores/challenges";
import { createCredentialStore } from "../../../src/auth/stores/credentials";
import { purgeAuthEphemera } from "../../../src/auth/stores/ephemera";
import { createFactorStore, purgeStaleTotpSecrets } from "../../../src/auth/stores/factors";
import { createIdentityLinkStore } from "../../../src/auth/stores/identity-links";
import { createNonceStore } from "../../../src/auth/stores/nonces";
import { createOtpStateStore } from "../../../src/auth/stores/otp-state";
import { createRecoveryCodeStore } from "../../../src/auth/stores/recovery-codes";
import { createAuthSessionStore } from "../../../src/auth/stores/sessions";
import { createUserStore } from "../../../src/auth/stores/users";
import { createAccessTokenService } from "../../../src/auth/tokens/service";
import type {
  AccessTokenStore,
  AuthCredential,
  AuthCredentialEnrollment,
  AuthFactor,
  AuthGuessBudget,
  AuthMessage,
  AuthOtpGuessBudget,
  AuthOtpGuessSpent,
  FactorStore,
  OtpStateStore,
} from "../../../src/auth/types";
import { requireBearer } from "../../../src/auth/web/guards";
import { createAuthPaths } from "../../../src/auth/web/paths";
import { defineAccountRoutes } from "../../../src/auth/web/routes";
import { listAuthSecondFactorKinds } from "../../../src/auth/web/services";
import type { AuthSecondFactorOffers } from "../../../src/auth/web/types";
import { ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { createD1Client } from "../../../src/storage/db/client";
import { requireRowsWritten } from "../../../src/storage/db/sql";
import type { D1Database } from "../../../src/storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../../src/storage/db/uuid";
import { mapHandler } from "../../../src/testing/route";

interface Env {
  DB: D1Database;
}

interface StatementOutcome {
  readonly statement: string;
  readonly error: string | null;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}

function statementsOf(ddl: string): string[] {
  const statements: string[] = [];
  const parts = ddl
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  for (const part of parts) {
    const last = statements.at(-1);
    if (last !== undefined && /^CREATE TRIGGER\b/i.test(last) && !/\bEND$/i.test(last)) statements[statements.length - 1] = `${last};\n${part}`;
    else statements.push(part);
  }
  return statements;
}

function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

async function applySchema(db: D1Database, ddl: string): Promise<Response> {
  const outcomes: StatementOutcome[] = [];
  for (const statement of statementsOf(ddl)) {
    try {
      await db.prepare(statement).run();
      outcomes.push({ statement: statement.slice(0, 60), error: null });
    } catch (thrown) {
      outcomes.push({ statement: statement.slice(0, 60), error: messageOf(thrown) });
    }
  }
  return json({ outcomes, failures: outcomes.filter((outcome) => outcome.error !== null).length });
}

async function probeStrict(db: D1Database): Promise<Response> {
  let created: string | null = null;
  let rejectedTypeMismatch: string | null = null;
  try {
    await db.prepare("DROP TABLE IF EXISTS probe_strict").run();
    await db.prepare("CREATE TABLE probe_strict (id INTEGER PRIMARY KEY NOT NULL, n INTEGER NOT NULL) STRICT").run();
  } catch (thrown) {
    created = messageOf(thrown);
  }
  if (created === null) {
    try {
      await db.prepare("INSERT INTO probe_strict (id, n) VALUES (1, 'not a number')").run();
    } catch (thrown) {
      rejectedTypeMismatch = messageOf(thrown);
    }
  }
  return json({ createError: created, typeMismatchError: rejectedTypeMismatch });
}

async function probeBatch(db: D1Database): Promise<Response> {
  await db.prepare("DROP TABLE IF EXISTS probe_batch").run();
  await db.prepare("CREATE TABLE probe_batch (id INTEGER PRIMARY KEY NOT NULL)").run();

  let batchError: string | null = null;
  try {
    await db.batch([
      db.prepare("INSERT INTO probe_batch (id) VALUES (?)").bind(1),
      db.prepare("INSERT INTO probe_batch (id) VALUES (?)").bind(1),
      db.prepare("INSERT INTO probe_batch (id) VALUES (?)").bind(3),
    ]);
  } catch (thrown) {
    batchError = messageOf(thrown);
  }

  const rows = await db.prepare("SELECT id FROM probe_batch ORDER BY id").all<{ id: number }>();
  return json({ batchError, survivingRows: rows.results.map((row) => row.id) });
}

async function probeForeignKeys(db: D1Database): Promise<Response> {
  await db.prepare("DROP TABLE IF EXISTS probe_child").run();
  await db.prepare("DROP TABLE IF EXISTS probe_parent").run();
  await db.prepare("CREATE TABLE probe_parent (id INTEGER PRIMARY KEY NOT NULL)").run();
  await db
    .prepare("CREATE TABLE probe_child (id INTEGER PRIMARY KEY NOT NULL, parent INTEGER NOT NULL REFERENCES probe_parent (id) ON DELETE CASCADE)")
    .run();

  const orphan = async (): Promise<string | null> => {
    try {
      await db.prepare("INSERT INTO probe_child (id, parent) VALUES (1, 99)").run();
      return null;
    } catch (thrown) {
      return messageOf(thrown);
    }
  };
  const orphanError = await orphan();
  await db.prepare("PRAGMA foreign_keys = OFF").run();
  const orphanAfterOffError = await orphan();
  const pragmaAfterOff = await db.prepare("PRAGMA foreign_keys").first<{ foreign_keys: number }>();

  await db.batch([db.prepare("INSERT INTO probe_parent (id) VALUES (1)"), db.prepare("INSERT INTO probe_child (id, parent) VALUES (2, 1)")]);
  await db.prepare("DELETE FROM probe_parent WHERE id = 1").run();
  const cascaded = await db.prepare("SELECT id FROM probe_child").all<{ id: number }>();
  return json({
    orphanError,
    orphanAfterOffError,
    foreignKeysAfterOff: pragmaAfterOff?.foreign_keys ?? null,
    childrenLeft: cascaded.results.length,
  });
}

// The shipped fragment rather than a copy, so what `requireRowsWritten()` mints is what is proved.
const rowsWrittenGuard = requireRowsWritten().text;

async function probeChanges(db: D1Database): Promise<Response> {
  await db.prepare("DROP TABLE IF EXISTS probe_changes").run();
  await db.prepare("CREATE TABLE probe_changes (id INTEGER PRIMARY KEY NOT NULL, n INTEGER NOT NULL)").run();
  await db.prepare("INSERT INTO probe_changes (id, n) VALUES (1, 0)").run();

  const matched = await db.batch<{ c: number }>([
    db.prepare("UPDATE probe_changes SET n = 5 WHERE id = ?").bind(1),
    db.prepare("SELECT changes() AS c"),
  ]);
  const unmatched = await db.batch<{ c: number }>([
    db.prepare("UPDATE probe_changes SET n = 5 WHERE id = ?").bind(99),
    db.prepare("SELECT changes() AS c"),
  ]);

  let overflowError: string | null = null;
  try {
    await db.prepare("SELECT abs(-9223372036854775808) AS x").run();
  } catch (thrown) {
    overflowError = messageOf(thrown);
  }

  let guardAbortError: string | null = null;
  try {
    await db.batch([
      db.prepare("INSERT INTO probe_changes (id, n) VALUES (2, 0)"),
      db.prepare("UPDATE probe_changes SET n = 5 WHERE id = ?").bind(99),
      db.prepare(rowsWrittenGuard),
    ]);
  } catch (thrown) {
    guardAbortError = messageOf(thrown);
  }
  const afterAbort = (await db.prepare("SELECT id FROM probe_changes ORDER BY id").all<{ id: number }>()).results.map((row) => row.id);

  let guardPassError: string | null = null;
  try {
    await db.batch([
      db.prepare("INSERT INTO probe_changes (id, n) VALUES (3, 0)"),
      db.prepare("UPDATE probe_changes SET n = 7 WHERE id = ?").bind(1),
      db.prepare(rowsWrittenGuard),
    ]);
  } catch (thrown) {
    guardPassError = messageOf(thrown);
  }
  const afterPass = (await db.prepare("SELECT id FROM probe_changes ORDER BY id").all<{ id: number }>()).results.map((row) => row.id);

  return json({
    changesAfterMatched: matched[1]?.results[0]?.c ?? null,
    changesAfterUnmatched: unmatched[1]?.results[0]?.c ?? null,
    overflowError,
    guardAbortError,
    afterAbort,
    guardPassError,
    afterPass,
  });
}

async function probeBlob(db: D1Database): Promise<Response> {
  await db.prepare("DROP TABLE IF EXISTS probe_blob").run();
  await db.prepare("CREATE TABLE probe_blob (id BLOB PRIMARY KEY NOT NULL) STRICT").run();
  const written = new Uint8Array([1, 2, 3, 250, 251, 252]);
  await db.prepare("INSERT INTO probe_blob (id) VALUES (?)").bind(written).run();
  const row = await db.prepare("SELECT id FROM probe_blob").first<{ id: unknown }>();
  const value = row?.id;
  return json({
    constructorName: value?.constructor?.name ?? typeof value,
    isArray: Array.isArray(value),
    isArrayBuffer: value instanceof ArrayBuffer,
    isUint8Array: value instanceof Uint8Array,
    bytes: value instanceof ArrayBuffer ? [...new Uint8Array(value)] : value instanceof Uint8Array ? [...value] : value,
  });
}

async function writeMeta(db: D1Database, sql: string, ...params: unknown[]): Promise<Record<string, unknown>> {
  const meta = (
    await db
      .prepare(sql)
      .bind(...params)
      .run()
  ).meta as Record<string, unknown>;
  return { rows_written: meta.rows_written ?? null, changes: meta.changes ?? null, resolved: meta.rows_written ?? meta.changes ?? 0 };
}

async function probeRowsWritten(db: D1Database): Promise<Response> {
  await db.prepare("DROP TABLE IF EXISTS probe_rows").run();
  await db.prepare("CREATE TABLE probe_rows (id INTEGER PRIMARY KEY NOT NULL, n INTEGER NOT NULL) STRICT").run();
  await db.batch([
    db.prepare("INSERT INTO probe_rows (id, n) VALUES (?, ?)").bind(1, 10),
    db.prepare("INSERT INTO probe_rows (id, n) VALUES (?, ?)").bind(2, 20),
  ]);

  return json({
    updateMatched: await writeMeta(db, "UPDATE probe_rows SET n = ? WHERE id = ?", 11, 1),
    updateUnmatched: await writeMeta(db, "UPDATE probe_rows SET n = ? WHERE id = ?", 99, 404),
    updateGuardRefused: await writeMeta(db, "UPDATE probe_rows SET n = ? WHERE id = ? AND n > ?", 12, 1, 1_000),
    // A matched row whose value does not change — SQLite counts it, and a guard must not read that as a refusal.
    updateNoOp: await writeMeta(db, "UPDATE probe_rows SET n = ? WHERE id = ?", 11, 1),
    deleteMatched: await writeMeta(db, "DELETE FROM probe_rows WHERE id = ?", 2),
    deleteUnmatched: await writeMeta(db, "DELETE FROM probe_rows WHERE id = ?", 404),
  });
}

function must<T>(outcome: Result<T, unknown>, what: string): T {
  if (!outcome.ok) throw new Error(`${what}: ${messageOf(outcome.error)}`);
  return outcome.data;
}

async function countOf(db: D1Database, table: string, where = "1"): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first<{ n: number }>();
  return row?.n ?? 0;
}

const AT = 1_700_000_000_000;

// A literal, because workerd refuses random generation at global scope and would not start this Worker.
const OPERATOR = "01900000-0000-7000-8000-000000000001";

const NO_ORIGIN = { sessionTokenHash: null };

function totpBudget(maxAttempts: number, lockoutMs: number): AuthGuessBudget {
  return { maxAttempts, lockoutMs, ceiling: AUTH_FACTOR_GUESS_CEILING };
}

async function storesOn(db: D1Database) {
  for (const table of [
    "auth_access_tokens",
    "auth_nonces",
    "auth_challenges",
    "auth_otp_state",
    "auth_identity_links",
    "auth_credentials",
    "auth_recovery_codes",
    "auth_factors",
    "auth_sessions",
    "auth_otp_budget",
    "auth_users",
  ]) {
    await db.prepare(`DELETE FROM ${table}`).run();
  }
  const client = createD1Client(db as never);
  return {
    client,
    users: createUserStore(client),
    admins: createAdminUserStore(client),
    credentials: createCredentialStore(client),
    factors: createFactorStore(client),
    links: createIdentityLinkStore(client),
    otp: createOtpStateStore(client),
    challenges: createChallengeStore(client),
    nonces: createNonceStore(client),
    accessTokens: createAccessTokenStore(client),
    recoveryCodes: createRecoveryCodeStore(client),
    sessions: createAuthSessionStore(client),
  };
}

function registered(enrollment: AuthCredentialEnrollment): AuthCredential {
  if (enrollment.status !== "created") throw new Error(`credentials.create answered ${enrollment.status}`);
  return enrollment.credential;
}

async function unconfirmPasskey(db: D1Database, userId: string): Promise<void> {
  await db.prepare("UPDATE auth_factors SET confirmed_at = NULL WHERE user_id = ? AND kind = 'passkey'").bind(convertUuidToBytes(userId)).run();
}

async function seatOperator(db: D1Database): Promise<void> {
  await db
    .prepare(
      "INSERT INTO auth_users (id, email, email_key, is_admin, created_at, updated_at) VALUES (?1, 'operator@example.test', 'operator@example.test', 1, ?2, ?2)",
    )
    .bind(convertUuidToBytes(OPERATOR), AT)
    .run();
}

async function probeLastAdmin(db: D1Database): Promise<Record<string, unknown>> {
  const { users, admins } = await storesOn(db);
  const admin = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test`, isAdmin: true }, AT), `create ${local}`).id;

  const alice = await admin("alice");
  const bob = await admin("bob");
  const demotions = (
    await Promise.all([
      admins.setAdmin({ id: alice, isAdmin: false, at: AT + 1, adminId: alice }),
      admins.setAdmin({ id: bob, isAdmin: false, at: AT + 1, adminId: bob }),
    ])
  ).map((outcome) => must(outcome, "concurrent demote"));
  return { demotions: [...demotions].sort(), adminsLeft: must(await admins.countAdmins(), "countAdmins") };
}

async function probeFirstAdmin(db: D1Database): Promise<Record<string, unknown>> {
  const { users, admins } = await storesOn(db);
  const person = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test` }, AT), `create ${local}`).id;

  const hana = await person("hana");
  const ivan = await person("ivan");
  const claims = (await Promise.all([admins.claimFirstAdmin(hana, AT + 1), admins.claimFirstAdmin(ivan, AT + 1)])).map((outcome) =>
    must(outcome, "concurrent claim"),
  );
  return { claims: [...claims].sort(), adminsAfter: must(await admins.countAdmins(), "countAdmins") };
}

async function probeDeactivatedAdmin(db: D1Database): Promise<Record<string, unknown>> {
  const { users, admins } = await storesOn(db);
  const admin = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test`, isAdmin: true }, AT), `create ${local}`).id;

  const carol = await admin("carol");
  const dave = await admin("dave");
  const gina = await admin("gina");
  return {
    deactivateDave: must(await admins.setDeactivated({ id: dave, deactivated: true, at: AT + 1, adminId: carol }), "deactivate dave"),
    deactivateGina: must(await admins.setDeactivated({ id: gina, deactivated: true, at: AT + 2, adminId: carol }), "deactivate gina"),
    demoteDeactivated: must(await admins.setAdmin({ id: dave, isAdmin: false, at: AT + 3, adminId: carol }), "demote dave"),
    removeDeactivated: must(await admins.remove({ id: gina, adminId: carol }), "delete gina"),
    demoteLastActive: must(await admins.setAdmin({ id: carol, isAdmin: false, at: AT + 4, adminId: carol }), "demote carol"),
    removeLastActive: must(await admins.remove({ id: carol, adminId: carol }), "delete carol"),
  };
}

async function probeOwnershipAndCounter(db: D1Database): Promise<Record<string, unknown>> {
  const { users, admins, credentials, factors, links, otp, accessTokens, recoveryCodes } = await storesOn(db);
  await seatOperator(db);
  const person = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test` }, AT), `create ${local}`).id;

  const erin = await person("erin");
  const frank = await person("frank");
  const credential = async (id: string) =>
    registered(
      must(
        await credentials.create(
          { userId: erin, credentialId: id, publicKey: new Uint8Array([1, 2, 3]), algorithm: -7, signCount: 0 },
          AT,
          NO_ORIGIN,
        ),
        `create ${id}`,
      ),
    );
  const first = await credential("erin-1");
  await credential("erin-2");
  const factor = must(await factors.enroll({ userId: erin, kind: "totp-app", secret: new Uint8Array([9]) }, AT), "enroll factor");
  const link = must(await links.link({ userId: erin, provider: "github", subject: "erin" }, AT), "link erin");
  must(
    await otp.issue(
      erin,
      { token: "c2VhbGVk", attempts: 0, issuedAt: AT, expiresAt: AT + 600_000 },
      60_000,
      new Uint8Array(32),
      OTP_BUDGET,
      NO_ORIGIN,
    ),
    "issue erin's code",
  );
  must(
    await accessTokens.create({ userId: erin, tokenHash: new Uint8Array(32).fill(1), label: "CLI", scopes: ["notes:read"], expiresAt: null }, AT),
    "issue erin's token",
  );
  must(await recoveryCodes.stage(erin, [new Uint8Array(32).fill(7)], AT), "stage erin's codes");

  const LOCKOUT_MS = 60_000;
  const spend = async (userId: string, at: number): Promise<number | null> =>
    must(await factors.countAttempt(userId, "totp-app", at, totpBudget(2, LOCKOUT_MS), NO_ORIGIN), `spend at ${at}`).factor?.failedAttempts ?? null;
  const spendFirst = await spend(erin, AT + 1);
  const spendSecond = await spend(erin, AT + 2);
  const spendRefused = await spend(erin, AT + 3);
  const spendByStranger = await spend(frank, AT + 4);
  const spendInsideWindow = await spend(erin, AT + 2 + LOCKOUT_MS - 1);
  const spendAfterWindow = await spend(erin, AT + 2 + LOCKOUT_MS);
  const spentAfterWindow = await countOf(db, "auth_factors", "failed_attempts = 1");
  const spentSecretCarried =
    must(await factors.countAttempt(erin, "totp-app", AT + 9, totpBudget(9, LOCKOUT_MS), NO_ORIGIN), "carry the secret").factor?.secret?.[0] ??
    null;

  return {
    removeByStranger: must(await credentials.removeForUser(first.id, frank, 8_000, NO_ORIGIN, []), "remove as stranger"),
    removeByOwner: must(await credentials.removeForUser(first.id, erin, 8_000, NO_ORIGIN, []), "remove as owner"),
    spendFirst,
    spendSecond,
    spendRefused,
    spendByStranger,
    spendInsideWindow,
    spendAfterWindow,
    spentAfterWindow,
    spentSecretCarried,
    unlinkByStranger: must(await links.unlink(link.id, frank), "unlink as stranger"),
    unlinkByOwner: must(await links.unlink(link.id, erin), "unlink as owner"),
    advanceByStranger: must(
      await factors.recordVerification({
        id: factor.id,
        userId: frank,
        counter: 57,
        at: AT + 5,
        frame: new Uint8Array([9]),
        guesses: null,
        origin: NO_ORIGIN,
      }),
      "advance as stranger",
    ),
    advanceFirst: must(
      await factors.recordVerification({
        id: factor.id,
        userId: erin,
        counter: 57,
        at: AT + 6,
        frame: new Uint8Array([9]),
        guesses: null,
        origin: NO_ORIGIN,
      }),
      "advance 57",
    ),
    advanceReplay: must(
      await factors.recordVerification({
        id: factor.id,
        userId: erin,
        counter: 57,
        at: AT + 7,
        frame: new Uint8Array([9]),
        guesses: null,
        origin: NO_ORIGIN,
      }),
      "replay 57",
    ),
    spentAfterAdvance: await countOf(db, "auth_factors", "failed_attempts > 0"),
    confirmByStranger: must(await factors.confirm({ id: factor.id, userId: frank, at: AT + 8, origin: NO_ORIGIN }), "confirm as stranger"),
    removeFactorByStranger: must(
      await factors.remove({ id: factor.id, userId: frank, at: 8_000, origin: NO_ORIGIN, floor: [] }),
      "remove factor as stranger",
    ),
    removeUser: must(await admins.remove({ id: erin, adminId: OPERATOR }), "delete erin"),
    leftBehind: {
      auth_access_tokens: await countOf(db, "auth_access_tokens"),
      auth_credentials: await countOf(db, "auth_credentials"),
      auth_factors: await countOf(db, "auth_factors"),
      auth_identity_links: await countOf(db, "auth_identity_links"),
      auth_otp_budget: await countOf(db, "auth_otp_budget"),
      auth_otp_state: await countOf(db, "auth_otp_state"),
      auth_recovery_codes: await countOf(db, "auth_recovery_codes"),
      auth_users: await countOf(db, "auth_users", "email <> 'operator@example.test'"),
    },
  };
}

async function probeEphemera(db: D1Database): Promise<Record<string, unknown>> {
  const { client, challenges, nonces } = await storesOn(db);
  const record = { challenge: "Y2hhbGxlbmdl", sessionId: "sess-1" };

  must(await challenges.put("race", record, 300), "put the challenge");
  const takes = await Promise.all([challenges.take("race"), challenges.take("race"), challenges.take("race")]);
  const taken = takes.map((outcome) => must(outcome, "take the challenge"));

  const consumed = (await Promise.all([nonces.markConsumed("race", 900), nonces.markConsumed("race", 900), nonces.markConsumed("race", 900)])).map(
    (outcome) => must(outcome, "consume the nonce"),
  );

  must(await challenges.put("stale", record, -1), "put an expired challenge");
  const takeExpired = must(await challenges.take("stale"), "take the expired challenge");

  const beforePurge = await countOf(db, "auth_challenges");
  must(await purgeAuthEphemera(client, Date.now()), "purge");

  return {
    challengesTaken: taken.filter((value) => value !== null).length,
    challengeValue: taken.find((value) => value !== null) ?? null,
    noncesWon: consumed.filter(Boolean).length,
    takeExpired,
    beforePurge,
    challengesAfterPurge: await countOf(db, "auth_challenges"),
    noncesAfterPurge: await countOf(db, "auth_nonces"),
  };
}

async function probeEmailLength(db: D1Database): Promise<Record<string, unknown>> {
  const { users } = await storesOn(db);
  const long = `${"a".repeat(250)}@example.test`;
  const refused = await users.create({ email: long, emailKey: long }, AT);
  const accepted = await users.create({ email: "ada@example.test", emailKey: "ada@example.test" }, AT);
  return {
    refusedCode: refused.ok ? "accepted" : (refused.error as { code: string }).code,
    acceptedOk: accepted.ok,
    rows: await countOf(db, "auth_users"),
  };
}

async function probeAccessTokens(db: D1Database): Promise<Record<string, unknown>> {
  const { users, admins, accessTokens } = await storesOn(db);
  await seatOperator(db);
  const person = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test` }, AT), `create ${local}`).id;

  const kim = await person("kim");
  const lee = await person("lee");
  const hash = new Uint8Array(32).fill(2);
  const input = { userId: kim, tokenHash: hash, label: "CLI", scopes: ["notes:read"], expiresAt: null };
  const token = must(await accessTokens.create(input, AT), "issue kim's token");
  const duplicate = await accessTokens.create({ ...input, userId: lee }, AT);

  const INTERVAL_MS = 60_000;
  const use = async (at: number): Promise<boolean> => must(await accessTokens.recordUse(token.id, at, INTERVAL_MS), `use at ${at}`);
  const useFirst = await use(AT + 1);
  const useInsideInterval = await use(AT + INTERVAL_MS);
  const useAtEdge = await use(AT + 1 + INTERVAL_MS);

  const revokeByStranger = must(await accessTokens.revoke(token.id, lee, AT + 2), "revoke as stranger");
  const revokeByOwner = must(await accessTokens.revoke(token.id, kim, AT + 3), "revoke as owner");
  const revokeAgain = must(await accessTokens.revoke(token.id, kim, AT + 4), "revoke again");

  must(await admins.setDeactivated({ id: kim, deactivated: true, at: AT + 5, adminId: OPERATOR }), "deactivate kim");
  const foundWhileDeactivated = must(await accessTokens.findByHash(hash), "find while deactivated")?.id ?? null;
  must(await admins.setDeactivated({ id: kim, deactivated: false, at: AT + 6, adminId: OPERATOR }), "reactivate kim");
  const foundAfterReactivation = must(await accessTokens.findByHash(hash), "find after reactivation")?.id === token.id;

  return {
    duplicate: duplicate.ok ? "accepted" : { code: duplicate.error.code, constraint: duplicate.error.constraint },
    useFirst,
    useInsideInterval,
    useAtEdge,
    revokeByStranger,
    revokeByOwner,
    revokeAgain,
    foundWhileDeactivated,
    foundAfterReactivation,
  };
}

async function probeRecoveryCodes(db: D1Database): Promise<Record<string, unknown>> {
  const { users, admins, credentials, factors, recoveryCodes, sessions } = await storesOn(db);
  await seatOperator(db);
  const person = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test` }, AT), `create ${local}`).id;
  const code = (n: number) => new Uint8Array(32).fill(n);
  const attemptsOf = async (userId: string): Promise<number | null> =>
    must(await factors.find(userId, "recovery-code"), "find the code factor")?.failedAttempts ?? null;
  const LOCKOUT_MS = 60_000;
  const spend = async (userId: string, at: number) =>
    must(
      await factors.countAttempt(userId, "recovery-code", at, { maxAttempts: 5, lockoutMs: LOCKOUT_MS, ceiling: null }, NO_ORIGIN),
      `spend at ${at}`,
    );

  const mia = await person("mia");
  const noah = await person("noah");
  const totp = must(await factors.enroll({ userId: mia, kind: "totp-app", secret: new Uint8Array([9]), confirmedAt: AT }, AT), "enroll mia's totp");
  const factor = must(await factors.enroll({ userId: mia, kind: "recovery-code" }, AT), "enroll mia's codes");
  must(await recoveryCodes.stage(mia, [code(1), code(2)], AT + 1), "stage the first set");
  must(await recoveryCodes.commit(mia, factor.id, code(1), AT + 2, NO_ORIGIN), "commit the first set");
  const consume = async (userId: string, hash: number, at: number): Promise<boolean> =>
    must(await recoveryCodes.consume(userId, factor.id, code(hash), at, 5, NO_ORIGIN), `consume ${hash} at ${at}`).consumed;

  const confirmedAt = must(await factors.find(mia, "recovery-code"), "find after commit")?.confirmedAt ?? null;
  await spend(mia, AT + 3);
  const consumeFirst = await consume(mia, 1, AT + 4);
  const attemptsAfterFirst = await attemptsOf(mia);
  await spend(mia, AT + 5);
  const consumeReplay = await consume(mia, 1, AT + 6);
  const attemptsAfterReplay = await attemptsOf(mia);
  const consumeByStranger = await consume(noah, 2, AT + 7);

  must(await recoveryCodes.stage(mia, [code(3), code(4)], AT + 8), "stage the second set");
  const consumeStaged = await consume(mia, 3, AT + 9);
  const heldStaged = must(await recoveryCodes.holdsStaged(mia, code(3)), "holds staged");
  const heldStagedByStranger = must(await recoveryCodes.holdsStaged(noah, code(3)), "holds staged as stranger");
  const remainingBeforeCommit = must(await recoveryCodes.remaining(mia), "remaining before commit");
  must(await recoveryCodes.commit(mia, factor.id, code(3), AT + 10, NO_ORIGIN), "commit the second set");
  const remainingAfterCommit = must(await recoveryCodes.remaining(mia), "remaining after commit");
  const consumeRetired = await consume(mia, 2, AT + 11);
  const consumeSwapped = await consume(mia, 4, AT + 12);

  const removeLastTotp = must(await factors.remove({ id: totp.id, userId: mia, at: 8_000, origin: NO_ORIGIN, floor: [] }), "remove mia's totp");
  const codesAfterRemove = await countOf(db, "auth_recovery_codes");
  const codeFactorsAfterRemove = await countOf(db, "auth_factors", "kind = 'recovery-code'");

  const olive = await person("olive");
  must(await factors.enroll({ userId: olive, kind: "totp-app", secret: new Uint8Array([9]), confirmedAt: AT }, AT), "enroll olive's totp");
  const oliveFactor = must(await factors.enroll({ userId: olive, kind: "recovery-code" }, AT), "enroll olive's codes");
  must(await recoveryCodes.stage(olive, [code(5)], AT + 13), "stage olive's codes");
  must(await recoveryCodes.commit(olive, oliveFactor.id, code(5), AT + 14, NO_ORIGIN), "commit olive's codes");
  must(
    await credentials.create(
      { userId: olive, credentialId: "olive-1", publicKey: new Uint8Array([1, 2, 3]), algorithm: -7, signCount: 0 },
      AT,
      NO_ORIGIN,
    ),
    "create olive's credential",
  );
  must(
    await sessions.create({ tokenHash: new Uint8Array(32).fill(3), userId: olive, signedInAt: AT, signedInWith: "email-otp" }, null),
    "sign olive in",
  );
  const resetFactors = must(await admins.resetFactors({ id: olive, at: AT + 20, adminId: OPERATOR }), "reset olive's factors");

  return {
    confirmedAt,
    consumeFirst,
    attemptsAfterFirst,
    consumeReplay,
    attemptsAfterReplay,
    consumeByStranger,
    consumeStaged,
    heldStaged,
    heldStagedByStranger,
    remainingBeforeCommit,
    remainingAfterCommit,
    consumeRetired,
    consumeSwapped,
    removeLastTotp,
    codesAfterRemove,
    codeFactorsAfterRemove,
    resetFactors,
    leftAfterReset: {
      auth_credentials: await countOf(db, "auth_credentials"),
      auth_factors: await countOf(db, "auth_factors"),
      auth_recovery_codes: await countOf(db, "auth_recovery_codes"),
      auth_sessions: await countOf(db, "auth_sessions"),
    },
  };
}

async function probeResetTokens(db: D1Database): Promise<Record<string, unknown>> {
  const { users, admins, accessTokens } = await storesOn(db);
  await seatOperator(db);
  const person = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test` }, AT), `create ${local}`).id;
  const service = createAccessTokenService({ store: accessTokens, prefix: "rt_", scopes: ["notes:read"], maxLifetimeMs: null });
  const issue = async (userId: string, label: string) => service.issue({ userId, label, scopes: ["notes:read"], expiresAt: null }, AT);

  const app = new Forge();
  app.use("*", requireBearer({ tokens: () => service, scopes: ["notes:read"], now: () => AT + 30 }));
  mapHandler(app, "GET", "/api", () => new Response("admitted"));
  const bearer = async (token: string): Promise<string> => {
    const res = await app.request("/api", { headers: { Authorization: `Bearer ${token}` } });
    return `${res.status} ${res.headers.get("WWW-Authenticate")}`;
  };

  const rae = await person("rae");
  const sam = await person("sam");
  const cli = must(await issue(rae, "cli"), "issue rae's cli token").token;
  must(await issue(rae, "ci"), "issue rae's ci token");
  const retired = must(await issue(rae, "retired"), "issue rae's retired token");
  must(await accessTokens.revoke(retired.accessToken.id, rae, AT + 1), "revoke rae's retired token");
  const samToken = must(await issue(sam, "sam-cli"), "issue sam's token").token;
  const bearerBeforeReset = await bearer(cli);

  const resetFactors = must(await admins.resetFactors({ id: rae, at: AT + 20, adminId: OPERATOR }), "reset rae's factors");
  return {
    resetFactors,
    bearerBeforeReset,
    bearerAfterReset: await bearer(cli),
    bearerStrangerAfterReset: await bearer(samToken),
    revokedAt: { rae: await revokedAtByLabel(accessTokens, rae), sam: await revokedAtByLabel(accessTokens, sam) },
  };
}

async function probeReferenced(db: D1Database): Promise<Record<string, unknown>> {
  await db.prepare("DROP TABLE IF EXISTS probe_owned").run();
  const { users, admins, factors } = await storesOn(db);
  await seatOperator(db);
  await db.prepare("CREATE TABLE probe_owned (id INTEGER PRIMARY KEY NOT NULL, owner_id BLOB NOT NULL REFERENCES auth_users(id))").run();
  const kim = must(await users.create({ email: "kim@example.test", emailKey: "kim@example.test" }, AT), "create kim").id;
  must(await factors.enroll({ userId: kim, kind: "passkey" }, AT), "enroll kim's passkey");
  await db.prepare("INSERT INTO probe_owned (id, owner_id) VALUES (1, ?)").bind(convertUuidToBytes(kim)).run();

  const refused = must(await admins.remove({ id: kim, adminId: OPERATOR }), "delete referenced kim");
  const userKept = await countOf(db, "auth_users", "email = 'kim@example.test'");
  const factorKept = await countOf(db, "auth_factors");
  const unknownOwner = await factors.enroll({ userId: generateUuidv7(), kind: "passkey" }, AT);
  const unknownOwnerCode = unknownOwner.ok ? "accepted" : unknownOwner.error.code;

  await db.prepare("DELETE FROM probe_owned").run();
  const afterClearing = must(await admins.remove({ id: kim, adminId: OPERATOR }), "delete kim after clearing");
  await db.prepare("DROP TABLE probe_owned").run();
  return { refused, userKept, factorKept, unknownOwnerCode, afterClearing };
}

const APP_MANDATORY = ["totp-app"] as const;
const BOTH_MANDATORY = ["totp-app", "passkey"] as const;
const PURGE_OFFERS = {
  "totp-app": { issuer: "auth-d1", requirement: "mandatory" },
  passkey: { rpId: "example.test", rpName: "auth-d1", origin: "https://example.test", requirement: "optional" },
} as const satisfies AuthSecondFactorOffers;

async function probeSecondFactorFloor(db: D1Database): Promise<Record<string, unknown>> {
  const { users, admins, credentials, factors, sessions } = await storesOn(db);
  await seatOperator(db);
  const person = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test` }, AT), `create ${local}`).id;
  const passkey = async (userId: string, credentialId: string): Promise<string> =>
    registered(
      must(
        await credentials.create({ userId, credentialId, publicKey: new Uint8Array([1, 2, 3]), algorithm: -7, signCount: 0 }, AT, NO_ORIGIN),
        `create ${credentialId}`,
      ),
    ).id;
  const enroll = async (userId: string, kind: "passkey" | "totp-app", confirmedAt: number | null): Promise<string> =>
    must(await factors.enroll({ userId, kind, secret: kind === "totp-app" ? new Uint8Array([9]) : null, confirmedAt }, AT), `enroll ${kind}`).id;
  const signIn = async (userId: string, fill: number) =>
    must(await sessions.create({ tokenHash: new Uint8Array(32).fill(fill), userId, signedInAt: AT, signedInWith: "email-otp" }, null), "sign in");
  const ownedBy = async (table: string, userId: string, where = "1"): Promise<number> => {
    const row = await db
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ? AND ${where}`)
      .bind(convertUuidToBytes(userId))
      .first<{ n: number }>();
    return row?.n ?? 0;
  };
  const kindsHeld = async (userId: string): Promise<string[]> => {
    const rows = await db
      .prepare("SELECT kind FROM auth_factors WHERE user_id = ? AND confirmed_at IS NOT NULL AND kind IN ('totp-app', 'passkey') ORDER BY kind")
      .bind(convertUuidToBytes(userId))
      .all<{ kind: string }>();
    return rows.results.map((row) => row.kind);
  };
  const left = async (userId: string) => ({
    secondFactors: await ownedBy("auth_factors", userId, "kind IN ('totp-app', 'passkey') AND confirmed_at IS NOT NULL"),
    removedEvents: await ownedBy("auth_security_events", userId, "type = 'factor-removed'"),
    sessions: await ownedBy("auth_sessions", userId),
  });

  const pia = await person("pia");
  await enroll(pia, "passkey", AT);
  const piaFirst = await passkey(pia, "pia-1");
  const piaSecond = await passkey(pia, "pia-2");
  await signIn(pia, 11);
  const passkeyPair = (
    await Promise.all([
      credentials.removeForUser(piaFirst, pia, AT + 1, NO_ORIGIN, BOTH_MANDATORY),
      credentials.removeForUser(piaSecond, pia, AT + 1, NO_ORIGIN, BOTH_MANDATORY),
    ])
  ).map((outcome) => must(outcome, "concurrent passkey removal"));

  const quinn = await person("quinn");
  const quinnTotp = await enroll(quinn, "totp-app", AT);
  await enroll(quinn, "passkey", AT);
  const quinnKey = await passkey(quinn, "quinn-1");
  await signIn(quinn, 12);
  const totpAndPasskey = (
    await Promise.all([
      factors.remove({ id: quinnTotp, userId: quinn, at: AT + 1, origin: NO_ORIGIN, floor: APP_MANDATORY }),
      credentials.removeForUser(quinnKey, quinn, AT + 1, NO_ORIGIN, APP_MANDATORY),
    ])
  ).map((outcome) => must(outcome, "concurrent totp and passkey removal"));

  const rhea = await person("rhea");
  const rheaTotp = await enroll(rhea, "totp-app", AT);
  await signIn(rhea, 13);
  const lastRefused = must(
    await factors.remove({ id: rheaTotp, userId: rhea, at: AT + 1, origin: NO_ORIGIN, floor: APP_MANDATORY }),
    "remove rhea's last totp",
  );
  const rheaAfterRefusal = await left(rhea);
  const resetAtMinimum = must(await admins.resetFactors({ id: rhea, at: AT + 2, adminId: OPERATOR }), "reset rhea");

  const saul = await person("saul");
  await enroll(saul, "passkey", AT);
  await passkey(saul, "saul-1");
  const saulPending = await enroll(saul, "totp-app", null);
  const pendingRemoved = must(
    await factors.remove({ id: saulPending, userId: saul, at: AT + 1, origin: NO_ORIGIN, floor: APP_MANDATORY }),
    "remove saul's pending totp",
  );

  const tess = await person("tess");
  await enroll(tess, "passkey", AT);
  const tessKey = await passkey(tess, "tess-1");
  await signIn(tess, 14);
  const lastOptionalPasskey = must(await credentials.removeForUser(tessKey, tess, AT + 1, NO_ORIGIN, APP_MANDATORY), "remove tess's last passkey");

  const ivy = await person("ivy");
  await enroll(ivy, "passkey", AT);
  const ivyKey = await passkey(ivy, "ivy-1");
  await signIn(ivy, 16);
  const lastPasskeyRefused = must(await credentials.removeForUser(ivyKey, ivy, AT + 1, NO_ORIGIN, BOTH_MANDATORY), "remove ivy's last passkey");

  const uma = await person("uma");
  const umaKey = await passkey(uma, "uma-1");
  await unconfirmPasskey(db, uma);
  const umaTotp = await enroll(uma, "totp-app", AT);
  const unconfirmedPasskey = {
    totpRemoval: must(
      await factors.remove({ id: umaTotp, userId: uma, at: AT + 1, origin: NO_ORIGIN, floor: BOTH_MANDATORY }),
      "remove uma's totp",
    ),
    passkeyRemoval: must(await credentials.removeForUser(umaKey, uma, AT + 1, NO_ORIGIN, BOTH_MANDATORY), "remove uma's passkey"),
  };

  const vic = await person("vic");
  const vicTotp = await enroll(vic, "totp-app", AT);
  await enroll(vic, "passkey", AT);
  const vicKey = await passkey(vic, "vic-1");
  const kindOutsideFloor = {
    passkeyUnderPasskeyFloor: must(await credentials.removeForUser(vicKey, vic, AT + 1, NO_ORIGIN, ["passkey"]), "remove vic's passkey"),
    totpUnderTotpFloor: must(
      await factors.remove({ id: vicTotp, userId: vic, at: AT + 1, origin: NO_ORIGIN, floor: ["totp-app"] }),
      "remove vic's totp",
    ),
    passkeyUnderTotpFloor: must(await credentials.removeForUser(vicKey, vic, AT + 1, NO_ORIGIN, ["totp-app"]), "remove vic's passkey"),
    totpUnderPasskeyFloor: must(
      await factors.remove({ id: vicTotp, userId: vic, at: AT + 1, origin: NO_ORIGIN, floor: ["passkey"] }),
      "remove vic's totp",
    ),
  };

  const wade = await person("wade");
  const wadePending = await enroll(wade, "totp-app", null);
  await signIn(wade, 15);
  const onlyPendingRemoved = must(
    await factors.remove({ id: wadePending, userId: wade, at: AT + 1, origin: NO_ORIGIN, floor: APP_MANDATORY }),
    "remove wade's pending totp",
  );

  return {
    lastOptionalPasskey,
    tessLeft: { ...(await left(tess)), credentials: await ownedBy("auth_credentials", tess) },
    lastPasskeyRefused,
    ivyLeft: { ...(await left(ivy)), credentials: await ownedBy("auth_credentials", ivy) },
    unconfirmedPasskey,
    umaLeft: { ...(await left(uma)), credentials: await ownedBy("auth_credentials", uma) },
    kindOutsideFloor,
    vicLeft: { ...(await left(vic)), credentials: await ownedBy("auth_credentials", vic) },
    onlyPendingRemoved,
    wadeLeft: { ...(await left(wade)), factors: await ownedBy("auth_factors", wade) },
    passkeyPair: [...passkeyPair].sort(),
    piaLeft: { ...(await left(pia)), credentials: await ownedBy("auth_credentials", pia) },
    // Call order, not sorted: under APP_MANDATORY each kind's outcome is fixed, so the order names which was refused.
    totpAndPasskey: { totp: totpAndPasskey[0], passkey: totpAndPasskey[1] },
    quinnLeft: { ...(await left(quinn)), kinds: await kindsHeld(quinn), credentials: await ownedBy("auth_credentials", quinn) },
    lastRefused,
    rheaAfterRefusal,
    resetAtMinimum,
    rheaAfterReset: await left(rhea),
    pendingRemoved,
    saulLeft: await left(saul),
  };
}

const DAY = 86_400_000;

async function probeStaleTotpPurge(db: D1Database): Promise<Record<string, unknown>> {
  const { client, users, credentials, factors, recoveryCodes } = await storesOn(db);
  const person = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test` }, AT), `create ${local}`).id;
  const totp = async (userId: string, at: number) =>
    must(await factors.enroll({ userId, kind: "totp-app", secret: new Uint8Array([9]), confirmedAt: at }, at), "enroll totp");
  const passkey = async (userId: string, confirmedAt: number | null) => {
    must(
      await credentials.create(
        { userId, credentialId: `${userId}-key`, publicKey: new Uint8Array([1, 2, 3]), algorithm: -7, signCount: 0 },
        AT,
        NO_ORIGIN,
      ),
      "create credential",
    );
    if (confirmedAt === null) await unconfirmPasskey(db, userId);
  };
  const codes = async (userId: string, commit: boolean) => {
    const factor = must(await factors.enroll({ userId, kind: "recovery-code" }, AT), "enroll codes");
    must(await recoveryCodes.stage(userId, [new Uint8Array(32).fill(7)], AT), "stage codes");
    if (commit) must(await recoveryCodes.commit(userId, factor.id, new Uint8Array(32).fill(7), AT, NO_ORIGIN), "commit codes");
    return factor.id;
  };
  const held = async (userId: string) => ({
    totp: must(await factors.find(userId, "totp-app"), "find totp") !== null,
    codes: must(await recoveryCodes.remaining(userId), "remaining codes"),
  });

  const totpOnly = await person("xena");
  await totp(totpOnly, AT);
  const withPasskey = await person("yuri");
  await totp(withPasskey, AT);
  await passkey(withPasskey, AT);
  const withCodes = await person("zack");
  await totp(withCodes, AT);
  await codes(withCodes, true);
  const unconfirmedPasskey = await person("abel");
  await totp(unconfirmedPasskey, AT);
  await passkey(unconfirmedPasskey, null);
  const stagedCodes = await person("bea");
  await totp(stagedCodes, AT);
  await codes(stagedCodes, false);
  const fresh = await person("cleo");
  await totp(fresh, AT + DAY + 1);
  const usedCodes = await person("dina");
  await totp(usedCodes, AT);
  const usedFactor = await codes(usedCodes, true);
  const spent = must(
    await recoveryCodes.consume(usedCodes, usedFactor, new Uint8Array(32).fill(7), AT + 1, 5, NO_ORIGIN),
    "consume dina's code",
  ).consumed;
  const pendingTotp = await person("emil");
  must(await factors.enroll({ userId: pendingTotp, kind: "totp-app", secret: new Uint8Array([9]) }, AT), "enroll emil's pending totp");
  const secondTotp = await factors.enroll(
    { userId: totpOnly, kind: "totp-app", secret: new Uint8Array([9]), confirmedAt: AT + DAY + 1 },
    AT + DAY + 1,
  );

  const report = must(
    await purgeStaleTotpSecrets(client, AT + 2 * DAY, {
      keys: { activeKeyId: "AAAAAAAA", keys: {} },
      idleForMs: DAY,
      factors: listAuthSecondFactorKinds(PURGE_OFFERS),
    }),
    "purge stale totp secrets",
  );
  return {
    report,
    totpOnly: await held(totpOnly),
    withPasskey: await held(withPasskey),
    withCodes: await held(withCodes),
    unconfirmedPasskey: await held(unconfirmedPasskey),
    stagedCodes: await held(stagedCodes),
    fresh: await held(fresh),
    usedCodes: { spent, ...(await held(usedCodes)) },
    pendingTotp: await held(pendingTotp),
    secondTotp: secondTotp.ok ? "enrolled" : secondTotp.error.code,
  };
}

const LOCK_WINDOW_MS = 60_000;
const otpBinding = new Uint8Array(32).fill(5);
const otpOwnerBinding = new Uint8Array(32).fill(6);
const WATCHED_EVENTS = ["factor-guesses", "factor-locked", "factor-replaced", "locks-cleared", "otp-locked", "recovery-code-used"];

function guessAt(n: number, perWindow: number): number {
  return AT + Math.floor(n / perWindow) * LOCK_WINDOW_MS + n + 1;
}

async function eventCounts(db: D1Database, userId: string): Promise<Record<string, number>> {
  const placeholders = WATCHED_EVENTS.map(() => "?").join(", ");
  const rows = await db
    .prepare(`SELECT type, COUNT(*) AS n FROM auth_security_events WHERE user_id = ? AND type IN (${placeholders}) GROUP BY type ORDER BY type`)
    .bind(convertUuidToBytes(userId), ...WATCHED_EVENTS)
    .all<{ type: string; n: number }>();
  return Object.fromEntries(rows.results.map((row) => [row.type, row.n]));
}

async function locksCleared(db: D1Database, userId: string): Promise<{ factorKind: string | null; byOperator: boolean }[]> {
  const rows = await db
    .prepare(
      "SELECT factor_kind, admin_id IS NOT NULL AND admin_id = ? AS by_operator FROM auth_security_events WHERE user_id = ? AND type = 'locks-cleared'",
    )
    .bind(convertUuidToBytes(OPERATOR), convertUuidToBytes(userId))
    .all<{ factor_kind: string | null; by_operator: number }>();
  return rows.results.map((row) => ({ factorKind: row.factor_kind, byOperator: row.by_operator === 1 }));
}

async function revokedAtByLabel(accessTokens: AccessTokenStore, userId: string): Promise<Record<string, number | null>> {
  return Object.fromEntries(must(await accessTokens.listByUser(userId), "list tokens").map((token) => [token.label, token.revokedAt]));
}

function lockState(found: AuthFactor | null): { failedTotal: number | null; lockedAt: number | null } {
  return { failedTotal: found?.failedTotal ?? null, lockedAt: found?.lockedAt ?? null };
}

async function budgetRow(db: D1Database, userId: string): Promise<{ failedTotal: number; lockedAt: number | null } | null> {
  const row = await db
    .prepare("SELECT failed_total, locked_at FROM auth_otp_budget WHERE user_id = ?")
    .bind(convertUuidToBytes(userId))
    .first<{ failed_total: number; locked_at: number | null }>();
  return row === null ? null : { failedTotal: row.failed_total, lockedAt: row.locked_at };
}

const totpAttemptBudget = totpBudget(AUTH_TOTP_MAX_ATTEMPTS, LOCK_WINDOW_MS);
const OTP_BUDGET: AuthOtpGuessBudget = {
  maxAttempts: AUTH_OTP_MAX_ATTEMPTS,
  windowMs: LOCK_WINDOW_MS,
  ceiling: AUTH_OTP_GUESS_CEILING,
  maxPending: AUTH_OTP_MAX_PENDING,
};
const clearAt = guessAt(AUTH_FACTOR_GUESS_CEILING + AUTH_TOTP_MAX_ATTEMPTS + 1, AUTH_TOTP_MAX_ATTEMPTS);
const nextAt = guessAt(AUTH_FACTOR_GUESS_CEILING + 3 * AUTH_TOTP_MAX_ATTEMPTS, AUTH_TOTP_MAX_ATTEMPTS);

async function lockOutTotp(factors: FactorStore, userId: string) {
  const guess = async (n: number) =>
    must(await factors.countAttempt(userId, "totp-app", guessAt(n, AUTH_TOTP_MAX_ATTEMPTS), totpAttemptBudget, NO_ORIGIN), `totp guess ${n}`);
  let admitted = 0;
  for (let n = 0; n < AUTH_FACTOR_GUESS_CEILING; n++) if ((await guess(n)).factor !== null) admitted++;
  const lockGuess = await guess(AUTH_FACTOR_GUESS_CEILING);
  const afterLock = await guess(AUTH_FACTOR_GUESS_CEILING + AUTH_TOTP_MAX_ATTEMPTS);
  return {
    admitted,
    lockGuess: { lockStarted: lockGuess.lockStarted, refused: lockGuess.factor === null },
    afterLock: { lockStarted: afterLock.lockStarted, refused: afterLock.factor === null },
    lockedAt: must(await factors.find(userId, "totp-app"), "find the locked totp")?.lockedAt ?? null,
  };
}

async function lockOutOtp(otp: OtpStateStore, userId: string) {
  const issue = async (token: string, at: number, binding = otpBinding) =>
    must(
      await otp.issue(userId, { token, attempts: 0, issuedAt: at, expiresAt: AT + DAY }, 60_000, binding, OTP_BUDGET, NO_ORIGIN),
      `issue ${token}`,
    );
  const issued = await issue("c2VhbGVk", AT);
  const owned = await issue("b3duZWQ", AT + 60_000, otpOwnerBinding);
  const guess = async (n: number, binding = otpBinding): Promise<AuthOtpGuessSpent> =>
    must(await otp.countAttempt(userId, guessAt(n, AUTH_OTP_MAX_ATTEMPTS), OTP_BUDGET, binding), `otp guess ${n}`);
  let admitted = 0;
  for (let n = 0; n < AUTH_OTP_GUESS_CEILING; n++) if ((await guess(n)).state !== null) admitted++;
  const locking = await issue("bG9ja2luZw", guessAt(AUTH_OTP_GUESS_CEILING, AUTH_OTP_MAX_ATTEMPTS));
  const lapsedAfterLock = await guess(AUTH_OTP_GUESS_CEILING);
  const afterLock = await guess(AUTH_OTP_GUESS_CEILING, otpOwnerBinding);
  return {
    issued,
    owned,
    admitted,
    locking,
    afterLock: { admitted: afterLock.state !== null },
    lapsedAfterLock: { admitted: lapsedAfterLock.state !== null, ceilingReached: lapsedAfterLock.ceilingReached },
  };
}

async function probeFactorLock(db: D1Database): Promise<Record<string, unknown>> {
  const { users, admins, credentials, factors, otp, recoveryCodes } = await storesOn(db);
  await seatOperator(db);
  const person = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test` }, AT), `create ${local}`).id;
  const code = (n: number) => new Uint8Array(32).fill(n);
  const totp = async (userId: string) =>
    must(await factors.enroll({ userId, kind: "totp-app", secret: new Uint8Array([9]), confirmedAt: AT }, AT), "enroll totp");
  const after = async (userId: string) => lockState(must(await factors.find(userId, "totp-app"), "find totp"));
  const nextGuess = async (userId: string): Promise<number | null> =>
    must(await factors.countAttempt(userId, "totp-app", nextAt, totpAttemptBudget, NO_ORIGIN), "next guess").factor?.failedTotal ?? null;
  const cleared = async (userId: string, outcome: unknown) => ({
    outcome,
    after: await after(userId),
    nextGuess: await nextGuess(userId),
    events: await eventCounts(db, userId),
  });

  const lena = await person("lena");
  await totp(lena);
  const lock = { ...(await lockOutTotp(factors, lena)), events: await eventCounts(db, lena) };

  const cole = await person("cole");
  await totp(cole);
  const codeFactor = must(await factors.enroll({ userId: cole, kind: "recovery-code" }, AT), "enroll cole's codes");
  must(await recoveryCodes.stage(cole, [code(1), code(2)], AT), "stage cole's codes");
  must(await recoveryCodes.commit(cole, codeFactor.id, code(1), AT, NO_ORIGIN), "commit cole's codes");
  await lockOutTotp(factors, cole);
  const consume = await cleared(
    cole,
    must(await recoveryCodes.consume(cole, codeFactor.id, code(1), clearAt, AUTH_TOTP_MAX_ATTEMPTS, NO_ORIGIN), "consume cole's code"),
  );

  const rhys = await person("rhys");
  await totp(rhys);
  must(await factors.enroll({ userId: rhys, kind: "passkey", confirmedAt: AT }, AT), "enroll rhys's passkey");
  const credential = registered(
    must(
      await credentials.create(
        { userId: rhys, credentialId: "rhys-1", publicKey: new Uint8Array([1, 2, 3]), algorithm: -7, signCount: 0 },
        AT,
        NO_ORIGIN,
      ),
      "create rhys's credential",
    ),
  );
  await lockOutTotp(factors, rhys);
  const recordUse = await cleared(
    rhys,
    must(await credentials.recordUse(credential.id, 1, false, clearAt, AUTH_TOTP_MAX_ATTEMPTS, NO_ORIGIN), "use rhys's passkey"),
  );

  const remy = await person("remy");
  const remyTotp = await totp(remy);
  await lockOutTotp(factors, remy);
  const replacement = await cleared(
    remy,
    must(
      await factors.replaceSecret({ id: remyTotp.id, userId: remy, secret: new Uint8Array([8]), counter: 99, at: clearAt, origin: NO_ORIGIN }),
      "replace remy's app",
    ),
  );

  const quin = await person("quin");
  await totp(quin);
  await lockOutTotp(factors, quin);
  await lockOutOtp(otp, quin);
  const clearLocks = {
    first: must(await admins.clearLocks({ id: quin, at: clearAt, adminId: OPERATOR }), "clear quin's locks"),
    again: must(await admins.clearLocks({ id: quin, at: clearAt + 1, adminId: OPERATOR }), "clear quin's locks again"),
    unknown: must(await admins.clearLocks({ id: generateUuidv7(), at: clearAt + 2, adminId: OPERATOR }), "clear an unknown user's locks"),
    after: await after(quin),
    budget: await budgetRow(db, quin),
    nextGuess: await nextGuess(quin),
    cleared: await locksCleared(db, quin),
    events: await eventCounts(db, quin),
  };

  return { lock, consume, recordUse, replacement, clearLocks };
}

async function probeOtpLock(db: D1Database): Promise<Record<string, unknown>> {
  const { users, otp } = await storesOn(db);
  const otto = must(await users.create({ email: "otto@example.test", emailKey: "otto@example.test" }, AT), "create otto").id;
  const ISSUE_AT = guessAt(AUTH_OTP_GUESS_CEILING + 2 * AUTH_OTP_MAX_ATTEMPTS, AUTH_OTP_MAX_ATTEMPTS);
  const issue = async (token: string, issuedAt: number) =>
    must(
      await otp.issue(otto, { token, attempts: 0, issuedAt, expiresAt: ISSUE_AT + DAY }, 60_000, otpBinding, OTP_BUDGET, NO_ORIGIN),
      `issue ${token}`,
    );

  const locked = await lockOutOtp(otp, otto);
  const lockedAt = locked.locking.status === "locked" ? locked.locking.lockedAt : -1;
  const issueWhileLocked = await issue("bG9ja2Vk", ISSUE_AT);
  const unlockWrongStamp = must(await otp.unlock(otto, lockedAt + 1, ISSUE_AT + 1), "unlock a stamp never locked");
  const unlock = must(await otp.unlock(otto, lockedAt, ISSUE_AT + 2), "unlock");
  const unlockAgain = must(await otp.unlock(otto, lockedAt, ISSUE_AT + 3), "unlock again");
  const budget = await budgetRow(db, otto);
  const issueAfterUnlock = await issue("dW5sb2Nr", ISSUE_AT + LOCK_WINDOW_MS);
  const spent = must(await otp.countAttempt(otto, ISSUE_AT + 2 * LOCK_WINDOW_MS, OTP_BUDGET, otpBinding), "guess after unlock");
  return {
    locked,
    issueWhileLocked,
    unlockWrongStamp,
    unlock,
    unlockAgain,
    budget,
    issueAfterUnlock,
    guessAfterUnlock: { admitted: spent.state !== null },
    cleared: await locksCleared(db, otto),
    events: await eventCounts(db, otto),
  };
}

async function probeTokenRevocation(db: D1Database): Promise<Record<string, unknown>> {
  const { users, factors, accessTokens, recoveryCodes } = await storesOn(db);
  const person = async (local: string): Promise<string> =>
    must(await users.create({ email: `${local}@example.test`, emailKey: `${local}@example.test` }, AT), `create ${local}`).id;
  const code = (n: number) => new Uint8Array(32).fill(n);
  const token = async (userId: string, label: string, fill: number) =>
    must(
      await accessTokens.create({ userId, tokenHash: new Uint8Array(32).fill(fill), label, scopes: ["notes:read"], expiresAt: null }, AT),
      `issue ${label}`,
    );

  const ada = await person("ada");
  must(await factors.enroll({ userId: ada, kind: "totp-app", secret: new Uint8Array([9]), confirmedAt: AT }, AT), "enroll ada's totp");
  const codeFactor = must(await factors.enroll({ userId: ada, kind: "recovery-code" }, AT), "enroll ada's codes");
  must(await recoveryCodes.stage(ada, [code(1), code(2)], AT), "stage ada's codes");
  must(await recoveryCodes.commit(ada, codeFactor.id, code(1), AT, NO_ORIGIN), "commit ada's codes");
  await token(ada, "cli", 21);
  await token(ada, "ci", 22);
  const retired = await token(ada, "retired", 23);
  must(await accessTokens.revoke(retired.id, ada, AT + 1), "revoke ada's retired token");
  const bo = await person("bo");
  await token(bo, "bo-cli", 24);
  const spend = async (at: number) =>
    must(await recoveryCodes.consume(ada, codeFactor.id, code(1), at, AUTH_TOTP_MAX_ATTEMPTS, NO_ORIGIN), `consume at ${at}`);
  const first = await spend(AT + 10);
  await token(ada, "later", 25);
  const replay = await spend(AT + 12);
  const consume = { first, replay, revokedAt: { ada: await revokedAtByLabel(accessTokens, ada), bo: await revokedAtByLabel(accessTokens, bo) } };

  const cy = await person("cy");
  await token(cy, "cy-cli", 26);
  const dee = await person("dee");
  await token(dee, "dee-cli", 27);
  must(await users.claimEmailChange(cy, AT + 20, 60_000), "claim cy's address change");
  const move = async (at: number, requestedAt: number) =>
    must(
      await users.changeEmail(cy, "cy2@example.test", "cy2@example.test", at, { emailKey: "cy@example.test", requestedAt }),
      `change cy's address at ${at}`,
    );
  const stale = await move(AT + 21, AT + 19);
  const afterStale = await revokedAtByLabel(accessTokens, cy);
  const landed = await move(AT + 22, AT + 20);
  const changeEmail = {
    stale,
    afterStale,
    landed,
    revokedAt: { cy: await revokedAtByLabel(accessTokens, cy), dee: await revokedAtByLabel(accessTokens, dee) },
  };

  return { consume, changeEmail };
}

function reasonOf(outcome: Result<unknown, string>): string {
  return outcome.ok ? "ok" : outcome.error;
}

async function probeEmailChange(db: D1Database): Promise<Response> {
  const { users, nonces, sessions } = await storesOn(db);
  const keys = await importAuthKeyRing(["0ebb4b947b8932ef8a3c1f23c024a2cdf4abcd964cc1d3d064e2c068e432f1cf"]);
  const sent: AuthMessage[] = [];
  const deferred: Promise<unknown>[] = [];
  const settle = async () => {
    while (deferred.length > 0) await Promise.all(deferred.splice(0));
  };
  const paths = createAuthPaths(defineAccountRoutes("/account"));
  const flow = createEmailChangeFlow({
    keys,
    users,
    nonces,
    notifier: {
      send: async (message) => {
        sent.push(message);
        return ok();
      },
    },
    defer: (work) => void deferred.push(work),
    ttlMs: 3_600_000,
    cooldownMs: 60_000,
    confirmUrl: (token) => `https://auth.example.test${paths.emailChangeConfirm.show(null, { searchParams: { token } })}`,
  });
  const linkTo = (address: string): URL => {
    const message = sent.filter((one) => one.kind === "email-change" && one.to === address).at(-1);
    if (message?.kind !== "email-change") throw new Error(`no email-change link went to ${address}`);
    return new URL(message.url);
  };
  const tokenTo = (address: string): string => linkTo(address).searchParams.get("token") ?? "";
  const account = async (local: string, fill: number): Promise<string> => {
    const email = `${local}@example.test`;
    const userId = must(await users.create({ email, emailKey: email, emailVerifiedAt: AT }, AT), `create ${local}`).id;
    must(
      await sessions.create({ tokenHash: new Uint8Array(32).fill(fill), userId, signedInAt: AT, signedInWith: "email-otp" }, null),
      `sign ${local} in`,
    );
    return userId;
  };
  const request = async (userId: string, email: string, at: number) => {
    must(await flow.request(userId, email, at), `request ${email}`);
    await settle();
  };

  const eve = await account("eve", 41);
  await request(eve, "eve2@example.test", AT);
  const { pathname } = linkTo("eve@example.test");
  const approve = tokenTo("eve@example.test");
  const inspected = [await flow.inspect(approve, AT), await flow.inspect(approve, AT)];
  const forwarding = await flow.confirm(approve, AT + 1);
  await settle();
  const forwarded =
    forwarding.ok && forwarding.data.status === "forwarded"
      ? { status: forwarding.data.status, sentTo: forwarding.data.sentTo }
      : reasonOf(forwarding);
  const move = tokenTo("eve2@example.test");
  const moving = await flow.confirm(move, AT + 2);
  await settle();
  const moved =
    moving.ok && moving.data.status === "moved"
      ? { status: moving.data.status, email: moving.data.user.email, emailVerifiedAt: moving.data.user.emailVerifiedAt }
      : reasonOf(moving);
  const held = must(await users.findById(eve), "read eve back");
  const owned = await db.prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?").bind(convertUuidToBytes(eve)).first<{ n: number }>();
  const sessionsLeft = owned?.n ?? 0;
  const reused = reasonOf(await flow.confirm(move, AT + 3));

  const fay = await account("fay", 42);
  await request(fay, "fay2@example.test", AT);
  const replacedLink = tokenTo("fay@example.test");
  await request(fay, "fay3@example.test", AT + 60_000);
  const stale = reasonOf(await flow.confirm(replacedLink, AT + 60_001));

  const gus = await account("gus", 43);
  await request(gus, "gus2@example.test", AT);
  const expired = reasonOf(await flow.confirm(tokenTo("gus@example.test"), AT + 3_600_001));

  return json({
    pathname,
    inspected,
    forwarded,
    moved,
    row: held === null ? null : { email: held.email, emailVerifiedAt: held.emailVerifiedAt },
    sessionsLeft,
    reused,
    stale,
    expired,
  });
}

async function probeLocks(db: D1Database): Promise<Response> {
  return json({ factorLock: await probeFactorLock(db), otpLock: await probeOtpLock(db), tokenRevocation: await probeTokenRevocation(db) });
}

async function probeGuards(db: D1Database): Promise<Response> {
  return json({
    lastAdmin: await probeLastAdmin(db),
    firstAdmin: await probeFirstAdmin(db),
    deactivatedAdmin: await probeDeactivatedAdmin(db),
    ownership: await probeOwnershipAndCounter(db),
    ephemera: await probeEphemera(db),
    emailLength: await probeEmailLength(db),
    accessTokens: await probeAccessTokens(db),
    recoveryCodes: await probeRecoveryCodes(db),
    resetTokens: await probeResetTokens(db),
    referenced: await probeReferenced(db),
    secondFactorFloor: await probeSecondFactorFloor(db),
    staleTotpPurge: await probeStaleTotpPurge(db),
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === "/apply" && request.method === "POST") return await applySchema(env.DB, await request.text());
      if (pathname === "/strict") return await probeStrict(env.DB);
      if (pathname === "/batch") return await probeBatch(env.DB);
      if (pathname === "/foreign-keys") return await probeForeignKeys(env.DB);
      if (pathname === "/blob") return await probeBlob(env.DB);
      if (pathname === "/changes") return await probeChanges(env.DB);
      if (pathname === "/rows-written") return await probeRowsWritten(env.DB);
      if (pathname === "/guards") return await probeGuards(env.DB);
      if (pathname === "/locks") return await probeLocks(env.DB);
      if (pathname === "/email-change") return await probeEmailChange(env.DB);
    } catch (thrown) {
      return json({ unexpected: messageOf(thrown) });
    }
    return new Response("not found", { status: 404 });
  },
};
