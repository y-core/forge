import type { AuthClientSessionRecord } from "../clients/types";
import type { AuthSessionResolved, AuthStoreResult, AuthUserPage } from "../types";

/** An app registered with the auth host, holding the SHA-256 of its current secret and of the one it replaced. @public */
export interface AuthClient {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly postLogoutUris: readonly string[];
  readonly secretHash: Uint8Array<ArrayBuffer>;
  readonly previousSecretHash: Uint8Array<ArrayBuffer> | null;
  readonly disabledAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** The fields a caller supplies when a client is registered. @public */
export interface AuthClientInput {
  readonly slug: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly postLogoutUris: readonly string[];
  readonly secretHash: Uint8Array<ArrayBuffer>;
}

/** The addresses a client may send a browser back to after sign-in and after sign-out. @public */
export interface AuthClientUris {
  readonly redirectUris: readonly string[];
  readonly postLogoutUris: readonly string[];
}

/** What a secret rotation did: rotated it, found no such client, or refused while the previous secret is still accepted. @public */
export type AuthClientSecretRotation = "changed" | "not-found" | "previous-secret-live";

/** Registered clients, keyed by id and by slug. @public */
export interface AuthClientStore {
  create(input: AuthClientInput, at: number): Promise<AuthStoreResult<AuthClient>>;
  findById(clientId: string): Promise<AuthStoreResult<AuthClient | null>>;
  findBySlug(slug: string): Promise<AuthStoreResult<AuthClient | null>>;
  /** Clients ordered by slug, at most a page, starting after the slug `page.after` names. */
  list(page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthClient[]>>;
  /** Replaces both address lists; `false` when there was no such client. */
  setUris(clientId: string, uris: AuthClientUris, at: number): Promise<AuthStoreResult<boolean>>;
  /** Moves the current secret hash into the previous slot and stores `secretHash` as current, deciding in the one statement that the previous slot is empty. */
  rotateSecret(clientId: string, secretHash: Uint8Array<ArrayBuffer>, at: number): Promise<AuthStoreResult<AuthClientSecretRotation>>;
  /** Empties the previous secret slot once every app holds the current secret; `false` when there was no such client. */
  retirePreviousSecret(clientId: string, at: number): Promise<AuthStoreResult<boolean>>;
  /** Stamps `disabled_at` with `at` and deletes every session the client holds in the same batch, or clears it; `false` when there was no such client. */
  setDisabled(clientId: string, disabled: boolean, at: number): Promise<AuthStoreResult<boolean>>;
}

/** The pair of a user and a client one grant or child-session sweep names. @public */
export interface AuthClientMember {
  readonly userId: string;
  readonly clientId: string;
}

/** One user's admission to one client with one role. @public */
export interface AuthClientGrant extends AuthClientMember {
  readonly role: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Which users may use which clients, and in what role. @public */
export interface AuthClientGrantStore {
  /** Admits `member` to the client in `role`, or changes the role of a grant already held. */
  put(member: AuthClientMember, role: string, at: number): Promise<AuthStoreResult<void>>;
  find(member: AuthClientMember): Promise<AuthStoreResult<AuthClientGrant | null>>;
  /** The user's grants ordered by client id, at most a page, starting after the client id `page.after` names. */
  listByUser(userId: string, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthClientGrant[]>>;
  /** The client's grants ordered by user id, at most a page, starting after the user id `page.after` names. */
  listByClient(clientId: string, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthClientGrant[]>>;
  /** Deletes the grant and, in the same batch, every child session the user holds for that client; `false` when there was no grant. */
  revoke(member: AuthClientMember): Promise<AuthStoreResult<boolean>>;
}

/** What a one-shot authorization code is bound to: the client and address it was issued for, the user and parent session it names, and the PKCE challenge. @public */
export interface AuthCodeGrant {
  readonly clientId: string;
  readonly userId: string;
  /** The public id of the parent `auth_sessions` row the code was issued under. */
  readonly sessionId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
}

/** One-shot authorization codes, each stored only as its SHA-256 and redeemable once within `AUTH_CODE_TTL_SECONDS`. @public */
export interface AuthCodeStore {
  put(code: string, grant: AuthCodeGrant): Promise<AuthStoreResult<void>>;
  /** The grant `code` was issued for, deleting it in the same statement so a second redemption answers `null`. */
  take(code: string): Promise<AuthStoreResult<AuthCodeGrant | null>>;
}

/** One deleted account in the deletion feed, by its place in the feed. @public */
export interface AuthUserTombstone {
  readonly seq: number;
  readonly userId: string;
  readonly deletedAt: number;
}

/** The deletion feed, read forward from a cursor. @public */
export interface AuthUserTombstoneStore {
  /** Tombstones with `seq` above `after`, oldest first, at most `limit` or a page. */
  listAfter(after: number, limit?: number): Promise<AuthStoreResult<readonly AuthUserTombstone[]>>;
  /** The oldest tombstone's `seq` the log still holds, `0` while it holds none. */
  oldestSeq(): Promise<AuthStoreResult<number>>;
}

/** The fields a caller supplies when a child session is written under a parent. @public */
export interface AuthClientSessionInput {
  /** The public id of the parent `auth_sessions` row. */
  readonly parentId: string;
  readonly clientId: string;
  /** SHA-256 of the token the app minted and holds. */
  readonly tokenHash: Uint8Array<ArrayBuffer>;
  readonly signedInAt: number;
}

/** A resolved child session: its parent and owner as `AuthSessionStore.resolve` reads them, the child and the grant's role. @public */
export interface AuthClientSessionResolved extends AuthSessionResolved {
  readonly clientSession: AuthClientSessionRecord;
  readonly role: string;
}

/** The session each app holds under a browser's parent session, resolving only for its own client and only while the parent does. @public */
export interface AuthClientSessionStore {
  create(input: AuthClientSessionInput): Promise<AuthStoreResult<void>>;
  /** The child `tokenHash` names when `clientId` holds it, the client is enabled, the owner holds a grant and the parent resolves at `at` under the parent's bounds; `null` otherwise. */
  resolveForClient(tokenHash: Uint8Array<ArrayBuffer>, clientId: string, at: number): Promise<AuthStoreResult<AuthClientSessionResolved | null>>;
  /** Deletes the child `tokenHash` names when `clientId` holds it; `false` when nothing matched. */
  remove(tokenHash: Uint8Array<ArrayBuffer>, clientId: string): Promise<AuthStoreResult<boolean>>;
  /** Deletes every child the user holds for the client, and answers how many went. */
  removeForClient(member: AuthClientMember): Promise<AuthStoreResult<number>>;
}
