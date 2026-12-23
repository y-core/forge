import { v } from "../../validation/validation";
import type { AuthFactorKind } from "../types";
import { CLIENT_ID_LENGTH, CLIENT_URI_MAX, createBoundedTextSchema } from "./registration";
import type {
  AuthBackChannelDeletions,
  AuthBackChannelErrorCode,
  AuthBackChannelResult,
  AuthBackChannelRevoked,
  AuthBackChannelSession,
  AuthBackChannelUserExists,
} from "./types";

const ERROR_CODES: Record<AuthBackChannelErrorCode, true> = {
  invalid_client: true,
  invalid_grant: true,
  invalid_request: true,
  server_error: true,
  unavailable: true,
};

const FACTOR_KINDS: Record<AuthFactorKind, true> = { "email-otp": true, passkey: true, "recovery-code": true, "totp-app": true };

// A client secret is the base64url of 32 bytes; `verifyClientSecret` checks the shape itself.
const CLIENT_SECRET_MAX = 64;
const CODE_MAX = 256;
// RFC 7636 §4.1's longest verifier; `verifyPkceProof` checks the shape itself.
const VERIFIER_MAX = 128;
const USER_ID_MAX = 36;
const TOKEN_HASH_BYTES = 32;

function wholeNumberSchema(min: number) {
  return v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(Number.MAX_SAFE_INTEGER));
}

function tokenHashSchema() {
  return v.pipe(
    v.instance(Uint8Array),
    v.check((bytes) => bytes.byteLength === TOKEN_HASH_BYTES, "tokenHash must be the 32 bytes of a SHA-256"),
  );
}

// Each call's schema reads only its own fields: the credentials are read, and checked, before it runs.
/** The client id and secret every call carries. @internal */
export function createCredentialsSchema() {
  return v.object({ clientId: createBoundedTextSchema(CLIENT_ID_LENGTH), clientSecret: createBoundedTextSchema(CLIENT_SECRET_MAX) });
}

/** The `token` input: the code, the PKCE verifier, the redirect URI the code was sent to, and the hash of the token the app minted. @internal */
export function createTokenInputSchema() {
  return v.object({
    code: createBoundedTextSchema(CODE_MAX),
    codeVerifier: createBoundedTextSchema(VERIFIER_MAX),
    redirectUri: createBoundedTextSchema(CLIENT_URI_MAX),
    tokenHash: tokenHashSchema(),
  });
}

/** The `resolve` input: the hash of the token the app holds. @internal */
export function createSessionInputSchema() {
  return v.object({ tokenHash: tokenHashSchema() });
}

/** The `revoke` input: the hash of the token the app holds, and its scope, `child` when absent. @internal */
export function createRevokeInputSchema() {
  return v.object({ tokenHash: tokenHashSchema(), scope: v.optional(v.picklist(["child", "parent"] as const), "child") });
}

/** The `userExists` input: the user id the app holds. @internal */
export function createUserExistsInputSchema() {
  return v.object({ userId: createBoundedTextSchema(USER_ID_MAX) });
}

/** The `deletions` input: the last `seq` the app read, `0` when absent, when that deletion happened, and an optional page size. @internal */
export function createDeletionsInputSchema() {
  return v.object({
    after: v.optional(wholeNumberSchema(0), 0),
    afterDeletedAt: v.optional(wholeNumberSchema(0)),
    limit: v.optional(wholeNumberSchema(0)),
  });
}

function instantSchema() {
  return v.pipe(v.number(), v.integer());
}

/** The `token` and `resolve` answer: a resolved child session, its parent's lifetimes and step-up and the grant's role. @internal */
export function createSessionAnswerSchema(): v.GenericSchema<unknown, AuthBackChannelSession> {
  return v.object({
    user: v.object({ id: v.string(), email: v.string() }),
    role: v.string(),
    session: v.object({
      id: v.string(),
      signedInAt: instantSchema(),
      expiresAt: instantSchema(),
      lastSeenAt: instantSchema(),
      stepUpAt: v.nullable(instantSchema()),
      stepUpKind: v.nullable(v.picklist(Object.keys(FACTOR_KINDS) as AuthFactorKind[])),
      device: v.nullable(v.string()),
    }),
    clientSession: v.object({ id: v.string(), signedInAt: instantSchema(), lastSeenAt: instantSchema() }),
  });
}

/** The `revoke` answer: whether the child, or for `scope: "parent"` its parent, went. @internal */
export function createRevokedAnswerSchema(): v.GenericSchema<unknown, AuthBackChannelRevoked> {
  return v.object({ revoked: v.boolean() });
}

/** The `userExists` answer: whether the auth host still holds an account under the id. @internal */
export function createUserExistsAnswerSchema(): v.GenericSchema<unknown, AuthBackChannelUserExists> {
  return v.object({ exists: v.boolean() });
}

/** The `deletions` answer: the tombstones after the cursor, the cursor to pull from next, whether a full page came back, the oldest `seq` the feed still holds and whether the feed no longer continues the cursor. @internal */
export function createDeletionsAnswerSchema(): v.GenericSchema<unknown, AuthBackChannelDeletions> {
  return v.object({
    deletions: v.array(v.object({ seq: wholeNumberSchema(1), userId: v.string(), deletedAt: instantSchema() })),
    cursor: wholeNumberSchema(0),
    more: v.boolean(),
    oldest: wholeNumberSchema(0),
    reset: v.boolean(),
  });
}

// The purge keeps the newest tombstone, so no cursor stands past it unless the database went back. A repeated deletion can reuse
// both the `seq` and the user, so the instant tells them apart. A tombstone the purge took has none.
/** Whether the feed no longer continues a cursor: it ends below `after`, or another deletion now stands at `after`. @internal */
export function isDeletionFeedReset(
  cursor: { after: number; afterDeletedAt?: number | undefined },
  feed: { newest: number; deletedAt: number | null },
): boolean {
  if (cursor.after > feed.newest) return true;
  return cursor.afterDeletedAt !== undefined && feed.deletedAt !== null && feed.deletedAt !== cursor.afterDeletedAt;
}

/** A call's result: `{ ok: true, data }` with `data` as `schema` reads it, or `{ ok: false, error }` with a code the back channel refuses with. @internal */
export function createResultSchema<T>(schema: v.GenericSchema<unknown, T>): v.GenericSchema<unknown, AuthBackChannelResult<T>> {
  return v.variant("ok", [
    v.object({ ok: v.literal(true), data: schema }),
    v.object({ ok: v.literal(false), error: v.picklist(Object.keys(ERROR_CODES) as AuthBackChannelErrorCode[]) }),
  ]);
}
