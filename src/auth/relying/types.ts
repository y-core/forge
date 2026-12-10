import type { MiddlewareGuardGroup } from "../../app/types";
import type { AppContext, RefuseHook } from "../../context/types";
import type { Logger } from "../../logging/types";
import type { Result } from "../../result/types";
import type { D1Client } from "../../storage/db/types";
import type {
  AuthBackChannelDeletions,
  AuthBackChannelDeletionsInput,
  AuthBackChannelErrorCode,
  AuthBackChannelResult,
  AuthBackChannelRevoked,
  AuthBackChannelSession,
  AuthBackChannelSessionInput,
  AuthBackChannelTokenInput,
  AuthBackChannelUserExists,
  AuthBackChannelUserExistsInput,
} from "../clients/types";
import type { AuthFactorRegistry } from "../factors/types";
import type { AuthGuardResolver, AuthGuardServices } from "../web/types";
import type { defineAuthRelyingRoutes } from "./routes";

/** The RPC methods of the service binding an app holds to the auth host's back-channel entrypoint, its `AUTH`. @public */
export interface AuthBackChannelBinding {
  token(input: AuthBackChannelTokenInput): Promise<AuthBackChannelResult<AuthBackChannelSession>>;
  resolve(input: AuthBackChannelSessionInput): Promise<AuthBackChannelResult<AuthBackChannelSession | null>>;
  revoke(input: AuthBackChannelSessionInput): Promise<AuthBackChannelResult<AuthBackChannelRevoked>>;
  deletions(input: AuthBackChannelDeletionsInput): Promise<AuthBackChannelResult<AuthBackChannelDeletions>>;
  userExists(input: AuthBackChannelUserExistsInput): Promise<AuthBackChannelResult<AuthBackChannelUserExists>>;
}

/** How an app reaches the auth host's back channel and how long it may reuse a resolved session. @public */
export interface AuthRelyingOptions<Bindings = Record<string, unknown>> {
  /** The service binding to the auth host's back-channel entrypoint, such as `(c) => c.env.AUTH`. */
  readonly binding: (c: AppContext<Bindings>) => AuthBackChannelBinding;
  /** This app's client id on the auth host: the client's UUID. */
  readonly clientId: string;
  /** This app's client secret, read per request from the Worker's secrets. */
  readonly clientSecret: (c: AppContext<Bindings>) => string | Promise<string>;
  /** How long a resolved session is reused before the auth host is asked again, in milliseconds, and never past the session's own expiry. Defaults to `0`, a live resolve on every request; at most `30_000`. */
  readonly cacheMs?: number | undefined;
  /** How long one back-channel call may take, its answer included, before the auth host counts as down and the request answers 503. Defaults to `5_000`; from `100` to `10_000`. */
  readonly timeoutMs?: number | undefined;
  /** Where a back-channel failure is logged. Defaults to a logger named `auth/relying`. */
  readonly logger?: ((c: AppContext<Bindings>) => Logger) | undefined;
}

/** The services the embedded guards read, resolving every session over the back channel and owing no factor in the app. @public */
export interface AuthRelyingServices<Bindings = Record<string, unknown>> extends AuthGuardServices<Bindings> {
  /** Pass as `requireAuth`'s `factors`: an app runs no ceremony, so a session the auth host resolves owes nothing here. */
  readonly factors: AuthGuardResolver<Bindings, Pick<AuthFactorRegistry, "resolve">>;
  readonly evictSession: (tokenHash: Uint8Array<ArrayBuffer>) => void;
  /** The binding, client id and secret these services reach the auth host with, which `registerAuthRelying`'s routes call it over too. */
  readonly client: Pick<AuthRelyingOptions<Bindings>, "binding" | "clientId" | "clientSecret">;
}

/** The grant the request's session was resolved under: the role the auth host holds for this user in this app. @public */
export interface AuthRelyingGrant {
  readonly role: string;
}

/** The binding and credentials one back-channel call is made with. @internal */
export interface AuthBackChannelClientOptions {
  readonly binding: AuthBackChannelBinding;
  readonly clientId: string;
  readonly clientSecret: string;
  /** How long one call may take, its answer included. */
  readonly timeoutMs: number;
}

/** Why the back channel gave no answer the app can act on: it could not be reached, did not answer in time, refused the call, or answered something that did not parse. @public */
export interface AuthBackChannelFailure {
  readonly reason: "unreachable" | "timeout" | "refused" | "malformed";
  readonly error?: AuthBackChannelErrorCode | undefined;
  readonly thrown?: { readonly type: string } | undefined;
}

/** The calls an app makes to the auth host over its binding. @internal */
export interface AuthBackChannelClient {
  /** The child session `tokenHash` names, or `null` when it resolves to none on the auth host. */
  resolveSession(tokenHash: Uint8Array<ArrayBuffer>): Promise<Result<AuthBackChannelSession | null, AuthBackChannelFailure>>;
  /** Redeems a code for the child session `tokenHash` names; a spent, expired or mismatched code is refused with `invalid_grant`. */
  redeemCode(redemption: AuthCodeRedemption): Promise<Result<AuthBackChannelSession, AuthBackChannelFailure>>;
  /** Deletes the child session `tokenHash` names, answering whether one went. */
  revokeSession(tokenHash: Uint8Array<ArrayBuffer>): Promise<Result<boolean, AuthBackChannelFailure>>;
  /** The page of tombstones after `after`, refused as malformed unless it runs oldest first and its cursor is its last `seq`. */
  listDeletions(after: number): Promise<Result<AuthBackChannelDeletions, AuthBackChannelFailure>>;
  /** Whether the auth host still holds an account under `userId`. */
  userExists(userId: string): Promise<Result<boolean, AuthBackChannelFailure>>;
}

/** What a callback sends to redeem its code: the code, the verifier it kept, the redirect URI the code was sent to and the hash of the token it minted. @internal */
export interface AuthCodeRedemption {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly tokenHash: Uint8Array<ArrayBuffer>;
}

/** The route map `defineAuthRelyingRoutes` builds. @public */
export type AuthRelyingRoutes = ReturnType<typeof defineAuthRelyingRoutes<string>>;

/** What `registerAuthRelying` mounts the sign-in, callback, step-up and sign-out routes with. @public */
export interface AuthRelyingRouteOptions<Bindings = Record<string, unknown>> extends Pick<AuthRelyingOptions<Bindings>, "timeoutMs" | "logger"> {
  /** The auth host's origin, such as `https://auth.example.com`: where a sign-in is sent, and the `iss` a callback must carry. */
  readonly issuer: string;
  /** The services `requireAuth` reads, whose `client` the routes call the auth host over and whose cache they evict from. */
  readonly services: AuthRelyingServices<Bindings>;
  /** The paths `defineAuthIssuerRoutes` mounted the auth host's `/authorize` and `/signout` on. Each defaults to its name at the root. */
  readonly issuerPaths?: { readonly authorize?: string | undefined; readonly signout?: string | undefined } | undefined;
  /** How recent a step-up the step-up route asks the auth host for, in milliseconds, sent as `max_age` in whole seconds; at most the window of the guard that sends the visitor there. `0` demands a fresh ceremony every time. Defaults to `AUTH_FRESH_STEP_UP_MS`. */
  readonly stepUpMaxAgeMs?: number | undefined;
  /** Where a sign-in lands when the request carried no return-to. Defaults to `/`. */
  readonly settledPath?: string | undefined;
  /** Where a sign-out lands; for a global one, the path of the post-logout URI the client registered on this origin. Defaults to `/`. */
  readonly signedOutPath?: string | undefined;
  /** Query parameter carrying the return-to path. Defaults to `next`, as `requireAuth` sends it. */
  readonly returnParam?: string | undefined;
  /** Sign-out destroys the session; `keepVisitorData` drops only the auth keys and rotates the id instead, and `global` sends the browser on to the auth host's sign-out, which ends every app's session. */
  readonly signOut?: { readonly keepVisitorData?: true | undefined; readonly global?: true | undefined } | undefined;
}

/** What `createAuthRelyingGuards` wires the sign-in routes' middleware groups from. @public */
export interface AuthRelyingGuardOptions<Bindings = Record<string, unknown>> {
  readonly routes: AuthRelyingRoutes;
  /** Origin/Referer allowlist for the sign-out submission; forge cannot pick your origins. */
  readonly origin: NonNullable<MiddlewareGuardGroup<Bindings>["origin"]>;
  /** The limit every sign-in route request spends, keyed by the client IP unless it names a `key` of its own. Forge picks no numbers. */
  readonly rateLimit: NonNullable<MiddlewareGuardGroup<Bindings>["rateLimit"]>;
  /** Answers the groups' origin, rate-limit and CSRF refusals, declining with `undefined` to the chain's. */
  readonly onRefuse?: RefuseHook<Bindings> | undefined;
}

/** What `requireClientRole` answers a refusal with. @public */
export interface AuthClientRoleGuardOptions<Bindings = Record<string, unknown>> {
  /** Answers the 403 for a role outside the list, declining with `undefined` to the chain's. */
  readonly onRefuse?: RefuseHook<Bindings> | undefined;
}

/** One account the auth host deleted: the tombstone's position in the feed, the user's id and when the account went. @public */
export type AuthUserDeletion = AuthBackChannelDeletions["deletions"][number];

/** What one `syncAuthDeletions` run reads the feed with and hands each page to. @public */
export interface AuthDeletionSyncOptions {
  /** The service binding to the auth host's back-channel entrypoint, the `AUTH` of the cron's `env`. */
  readonly binding: AuthBackChannelBinding;
  readonly clientId: string;
  readonly clientSecret: string;
  /** The app's database, holding `auth_deletion_cursor` from `@y-core/forge/auth/relying/schema.sql`. */
  readonly db: D1Client;
  /** Removes the app's own rows for every user on one page. A throw leaves the cursor where it was, so the page is handed over again next run: make it idempotent. */
  readonly onDeletions: (deletions: readonly AuthUserDeletion[]) => void | Promise<void>;
  /** The most pages one run reads before it stops and reports `more`. Defaults to `20`; from `1` to `1_000`. */
  readonly maxPages?: number | undefined;
  /** How long one back-channel call may take. Defaults to `5_000`; from `100` to `10_000`. */
  readonly timeoutMs?: number | undefined;
  /** The clock the cursor's `updated_at` is stamped with. Defaults to `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** Where a failure is logged. Defaults to a logger named `auth/relying`. */
  readonly logger?: Logger | undefined;
}

/** The binding and credentials `checkAuthUserExists` asks the auth host with, as `syncAuthDeletions` takes them. @public */
export type AuthUserExistsOptions = Pick<AuthDeletionSyncOptions, "binding" | "clientId" | "clientSecret" | "timeoutMs">;

/** What one `syncAuthDeletions` run did: how far the cursor stands, what it handed over, and whether it caught up, stopped at `maxPages` or failed at a stage. @public */
export interface AuthDeletionSyncReport {
  readonly status: "caught-up" | "more" | "failed";
  /** The cursor as the run left it: the last `seq` a successful `onDeletions` covered. */
  readonly cursor: number;
  readonly pages: number;
  readonly deletions: number;
  /** Where a failed run stopped; the cursor never moves past a page whose `onDeletions` did not return. `gap` means tombstones past the cursor were purged before it read them (`AUTH_CENTRAL.md` §7). */
  readonly failedAt?: "cursor" | "feed" | "gap" | "handler" | "advance" | undefined;
  /** On a `gap`, the oldest `seq` the feed still holds: once every local user is reconciled against `userExists`, the cursor resumes at `oldest - 1`. */
  readonly oldest?: number | undefined;
}

/** The route options, checked once at registration and resolved to what each request reads. @internal */
export interface AuthRelyingSettings<Bindings> {
  readonly options: AuthRelyingRouteOptions<Bindings>;
  readonly issuer: string;
  readonly authorizeUrl: string;
  readonly signoutUrl: string;
  readonly callbackPath: string;
  /** The `max_age` the step-up route sends, in whole seconds. */
  readonly stepUpMaxAge: number;
  readonly settledPath: string;
  readonly signedOutPath: string;
  readonly returnParam: string;
  readonly timeoutMs: number;
  readonly logger: (c: AppContext<Bindings>) => Logger;
}

/** Whether a sign-in runs in the visitor's own window or in a popup over the app's page. @internal */
export type AuthSigninMode = "page" | "popup";

/** What a started sign-in keeps in this browser until the auth host sends it back: the `state` it sent, the PKCE verifier, where to land and whether it runs in a popup. @internal */
export interface AuthPendingSignin {
  readonly state: string;
  readonly verifier: string;
  readonly next: string;
  readonly mode: AuthSigninMode;
}
