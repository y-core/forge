import { err, ok } from "../../result/result";
import { classifyD1Error } from "../../storage/db/failure";
import { sql } from "../../storage/db/sql";
import type { D1Client, D1ConstraintRule, SqlFragment } from "../../storage/db/types";
import { convertBytesToUuid, convertUuidToBytes } from "../../storage/db/uuid";
import { AuthStoreError } from "../errors";
import type {
  AdminUserOutcome,
  AuthAccessToken,
  AuthCredential,
  AuthFactor,
  AuthFactorKind,
  AuthIdentityLink,
  AuthSecurityEvent,
  AuthSecurityEventType,
  AuthSessionRecord,
  AuthSessionResolved,
  AuthStoreResult,
  AuthUser,
} from "../types";
import type {
  AccessTokenRow,
  AuthSessionRecordRow,
  AuthSessionKindsRow,
  AuthSessionRow,
  CredentialRow,
  FactorRow,
  IdentityLinkRow,
  SecurityEventRow,
  UserRow,
} from "./types";

/** How many rows a listing returns when the caller names no limit. @internal */
export const DEFAULT_PAGE_LIMIT = 50;

/** The most rows one page may ask for. @internal */
export const MAX_PAGE_LIMIT = 200;

/** Clamps a caller's page size into the range a statement may bind. @internal */
export function pageLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_PAGE_LIMIT;
  // Never below 1: SQLite reads `LIMIT -1` as no limit.
  return Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.trunc(limit)));
}

// `tests/workerd/auth-schema.workerd.ts` measures a plain number array from the D1 workerd answers
// with; the `Uint8Array` and `ArrayBuffer` branches are what a binding that answers otherwise needs.
/** Reads a BLOB column back as bytes whichever shape the binding handed over. @internal */
export function blobBytes(value: unknown): Uint8Array<ArrayBuffer> {
  if (value instanceof Uint8Array) return value as Uint8Array<ArrayBuffer>;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return new Uint8Array(value as number[]);
  throw new TypeError("auth store: expected a BLOB column to read back as bytes");
}

// `convertUuidToBytes` throws, and every call site binds it as an argument to the query — in the caller's
// frame, before the `Result` boundary inside the client exists to catch anything.
/** Converts an id to its key bytes, answering `null` for anything not a canonical UUID. @internal */
export function uuidKey(id: string): Uint8Array<ArrayBuffer> | null {
  try {
    return convertUuidToBytes(id);
  } catch {
    // Deliberately not carried forward: `convertUuidToBytes` puts the rejected id in its message.
    return null;
  }
}

/** The accounts, sessions or clients `ids` name as one `IN` operand, or `null` where none is a canonical UUID; one JSON array rather than a parameter per id, because D1 binds at most a hundred. @internal */
export function uuidKeySet(ids: readonly string[]): SqlFragment | null {
  const keys = ids.flatMap((id) => {
    const key = uuidKey(id);
    return key === null ? [] : [convertBytesToUuid(key).replaceAll("-", "")];
  });
  return keys.length === 0 ? null : sql`(SELECT unhex(value) FROM json_each(${JSON.stringify(keys)}))`;
}

/** Runs a row decode inside the `Result` boundary, answering a corrupt column as `unavailable`. @internal */
export function readRow<T>(operation: string, read: () => T): AuthStoreResult<T> {
  try {
    return ok(read());
  } catch (cause) {
    return err(new AuthStoreError("unavailable", operation, { cause }));
  }
}

// An insert is the one shape with no in-band "no such row". A foreign key pointing at a malformed
// id is what the constraint would have refused, so the caller sees the failure the backend gives.
/** The failure an insert reports when the owner id it must reference is not a canonical UUID. @internal */
export function unknownOwner(operation: string): AuthStoreError {
  return new AuthStoreError("reference", operation);
}

/** Folds a queried row into a finder's contract: the decoded row, `null` when there was none, `unavailable` when it will not decode. @internal */
export function readMaybe<R, T>(operation: string, row: R | null | undefined, read: (row: R) => T): AuthStoreResult<T | null> {
  return row === null || row === undefined ? ok(null) : readRow(operation, () => read(row));
}

function toUuid(value: unknown): string {
  return convertBytesToUuid(blobBytes(value));
}

const APP_KEY_REFUSAL_RULES: ReadonlySet<D1ConstraintRule> = new Set(["foreign-key", "not-null", "check"]);

/** Whether a forge DELETE's failure is a foreign-key, NOT NULL or CHECK refusal. @internal */
export function isAppKeyDeleteRefusal(cause: unknown): boolean {
  const rule = classifyD1Error(cause).constraint?.rule;
  return rule !== undefined && APP_KEY_REFUSAL_RULES.has(rule);
}

/** Folds a backend failure into the one `AuthStoreError`, naming the index when the backend says which. @internal */
export function storeError(operation: string, cause: unknown): AuthStoreError {
  const constraint = classifyD1Error(cause).constraint;
  if (constraint?.rule === "unique" && constraint.name !== null) {
    return new AuthStoreError("conflict", operation, { constraint: constraint.name, cause });
  }
  // A CHECK is the schema refusing the caller's value — an over-long address, say. Folding it into
  // `unavailable` would render a client's own mistake to them as this deployment being down.
  if (constraint?.rule === "check") return new AuthStoreError("invalid", operation, { cause });
  if (constraint?.rule === "foreign-key") return new AuthStoreError("reference", operation, { cause });
  return new AuthStoreError("unavailable", operation, { cause });
}

function flag(value: number): boolean {
  return value !== 0;
}

/** Reads an `auth_users` row into an `AuthUser`. @internal */
export function readUser(row: UserRow): AuthUser {
  return {
    id: toUuid(row.id),
    email: row.email,
    emailKey: row.email_key,
    emailVerifiedAt: row.email_verified_at,
    webauthnId: row.webauthn_id === null || row.webauthn_id === undefined ? null : blobBytes(row.webauthn_id),
    isAdmin: flag(row.is_admin),
    deactivatedAt: row.deactivated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    emailChangeRequestedAt: row.email_change_requested_at,
  };
}

/** Reads an `auth_sessions` row into an `AuthSessionRecord`. @internal */
export function readAuthSessionRecord(row: AuthSessionRecordRow): AuthSessionRecord {
  return {
    id: toUuid(row.session_id),
    signedInAt: row.signed_in_at,
    expiresAt: row.expires_at,
    lastSeenAt: row.last_seen_at,
    stepUpAt: row.step_up_at,
    stepUpKind: row.step_up_kind as AuthFactorKind | null,
    device: row.device ?? null,
  };
}

/** Reads a session row joined to its owner into an `AuthSessionResolved`. @internal */
export function readAuthSession(row: AuthSessionRow): AuthSessionResolved {
  return { user: { id: toUuid(row.id), email: row.email, isAdmin: flag(row.is_admin) }, session: readAuthSessionRecord(row) };
}

/** Reads a session row holding its owner's confirmed factor kinds into an `AuthSessionResolved`. @internal */
export function readAuthSessionWithKinds(row: AuthSessionKindsRow): AuthSessionResolved {
  const kinds: unknown = JSON.parse(row.factor_kinds);
  if (!Array.isArray(kinds) || !kinds.every((kind) => typeof kind === "string")) {
    throw new TypeError("auth session store: expected the confirmed factor kinds as a JSON array of strings");
  }
  return { ...readAuthSession(row), confirmedKinds: kinds as AuthFactorKind[] };
}

/** A nullable BLOB column's UUID. @internal */
export function toUuidOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : toUuid(value);
}

/** Reads an `auth_security_events` row into an `AuthSecurityEvent`. @internal */
export function readSecurityEvent(row: SecurityEventRow): AuthSecurityEvent {
  return {
    id: toUuid(row.id),
    userId: toUuid(row.user_id),
    type: row.type as AuthSecurityEventType,
    factorKind: row.factor_kind as AuthFactorKind | null,
    sessionId: toUuidOrNull(row.session_id),
    adminId: toUuidOrNull(row.admin_id),
    at: row.at,
  };
}

/** Reads an `auth_factors` row into an `AuthFactor`. @internal */
export function readFactor(row: FactorRow): AuthFactor {
  return {
    id: toUuid(row.id),
    userId: toUuid(row.user_id),
    kind: row.kind as AuthFactorKind,
    secret: row.secret === null || row.secret === undefined ? null : blobBytes(row.secret),
    lastCounter: row.last_counter,
    failedAttempts: row.failed_attempts,
    failedTotal: row.failed_total,
    lockedAt: row.locked_at,
    lastVerifiedAt: row.last_verified_at,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function readTransports(value: string | null): string[] {
  if (!value) return [];
  const parsed: unknown = JSON.parse(value);
  return Array.isArray(parsed) ? (parsed as string[]) : [];
}

/** Reads an `auth_credentials` row into an `AuthCredential`. @internal */
export function readCredential(row: CredentialRow): AuthCredential {
  return {
    id: toUuid(row.id),
    userId: toUuid(row.user_id),
    credentialId: row.credential_id,
    publicKey: row.public_key === null || row.public_key === undefined ? new Uint8Array() : blobBytes(row.public_key),
    algorithm: row.algorithm as AuthCredential["algorithm"],
    signCount: row.sign_count,
    transports: readTransports(row.transports),
    backupEligible: flag(row.backup_eligible),
    backedUp: flag(row.backed_up),
    label: row.label,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Reads an `auth_identity_links` row into an `AuthIdentityLink`. @internal */
export function readIdentityLink(row: IdentityLinkRow): AuthIdentityLink {
  return {
    id: toUuid(row.id),
    userId: toUuid(row.user_id),
    provider: row.provider,
    subject: row.subject,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function readScopes(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every((scope) => typeof scope === "string")) {
    throw new TypeError("access token store: expected scopes to read back as a JSON array of strings");
  }
  return parsed as string[];
}

/** Reads an `auth_access_tokens` row into an `AuthAccessToken`. @internal */
export function readAccessToken(row: AccessTokenRow): AuthAccessToken {
  return {
    id: toUuid(row.id),
    userId: toUuid(row.user_id),
    label: row.label,
    scopes: readScopes(row.scopes),
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

// Written as what refuses, so an id no account holds passes here and the foreign key answers it as `reference`.
/** Holds unless `ownerKey` names a deactivated account or, where `emailKey` is given, one that has moved to another address. @internal */
export function ownerAdmitsWrite(ownerKey: Uint8Array<ArrayBuffer>, emailKey?: string): SqlFragment {
  const moved = emailKey === undefined ? sql`` : sql` OR email_key != ${emailKey}`;
  return sql`NOT EXISTS (SELECT 1 FROM auth_users WHERE id = ${ownerKey} AND (deactivated_at IS NOT NULL${moved}))`;
}

/** Matches a row unless it is the only admin who could still sign in. @internal */
export const notLastAdmin: SqlFragment = sql`(is_admin = 0 OR deactivated_at IS NOT NULL OR (SELECT COUNT(*) FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL) > 1)`;

/** Holds only while `adminKey` names an administrator who could still sign in, read under an alias so it nests in a statement over `auth_users`. @internal */
export function actingAdmin(adminKey: Uint8Array<ArrayBuffer>): SqlFragment {
  return sql`EXISTS (SELECT 1 FROM auth_users AS acting WHERE acting.id = ${adminKey} AND acting.is_admin = 1 AND acting.deactivated_at IS NULL)`;
}

/** Matches only while the deployment has no admin who could sign in — the same predicate `countAdmins` reads. @internal */
export const noAdminYet: SqlFragment = sql`NOT EXISTS (SELECT 1 FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL)`;

/** Names what a guarded delete batch did from its probe row and the rows its delete wrote. @internal */
export function authGuardedDeleteOutcome<Refusal extends string>(
  operation: string,
  probe: { readonly present: number; readonly removable: number } | undefined,
  removed: number,
  refusal: Refusal,
): AuthStoreResult<"not-found" | "changed" | Refusal> {
  if (probe === undefined || probe.present === 0) return ok("not-found");
  if (probe.removable === 0) return ok(refusal);
  // The probe only names the refusal; the DELETE is what decides. Disagreeing with it inside one
  // transaction is a backend the caller cannot reason about, so it is reported as such.
  return removed > 0 ? ok("changed") : err(storeError(operation, "the guarded delete matched the probe but removed no row"));
}

/** Names why a guarded administrative write changed nothing, reading the row only once it has declined. @internal */
export async function adminRefusal(
  db: D1Client,
  operation: string,
  key: Uint8Array<ArrayBuffer>,
  refused: AdminUserOutcome,
): Promise<AuthStoreResult<AdminUserOutcome>> {
  const found = await db.queryOne<{ id: unknown }>(sql`SELECT id FROM auth_users WHERE id = ${key}`);
  return found.ok ? ok(found.data ? refused : ("not-found" as const)) : err(storeError(operation, found.error));
}
