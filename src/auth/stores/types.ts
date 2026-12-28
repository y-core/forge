import type { KeyRing } from "../../crypto/keyring/types";
import type { SqlFragment } from "../../storage/db/types";
import type { AuthSecondFactorKind } from "../factors/types";
import type { AuthFactorKind, AuthSecurityEventType } from "../types";

/** The mandatory kinds, whose last confirmed row a removal may not take; empty where any second factor may go. @public */
export type AuthSecondFactorFloor = readonly AuthSecondFactorKind[];

/** The key prefix `createChallengeStore` writes under. @public */
export interface ChallengeStoreOptions {
  prefix?: string;
}

/** The key prefix `createNonceStore` writes under. @public */
export interface NonceStoreOptions {
  prefix?: string;
}

/** What a scheduled `purgeAuthEphemera` call spares. @public */
export interface AuthEphemeraPurgeOptions {
  /** How long an account that never verified its address is kept, measured from its creation. */
  readonly unverifiedUserTtlMs?: number;
  /** How long a security event is kept, measured from when it happened. Defaults to `AUTH_SECURITY_EVENT_TTL_MS`. */
  readonly securityEventTtlMs?: number;
  /** How long an access token is kept once revoked, or once expired if never revoked. Defaults to `AUTH_LAPSED_ACCESS_TOKEN_TTL_MS`. */
  readonly lapsedAccessTokenTtlMs?: number;
}

/** What one `purgeAuthEphemera` call deleted, and whether it reached every row it may delete. @public */
export interface AuthEphemeraPurgeReport {
  /** Rows deleted from each table, one entry per table in run order; the children an account's deletion cascades to are not counted. */
  readonly deleted: readonly {
    readonly table: "challenges" | "nonces" | "sessions" | "securityEvents" | "accessTokens" | "tombstones" | "users";
    readonly rows: number;
  }[];
  /** `false` when a table's step ceiling ran out or a constraint blocked it, so rows it may delete wait for the next run. */
  readonly complete: boolean;
  /** The tables, in run order, whose step a foreign-key, NOT NULL or CHECK constraint refused — from an app key to an auth table that the migration lint refuses, since a purge delete writes no value itself. */
  readonly blocked: readonly AuthEphemeraPurgeReport["deleted"][number]["table"][];
}

/** One bounded purge step: the table a report names it by, the operation a failure names, the rows one pass deletes at most, and the statement deleting them. @internal */
export interface AuthPurgeStep<Table extends string> {
  readonly table: Table;
  /** Set by a step outside the ephemera purge, whose failure names its own store; a step that leaves it unset fails as `ephemera.purge.<table>`. */
  readonly operation?: string | undefined;
  readonly rows: number;
  readonly statement: (limit: number) => SqlFragment;
}

/** What one purge step deleted, whether it reached every row it may delete, and whether a constraint blocked it. @internal */
export interface AuthPurgedRows {
  readonly deleted: number;
  readonly complete: boolean;
  readonly blocked: boolean;
}

/** One security event as a mutation's batch writes it, with a fragment where only the statement knows the value. @internal */
export interface AuthSecurityEventWrite {
  readonly userKey: Uint8Array<ArrayBuffer> | SqlFragment;
  readonly type: AuthSecurityEventType;
  readonly factorKind: AuthFactorKind | SqlFragment | null;
  /** SHA-256 of the acting session's token, which the row names by that session's public id. */
  readonly sessionTokenHash: Uint8Array<ArrayBuffer> | null;
  readonly adminKey: Uint8Array<ArrayBuffer> | null;
  readonly at: number;
  readonly id?: Uint8Array<ArrayBuffer>;
}

/** How long a session store keeps a session resolving. @public */
export interface AuthSessionStoreOptions {
  /** How long a session lasts from sign-in, in milliseconds. Defaults to `AUTH_SESSION_MAX_MS`. */
  readonly absoluteLifetimeMs?: number;
  /** How long a session may go unused before it stops resolving, in milliseconds; `null` for no idle bound. Defaults to `AUTH_SESSION_IDLE_MS`, or the absolute lifetime where that is shorter. */
  readonly idleTimeoutMs?: number | null;
}

/** The lifetimes a session store holds a session to, and how stale `last_seen_at` may grow before `resolve` writes a fresher one. @internal */
export interface AuthSessionBounds {
  readonly absoluteLifetimeMs: number;
  readonly idleTimeoutMs: number | null;
  readonly touchIntervalMs: number;
}

/** An `auth_otp_state` row: one browser's pending emailed code. @internal */
export interface OtpStateRow {
  token: string;
  attempts: number;
  issued_at: number;
  expires_at: number;
}

/** The row an emailed-code guess reads back: the code it was spent against, if one, and the account's lock. @internal */
export interface OtpGuessRow {
  token: string | null;
  attempts: number;
  issued_at: number | null;
  expires_at: number | null;
  spent: number;
  ceiling_reached: number | null;
}

/** The `auth_otp_budget` lock column. @internal */
export interface OtpBudgetLockRow {
  locked_at: number | null;
}

/** An `auth_users` row. @internal */
export interface UserRow {
  id: unknown;
  email: string;
  email_key: string;
  email_verified_at: number | null;
  webauthn_id: unknown;
  is_admin: number;
  deactivated_at: number | null;
  created_at: number;
  updated_at: number;
  email_change_requested_at: number | null;
}

/** An `auth_sessions` row's own columns. @internal */
export interface AuthSessionRecordRow {
  session_id: unknown;
  signed_in_at: number;
  expires_at: number;
  step_up_at: number | null;
  step_up_kind: string | null;
  last_seen_at: number;
  device: string | null;
}

/** An `auth_sessions` row joined to its owner's `auth_users` columns. @internal */
export interface AuthSessionRow extends AuthSessionRecordRow {
  id: unknown;
  email: string;
  is_admin: number;
}

/** An `AuthSessionRow` with a JSON array of the owner's confirmed factor kinds. @internal */
export interface AuthSessionKindsRow extends AuthSessionRow {
  factor_kinds: string;
}

/** An `auth_security_events` row. @internal */
export interface SecurityEventRow {
  id: unknown;
  user_id: unknown;
  type: string;
  factor_kind: string | null;
  session_id: unknown;
  admin_id: unknown;
  at: number;
}

/** An `auth_factors` row. @internal */
export interface FactorRow {
  id: unknown;
  user_id: unknown;
  kind: string;
  secret: unknown;
  last_counter: number | null;
  last_verified_at: number | null;
  failed_attempts: number;
  failed_total: number;
  locked_at: number | null;
  confirmed_at: number | null;
  created_at: number;
  updated_at: number;
}

/** An `auth_credentials` row. @internal */
export interface CredentialRow {
  id: unknown;
  user_id: unknown;
  credential_id: string;
  public_key: unknown;
  algorithm: number;
  sign_count: number;
  transports: string | null;
  backup_eligible: number;
  backed_up: number;
  label: string | null;
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
}

/** An `auth_identity_links` row. @internal */
export interface IdentityLinkRow {
  id: unknown;
  user_id: unknown;
  provider: string;
  subject: string;
  created_at: number;
  updated_at: number;
}

/** An `auth_access_tokens` row. @internal */
export interface AccessTokenRow {
  id: unknown;
  user_id: unknown;
  label: string;
  scopes: string;
  expires_at: number | null;
  last_used_at: number | null;
  revoked_at: number | null;
  created_at: number;
}

/** An `auth_clients` row. @internal */
export interface ClientRow {
  id: unknown;
  slug: string;
  name: string;
  redirect_uris: string;
  post_logout_uris: string;
  secret_hash: unknown;
  previous_secret_hash: unknown;
  disabled_at: number | null;
  access_policy: string;
  default_role: string | null;
  roles: string;
  created_at: number;
  updated_at: number;
}

/** An `auth_client_grants` row. @internal */
export interface ClientGrantRow {
  user_id: unknown;
  client_id: unknown;
  role: string;
  created_at: number;
  updated_at: number;
}

/** An `auth_client_invitations` row. @internal */
export interface ClientInvitationRow {
  id: unknown;
  client_id: unknown;
  email_key: string;
  role: string;
  admin_id: unknown;
  created_at: number;
  expires_at: number;
}

/** An `auth_client_events` row. @internal */
export interface ClientEventRow {
  id: unknown;
  client_id: unknown;
  user_id: unknown;
  admin_id: unknown;
  action: string;
  at: number;
}

/** A parent session row joined to one app's `auth_client_sessions` row and its grant's role. @internal */
export interface ClientSessionResolvedRow extends AuthSessionRow {
  client_session_id: unknown;
  client_signed_in_at: number;
  client_last_seen_at: number;
  role: string;
}

/** An `auth_user_tombstones` row. @internal */
export interface UserTombstoneRow {
  seq: number;
  user_id: unknown;
  deleted_at: number;
  admin_id: unknown;
}

/** What a scheduled `totp-app` secret purge acts on. @public */
export interface TotpSecretPurgeOptions {
  /** The ring itself, never a bare key id: the purge deletes the complement of the active key, so a wrong one deletes the live enrollments. */
  readonly keys: KeyRing;
  /** How long a row must have gone without an accepted code, measured from `last_verified_at` — or from enrollment, for a row that never had one. */
  readonly idleForMs: number;
  /** The kinds the deployment offers and those of them it makes mandatory. Anything but `totp-app` mandatory is refused. */
  readonly factors: { readonly offered: readonly AuthSecondFactorKind[]; readonly mandatory: readonly AuthSecondFactorKind[] };
}

/** What one `purgeStaleTotpSecrets` run did with the stale rows it found. @public */
export interface TotpSecretPurgeReport {
  /** Stale rows deleted, each owned by a user holding another offered second factor or an unused recovery code. */
  readonly purged: number;
  /** Stale rows left in place, because deleting them would leave their owner nothing to step up with before re-enrolling. */
  readonly kept: number;
}
