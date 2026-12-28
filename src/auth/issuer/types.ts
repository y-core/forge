import type { SqlFragment } from "../../storage/db/types";
import type { AuthClientSessionRecord, ClientAccessPolicy } from "../clients/types";
import type { AuthFleetEventPage, AuthSessionResolved, AuthStoreResult, AuthUserPage } from "../types";
import type { AuthConsoleAccess } from "../web/types";

/** Who may sign in to a client: only an account given access, or anyone with an account, granted `defaultRole` on first sign-in. @public */
export type AuthClientAccess =
  | { readonly policy: Extract<ClientAccessPolicy, "invite"> }
  | { readonly policy: Extract<ClientAccessPolicy, "open">; readonly defaultRole: string };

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
  readonly access: AuthClientAccess;
  /** The roles the app knows, in the order listed; while empty, it accepts any role. */
  readonly roles: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** The fields a caller supplies when a client is registered. @public */
export interface AuthClientInput {
  /** The client id to register under, canonical UUID text; a fresh UUIDv7 when absent. */
  readonly id?: string | undefined;
  readonly slug: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly postLogoutUris: readonly string[];
  readonly secretHash: Uint8Array<ArrayBuffer>;
  readonly access: AuthClientAccess;
  /** The roles the app knows, its default role among them; absent or empty accepts any role. */
  readonly roles?: readonly string[] | undefined;
}

/** The addresses a client may send a browser back to after sign-in and after sign-out. @public */
export interface AuthClientUris {
  readonly redirectUris: readonly string[];
  readonly postLogoutUris: readonly string[];
}

/** What a secret rotation did: rotated it, found no such client, or refused while the previous secret is still accepted. @public */
export type AuthClientSecretRotation = "changed" | "not-found" | "previous-secret-live";

/** What a write naming one role did: stored it, found no such client, or refused a role the client does not list. @public */
export type AuthClientRoleWrite = "written" | "not-found" | "role-unlisted";

/** What giving an account a role did: admitted it, invited its address because it has not verified it yet, or refused a role the client does not list. @public */
export type AuthClientGrantWrite = "written" | "invited" | "role-unlisted";

/** What replacing a client's role list did; `inUse` names each role left out that a grant, a live invitation or the default role still holds, and nothing was changed. @public */
export type AuthClientRolesWrite =
  | { readonly status: "written" | "not-found" }
  | { readonly status: "roles-in-use"; readonly inUse: readonly string[] };

/** Who made a client, grant or invitation write and when: the administrator's id, or `null` for the system or the CLI. A write naming an account that is not an administrator, or is deactivated, changes nothing and fails as `forbidden`. @public */
export interface AuthClientWriteStamp {
  readonly at: number;
  readonly adminId: string | null;
}

/** Registered clients, keyed by id and by slug; every write records a client event in its own batch where it changed a row, and one asking for what the client already holds changes nothing, records nothing and answers as if it had. @public */
export interface AuthClientStore {
  create(input: AuthClientInput, stamp: AuthClientWriteStamp): Promise<AuthStoreResult<AuthClient>>;
  findById(clientId: string): Promise<AuthStoreResult<AuthClient | null>>;
  findBySlug(slug: string): Promise<AuthStoreResult<AuthClient | null>>;
  /** Clients ordered by slug, at most a page, starting after the slug `page.after` names. */
  list(page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthClient[]>>;
  /** Replaces both address lists; `false` when there was no such client. */
  setUris(clientId: string, uris: AuthClientUris, stamp: AuthClientWriteStamp): Promise<AuthStoreResult<boolean>>;
  /** Moves the current secret hash into the previous slot and stores `secretHash` as current, deciding in the one statement that the previous slot is empty. */
  rotateSecret(
    clientId: string,
    secretHash: Uint8Array<ArrayBuffer>,
    stamp: AuthClientWriteStamp,
  ): Promise<AuthStoreResult<AuthClientSecretRotation>>;
  /** Empties the previous secret slot once every app holds the current secret; `false` when there was no such client. */
  retirePreviousSecret(clientId: string, stamp: AuthClientWriteStamp): Promise<AuthStoreResult<boolean>>;
  /** Stamps `disabled_at` with `stamp.at` and deletes every session the client holds in the same batch, or clears it; `false` when there was no such client. */
  setDisabled(clientId: string, disabled: boolean, stamp: AuthClientWriteStamp): Promise<AuthStoreResult<boolean>>;
  /** Replaces who may sign in, deciding in the one statement that the client lists the default role. */
  setAccess(clientId: string, access: AuthClientAccess, stamp: AuthClientWriteStamp): Promise<AuthStoreResult<AuthClientRoleWrite>>;
  /** Replaces the roles the client knows, deciding in the one statement that none still held is left out; an empty list accepts any role. */
  setRoles(clientId: string, roles: readonly string[], stamp: AuthClientWriteStamp): Promise<AuthStoreResult<AuthClientRolesWrite>>;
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

/** Which users may use which clients, and in what role; every write records a client event in its own batch where it changed a row. @public */
export interface AuthClientGrantStore {
  /** Admits `member` to the client in `role`, or changes the role of a grant already held, leaving one already in `role` as it was, deciding in the one statement that the client lists `role`, and deletes the invitation the account's address holds to it. An account whose address is unverified at write time is invited in `role` instead, as the purge would delete it with its grant, and loses any grant it held; an unknown user or client fails as `reference`. */
  put(member: AuthClientMember, role: string, stamp: AuthClientWriteStamp): Promise<AuthStoreResult<AuthClientGrantWrite>>;
  find(member: AuthClientMember): Promise<AuthStoreResult<AuthClientGrant | null>>;
  /** Admits `member` in the client's default role only while the client is open and enabled, reading both at write time, and answers the grant held afterwards or `null`. */
  grantOpenDefault(member: AuthClientMember, at: number): Promise<AuthStoreResult<AuthClientGrant | null>>;
  /** Turns the live invitation `member`'s verified address holds into a grant in the invited role, reading both and the client's enabled state at write time, and answers the grant held afterwards or `null`. */
  claimInvitation(member: AuthClientMember, at: number): Promise<AuthStoreResult<AuthClientGrant | null>>;
  /** The user's grants ordered by client id, at most a page, starting after the client id `page.after` names. */
  listByUser(userId: string, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthClientGrant[]>>;
  /** The client's grants ordered by user id, at most a page, starting after the user id `page.after` names. */
  listByClient(clientId: string, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthClientGrant[]>>;
  /** Deletes the grant and, in the same batch, every child session the user holds for that client and any invitation their address holds to it; `false` when there was no grant. */
  revoke(member: AuthClientMember, stamp: AuthClientWriteStamp): Promise<AuthStoreResult<boolean>>;
}

/** An address invited to an app before anyone has an account at it. @public */
export interface AuthClientInvitation {
  readonly id: string;
  readonly clientId: string;
  /** The address as `normalizeEmail` stores it. */
  readonly email: string;
  readonly role: string;
  /** The administrator who made it, or `null` where none acted. */
  readonly adminId: string | null;
  readonly createdAt: number;
  readonly expiresAt: number;
}

/** Invitations to an app by address, each claimable until it expires; every write records a client event in its own batch where it changed a row, holding no address. @public */
export interface AuthClientInvitationStore {
  /** Invites an address in `role`, replacing an expired invitation or one in another role and leaving a live identical one alone; an unknown client fails as `reference`. */
  invite(
    invitee: { readonly clientId: string; readonly email: string },
    role: string,
    stamp: AuthClientWriteStamp,
  ): Promise<AuthStoreResult<Exclude<AuthClientRoleWrite, "not-found">>>;
  /** The client's invitations still live at `at`, newest first, at most a page, starting after the invitation id `page.after` names. */
  listByClient(clientId: string, at: number, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthClientInvitation[]>>;
  /** Deletes a live invitation to the client; `false` when it held none by that id. */
  cancel(invitation: Pick<AuthClientInvitation, "clientId" | "id">, stamp: AuthClientWriteStamp): Promise<AuthStoreResult<boolean>>;
}

/** What a client event records: a change to the client, its secret, one account's access to it, or an invitation. @public */
export type AuthClientEventAction =
  | "client-created"
  | "client-updated"
  | "client-disabled"
  | "client-enabled"
  | "client-access-changed"
  | "client-roles-changed"
  | "secret-rotated"
  | "secret-retired"
  | "grant-added"
  | "grant-role-changed"
  | "grant-revoked"
  | "grant-auto"
  | "invitation-added"
  | "invitation-canceled"
  | "invitation-claimed";

/** One recorded change to a client, a grant or an invitation on it, holding no secret, hash or address. @public */
export interface AuthClientEvent {
  readonly id: string;
  readonly clientId: string;
  /** The account a grant or a claim is about, or `null` for a change to the client itself or an invitation no account has claimed. */
  readonly userId: string | null;
  /** The administrator who made the change, or `null` where the system or the CLI did. */
  readonly adminId: string | null;
  readonly action: AuthClientEventAction;
  readonly at: number;
}

/** One client event as a write's batch records it, with a fragment where only the statement knows the value. @internal */
export interface AuthClientEventWrite {
  readonly clientKey: Uint8Array<ArrayBuffer>;
  readonly userKey: Uint8Array<ArrayBuffer> | null;
  readonly adminKey: Uint8Array<ArrayBuffer> | null;
  readonly action: AuthClientEventAction | SqlFragment;
  readonly at: number;
}

/** A client event with the name its client holds now. @public */
export interface AuthNamedClientEvent extends AuthClientEvent {
  readonly clientName: string;
}

/** Reads client events; every write lands in the batch of the change it records. @public */
export interface AuthClientEventStore {
  /** Every client's events, newest first, paged on the time-ordered key. */
  list(page?: AuthFleetEventPage): Promise<AuthStoreResult<readonly AuthNamedClientEvent[]>>;
  /** Newest first, paged on the time-ordered key. */
  listByClient(clientId: string, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthClientEvent[]>>;
}

/** What a scheduled `purgeAuthClientEvents` call spares. @public */
export interface AuthClientEventPurgeOptions {
  /** How long a client event is kept, measured from when it happened. Defaults to `AUTH_SECURITY_EVENT_TTL_MS`. */
  readonly eventTtlMs?: number;
}

/** What one `purgeAuthClientEvents` or `purgeAuthClientInvitations` call deleted, and whether it reached every lapsed row. @public */
export interface AuthClientEventPurgeReport {
  readonly deleted: number;
  /** `false` when the step ceiling ran out, so lapsed rows wait for the next run. */
  readonly complete: boolean;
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

/** One deleted account as an administrator is shown it, which the deletion feed relying apps read never is. @public */
export interface AuthUserDeletion extends AuthUserTombstone {
  /** The administrator who deleted the account, or `null` where none did. */
  readonly adminId: string | null;
}

/** A page of deletions, starting before the `seq` that `after` names; `byAdmin` keeps only those an administrator made. @public */
export interface AuthUserDeletionPage {
  readonly limit?: number;
  readonly after?: number;
  readonly byAdmin?: boolean;
}

/** Where one `seq` stands in the deletion feed. @public */
export interface AuthUserTombstonePosition {
  readonly oldest: number;
  readonly newest: number;
  readonly deletedAt: number | null;
}

/** The deletion log: the feed relying apps read forward from a cursor, and the administrator's listing. @public */
export interface AuthUserTombstoneStore {
  /** Tombstones with `seq` above `after`, oldest first, at most `limit` or a page. */
  listAfter(after: number, limit?: number): Promise<AuthStoreResult<readonly AuthUserTombstone[]>>;
  /** Deletions with the administrator who made each, newest first. */
  list(page?: AuthUserDeletionPage): Promise<AuthStoreResult<readonly AuthUserDeletion[]>>;
  /** The oldest and newest `seq` the log holds, `0` while it holds none, and when the tombstone at `seq` was written, `null` without one. */
  locate(seq: number): Promise<AuthStoreResult<AuthUserTombstonePosition>>;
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

/** A client read in one round trip with the child session a call names. @internal */
export interface AuthClientWithSession {
  readonly client: AuthClient | null;
  /** The child as `resolveForClient` answers it, recording that it was seen; call it only once the client is authenticated. */
  readonly settleSession: () => Promise<AuthStoreResult<AuthClientSessionResolved | null>>;
}

/** The session each app holds under a browser's parent session, resolving only for its own client and only while the parent does. @public */
export interface AuthClientSessionStore {
  create(input: AuthClientSessionInput): Promise<AuthStoreResult<void>>;
  /** The child `tokenHash` names when `clientId` holds it, the client is enabled, the owner holds a grant and the parent resolves at `at` under the parent's bounds; `null` otherwise. */
  resolveForClient(tokenHash: Uint8Array<ArrayBuffer>, clientId: string, at: number): Promise<AuthStoreResult<AuthClientSessionResolved | null>>;
  /** Deletes the child `tokenHash` names when `clientId` holds it; `false` when nothing matched. */
  remove(tokenHash: Uint8Array<ArrayBuffer>, clientId: string): Promise<AuthStoreResult<boolean>>;
  /** Deletes the parent of the child `tokenHash` names when `clientId` holds it, and with it every child, recording `sessions-revoked` at `at`; `false` when nothing matched. */
  removeParent(tokenHash: Uint8Array<ArrayBuffer>, clientId: string, at: number): Promise<AuthStoreResult<boolean>>;
}

/** An app the overview asks an administrator to look at: it is disabled, or its previous secret still works. @public */
export interface AuthIssuerFlaggedApp {
  readonly id: string;
  readonly name: string;
  readonly disabled: boolean;
  readonly previousSecretLive: boolean;
}

/** The deployment's counts and what in it needs an administrator. @public */
export interface AuthIssuerOverview {
  readonly users: number;
  /** The administrators who could still sign in. */
  readonly admins: number;
  readonly apps: number;
  /** Counted no further than one past `AUTH_LIVE_SESSION_COUNT_CAP`. */
  readonly liveSessions: number;
  /** The invitations still live. */
  readonly pendingInvitations: number;
  /** The accounts with a factor or the emailed code locked by wrong codes. */
  readonly lockedUsers: number;
  /** In slug order. */
  readonly flaggedApps: readonly AuthIssuerFlaggedApp[];
}

/** One live browser session with its owner. @public */
export interface AuthIssuerSession {
  readonly id: string;
  readonly userId: string;
  readonly email: string;
  readonly device: string | null;
  readonly lastSeenAt: number;
}

/** A page of live sessions, only those signed in to `clientId` where it is given. @public */
export interface AuthIssuerSessionPage extends AuthUserPage {
  readonly clientId?: string;
}

/** How many accounts hold a grant on an app, and how many live browser sessions are signed in to it. @public */
export interface AuthIssuerClientCounts {
  readonly members: number;
  /** Counted no further than one past `AUTH_LIVE_SESSION_COUNT_CAP`. */
  readonly liveSessions: number;
}

/** What the admin console reads across accounts and apps. @public */
export interface AuthIssuerConsoleStore {
  /** Every count as it stands at `at`, in one batch. */
  readOverview(at: number): Promise<AuthStoreResult<AuthIssuerOverview>>;
  /** The sessions a resolve at `at` would admit, newest sign-in first. */
  listSessions(at: number, page?: AuthIssuerSessionPage): Promise<AuthStoreResult<readonly AuthIssuerSession[]>>;
  /** Each app's counts as they stand at `at`, in one batch whatever the count; every app named has an entry. */
  countClients(at: number, clientIds: readonly string[]): Promise<AuthStoreResult<ReadonlyMap<string, AuthIssuerClientCounts>>>;
  /** Each account's apps in slug order, in one query whatever the count; an account with none has no entry. */
  listAccess(userIds: readonly string[]): Promise<AuthStoreResult<ReadonlyMap<string, readonly AuthConsoleAccess[]>>>;
  /** The names, in slug order, of the apps signed in to under each browser session, in one query whatever the count; a session with none has no entry. */
  listSessionApps(sessionIds: readonly string[]): Promise<AuthStoreResult<ReadonlyMap<string, readonly string[]>>>;
}
