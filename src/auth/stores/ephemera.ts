import { err, ok } from "../../result/result";
import { sql } from "../../storage/db/sql";
import type { D1Client } from "../../storage/db/types";
import { deriveUuidv7Floor } from "../../storage/db/uuid";
import { AUTH_LAPSED_ACCESS_TOKEN_TTL_MS, AUTH_SECURITY_EVENT_TTL_MS, AUTH_UNVERIFIED_USER_TTL_MS, AUTH_USER_TOMBSTONE_TTL_MS } from "../config";
import { resolveAuthLimit } from "../limits";
import type { AuthStoreResult } from "../types";
import { isAppKeyDeleteRefusal, storeError } from "./rows";
import type { AuthEphemeraPurgeOptions, AuthEphemeraPurgeReport, AuthPurgedRows, AuthPurgeStep } from "./types";

const MIN_UNVERIFIED_USER_TTL_MS = 3_600_000;

/** The shortest a security or client event may be kept: thirty days. @internal */
export const AUTH_EVENT_TTL_MIN_MS = 2_592_000_000;

const MIN_LAPSED_ACCESS_TOKEN_TTL_MS = 86_400_000;

/** The rows one bounded purge pass deletes at most. @internal */
export const AUTH_PURGE_STEP_ROWS = 1000;

const PURGE_USER_STEP_ROWS = 100;

const PURGE_STEPS_PER_TABLE = 8;

type PurgedTable = AuthEphemeraPurgeReport["deleted"][number]["table"];

/** The separator between an ephemeral store's prefix and the caller's key. @internal */
export const EPHEMERAL_SEPARATOR = "||";

/** Joins a store's prefix to a caller's key. @internal */
export function ephemeralKey(prefix: string, key: string): string {
  return `${prefix}${EPHEMERAL_SEPARATOR}${key}`;
}

/** Why `prefix` cannot head an ephemeral key, or `undefined` when it can. @internal */
export function ephemeralPrefixFault(prefix: string): "empty" | "separator" | undefined {
  if (prefix === "") return "empty";
  // A trailing `|` joins the separator's first, so `a|` then `||x` reads as `a` then `|x`.
  return prefix.includes(EPHEMERAL_SEPARATOR) || prefix.endsWith("|") ? "separator" : undefined;
}

/** Throws, naming `operation`, unless `prefix` can head an ephemeral key. @internal */
export function assertEphemeralPrefix(operation: string, prefix: string): void {
  const fault = ephemeralPrefixFault(prefix);
  if (fault === "empty") {
    throw new Error(
      `${operation}: \`prefix\` must not be an empty string — an empty prefix drops the separator too, so the store shares a keyspace with every other store on the binding.`,
    );
  }
  if (fault === "separator") {
    throw new Error(
      `${operation}: \`prefix\` must not hold \`${EPHEMERAL_SEPARATOR}\` or end in \`|\` — a key would then split in two places, so another prefix's key can match it.`,
    );
  }
}

/** The instant a lifetime of `ttlSeconds` runs out at. @internal */
export function ephemeralExpiry(ttlSeconds: number): number {
  return Date.now() + Math.ceil(ttlSeconds) * 1000;
}

// A dead ephemeral row is already inert, since every read holds it against the clock; an unverified
// account is not, because sign-up writes one for any address asked about and nothing else removes it.
/** Deletes, in bounded steps, the challenge, nonce and session rows that expired at or before `at`, every security event older than `securityEventTtlMs`, every access token revoked or expired `lapsedAccessTokenTtlMs` before `at`, every tombstone but the newest older than `AUTH_USER_TOMBSTONE_TTL_MS` and logged before the first one still inside it, and every account but an administrator still unverified `unverifiedUserTtlMs` after it was created, reporting what it deleted, which tables a constraint blocked, and whether it reached every row it may delete. @public */
export async function purgeAuthEphemera(
  db: D1Client,
  at: number,
  options: AuthEphemeraPurgeOptions = {},
): Promise<AuthStoreResult<AuthEphemeraPurgeReport>> {
  const unverifiedUserTtlMs = resolveAuthLimit("purgeAuthEphemera", "unverifiedUserTtlMs", options.unverifiedUserTtlMs, {
    fallback: AUTH_UNVERIFIED_USER_TTL_MS,
    min: MIN_UNVERIFIED_USER_TTL_MS,
    unit: "millisecond",
    floor: "an account deleted inside an hour can lose the sign-up whose code is still on its way",
  });
  const securityEventTtlMs = resolveAuthLimit("purgeAuthEphemera", "securityEventTtlMs", options.securityEventTtlMs, {
    fallback: AUTH_SECURITY_EVENT_TTL_MS,
    min: AUTH_EVENT_TTL_MIN_MS,
    unit: "millisecond",
    floor: "a record kept under thirty days is gone before most account holders notice a change they did not make",
  });
  const lapsedAccessTokenTtlMs = resolveAuthLimit("purgeAuthEphemera", "lapsedAccessTokenTtlMs", options.lapsedAccessTokenTtlMs, {
    fallback: AUTH_LAPSED_ACCESS_TOKEN_TTL_MS,
    min: MIN_LAPSED_ACCESS_TOKEN_TTL_MS,
    unit: "millisecond",
    floor: "a token deleted inside a day of its revocation drops off its holder's list before they can see it was revoked",
  });
  const userCutoff = at - unverifiedUserTtlMs;
  // A UUIDv7 id carries the instant it was minted, a request's latency from the event's `at`, so the primary key orders the events by
  // time and the purge needs no index of its own on the busiest table. Every id minted at or before the cutoff sorts below this floor.
  const eventFloor = deriveUuidv7Floor(Math.max(0, at - securityEventTtlMs + 1));
  const tokenCutoff = at - lapsedAccessTokenTtlMs;
  const tombstoneCutoff = at - AUTH_USER_TOMBSTONE_TTL_MS;
  // Never `ORDER BY rowid`, which walks rowid order instead of the index; counted by `RETURNING`, not the change count a cascade inflates.
  // Accounts go last, so the sessions and events their deletion cascades into are already thinned.
  const steps: readonly AuthPurgeStep<PurgedTable>[] = [
    {
      table: "challenges",
      rows: AUTH_PURGE_STEP_ROWS,
      statement: (limit) =>
        sql`DELETE FROM auth_challenges WHERE rowid IN (SELECT rowid FROM auth_challenges WHERE expires_at <= ${at} ORDER BY expires_at LIMIT ${limit}) RETURNING rowid`,
    },
    {
      table: "nonces",
      rows: AUTH_PURGE_STEP_ROWS,
      statement: (limit) =>
        sql`DELETE FROM auth_nonces WHERE rowid IN (SELECT rowid FROM auth_nonces WHERE expires_at <= ${at} ORDER BY expires_at LIMIT ${limit}) RETURNING rowid`,
    },
    {
      table: "sessions",
      rows: AUTH_PURGE_STEP_ROWS,
      statement: (limit) =>
        sql`DELETE FROM auth_sessions WHERE rowid IN (SELECT rowid FROM auth_sessions WHERE expires_at <= ${at} ORDER BY expires_at LIMIT ${limit}) RETURNING rowid`,
    },
    {
      table: "securityEvents",
      rows: AUTH_PURGE_STEP_ROWS,
      statement: (limit) =>
        sql`DELETE FROM auth_security_events WHERE rowid IN (SELECT rowid FROM auth_security_events WHERE id < ${eventFloor} ORDER BY id LIMIT ${limit}) RETURNING rowid`,
    },
    {
      table: "accessTokens",
      rows: AUTH_PURGE_STEP_ROWS,
      // The predicate restates `auth_access_tokens_lapsed`'s own, which is what lets SQLite read the partial index.
      statement: (limit) =>
        sql`DELETE FROM auth_access_tokens WHERE rowid IN (SELECT rowid FROM auth_access_tokens
              WHERE (revoked_at IS NOT NULL OR expires_at IS NOT NULL) AND COALESCE(revoked_at, expires_at) <= ${tokenCutoff}
              ORDER BY COALESCE(revoked_at, expires_at) LIMIT ${limit}) RETURNING rowid`,
    },
    {
      table: "tombstones",
      rows: AUTH_PURGE_STEP_ROWS,
      // Deletions are logged in `seq` order, so reading stops at the first one still inside its lifetime; with none, the newest stays.
      statement: (limit) =>
        sql`DELETE FROM auth_user_tombstones WHERE seq IN (SELECT seq FROM auth_user_tombstones
              WHERE seq < COALESCE((SELECT seq FROM auth_user_tombstones WHERE deleted_at >= ${tombstoneCutoff} ORDER BY seq LIMIT 1),
                                   (SELECT MAX(seq) FROM auth_user_tombstones))
              ORDER BY seq LIMIT ${limit}) RETURNING seq`,
    },
    {
      table: "users",
      rows: PURGE_USER_STEP_ROWS,
      statement: (limit) =>
        sql`DELETE FROM auth_users WHERE rowid IN (SELECT rowid FROM auth_users WHERE email_verified_at IS NULL AND is_admin = 0 AND created_at <= ${userCutoff}
              AND NOT EXISTS (SELECT 1 FROM auth_otp_state WHERE auth_otp_state.user_id = auth_users.id AND auth_otp_state.expires_at > ${at})
              ORDER BY created_at LIMIT ${limit}) RETURNING rowid`,
    },
  ];
  const deleted: { table: PurgedTable; rows: number }[] = [];
  const blocked: PurgedTable[] = [];
  let complete = true;
  for (const step of steps) {
    const purged = await purgeAuthStep(db, step);
    if (!purged.ok) return purged;
    deleted.push({ table: step.table, rows: purged.data.deleted });
    complete &&= purged.data.complete;
    if (purged.data.blocked) blocked.push(step.table);
  }
  return ok({ deleted, complete, blocked });
}

/** Runs `step` until a pass deletes under its row bound or `PURGE_STEPS_PER_TABLE` passes ran, reporting a constraint's refusal as blocked. @internal */
export async function purgeAuthStep<Table extends string>(db: D1Client, step: AuthPurgeStep<Table>): Promise<AuthStoreResult<AuthPurgedRows>> {
  let deleted = 0;
  for (let taken = 0; taken < PURGE_STEPS_PER_TABLE; taken += 1) {
    // eslint-disable-next-line forge/sql-in-loop -- one bounded step of a bulk delete per pass, capped at PURGE_STEPS_PER_TABLE, not a statement per item
    const outcome = await db.query(step.statement(step.rows));
    if (!outcome.ok) {
      if (isAppKeyDeleteRefusal(outcome.error)) return ok({ deleted, complete: false, blocked: true });
      return err(storeError(step.operation ?? `ephemera.purge.${step.table}`, outcome.error));
    }
    deleted += outcome.data.length;
    if (outcome.data.length < step.rows) return ok({ deleted, complete: true, blocked: false });
  }
  return ok({ deleted, complete: false, blocked: false });
}
