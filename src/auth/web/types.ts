import type { RequestContext } from "@remix-run/fetch-router";
import type { RouteMap } from "@remix-run/fetch-router/routes";
import type { RequestMethod } from "@remix-run/fetch-router/routes";
import type { Route } from "@remix-run/fetch-router/routes";
import type { CreateHrefArgs } from "@remix-run/route-pattern/href";

import type { MiddlewareContribution, MiddlewareGuardGroup } from "../../app/types";
import type { PageMeta } from "../../app/types";
import type { AppContext, RefuseHook } from "../../context/types";
import type { KeyRing, KeyRingResolver } from "../../crypto/keyring/types";
import type { TurnstileConfigSchema } from "../../form/config";
import type { TurnstileVerifyOptions } from "../../form/types";
import type { Logger } from "../../logging/types";
import type { FC } from "../../render/jsx/types";
import type { JSXNode } from "../../render/jsx/types";
import type { D1Client } from "../../storage/db/types";
import type { ForgeIcon } from "../../ui/core/types";
import type { v } from "../../validation/validation";
import type { AdminUserService } from "../admin/types";
import type { AuthFactorRegistry, AuthFactorResolution } from "../factors/types";
import type { AuthSecondFactorRequirement } from "../factors/types";
import type { AuthDeferral } from "../flows/types";
import type { AuthEmailChangeFlow } from "../flows/types";
import type { AuthOtpUnlockFlow } from "../flows/types";
import type { AuthSecurityNotices } from "../flows/types";
import type { AuthSigninFlow } from "../flows/types";
import type { AuthSignupFlow } from "../flows/types";
import type { AuthOptions } from "../keys/types";
import type { AuthSessionStoreOptions } from "../stores/types";
import type { AccessTokenService } from "../tokens/types";
import type { AdminUserRemovalStatement } from "../types";
import type { AdminUserStore } from "../types";
import type { AuthNotifier } from "../types";
import type { AuthStoreResult } from "../types";
import type { AuthFactorKind } from "../types";
import type { AuthSecurityEventStore } from "../types";
import type { AuthSessionStore } from "../types";
import type { UserStore } from "../types";
import type { AdminUserOutcome } from "../types";
import type { CredentialStore } from "../types";
import type { FactorStore } from "../types";
import type { AUTH_VIEW_GUARDS } from "./resolve";
import type { defineAccountRoutes } from "./routes";
import type { defineAdminRoutes } from "./routes";
import type { defineAuthRoutes } from "./routes";
import type { AccountHomeViewProps } from "./views/types";
import type { AdminElevateViewProps } from "./views/types";
import type { AdminUserEditViewProps } from "./views/types";
import type { AdminUsersViewProps } from "./views/types";
import type { ApprovalViewProps } from "./views/types";
import type { AuthBrand } from "./views/types";
import type { AuthFactorsViewProps } from "./views/types";
import type { AuthReturnLink } from "./views/types";
import type { AuthSignoutProps } from "./views/types";
import type { AuthSiteDataProps } from "./views/types";
import type { EmailChangeConfirmState } from "./views/types";
import type { EmailChangeConfirmViewProps } from "./views/types";
import type { EmailChangeViewProps } from "./views/types";
import type { PasskeyEditViewProps } from "./views/types";
import type { PasskeyEnrollViewProps } from "./views/types";
import type { PasskeyListViewProps } from "./views/types";
import type { RecoveryCodesViewProps } from "./views/types";
import type { SecurityEventListViewProps } from "./views/types";
import type { SessionListViewProps } from "./views/types";
import type { SigninViewProps } from "./views/types";
import type { SignoutConfirmViewProps } from "./views/types";
import type { SignupViewProps } from "./views/types";
import type { UnlockViewProps } from "./views/types";
import type { TotpEnrollViewProps } from "./views/types";
import type { VerifyViewProps } from "./views/types";

/** Builds one of a guard's dependencies from the request it is guarding. @public */
export type AuthGuardResolver<Bindings, T> = (c: AppContext<Bindings>) => T | Promise<T>;

/** The part of this request's services the identity guards read: `createAuthRequestServices`' resolver, or a session store held elsewhere. @public */
export interface AuthGuardServices<Bindings = Record<string, unknown>> {
  /** The one session store the guards resolve the session through, so a demotion or deactivation lands on the next request rather than the next sign-in. */
  readonly sessions: AuthGuardResolver<Bindings, Pick<AuthSessionStore, "resolve">>;
  /** How long a session lasts from sign-in, in milliseconds, which `createAuthGuards` holds the session cookie to outlive. */
  readonly absoluteLifetimeMs: number;
}

/** What `requireAuth` needs to turn a session into an identity, and to refuse one owing a required second factor. @public */
export interface AuthGuardOptions<Bindings = Record<string, unknown>> {
  /** Where the guard resolves the session: the `createAuthRequestServices` resolver the pages use, or a session store held elsewhere. */
  readonly services: AuthGuardServices<Bindings>;
  /** Where an anonymous request is sent — read off `createAuthPaths`, never written as a literal. */
  readonly signinPath: string;
  /** Built per request, as the user store is; `requireAuth` asks it whether this identity still owes a factor. */
  readonly factors: AuthGuardResolver<Bindings, Pick<AuthFactorRegistry, "resolve">>;
  /** Where a session owing a step-up is sent to clear it — read off `createAuthPaths`. */
  readonly stepUpPath: string;
  /** How long a completed step-up satisfies a later demand, in milliseconds. Defaults to `AUTH_STEP_UP_MAX_MS`; `null` and it lasts the session. */
  readonly stepUpMaxAgeMs?: number | null;
  /** How recent a step-up the verify page asks for while an enrollment is owed, in milliseconds: the value `requirePendingEnrollment` is given. Defaults to `AUTH_FRESH_STEP_UP_MS`; `null` and any step-up does. */
  readonly freshStepUpMaxAgeMs?: number | null;
  /** Set on a group that exists to clear an owed step-up, which would otherwise be unreachable while one is owed. */
  readonly clearsStepUp?: boolean;
  /** Query parameter carrying the return-to path onto the sign-in page. Defaults to `next`. */
  readonly returnParam?: string;
  /** How this group answers. A `json` group is refused with a body rather than redirected. Defaults to `html`. */
  readonly medium?: AuthMedium;
  /** This request's clock, which the absolute session lifetime is measured against. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Answers the 503 for a session or factor store that cannot be read, in place of the chain's hook, or declines with `undefined` to it; a `json` medium answers JSON and asks neither. */
  readonly onRefuse?: RefuseHook<Bindings> | undefined;
}

/** What keeps a request that may be shown no page from being admitted: a sign-in, or an enrollment or step-up. @internal */
export type AuthOwed = "sign-in" | "interaction";

/** Where an owed enrollment is sent: each enrollable kind's own page. @public */
export interface AuthEnrollmentPaths {
  readonly kinds: Partial<Record<AuthFactorKind, string>>;
}

/** What `requireFreshStepUp` demands a fresh step-up with, and the hook that may answer its refusal in place of the redirect. @public */
export interface AuthFreshStepUpOptions<Bindings = Record<string, unknown>> extends Pick<
  AuthEnrollmentGuardOptions<Bindings>,
  "stepUpPath" | "freshStepUpMaxAgeMs" | "medium" | "now" | "returnParam"
> {
  /** Handed the `step-up` refusal of an html request, before the redirect to `stepUpPath`: a page of the app's own, such as one linking the step-up with its return-to, or `undefined` to redirect. The chain's hook is not asked. */
  readonly onRefuse?: RefuseHook<Bindings> | undefined;
}

/** What the enrollment guards need to tell an owed enrollment from an owed step-up from neither. @public */
export interface AuthEnrollmentGuardOptions<Bindings = Record<string, unknown>> {
  /** Built per request, since the registry is assembled from Worker bindings. */
  readonly factors: AuthGuardResolver<Bindings, Pick<AuthFactorRegistry, "resolve">>;
  /** Where a user who still owes an enrollment is sent — spell it `listAuthEnrollmentPaths(paths.auth)`. */
  readonly enrollmentPaths: AuthEnrollmentPaths;
  /** Where a user who owes a step-up is sent — read off `createAuthPaths`. */
  readonly stepUpPath: string;
  /** Where a user with nothing outstanding is sent off an enrollment page — read off `createAuthPaths`. */
  readonly settledPath: string;
  /** Query parameter carrying the return-to path onto the page that clears the demand. Defaults to `next`; the guard factories pass `AuthWebOptions.returnParam`. */
  readonly returnParam?: string;
  /** How long a completed step-up satisfies a later demand, in milliseconds. Defaults to `AUTH_STEP_UP_MAX_MS`; `null` and it lasts the session. */
  readonly stepUpMaxAgeMs?: number | null;
  /** How recent a step-up a state-changing request must carry, in milliseconds. Defaults to `AUTH_FRESH_STEP_UP_MS`; `null` and `requireFreshStepUp` demands nothing. */
  readonly freshStepUpMaxAgeMs?: number | null;
  /** How this group answers. A `json` group is refused with a body rather than redirected. Defaults to `html`. */
  readonly medium?: AuthMedium;
  /** This request's clock, which the age of the session's step-up mark is measured against. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Answers the 503 for a factor store that cannot be read, in place of the chain's hook, or declines with `undefined` to it; a `json` medium answers JSON and asks neither. */
  readonly onRefuse?: RefuseHook<Bindings> | undefined;
}

/** What `requireBearer` needs to admit a request by the access token it presents. @public */
export interface AccessTokenGuardOptions<Scope extends string, Bindings = Record<string, unknown>> {
  readonly tokens: AuthGuardResolver<Bindings, Pick<AccessTokenService<Scope>, "verify">>;
  /** Every scope listed must be held; `"any"` admits a valid token whatever it holds. */
  readonly scopes: readonly [NoInfer<Scope>, ...NoInfer<Scope>[]] | "any";
  readonly now?: () => number;
}

/** The built route maps a guard chain attaches to; a builder that was never called is absent. @public */
export interface AuthRouteMaps {
  readonly auth?: RouteMap;
  readonly account?: RouteMap;
  readonly admin?: RouteMap;
}

/** What `requireAdmin` answers a signed-in non-administrator with. @public */
export interface AuthAdminGuardOptions<Bindings = Record<string, unknown>> {
  /** Answers the refusal in place of the chain's hook, or declines with `undefined` to it; with neither answering, a plain-text 403. */
  readonly onRefuse?: RefuseHook<Bindings> | undefined;
}

/** What `createAuthGuards` needs to wire `AUTH_ROUTE_GROUPS` onto a middleware chain. @public */
export interface AuthGuardChainOptions<Bindings = Record<string, unknown>> {
  readonly routes: AuthRouteMaps;
  readonly auth: Omit<
    AuthGuardOptions<Bindings>,
    "factors" | "stepUpPath" | "stepUpMaxAgeMs" | "freshStepUpMaxAgeMs" | "clearsStepUp" | "returnParam" | "onRefuse"
  >;
  readonly enrollment: Omit<AuthEnrollmentGuardOptions<Bindings>, "returnParam" | "onRefuse">;
  /** The options the pages are registered with, whose `returnParam` every guard writes the return-to under; pass the same object `registerAuth` gets. */
  readonly web: Pick<AuthWebOptions<Bindings>, "returnParam">;
  /** Group table to wire. Defaults to `AUTH_ROUTE_GROUPS`. */
  readonly groups?: readonly AuthRouteGroup[];
  /** Origin/Referer allowlist for every group carrying a mutating leaf; forge cannot pick your origins, so omitting it throws rather than mounting one unchecked. */
  readonly origin: NonNullable<MiddlewareGuardGroup<Bindings>["origin"]>;
  /** Rate limits keyed by a group's `path.join(".")`, inherited per route by its keyless subgroups; `false` mounts a group with no limit. */
  readonly rateLimit: Readonly<Record<string, NonNullable<MiddlewareGuardGroup<Bindings>["rateLimit"]> | false>>;
  /** What a group listing `require-approval` holds its requests to; without it every such group answers 404. */
  readonly approval?: Approval<Bindings> | undefined;
  /** The refusal hook every HTML group answers its origin, rate-limit, CSRF and `require-admin` refusals and the auth guards' 503 through after the sign-out recovery, declining with `undefined` to the chain's; the JSON groups' stage refusals answer problem+json. */
  readonly onRefuse?: AuthAdminGuardOptions<Bindings>["onRefuse"];
}

/** What `defineApproval` needs to set up the one administrator approval a deployment's guarded routes share. @public */
export interface ApprovalOptions<Bindings = Record<string, unknown>> {
  /** Where `registerApproval` maps the prompt page and where `requireApproval` sends a request to it. */
  readonly path: string;
  /** Read per request, because a Worker holds no secret until a request carries its bindings; `undefined` or `""` answers 404 on every approved route, and a code the prompt can never accept (over 512 characters, a line break, a space at either end) answers 500. */
  readonly code: (c: AppContext<Bindings>) => string | undefined;
  /** How long a presented code holds on the session, in milliseconds. Defaults to `APPROVAL_TTL_MS`. */
  readonly ttlMs?: number | undefined;
  /** Origin/Referer allowlist for the prompt's POST, which forge cannot pick for you. */
  readonly origin: NonNullable<MiddlewareGuardGroup<Bindings>["origin"]>;
  /** A limit on both methods of the prompt page, which answers guesses at a shared code. Forge picks no numbers. */
  readonly rateLimit: NonNullable<MiddlewareGuardGroup<Bindings>["rateLimit"]>;
  /** The ring a session's approval is signed with, so it holds a digest of the code rather than the code and ends when the code changes. */
  readonly ring: KeyRingResolver<Bindings>;
  readonly turnstile: AuthTurnstileOptions<Bindings>;
  /** The icon a refused code's alert glyph is drawn with, handed to the view as `icon`; pass the one `AuthWebOptions.icon` holds. */
  readonly icon: ForgeIcon<"alert">;
  /** The auth host's name and logo the prompt's top bar draws, handed to the view as `topBar.brand`; pass the one `AuthWebOptions.brand` holds. */
  readonly brand?: AuthBrand | undefined;
  /** Markup for the prompt in place of `ApprovalView`, receiving exactly the props it does. */
  readonly view?: FC<ApprovalViewProps> | undefined;
}

/** One administrator approval as `defineApproval` built it, and the only thing a guarded route or the prompt mount is given. @public */
export interface Approval<Bindings = Record<string, unknown>> extends Omit<ApprovalOptions<Bindings>, "ring" | "ttlMs"> {
  // eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant to key resolution
  readonly ring: (c: RequestContext<any, any>) => Promise<KeyRing>;
  readonly ttlMs: number;
  /** The prompt's origin check and rate limit, passed to `applyMiddlewareChain`'s `contributions`; the prompt answers 500 on a request they did not run on. */
  readonly contribution: MiddlewareContribution<Bindings>;
}

/** One administrator approval as a session holds it. @internal */
export interface ApprovalMark {
  readonly presentedAt: number;
  /** The key ring's MAC of the presented code, as `kid.mac`. */
  readonly digest: string;
}

/** Who the request is, established from the session and re-read from the user store every request. @public */
export interface AuthIdentity {
  readonly userId: string;
  readonly email: string;
  readonly isAdmin: boolean;
  /** The handle a session list or an event names this session by, never its token. */
  readonly sessionId: string;
  readonly stepUpAt: number | null;
  readonly stepUpKind: AuthFactorKind | null;
}

/** The sprite symbols forge's own auth pages draw from. @public */
export type AuthIconName = "alert" | "chevron-right" | "key" | "mail";

/** The domain services one auth request runs against, built per request. @public */
export interface AuthRequestServices {
  readonly users: UserStore;
  readonly sessions: AuthSessionStore;
  readonly credentials: CredentialStore;
  readonly factors: AuthFactorRegistry;
  /** The one `FactorStore` the registry and the factors are built over, which the account pages read every factor's state from and delete through. */
  readonly enrollments: FactorStore;
  readonly signin: AuthSigninFlow;
  readonly signup: AuthSignupFlow;
  readonly emailChange: AuthEmailChangeFlow;
  readonly otpUnlock: AuthOtpUnlockFlow;
  /** Where an action that changed an account's security tells its holder; build it with `createSecurityNotices`. */
  readonly notices: AuthSecurityNotices;
  /** The administrative store; forge builds `AdminUserService` over it, per request. */
  readonly admin: AdminUserStore;
  /** Where the account's recent activity page reads its security events; build it with `createSecurityEventStore`. */
  readonly events: AuthSecurityEventStore;
}

/** This request's services, with the administrative surface built over the store. @internal */
export interface AuthRequestSurface extends Omit<AuthRequestServices, "admin"> {
  readonly admin: AdminUserService;
}

/** A value read once for the deployment, or off this request where it varies by host or by env. @public */
export type AuthPerRequest<Bindings, T> = T | ((c: AppContext<Bindings>) => T);

/** The passkey offered as a second factor, and what this deployment demands of it. @public */
export interface AuthPasskeyOffer<Bindings = Record<string, unknown>> {
  readonly rpId: AuthPerRequest<Bindings, string>;
  /** The name a browser shows for this site while it registers a passkey; an empty or whitespace-only one is refused. */
  readonly rpName: AuthPerRequest<Bindings, string>;
  /** The origin a credential's client data must carry. */
  readonly origin: AuthPerRequest<Bindings, string>;
  readonly requirement: AuthSecondFactorRequirement;
}

/** The authenticator app offered as a second factor, and what this deployment demands of it. @public */
export interface AuthTotpAppOffer<Bindings = Record<string, unknown>> {
  /** The name an authenticator app files the account under; one that is empty, whitespace only or holds `:` is refused. */
  readonly issuer: AuthPerRequest<Bindings, string>;
  readonly requirement: AuthSecondFactorRequirement;
}

/** The second factors `createAuthRequestServices` builds, listed and owed in the order written; any one brings recovery codes with it. @public */
export interface AuthSecondFactorOffers<Bindings = Record<string, unknown>> {
  readonly passkey?: AuthPasskeyOffer<Bindings> | undefined;
  readonly "totp-app"?: AuthTotpAppOffer<Bindings> | undefined;
}

/** What `createAuthRequestServices` needs beyond the stores it builds itself. @public */
export interface AuthRequestServicesOptions<Bindings = Record<string, unknown>> {
  readonly auth: AuthOptions<Bindings>;
  /** The one client every store this request is built over. */
  readonly db: (c: AppContext<Bindings>) => D1Client;
  readonly notifier: (c: AppContext<Bindings>) => AuthNotifier;
  /** `executionCtx.waitUntil` or an equivalent, never inline. */
  readonly defer: (c: AppContext<Bindings>) => AuthDeferral;
  /** The absolute link an email-change mail carries, given its token — forge's own `account.emailChangeConfirm.show` route on your origin, with the token as its `token` query parameter. */
  readonly confirmUrl: (c: AppContext<Bindings>, token: string) => string;
  /** The absolute link an emailed-code unlock mail carries, given its token — forge's own `auth.unlock` route on your origin, with the token as its `token` query parameter. */
  readonly unlockUrl: (c: AppContext<Bindings>, token: string) => string;
  /** Absent, and nothing here can re-authenticate. */
  readonly secondFactors?: AuthSecondFactorOffers<Bindings> | undefined;
  /** The one lifetime the guards and the pages hold a session to. */
  readonly sessionOptions?: AuthSessionStoreOptions | undefined;
  /** Where a code, an authenticator label and a passkey name are addressed. Defaults to the user store's email. */
  readonly address?: ((userId: string, users: UserStore) => AuthStoreResult<string> | Promise<AuthStoreResult<string>>) | undefined;
  /** Where the email-code factor, the flows and the notices log. Defaults to the request logger, or the console without one. */
  readonly logger?: ((c: AppContext<Bindings>) => Logger) | undefined;
  /** The key prefixes of the challenge and nonce stores, defaulting to `auth:challenge` and `auth:nonce`; restate a hand-built store's, or a nonce it spent is unspent here. */
  readonly prefixes?: { readonly challenge?: string | undefined; readonly nonce?: string | undefined } | undefined;
}

/** This request's services, built once however often it is asked, with the session store the guards resolve through. @public */
export interface AuthRequestServicesResolver<Bindings = Record<string, unknown>> {
  (c: AppContext<Bindings>): Promise<AuthRequestServices>;
  readonly sessions: (c: AppContext<Bindings>) => Promise<AuthSessionStore>;
  /** How long a session lasts from sign-in, in milliseconds: `sessionOptions.absoluteLifetimeMs`, or `AUTH_SESSION_MAX_MS`. */
  readonly absoluteLifetimeMs: number;
  readonly idleTimeoutMs: number | null;
}

/** The href maps every loader and action reads its targets off. @public */
export interface AuthWebPaths {
  readonly auth: AuthEntryPaths;
  readonly account: AuthAccountPaths;
  readonly admin: AuthAdminPaths;
}

/** The registered app a sign-in journey's return-to resolved to. @public */
export interface AuthJourneyClient {
  /** The client's registered name, which the journey pages show. */
  readonly name: string;
  /** The origin of the client's matched redirect URI, a serialized https origin added to the page's form-action. */
  readonly origin: string;
}

/** How the sign-in journey pages learn which registered app the return-to continues to. @public */
export interface AuthJourneyOptions<Bindings = Record<string, unknown>> {
  /** Resolves the sanitized return-to to a registered client, or null for anything else; called once per rendered page that carries one. */
  readonly resolveClient: (c: AppContext<Bindings>, next: string) => Promise<AuthJourneyClient | null>;
  /** Resolves a well-formed `client` id to a link back to that registered, enabled app, or null for anything else. */
  readonly resolveReturn: (c: AppContext<Bindings>, clientId: string) => Promise<AuthReturnLink | null>;
}

/** The admin console's pages, one navigation item each. @public */
export type AuthConsoleSection = "overview" | "users" | "apps" | "sessions" | "activity";

/** One app an account holds a grant for, and its role there; an open app admits an account before it holds one. @public */
export interface AuthConsoleAccess {
  readonly app: string;
  readonly role: string;
  /** Whether the app is disabled, which keeps everyone out whatever their role. */
  readonly disabled: boolean;
}

/** The admin console drawn around the admin pages, and the app data only the auth host's issuer can read; `createAuthIssuerConsole` builds it. @public */
export interface AuthConsoleOptions<Bindings = Record<string, unknown>> {
  /** Where the account home's Administration row leads. */
  readonly homePath: string;
  /** The page changing the account's access to each app. */
  readonly accessPath: (userId: string) => string;
  /** Wraps a full admin page in the shared navigation, `section` marked current; never called for an htmx fragment. */
  readonly frame: (c: AppContext<Bindings>, section: AuthConsoleSection, content: JSXNode) => Promise<JSXNode>;
  /** Each account's granted apps, in one query whatever the count; an account with none has no entry. */
  readonly listAccess: (
    c: AppContext<Bindings>,
    userIds: readonly string[],
  ) => Promise<AuthStoreResult<ReadonlyMap<string, readonly AuthConsoleAccess[]>>>;
  /** The names of the apps signed in to under each browser session, in one query whatever the count; a session with none has no entry. */
  readonly listSessionApps: (
    c: AppContext<Bindings>,
    sessionIds: readonly string[],
  ) => Promise<AuthStoreResult<ReadonlyMap<string, readonly string[]>>>;
  /** Runs in the batch deleting an account, so its address leaves no invitation for a later account there to claim. */
  readonly alongsideRemoval: AdminUserRemovalStatement;
}

/** What every loader, action factory and `register*` needs. @public */
export interface AuthWebOptions<Bindings = Record<string, unknown>> {
  /** Builds this request's services; per request because a passkey ceremony is bound to its session. */
  readonly resolveServices: (c: AppContext<Bindings>) => AuthRequestServices | Promise<AuthRequestServices>;
  readonly paths: AuthWebPaths;
  readonly icon: ForgeIcon<AuthIconName>;
  /** Markup a consumer replaces page by page; an entry receives exactly the props forge's own view does. */
  readonly views?: AuthViews | undefined;
  /** Where a settled sign-in lands when the request carried no return-to. Defaults to the passkey page. */
  readonly settledPath?: string | undefined;
  /** Query parameter carrying the return-to path. Defaults to `next`. */
  readonly returnParam?: string | undefined;
  /** The clock every flow call is made against. Defaults to `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** Wipes the origin's HTTP cache on the sign-out response and its storage from the next auth page. Defaults to off. */
  readonly signoutClearsSiteData?: boolean | undefined;
  /** Sign-out destroys the session; `keepVisitorData` drops only the auth keys and rotates the id instead. */
  readonly signOut?: { readonly keepVisitorData?: true | undefined } | undefined;
  readonly turnstile: AuthTurnstileOptions<Bindings>;
  /** `false` lets `registerAuth` serve the sign-in, sign-up, verify and unlock POSTs that no `createAuthGuards` group covers, for an app that guards them itself. */
  readonly guards?: false | undefined;
  /** Names the registered app a sign-in journey continues to on the sign-in, sign-up, verify and enroll pages; absent, no page reads anything. */
  readonly journey?: AuthJourneyOptions<Bindings> | undefined;
  /** The auth host's name and logo, drawn in the top bar of every page forge frames in `AuthLayout` on the auth host — the approval prompt where `defineApproval` is given it too; absent, the bar's left side stays empty. */
  readonly brand?: AuthBrand | undefined;
  /** Draws the admin pages as one console, with each account's apps, sessions, locks and activity; absent, they stand alone. */
  readonly console?: AuthConsoleOptions<Bindings> | undefined;
}

/** An auth form a Turnstile widget guards; `resend` is the verify page's ask for another code. @internal */
export type AuthTurnstileFlow = "signin" | "signup" | "verify" | "resend" | "emailChange";

/** Where the auth forms and the approval prompt read their Turnstile keys and token constraints. @public */
export interface AuthTurnstileOptions<Bindings = Record<string, unknown>> {
  /** Replaces the keys `readTurnstileKey` reads per request. */
  readonly keys?:
    | ((c: AppContext<Bindings>) => v.InferOutput<typeof TurnstileConfigSchema> | Promise<v.InferOutput<typeof TurnstileConfigSchema>>)
    | undefined;
  /** Constraints merged over the defaults (the request's hostname, a trusting chain's `CF-Connecting-IP`): hostname, cdata or remote IP; forge owns the token field and the action. */
  readonly verify?: ((c: AppContext<Bindings>) => Partial<Omit<TurnstileVerifyOptions, "tokenField" | "expectedAction">>) | undefined;
}

/** The secret and constraints one guarded submission is verified against. @internal */
export interface AuthTurnstileCheck {
  readonly secretKey: string;
  readonly verify: Omit<TurnstileVerifyOptions, "tokenField"> & { readonly tokenField: string };
}

/** Refusal copy and kept input one page render carries; the view owns everything else it says. @public */
export interface AuthPageState {
  /** The value the visitor already typed, kept across a refusal. */
  readonly email?: string | undefined;
  /** A refusal about one field, in the web layer's words. */
  readonly fieldError?: string | undefined;
  /** A refusal about the attempt as a whole. */
  readonly error?: string | undefined;
  /** The address a confirmation has just gone out to. */
  readonly sentTo?: string | undefined;
  /** What an administrative write last reported for the account being rendered. */
  readonly outcome?: AdminUserOutcome | undefined;
  /** A recovery-code set just staged, shown on this render and never again. */
  readonly issuedCodes?: readonly string[] | undefined;
  /** A code of the staged set a refused confirmation posted, which the form re-posts to name that set without showing it again. */
  readonly stagedCode?: string | undefined;
  /** What answering an email-change link did, rendered in place of the link's form. */
  readonly emailChangeConfirm?: EmailChangeConfirmState | undefined;
  readonly status?: number | undefined;
}

/** A route map mirrored as href builders — one per leaf, nested maps preserved. @public */
export type AuthPathMap<routes extends RouteMap> = {
  readonly [name in keyof routes]: routes[name] extends Route<RequestMethod | "ANY", infer pattern extends string>
    ? (...args: CreateHrefArgs<pattern>) => string
    : routes[name] extends RouteMap
      ? AuthPathMap<routes[name]>
      : never;
};

/** The href readers `defineAuthRoutes` produces. @public */
export type AuthEntryPaths<base extends string = string> = AuthPathMap<ReturnType<typeof defineAuthRoutes<base>>>;

/** The href readers `defineAccountRoutes` produces. @public */
export type AuthAccountPaths<base extends string = string> = AuthPathMap<ReturnType<typeof defineAccountRoutes<base>>>;

/** The href readers `defineAdminRoutes` produces. @public */
export type AuthAdminPaths<base extends string = string> = AuthPathMap<ReturnType<typeof defineAdminRoutes<base>>>;

/** The props each page name's view receives — what a `views` override is held to. @public */
export interface AuthViewProps {
  readonly signin: SigninViewProps;
  readonly signup: SignupViewProps;
  readonly signoutConfirm: SignoutConfirmViewProps;
  readonly unlock: UnlockViewProps;
  readonly verify: VerifyViewProps;
  readonly enrollPasskey: PasskeyEnrollViewProps;
  readonly enrollTotp: TotpEnrollViewProps;
  readonly accountHome: AccountHomeViewProps;
  readonly accountPasskeys: PasskeyListViewProps;
  readonly accountPasskeyEnroll: PasskeyEnrollViewProps;
  readonly accountPasskey: PasskeyListViewProps;
  readonly accountPasskeyEdit: PasskeyEditViewProps;
  readonly accountTotp: TotpEnrollViewProps;
  readonly accountTotpReplace: TotpEnrollViewProps;
  readonly accountEmailChange: EmailChangeViewProps;
  readonly accountEmailChangeConfirm: EmailChangeConfirmViewProps;
  readonly accountFactors: AuthFactorsViewProps;
  readonly accountRecoveryCodes: RecoveryCodesViewProps;
  readonly accountSessions: SessionListViewProps;
  readonly accountActivity: SecurityEventListViewProps;
  readonly adminUsers: AdminUsersViewProps;
  readonly adminUser: AdminUserEditViewProps;
  readonly adminUserEdit: AdminUserEditViewProps;
  readonly adminUserFactors: AuthFactorsViewProps;
  readonly adminElevate: AdminElevateViewProps;
}

/** Which auth page a render is for — one name per HTML page the route builders serve. @public */
export type AuthViewName = keyof AuthViewProps;

/** Per-page markup a consumer may replace; an entry receives exactly the props forge's own view does. @public */
export type AuthViews = { readonly [Name in AuthViewName]?: FC<AuthViewProps[Name]> };

/** What `renderAuthPage` needs to turn one page's data into the medium the request asked for. @public */
export interface AuthPageOptions<Name extends AuthViewName> {
  readonly name: Name;
  /** Markup for this page, ahead of `AUTH_VIEWS` and behind a `views` entry for `name`. */
  readonly view?: FC<AuthViewProps[Name]>;
  readonly props: AuthViewProps[Name];
  readonly views?: AuthViews;
  /** Merged over the descriptor forge gives this page — a title, a canonical, an `og` field. */
  readonly meta?: Partial<PageMeta>;
  readonly status?: number;
  readonly headers?: Record<string, string>;
  /** Set while the session owes the storage clear a sign-out left, so the page asks for it whatever view renders it. */
  readonly siteData?: AuthSiteDataProps | undefined;
  /** The query parameter whose return-to URL's theme the page remembers in `__Host-theme`; the loaders pass `AuthWebOptions.returnParam`. Defaults to `next`. */
  readonly returnParam?: string | undefined;
  /** Wraps the page where it is served as a full document, never as an htmx fragment. */
  readonly frame?: AuthPageFrame | undefined;
}

/** Wraps a full page's content. @public */
export type AuthPageFrame = (content: JSXNode) => Promise<JSXNode>;

/** Which factor the verify page is asking for, and whose account it is asking about. @internal */
export interface AuthVerifyDemand {
  readonly factor: AuthFactorKind;
  /** How many digits the presented factor's code has, or `null` when it is answered by a ceremony. */
  readonly digits: number | null;
  /** The signed-in identity owing a step-up, or `null` when this is the second half of a sign-in. */
  readonly identity: AuthIdentity | null;
  /** What the resolution demanded of an established identity; `null` when there is no identity to demand of. */
  readonly owed: "step-up" | "enrollment" | "unknown" | null;
  /** The kinds an owed enrollment may be completed with, or an owed step-up's choices; empty for any other `owed`. */
  readonly kinds: readonly AuthFactorKind[];
  /** Whether `factor` is a held factor its guesses have locked, which the page says before any code is sent. */
  readonly locked: boolean;
  /** The resolution this demand was read from, or `null` when there was no identity or the read failed. */
  readonly resolution: AuthFactorResolution | null;
}

/** Where one account stands on recovery codes, as the code pages and the step-up that follows read it. @internal */
export interface AuthRecoveryStanding {
  /** Whether a confirmed enrollment of an `AUTH_SECOND_FACTORS` kind stands, which is what codes exist to recover. */
  readonly recoverable: boolean;
  /** Whether a set of codes has been typed back and so replaced any before it. */
  readonly confirmed: boolean;
  /** Unused codes of the confirmed set, or `null` where there is none or the factor cannot count them. */
  readonly remaining: number | null;
}

/** One auth view resolved against this request. @public */
export interface AuthViewResolved<Name extends AuthViewName> {
  readonly name: Name;
  readonly props: AuthViewProps[Name];
  /** `props` applied to `views[name] ?? forge's own view`. */
  readonly node: JSXNode;
  /** The status this render carries; `undefined` means 200. */
  readonly status: number | undefined;
}

/** What to resolve, and the caller's claim about the guards its route runs. @public */
export interface AuthViewRequest<Name extends AuthViewName> {
  readonly name: Name;
  readonly state?: AuthPageState | undefined;
  /** The guards this route runs. Required for a guarded page; spell it `AUTH_VIEW_GUARDS.adminUsers`. */
  readonly guarded?: (typeof AUTH_VIEW_GUARDS)[Name];
}

/** The body a route group answers with. @public */
export type AuthMedium = "html" | "json";

/** Why an owed enrollment of one kind is refused this request. @internal */
export type AuthOnboardingRefusal = "unavailable" | "not-owed" | "step-up" | "signin";

/** A guard carried by a route group's middleware stack. @public */
export type AuthGuardName =
  | "resolve-auth"
  | "require-auth"
  | "require-admin"
  | "require-enrollment"
  | "require-pending-enrollment"
  | "require-fresh-step-up"
  | "require-approval";

/** One middleware group of a built auth route map. @public */
export interface AuthRouteGroup {
  /** Key path of the group, opening with the builder name — `["auth"]` is `defineAuthRoutes`' own level. */
  readonly path: readonly string[];
  readonly guards: readonly AuthGuardName[];
  readonly medium: AuthMedium;
  /** Set on a group whose routes exist to clear an owed step-up, which `require-auth` would otherwise lock a session out of. */
  readonly clearsStepUp?: boolean;
  /** Set on an `admin` group whose routes non-administrators are meant to reach, which `createAuthGuards` otherwise refuses for lacking `require-admin`. */
  readonly admitsNonAdmins?: boolean;
}

/** Any request context a navbar renders off, whatever its bindings. @public */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant to navbar rendering
export type AuthNavContext = RequestContext<any, any>;

/** @public */
export interface AuthNavOptions {
  /** Where the sign-out form posts, from `createAuthPaths(...).auth.signout()`; on a request no CSRF policy covers, the link to the confirm page at the same path. */
  readonly signoutPath: string;
  /** Names the slot, for a `NavDefinition` that spells the sign-out slot differently. */
  readonly slot?: string | undefined;
  /** Composed onto the sign-out control, over the navbar-shaped defaults. */
  readonly signout?: Omit<AuthSignoutProps, "action" | "csrfToken"> | undefined;
  /** The viewer's account page, linked in the `AUTH_NAV_ACCOUNT_SLOT` slot for a signed-in request. */
  readonly accountHref?: string | undefined;
  /** Composed onto the account link; `newTab` opens it in a new tab, with `rel="noopener"`. */
  readonly account?: { readonly newTab?: boolean | undefined } | undefined;
}
