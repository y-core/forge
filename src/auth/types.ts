import type { Result } from "../result/types";
import type { SqlFragment } from "../storage/db/types";
import type { AuthStoreError } from "./errors";
import type { CoseAlgorithm } from "./passkey/types";
import type { AuthSecondFactorFloor } from "./stores/types";

/** A COSE algorithm identifier a passkey ceremony may advertise. @public */
export type AuthAlgorithm = CoseAlgorithm;

/** A user record as the auth domain sees it — `emailKey` is the normalized form the unique index holds. @public */
export interface AuthUser {
  readonly id: string;
  readonly email: string;
  readonly emailKey: string;
  readonly emailVerifiedAt: number | null;
  readonly webauthnId: Uint8Array<ArrayBuffer> | null;
  readonly isAdmin: boolean;
  readonly deactivatedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly emailChangeRequestedAt: number | null;
}

/** Which credential a factor represents. @public */
export type AuthFactorKind = "email-otp" | "passkey" | "recovery-code" | "totp-app";

/** Every store operation resolves to this: an outcome, or the one I/O error. @public */
export type AuthStoreResult<T> = Result<T, AuthStoreError>;

/** The fields a caller supplies when a user record is created. @public */
export interface AuthUserInput {
  readonly email: string;
  readonly emailKey: string;
  readonly isAdmin?: boolean;
  readonly emailVerifiedAt?: number | null;
}

/** @public */
export interface AuthUserPage {
  readonly limit?: number;
  /** The last row of the page before: its id for a listing paged on the time-ordered key, its `emailKey` for `AdminUserStore.search`. */
  readonly after?: string;
}

/** A page of events across every account or app; `byAdmin` keeps only those an administrator made. @public */
export interface AuthFleetEventPage extends AuthUserPage {
  readonly byAdmin?: boolean;
}

/** An enrolled second or primary factor, its `secret` sealed at rest. @public */
export interface AuthFactor {
  readonly id: string;
  readonly userId: string;
  readonly kind: AuthFactorKind;
  readonly secret: Uint8Array<ArrayBuffer> | null;
  readonly lastCounter: number | null;
  readonly failedAttempts: number;
  readonly failedTotal: number;
  readonly lockedAt: number | null;
  /** When a code was last accepted — `updated_at` also moves on a spent guess, so it cannot say this. */
  readonly lastVerifiedAt: number | null;
  readonly confirmedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** The fields a caller supplies when a factor is enrolled. @public */
export interface AuthFactorInput {
  readonly userId: string;
  readonly kind: AuthFactorKind;
  readonly secret?: Uint8Array<ArrayBuffer> | null;
  readonly confirmedAt?: number | null;
}

/** A registered WebAuthn credential, `credentialId` in the base64url form the browser reports. @public */
export interface AuthCredential {
  readonly id: string;
  readonly userId: string;
  readonly credentialId: string;
  readonly publicKey: Uint8Array<ArrayBuffer>;
  readonly algorithm: AuthAlgorithm;
  readonly signCount: number;
  readonly transports: readonly string[];
  readonly backupEligible: boolean;
  readonly backedUp: boolean;
  readonly label: string | null;
  readonly lastUsedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** The fields a caller supplies when a credential is registered. @public */
export interface AuthCredentialInput {
  readonly userId: string;
  readonly credentialId: string;
  readonly publicKey: Uint8Array<ArrayBuffer>;
  readonly algorithm: AuthAlgorithm;
  readonly signCount: number;
  readonly transports?: readonly string[];
  readonly backupEligible?: boolean;
  readonly backedUp?: boolean;
  readonly label?: string | null;
}

/** An issued access token as stored. @public */
export interface AuthAccessToken<Scope extends string = string> {
  readonly id: string;
  readonly userId: string;
  readonly label: string;
  readonly scopes: readonly Scope[];
  readonly expiresAt: number | null;
  readonly lastUsedAt: number | null;
  readonly revokedAt: number | null;
  readonly createdAt: number;
}

/** What creating a personal access token stores: its owner, the hash of its secret, and what it may do until when. @public */
export interface AuthAccessTokenInput {
  readonly userId: string;
  readonly tokenHash: Uint8Array<ArrayBuffer>;
  readonly label: string;
  readonly scopes: readonly string[];
  readonly expiresAt: number | null;
}

/** A federated identity bound to a local user. @public */
export interface AuthIdentityLink {
  readonly id: string;
  readonly userId: string;
  readonly provider: string;
  readonly subject: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** The fields a caller supplies when a federated identity is linked. @public */
export interface AuthIdentityLinkInput {
  readonly userId: string;
  readonly provider: string;
  readonly subject: string;
}

/** A stored ceremony challenge, bound to the session that started it. @public */
export interface AuthChallenge {
  readonly challenge: string;
  readonly sessionId: string;
  readonly userId?: string;
}

/** Where a security-relevant write was made from: which session its event row names, and the one session a revoking write spares. @public */
export interface AuthWriteOrigin {
  /** SHA-256 of the acting session's token; `null` spares no session and names none. */
  readonly sessionTokenHash: Uint8Array<ArrayBuffer> | null;
}

/** What a security event row records happened to an account. @public */
export type AuthSecurityEventType =
  | "signed-in"
  | "stepped-up"
  | "sessions-revoked"
  | "factor-added"
  | "factor-removed"
  | "factor-replaced"
  | "factor-locked"
  | "factor-guesses"
  | "otp-locked"
  | "locks-cleared"
  | "recovery-codes-issued"
  | "recovery-code-used"
  | "email-changed"
  | "admin-granted"
  | "admin-revoked"
  | "factors-reset"
  | "account-deactivated"
  | "account-reactivated";

/** One security event as its row holds it. @public */
export interface AuthSecurityEvent {
  readonly id: string;
  readonly userId: string;
  readonly type: AuthSecurityEventType;
  readonly factorKind: AuthFactorKind | null;
  /** The public id of the session that acted, or `null` where none did. */
  readonly sessionId: string | null;
  /** The administrator who acted, or `null` where the owner did. */
  readonly adminId: string | null;
  readonly at: number;
}

/** Reads security events; every write lands in the batch of the change it records. @public */
export interface AuthSecurityEventStore {
  /** Every account's events, newest first, paged on the time-ordered key. */
  list(page?: AuthFleetEventPage): Promise<AuthStoreResult<readonly AuthSecurityEvent[]>>;
  /** Newest first, paged on the time-ordered key. */
  listByUser(userId: string, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthSecurityEvent[]>>;
}

/** The event types a user is told about. @public */
export type AuthNotifiedEventType = Exclude<AuthSecurityEventType, "signed-in" | "stepped-up" | "sessions-revoked" | "otp-locked">;

/** What a security notice tells the account holder happened; a `factor-guesses` notice also counts the wrong codes. @public */
export type AuthSecurityNotice =
  | { readonly type: Exclude<AuthNotifiedEventType, "factor-guesses">; readonly factorKind: AuthFactorKind | null; readonly at: number }
  | {
      readonly type: "factor-guesses";
      readonly factorKind: AuthFactorKind;
      readonly at: number;
      /** The wrong codes entered since the factor last succeeded. */
      readonly guesses: number;
    };

/** What an `AuthNotifier` is asked to deliver. @public */
export type AuthMessage =
  | { readonly to: string; readonly kind: "otp"; readonly code: string; readonly expiresAt: number }
  | { readonly to: string; readonly kind: "email-change"; readonly url: string; readonly expiresAt: number }
  | { readonly to: string; readonly kind: "otp-unlock"; readonly url: string; readonly expiresAt: number }
  | { readonly to: string; readonly kind: "security-event"; readonly notice: AuthSecurityNotice };

/** Reads and writes a sign-in service is allowed to make. @public */
export interface UserStore {
  findById(id: string): Promise<AuthStoreResult<AuthUser | null>>;
  findByEmailKey(emailKey: string): Promise<AuthStoreResult<AuthUser | null>>;
  findByWebAuthnId(webauthnId: Uint8Array<ArrayBuffer>): Promise<AuthStoreResult<AuthUser | null>>;
  create(input: AuthUserInput, at: number): Promise<AuthStoreResult<AuthUser>>;
  setWebAuthnIdIfAbsent(id: string, webauthnId: Uint8Array<ArrayBuffer>, at: number): Promise<AuthStoreResult<AuthUser | null>>;
  /** Stamps the address verified only while the account holds `emailKey` and is not deactivated; `false` otherwise. */
  markEmailVerified(id: string, emailKey: string, at: number): Promise<AuthStoreResult<boolean>>;
  /** Moves the address, marks it verified, records `email-changed`, deletes every session and pending sign-in code the user holds and revokes every access token they hold, in one batch, only while the row holds `held` and is not deactivated. */
  changeEmail(
    id: string,
    email: string,
    emailKey: string,
    at: number,
    held: { readonly emailKey: string; readonly requestedAt: number },
  ): Promise<AuthStoreResult<boolean>>;
  /** Stamps an address-change request unless one was stamped within `cooldownMs`, deciding in the one statement; `false` is the cooldown refusing, or a deactivated account. */
  claimEmailChange(id: string, at: number, cooldownMs: number): Promise<AuthStoreResult<boolean>>;
}

/** What an administrative write did to the row it named: changed it, found it already so, or one member per refusal. @public */
export type AdminUserOutcome =
  | "actor-not-admin"
  | "admin-exists"
  | "changed"
  | "last-admin-deactivate"
  | "last-admin-delete"
  | "last-admin-demote"
  | "not-found"
  | "referenced"
  | "self"
  | "stale"
  | "unchanged";

/** What a factor or credential removal did: removed it, found none of the user's, or refused to leave them below the second-factor floor. @public */
export type AuthFactorRemoval = "changed" | "not-found" | "second-factor-required";

/** The accounts `AdminUserStore.list` narrows to: administrators, deactivated or not; deactivated accounts; accounts `clearLocks` would unlock; and accounts whose address was never verified. @public */
export type AdminUserFilter = "admins" | "deactivated" | "locked" | "unverified";

/** A page of `AdminUserStore.list`, over every account where it names no `filter`. @public */
export interface AdminUserPage extends AuthUserPage {
  readonly filter?: AdminUserFilter;
}

/** Whose account an administrator's write changes, which administrator makes it, and when. @public */
export interface AdminUserWrite {
  readonly id: string;
  readonly adminId: string;
  readonly at: number;
}

/** Builds the statement a deletion runs ahead of its own, in the same batch, holding only where `guard` does: where the account named by `userKey` is about to go. @public */
export type AdminUserRemovalStatement = (userKey: Uint8Array<ArrayBuffer>, guard: SqlFragment) => SqlFragment;

/** An administrator's deletion of an account, and the statement to run with it. @public */
export interface AdminUserRemoval extends Omit<AdminUserWrite, "at"> {
  readonly alongside?: AdminUserRemovalStatement | undefined;
}

/** The administrative surface, a contract apart from `UserStore`. Every write naming an `adminId` lands only while that account is an administrator and not deactivated, judged in the statements that write; otherwise it changes and records nothing and answers `actor-not-admin`. @public */
export interface AdminUserStore {
  findById(id: string): Promise<AuthStoreResult<AuthUser | null>>;
  /** Every id asked for, mapped to its account or to `null` where no account holds it, in one query whatever the count. */
  findByIds(ids: readonly string[]): Promise<AuthStoreResult<ReadonlyMap<string, AuthUser | null>>>;
  /** Newest first, paged on the last id shown. */
  list(page?: AdminUserPage): Promise<AuthStoreResult<readonly AuthUser[]>>;
  /** The factor kinds a run of wrong codes has locked on the account, the emailed code among them; empty where none is. */
  listLocks(id: string): Promise<AuthStoreResult<readonly AuthFactorKind[]>>;
  /** The users whose `emailKey` starts with the normalized `query`, in `emailKey` order, paged on the last `emailKey` shown. */
  search(query: string, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthUser[]>>;
  /** Counts admins who could still sign in, the count the last-admin refusals of `setAdmin`, `setDeactivated` and `remove` read. */
  countAdmins(): Promise<AuthStoreResult<number>>;
  /** Takes the role while the deployment has none, deciding that in the statement that writes — `admin-exists` is the refusal — and records `admin-granted` and moves the claimant's session per `rotation` in the same batch, only where the claim landed. */
  claimFirstAdmin(id: string, at: number, rotation?: AuthSessionRotation): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Grants or revokes the role, recording which `adminId` did so in the same batch where the role changed; `unchanged` is a row already holding it. */
  setAdmin(write: AdminUserWrite & { readonly isAdmin: boolean }): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Deactivating deletes every session the user holds and revokes every access token in the same batch, so reactivating revives none; either records which `adminId` did so where the state changed, and `unchanged` is a row already in it. */
  setDeactivated(write: AdminUserWrite & { readonly deactivated: boolean }): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Deletes one session of the user's, or all of them where no `sessionId` is given, with every app session under it, recording `sessions-revoked` by `adminId` in the same batch only where one went; `unchanged` is no such session, and `self` refuses the administrator's own account. */
  revokeSessions(write: AdminUserWrite & { readonly sessionId?: string }): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Deletes the account unless it is the last admin, naming `adminId` on the tombstone and running `alongside` in the same batch; `referenced` is a constraint outside the auth tables refusing. */
  remove(write: AdminUserRemoval): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Deletes every factor, credential and recovery code the user holds, clears the email-code lock, revokes their bearer tokens, deletes their sessions and records which `adminId` did so, in one batch. */
  resetFactors(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Clears the guess count and the lock on each of the user's locked authenticator-app factors and on their locked emailed codes, either one counting as locked from `AUTH_FACTOR_GUESS_CEILING` or `AUTH_OTP_GUESS_CEILING` guesses, recording `locks-cleared` by `adminId` in the same batch only where something was locked; `unchanged` is nothing locked. */
  clearLocks(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
}

/** What one spent guess may cost: the per-window budget, and the count across windows that locks the factor, or `null` for none. @public */
export interface AuthGuessBudget {
  readonly maxAttempts: number;
  readonly lockoutMs: number;
  readonly ceiling: number | null;
}

/** What spending a guess answered: the factor it was spent against, or `null` when refused, and whether this guess began the lock. @public */
export interface AuthGuessSpent {
  readonly factor: AuthFactor | null;
  readonly lockStarted: boolean;
}

/** Which factor of which user a write changes, when, and from which session. @public */
export interface AuthFactorWrite {
  readonly id: string;
  readonly userId: string;
  readonly at: number;
  readonly origin: AuthWriteOrigin;
}

/** An accepted authenticator-app step for `FactorStore.recordVerification`: the factor and its owner, the step, the sealed secret it was checked against, and the guesses spent before it. @public */
export interface AuthFactorVerification extends AuthFactorWrite {
  readonly counter: number;
  readonly frame: Uint8Array<ArrayBuffer>;
  readonly guesses: number | null;
  readonly resealed?: Uint8Array<ArrayBuffer> | undefined;
}

/** Each user's second factors and the guesses spent against them. @public */
export interface FactorStore {
  listByUser(userId: string): Promise<AuthStoreResult<readonly AuthFactor[]>>;
  find(userId: string, kind: AuthFactorKind): Promise<AuthStoreResult<AuthFactor | null>>;
  /** The kinds among `kinds` the user holds a confirmed row of, read without any secret. */
  listConfirmedKinds(userId: string, kinds: readonly AuthFactorKind[]): Promise<AuthStoreResult<readonly AuthFactorKind[]>>;
  enroll(input: AuthFactorInput, at: number): Promise<AuthStoreResult<AuthFactor>>;
  /** Confirms an unconfirmed factor, recording `factor-added` from `origin` and deleting every other session the user holds in the same batch for any kind but `passkey`, whose credential does both; `false`, writing nothing, when no unconfirmed row matched or the session `origin` names is no longer the user's. */
  confirm(write: AuthFactorWrite): Promise<AuthStoreResult<boolean>>;
  /** Finds the factor, spends one guess against it and returns it, reopening a window spent more than `budget.lockoutMs` ago, all in one statement; a confirmed row refused at `budget.ceiling` is locked and `factor-locked` recorded from `origin` once, in the same batch. */
  countAttempt(
    userId: string,
    kind: AuthFactorKind,
    at: number,
    budget: AuthGuessBudget,
    origin: AuthWriteOrigin,
  ): Promise<AuthStoreResult<AuthGuessSpent>>;
  /** Records an accepted step above the last one on the row still holding `frame`, the sealed secret the code was checked against, clears the spent guesses that led to it, stamps `last_verified_at`, records `factor-guesses` from `origin` in the same batch where the write landed and `guesses` is not `null`, and stores `resealed` in its place where one is passed. */
  recordVerification(verification: AuthFactorVerification): Promise<AuthStoreResult<boolean>>;
  /** Swaps a confirmed `totp-app` row's sealed secret for `secret`, recording `counter` as the accepted step that confirmed it, clearing the spent guesses, recording `factor-replaced` from `origin` and deleting every other session the user holds, in one batch; `false`, writing nothing, when no confirmed row of the user's matched or the session `origin` names is no longer the user's. */
  replaceSecret(write: AuthFactorWrite & { readonly secret: Uint8Array<ArrayBuffer>; readonly counter: number }): Promise<AuthStoreResult<boolean>>;
  /** Counts rows of `kind` whose sealed secret is under a key id other than `kid` — the population a retiring key still holds. */
  countSecretsNotUnder(kind: AuthFactorKind, kid: string): Promise<AuthStoreResult<number>>;
  /** Deletes the factor unless it is a confirmed row of a `floor` kind, and the user's recovery codes with their row once no confirmed row of an `AUTH_SECOND_FACTORS` kind remains, recording `factor-removed` from `origin` and deleting every other session the user holds where a confirmed factor went; `not-found` also when the session `origin` names is no longer the user's. */
  remove(write: AuthFactorWrite & { readonly floor: AuthSecondFactorFloor }): Promise<AuthStoreResult<AuthFactorRemoval>>;
}

/** The hashed recovery codes of each user: a live set, and a staged one awaiting confirmation. @public */
export interface RecoveryCodeStore {
  /** Replaces the user's staged set with `hashes`, leaving the live set untouched. */
  stage(userId: string, hashes: readonly Uint8Array<ArrayBuffer>[], at: number): Promise<AuthStoreResult<void>>;
  holdsStaged(userId: string, hash: Uint8Array<ArrayBuffer>): Promise<AuthStoreResult<boolean>>;
  /** Swaps the staged set in for the live one, confirms `factorId`, clearing its spent guesses, records `recovery-codes-issued` from `origin` and deletes every other session the user holds, in one batch; `false`, writing nothing, when the staged set no longer holds `hash` — the code the user confirmed — or the session `origin` names is no longer the user's. */
  commit(userId: string, factorId: string, hash: Uint8Array<ArrayBuffer>, at: number, origin: AuthWriteOrigin): Promise<AuthStoreResult<boolean>>;
  /** Spends one live code, clears `factorId`'s spent guesses and its owner's factor guess count and lock, records `recovery-code-used` from `origin` — and `factor-guesses` where the cleared authenticator-app count reached `guessFloor`, answering that count — deletes every other session the user holds and revokes every access token they hold, in one batch; `consumed: false`, writing nothing, is no unused live code matching, or that the session `origin` names is no longer the user's. */
  consume(
    userId: string,
    factorId: string,
    hash: Uint8Array<ArrayBuffer>,
    at: number,
    guessFloor: number,
    origin: AuthWriteOrigin,
  ): Promise<AuthStoreResult<{ readonly consumed: boolean; readonly guesses: number | null }>>;
  /** Counts the live codes not yet used. */
  remaining(userId: string): Promise<AuthStoreResult<number>>;
}

/** What registering a credential came to; `session-ended` is an origin session that was gone at the write, which then wrote nothing. @public */
export type AuthCredentialEnrollment =
  | { readonly status: "created"; readonly credential: AuthCredential; readonly factor: AuthFactor }
  | { readonly status: "session-ended" };

/** Each user's passkey credentials, keyed by credential id. @public */
export interface CredentialStore {
  listByUser(userId: string): Promise<AuthStoreResult<readonly AuthCredential[]>>;
  findByCredentialId(credentialId: string): Promise<AuthStoreResult<AuthCredential | null>>;
  /** Inserts the credential, confirms the owner's passkey factor row, records `factor-added` from `origin` and deletes every other session the owner holds, in one batch that writes only while the session `origin` names is still theirs; a `null` hash names none and is admitted. */
  create(input: AuthCredentialInput, at: number, origin: AuthWriteOrigin): Promise<AuthStoreResult<AuthCredentialEnrollment>>;
  /** Advances the credential's sign count and clears its owner's factor guess count and lock, recording `factor-guesses` from `origin` where the cleared authenticator-app count reached `guessFloor` and answering that count, in one batch; `used: false` is no credential row written. */
  recordUse(
    id: string,
    signCount: number,
    backedUp: boolean,
    at: number,
    guessFloor: number,
    origin: AuthWriteOrigin,
  ): Promise<AuthStoreResult<{ readonly used: boolean; readonly guesses: number | null }>>;
  relabel(id: string, userId: string, label: string | null, at: number): Promise<AuthStoreResult<boolean>>;
  /** Deletes the credential unless it is the owner's last and `floor` holds `passkey`, with every session they hold except the one `origin.sessionTokenHash` names, recording `factor-removed`, in one batch; `not-found` also when the session `origin` names is no longer the user's. */
  removeForUser(
    id: string,
    userId: string,
    at: number,
    origin: AuthWriteOrigin,
    floor: AuthSecondFactorFloor,
  ): Promise<AuthStoreResult<AuthFactorRemoval>>;
}

/** Personal access tokens, found by the hash of their secret. @public */
export interface AccessTokenStore {
  /** Stores the token, answering `forbidden` and writing nothing for a deactivated owner. */
  create(input: AuthAccessTokenInput, at: number): Promise<AuthStoreResult<AuthAccessToken>>;
  /** A token whose owner is deactivated is not found. */
  findByHash(tokenHash: Uint8Array<ArrayBuffer>): Promise<AuthStoreResult<AuthAccessToken | null>>;
  listByUser(userId: string): Promise<AuthStoreResult<readonly AuthAccessToken[]>>;
  /** Stamps `last_used_at` unless one landed within `intervalMs`, deciding in the one statement. */
  recordUse(id: string, at: number, intervalMs: number): Promise<AuthStoreResult<boolean>>;
  revoke(id: string, userId: string, at: number): Promise<AuthStoreResult<boolean>>;
}

/** The fields a sign-in supplies when it creates a session row; `tokenHash` is the SHA-256 of the cookie's token. @public */
export interface AuthSessionInput {
  readonly tokenHash: Uint8Array<ArrayBuffer>;
  readonly userId: string;
  readonly signedInAt: number;
  readonly signedInWith: AuthFactorKind;
  /** The `emailKey` the sign-in proved, where it proved an address: the session is created only while the account still holds it. */
  readonly emailKey?: string | undefined;
  /** When the sign-in itself counts as the session's step-up, as it does for a user owing no second factor. */
  readonly stepUp?: AuthSessionStepUp;
  /** The coarse browser-and-platform label a session list names this sign-in by, at most 64 characters. */
  readonly device?: string | null;
}

/** A step-up as a session row records it. @public */
export interface AuthSessionStepUp {
  readonly at: number;
  readonly kind: AuthFactorKind;
}

/** The session row a privilege change retires, and the hash of the token that replaces it. @public */
export interface AuthSessionRotation {
  readonly replaces: Uint8Array<ArrayBuffer>;
  readonly tokenHash: Uint8Array<ArrayBuffer>;
}

/** One signed-in session as its row holds it. @public */
export interface AuthSessionRecord {
  /** The handle a session list or an event names this session by, never its token or the token's hash. */
  readonly id: string;
  readonly signedInAt: number;
  readonly expiresAt: number;
  readonly lastSeenAt: number;
  readonly stepUpAt: number | null;
  readonly stepUpKind: AuthFactorKind | null;
  /** The coarse browser-and-platform label recorded at sign-in, or `null` where none was recognized. */
  readonly device: string | null;
}

/** The columns of the owner a per-request session read carries. @public */
export type AuthSessionUser = Pick<AuthUser, "id" | "email" | "isAdmin">;

/** A live session joined to its active owner. @public */
export interface AuthSessionResolved {
  readonly session: AuthSessionRecord;
  readonly user: AuthSessionUser;
  /** Every factor kind the owner has confirmed, as of the same read. The registry `createAuthRequestServices` builds decides from it; left out, that registry reads the factor store. */
  readonly confirmedKinds?: readonly AuthFactorKind[];
}

/** Signed-in sessions, keyed by token hash, and deleted to revoke them. @public */
export interface AuthSessionStore {
  /** Inserts `input`, expiring the store's absolute lifetime after `signedInAt`, and records `signed-in`, deleting the session `replaces` names in the same batch where one is passed; answers `forbidden` and writes nothing for a deactivated owner or one no longer holding `input.emailKey`. */
  create(input: AuthSessionInput, replaces: Uint8Array<ArrayBuffer> | null): Promise<AuthStoreResult<void>>;
  /** The session `tokenHash` names while `expires_at > at`, it was seen inside the store's idle bound and its owner is not deactivated, joined to that owner; `null` otherwise. */
  resolve(tokenHash: Uint8Array<ArrayBuffer>, at: number): Promise<AuthStoreResult<AuthSessionResolved | null>>;
  /** Moves the session `replaces` names onto `tokenHash` in place, keeping every other column and recording `stepUp` and a `stepped-up` event where given; `false` when there was no such session. */
  rotate(replaces: Uint8Array<ArrayBuffer>, tokenHash: Uint8Array<ArrayBuffer>, stepUp?: AuthSessionStepUp): Promise<AuthStoreResult<boolean>>;
  remove(tokenHash: Uint8Array<ArrayBuffer>): Promise<AuthStoreResult<boolean>>;
  /** The user's sessions live as of `at` under the same expiry and idle bound `resolve` applies, newest sign-in first, at most a page. */
  listByUser(userId: string, at: number): Promise<AuthStoreResult<readonly AuthSessionRecord[]>>;
  /** Deletes the session `sessionId` names when `userId` holds it and it is not the one `origin.sessionTokenHash` names, recording `sessions-revoked` in the same batch; `false` when nothing matched or the session `origin` names is no longer the user's. */
  revoke(userId: string, sessionId: string, at: number, origin: AuthWriteOrigin): Promise<AuthStoreResult<boolean>>;
  /** Deletes every session `userId` holds except the one `origin.sessionTokenHash` names, recording `sessions-revoked` in the same batch where any went, and answers how many went: `0` once the session `origin` names is no longer the user's. */
  revokeOthers(userId: string, at: number, origin: AuthWriteOrigin): Promise<AuthStoreResult<number>>;
}

/** The federated identities bound to each local user. @public */
export interface IdentityLinkStore {
  find(provider: string, subject: string): Promise<AuthStoreResult<AuthIdentityLink | null>>;
  listByUser(userId: string): Promise<AuthStoreResult<readonly AuthIdentityLink[]>>;
  link(input: AuthIdentityLinkInput, at: number): Promise<AuthStoreResult<AuthIdentityLink>>;
  /** The owner is in the statement, so a link id belonging to somebody else unlinks nothing. */
  unlink(id: string, userId: string): Promise<AuthStoreResult<boolean>>;
}

/** Stored ceremony challenges, where `take` reads and deletes in one step. @public */
export interface ChallengeStore {
  put(key: string, challenge: AuthChallenge, ttlSeconds: number): Promise<AuthStoreResult<void>>;
  take(key: string): Promise<AuthStoreResult<AuthChallenge | null>>;
  peek(key: string): Promise<AuthStoreResult<AuthChallenge | null>>;
}

/** `markConsumed` reports `true` only the first time a key is seen. @public */
export interface NonceStore {
  markConsumed(key: string, ttlSeconds: number): Promise<AuthStoreResult<boolean>>;
}

/** The delivery seam a consumer implements over its own transport. @public */
export interface AuthNotifier {
  send(message: AuthMessage, signal: AbortSignal): Promise<AuthStoreResult<void>>;
}

/** One browser's outstanding email code and its guesses in its window. @public */
export interface OtpState {
  readonly token: string;
  readonly attempts: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/** What issuing a code answered: written, refused by the cooldown or the pending cap, or claimed on a locked account, which is sent the unlock link and no code. @public */
export type AuthOtpIssue =
  | { readonly status: "issued" }
  | { readonly status: "refused" }
  | { readonly status: "locked"; readonly lockedAt: number };

/** What one emailed-code guess may cost: each browser's per-window budget, the account's count that stops new codes, and the pending cap that with it bounds the guesses past that count. @public */
export interface AuthOtpGuessBudget {
  readonly maxAttempts: number;
  readonly windowMs: number;
  readonly ceiling: number;
  readonly maxPending: number;
}

/** What spending an emailed-code guess answered: the code it was spent against, or `null` when refused. @public */
export interface AuthOtpGuessSpent {
  readonly state: OtpState | null;
  /** Whether a refused live code met the account's count at `budget.ceiling`, where no window reopens before an unlock; `false` on an admitted guess or no live code. */
  readonly ceilingReached: boolean;
}

/** The live email code for one identity — the conditional writes the factor rests on. @public */
export interface OtpStateStore {
  /** Writes the code bound to the `binding` digest unless the identity was issued one under any binding within `cooldownMs`, `budget.maxPending` other bindings hold live codes, or its count reached `budget.ceiling`; `locked` is the claim landing on such an account, the first of which stamps the lock and records `otp-locked` from `origin` once, in the same batch. */
  issue(
    userId: string,
    state: OtpState,
    cooldownMs: number,
    binding: Uint8Array<ArrayBuffer>,
    budget: AuthOtpGuessBudget,
    origin: AuthWriteOrigin,
  ): Promise<AuthStoreResult<AuthOtpIssue>>;
  /** Spends one guess against the `binding` browser's own window and the account's count across windows, opening a new window where `budget.windowMs` has passed while the count is below `budget.ceiling`, and returns the code it was spent against; the count stops at `budget.ceiling` plus `budget.maxPending + 1` windows. */
  countAttempt(
    userId: string,
    at: number,
    budget: AuthOtpGuessBudget,
    binding: Uint8Array<ArrayBuffer>,
  ): Promise<AuthStoreResult<AuthOtpGuessSpent>>;
  /** The live code bound to `binding` without spending a guess — how a refused attempt is told from an expired one. */
  read(userId: string, at: number, binding: Uint8Array<ArrayBuffer>): Promise<AuthStoreResult<OtpState | null>>;
  /** Drops one named code, so an undelivered issue gives its cooldown back without wiping a racing successful one. */
  discard(userId: string, token: string): Promise<AuthStoreResult<void>>;
  /** Drops every code and the budget row, first recording `factor-guesses` from `origin` with the wrong guesses since the last correct code where they reach `guessFloor`; answers that count, or `null` where none was recorded. */
  clear(userId: string, at: number, guessFloor: number, origin: AuthWriteOrigin): Promise<AuthStoreResult<number | null>>;
  /** Clears the guess count and the lock only while the lock is the one stamped at `lockedAt`, recording `locks-cleared` in the same batch where it was; `false` is no such lock. */
  unlock(userId: string, lockedAt: number, at: number): Promise<AuthStoreResult<boolean>>;
}

/** Why a store operation failed: a unique index, an acting administrator who no longer is one or an account that may no longer make the write, a CHECK the value broke, a foreign key, or the backend itself. @public */
export type AuthStoreErrorCode = "conflict" | "forbidden" | "invalid" | "reference" | "unavailable";

/** What a configured knob may be, and the reason each bound exists. @internal */
export interface AuthLimit {
  fallback: number;
  min: number;
  max?: number;
  unit?: string;
  floor: string;
  ceiling?: string;
}

/** Which ceremony the scope root runs: enrolling a new credential, or stepping up with one the signed-in user holds. @public */
export type PasskeyMode = "registration" | "authentication";

/** Why a ceremony ended without enrolling a credential or completing the step-up. @public */
export type PasskeyFailureReason = "unsupported" | "declined" | "already-enrolled" | "options-failed" | "ceremony-failed" | "verification-failed";

/** `detail` of `PASSKEY_OUTCOME_EVENT`; `reason` is absent exactly when the ceremony succeeded, and `status` is the status a guard refused a step with. @public */
export type PasskeyOutcomeDetail = { mode: PasskeyMode; reason?: PasskeyFailureReason; status?: number };
