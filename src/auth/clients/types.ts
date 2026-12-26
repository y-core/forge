import type { Result } from "../../result/types";
import type { AuthSessionRecord } from "../types";

/** The one PKCE method the auth host accepts; `plain` would send the verifier itself through the browser. */
export type PkceMethod = "S256";

/** Why a PKCE verifier did not prove the challenge sent with the authorize request. */
export type PkceReason = "malformed-verifier" | "method-unsupported" | "mismatch";

/** What a code redemption presents against the challenge stored with the code. */
export interface PkceProof {
  readonly verifier: string;
  readonly challenge: string;
  readonly method: string;
}

/** Why a presented redirect or post-logout URI was refused. */
export type ClientRedirectUriReason = "malformed" | "not-https" | "unregistered";

/** The SHA-256 of a client's current secret, and of the one it replaces while a rotation is deployed. */
export interface ClientSecretSlots {
  readonly secretHash: Uint8Array;
  readonly previousSecretHash: Uint8Array | null;
}

/** Which of a client's two secret slots a presented secret matched. */
export type ClientSecretSlot = "current" | "previous";

/** Why a presented client secret was refused. */
export type ClientSecretReason = "malformed" | "mismatch";

/** What `/authorize` accepts as `prompt`: `create` sends a visitor who is not signed in to sign-up, and `none` shows no page. */
export type AuthorizePrompt = "create" | "none";

/** An `/authorize` query that passed the schema: `S256` is the only method, and no `nonce` is read. */
export interface AuthorizeRequest {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: PkceMethod;
  readonly maxAge?: number;
  readonly prompt?: AuthorizePrompt;
  /** Set when the app asked for a denial on its callback rather than on the auth host's page. */
  readonly returnsDenial?: true;
}

/** The stable code a back-channel call is refused with, carried as a value: an exception crossing Workers RPC loses its type. */
export type AuthBackChannelErrorCode = "invalid_client" | "invalid_grant" | "invalid_request" | "server_error" | "unavailable";

/** A back-channel call's answer: the value it asked for, or the code it was refused with. */
export type AuthBackChannelResult<T> = Result<T, AuthBackChannelErrorCode>;

/** The client id and secret every back-channel call carries, checked against both of the client's secret slots. */
export interface AuthBackChannelCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

/** A `token` call: the code, the PKCE verifier, the redirect URI the code was sent to, and the SHA-256 of the token the app minted. */
export interface AuthBackChannelTokenInput extends AuthBackChannelCredentials {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly tokenHash: Uint8Array;
}

/** A `resolve` or `revoke` call: the SHA-256 of the token the app holds. */
export interface AuthBackChannelSessionInput extends AuthBackChannelCredentials {
  readonly tokenHash: Uint8Array;
}

/** What a `revoke` ends: the app's child alone, or the parent it belongs to and every child with it. */
export type AuthBackChannelRevokeScope = "child" | "parent";

/** A `revoke` call: the SHA-256 of the token the app holds, and what to end, the child alone unless `scope` is `parent`. */
export interface AuthBackChannelRevokeInput extends AuthBackChannelSessionInput {
  readonly scope?: AuthBackChannelRevokeScope | undefined;
}

/** A `deletions` call: the last `seq` the app read, `0` before its first pull, when that deletion happened, and an optional page size. */
export interface AuthBackChannelDeletionsInput extends AuthBackChannelCredentials {
  readonly after: number;
  readonly afterDeletedAt?: number | undefined;
  readonly limit?: number | undefined;
}

/** A `userExists` call: the user id the app holds. */
export interface AuthBackChannelUserExistsInput extends AuthBackChannelCredentials {
  readonly userId: string;
}

/** A child session's own columns; its lifetime is its parent's. */
export interface AuthClientSessionRecord {
  readonly id: string;
  readonly signedInAt: number;
  readonly lastSeenAt: number;
}

/** A resolved child session as the back channel answers `token` and `resolve`: the owner's id and address, the grant's role, the parent and the child. */
export interface AuthBackChannelSession {
  readonly user: { readonly id: string; readonly email: string };
  readonly role: string;
  readonly session: AuthSessionRecord;
  readonly clientSession: AuthClientSessionRecord;
}

/** The back channel's answer to `revoke`: whether a child went, or with `scope: "parent"`, whether its parent did. */
export interface AuthBackChannelRevoked {
  readonly revoked: boolean;
}

/** The back channel's answer to `deletions`: the tombstones after the cursor, oldest first, where to pull from next, whether a full page came back and the oldest `seq` the feed still holds. */
export interface AuthBackChannelDeletions {
  readonly deletions: readonly { readonly seq: number; readonly userId: string; readonly deletedAt: number }[];
  readonly cursor: number;
  readonly more: boolean;
  /** The oldest tombstone's `seq` once purging has run, `0` for an empty feed: a cursor below `oldest - 1` has missed purged tombstones. */
  readonly oldest: number;
  /** `true` when the feed no longer continues the cursor, as after a restore of the auth host's database. */
  readonly reset: boolean;
}

/** The back channel's answer to `userExists`. */
export interface AuthBackChannelUserExists {
  readonly exists: boolean;
}

/** Who may sign in to a client: anyone with an account, granted its default role on first sign-in, or only an account given access. */
export type ClientAccessPolicy = "open" | "invite";

/** Why a client's display name was refused. */
export type ClientNameReason = "empty" | "too-long";

/** Why a client's redirect or post-logout URI list was refused. */
export type ClientUrisReason = "missing" | "too-many" | "too-long" | "repeated" | Exclude<ClientRedirectUriReason, "unregistered">;

/** A refused URI list: why, and the URI it is about, `null` where the list as a whole was refused. */
export interface ClientUrisRefusal {
  readonly reason: ClientUrisReason;
  readonly uri: string | null;
}

/** Why a client's access policy and default role were refused: an unknown policy, a role beside `invite`, `open` without one, a malformed role, or one the client does not list. */
export type ClientAccessReason = "unknown-policy" | "role-without-open" | "open-without-role" | "malformed-role" | "unlisted-role";

/** Why the list of roles a client knows was refused. */
export type ClientRolesReason = "too-many" | "malformed" | "repeated";

/** A refused role list: why, and the role it is about, `null` where the list as a whole was refused. */
export interface ClientRolesRefusal {
  readonly reason: ClientRolesReason;
  readonly role: string | null;
}

/** A client's access as given: the policy as typed, and the default role named beside it, if any. */
export interface ClientAccessInput {
  readonly policy: string;
  readonly defaultRole: string | undefined;
}

/** A client registration as given, with the id and secret checked only where the caller fixes them. */
export interface ClientRegistrationInput extends ClientAccessInput {
  readonly slug: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly postLogoutUris: readonly string[];
  /** The roles the client knows; absent or empty accepts any. */
  readonly roles?: readonly string[] | undefined;
  readonly id?: string | undefined;
  readonly secret?: string | undefined;
}

/** The first field of a client registration refused, and why. */
export type ClientRegistrationRefusal =
  | { readonly field: "slug" | "id" | "secret" }
  | { readonly field: "name"; readonly reason: ClientNameReason }
  | ({ readonly field: "redirectUris" | "postLogoutUris" } & ClientUrisRefusal)
  | ({ readonly field: "roles" } & ClientRolesRefusal)
  | { readonly field: "access"; readonly reason: ClientAccessReason };
