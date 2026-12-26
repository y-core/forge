import type { MiddlewareGuardGroup } from "../../../app/types";
import type { AppContext, RefuseHook } from "../../../context/types";
import type { FC } from "../../../render/jsx/types";
import type { NavGlyph } from "../../../ui/chrome/types";
import type { ForgeIcon } from "../../../ui/core/types";
import type { AuthFactorKind, AuthSecurityEventType } from "../../types";
import type { AuthAdminPaths, AuthEnrollmentGuardOptions, AuthGuardOptions, AuthWebOptions, AuthWebPaths } from "../../web/types";
import type {
  AuthClientAccess,
  AuthClientEvent,
  AuthClientEventAction,
  AuthClientEventStore,
  AuthClientGrant,
  AuthClientGrantStore,
  AuthClientInvitation,
  AuthClientInvitationStore,
  AuthClientStore,
  AuthIssuerClientCounts,
  AuthIssuerConsoleStore,
  AuthIssuerOverview,
  AuthIssuerSession,
  AuthUserTombstoneStore,
} from "../types";
import type { defineAuthIssuerAdminRoutes } from "./routes";

/** @public */
export type AuthIssuerAdminRoutes = ReturnType<typeof defineAuthIssuerAdminRoutes<string>>;

/** The issuer stores the admin pages read and write on one request. @public */
export interface AuthIssuerAdminStores {
  readonly clients: AuthClientStore;
  readonly grants: AuthClientGrantStore;
  readonly invitations: AuthClientInvitationStore;
  readonly events: AuthClientEventStore;
  readonly console: AuthIssuerConsoleStore;
  readonly tombstones: Pick<AuthUserTombstoneStore, "list">;
}

/** What `registerAuthIssuerAdmin` mounts its pages with. @public */
export interface AuthIssuerAdminOptions<Bindings = Record<string, unknown>> {
  /** The options the auth host's own pages are registered with. */
  readonly auth: AuthWebOptions<Bindings>;
  /** Built per request, since the stores are built over a Worker binding. */
  readonly stores: (c: AppContext<Bindings>) => AuthIssuerAdminStores | Promise<AuthIssuerAdminStores>;
  /** Draws the pages' glyphs, among them the chevron on a list of roles, which the pages `auth` renders never draw. */
  readonly icon: AuthIssuerAdminIcon;
  /** Markup a consumer replaces page by page; an entry receives exactly the props forge's own view does, and forge keeps the status and headers. */
  readonly views?: AuthIssuerAdminViews | undefined;
}

/** What `createAuthIssuerConsole` builds the admin console from. @public */
export interface AuthIssuerConsoleOptions<Bindings = Record<string, unknown>> {
  readonly routes: AuthIssuerAdminRoutes;
  /** The href maps the auth host's own pages are registered with. */
  readonly paths: AuthWebPaths;
  /** Built per request, since the store is built over a Worker binding. */
  readonly store: (c: AppContext<Bindings>) => AuthIssuerConsoleStore | Promise<AuthIssuerConsoleStore>;
  /** Draws the navigation bar's glyphs. */
  readonly icon: ForgeIcon<NavGlyph>;
}

/** What `createAuthIssuerAdminGuards` wires the admin pages' one guard group from: the `auth`, `enrollment`, `web` and `origin` options `createAuthGuards` takes. @public */
export interface AuthIssuerAdminGuardOptions<Bindings = Record<string, unknown>> {
  readonly routes: AuthIssuerAdminRoutes;
  readonly auth: Omit<
    AuthGuardOptions<Bindings>,
    "factors" | "stepUpPath" | "stepUpMaxAgeMs" | "clearsStepUp" | "medium" | "returnParam" | "onRefuse"
  >;
  /** The options `createAuthGuards` takes as `enrollment`. */
  readonly enrollment: Omit<AuthEnrollmentGuardOptions<Bindings>, "returnParam" | "onRefuse">;
  /** The `AuthWebOptions` the auth host's pages are registered with, whose `returnParam` the guards write the return-to under. */
  readonly web: Pick<AuthWebOptions<Bindings>, "returnParam">;
  /** Origin/Referer allowlist for every submission; forge cannot pick your origins. */
  readonly origin: NonNullable<MiddlewareGuardGroup<Bindings>["origin"]>;
  /** The limit every admin request spends. Forge picks no numbers. */
  readonly rateLimit: NonNullable<MiddlewareGuardGroup<Bindings>["rateLimit"]>;
  /** Answers the group's origin, rate-limit, CSRF and `require-admin` refusals and the auth guards' 503, declining with `undefined` to the chain's. */
  readonly onRefuse?: RefuseHook<Bindings> | undefined;
}

/** The glyphs the admin pages draw. @public */
export type AuthIssuerAdminIcon = ForgeIcon<"alert" | "chevron-down" | "chevron-right" | "key">;

/** What an admin page shows of a registered app: never its secret hashes or addresses. @public */
export interface AuthIssuerClientSummary {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly disabledAt: number | null;
  readonly access: AuthClientAccess;
  /** The roles the app knows, in the order listed; while empty, it accepts any role. */
  readonly roles: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** A registered app with who holds a grant on it and who is signed in to it now. @public */
export interface AuthIssuerCountedClient extends AuthIssuerClientSummary, AuthIssuerClientCounts {}

/** The fields of the address form, as typed: one address per line. @public */
export interface AuthIssuerClientEditFields {
  readonly redirectUris: string;
  readonly postLogoutUris: string;
}

/** The fields of the registration form, as typed. @public */
export interface AuthIssuerClientFields extends AuthIssuerClientEditFields {
  readonly name: string;
  readonly slug: string;
  readonly accessPolicy: string;
  readonly defaultRole: string;
}

/** A form field that was refused, by its field name, with what to do about it. @public */
export interface AuthIssuerFieldError {
  readonly field: string;
  readonly message: string;
}

/** A submission refused: the field it is about with the words for it, what was typed, and the status. @internal */
export interface AuthIssuerRefusedSubmission {
  readonly fieldError: AuthIssuerFieldError;
  readonly values: Readonly<Record<string, string>>;
  readonly status: number;
}

/** What the registered-apps listing renders. @public */
export interface AuthIssuerClientsViewProps {
  readonly clients: readonly AuthIssuerCountedClient[];
  readonly nextCursor: string | null;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** What the registration form renders. @public */
export interface AuthIssuerClientNewViewProps {
  readonly values: AuthIssuerClientFields;
  readonly fieldError: AuthIssuerFieldError | null;
  readonly csrfToken: string;
  readonly csrfHeader?: string | undefined;
  readonly csrfField?: string | undefined;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** What the page showing a fresh client secret, once, renders. @public */
export interface AuthIssuerClientSecretViewProps {
  readonly client: AuthIssuerClientSummary;
  readonly secret: string;
  /** Whether the secret replaced one, which keeps working until it is retired. */
  readonly rotated: boolean;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** One CSRF token per form on the app page, each minted for that form's own path. @public */
export interface AuthIssuerClientTokens {
  readonly uris: string;
  readonly rotate: string;
  readonly retire: string;
  readonly status: string;
  readonly access: string;
  readonly roles: string;
}

/** What one registered app's page renders. @public */
export interface AuthIssuerClientViewProps {
  readonly client: AuthIssuerCountedClient;
  /** The address lists as typed, kept across a refusal. */
  readonly values: AuthIssuerClientEditFields;
  /** Who may sign in, as typed, kept across a refusal. */
  readonly access: Pick<AuthIssuerClientFields, "accessPolicy" | "defaultRole">;
  /** The roles the app knows, one per line, as typed, kept across a refusal. */
  readonly roles: string;
  /** Whether a previous secret still works beside the current one, so it can be retired and no new one issued. */
  readonly previousSecretLive: boolean;
  readonly fieldError: AuthIssuerFieldError | null;
  readonly tokens: AuthIssuerClientTokens;
  readonly csrfHeader?: string | undefined;
  readonly csrfField?: string | undefined;
  /** The app's recorded changes, newest first, one page of them. */
  readonly history: readonly AuthIssuerClientHistoryEntry[];
  /** The last listed event's id when the page came back full, else `null`. */
  readonly historyCursor: string | null;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** One recorded change on an app's page, with the address of the administrator who made it and of the account a grant or a claim is about, each `null` once that account is gone or where there is none. @public */
export interface AuthIssuerClientHistoryEntry {
  readonly event: AuthClientEvent;
  readonly adminEmail: string | null;
  readonly userEmail: string | null;
}

/** One grant on an app, with the address of the account holding it, or `null` once that account is gone. @public */
export interface AuthIssuerMember {
  readonly grant: AuthClientGrant;
  readonly email: string | null;
}

/** One pending invitation to an app, with the address of the administrator who made it, or `null` once that account is gone or where none did. @public */
export interface AuthIssuerPendingInvitation {
  readonly invitation: AuthClientInvitation;
  readonly adminEmail: string | null;
}

/** What an app's member listing renders. @public */
export interface AuthIssuerMembersViewProps {
  readonly client: AuthIssuerClientSummary;
  readonly members: readonly AuthIssuerMember[];
  readonly nextCursor: string | null;
  /** The app's live invitations, newest first, one page of them. */
  readonly invitations: readonly AuthIssuerPendingInvitation[];
  readonly invitationsCursor: string | null;
  readonly email: string;
  /** The role the add-a-member form offers, as typed. */
  readonly grantRole: string;
  readonly fieldError: AuthIssuerFieldError | null;
  /** The app the last write invited an account with an unverified address to, or `null` when it invited none. */
  readonly invitedTo: string | null;
  readonly csrfToken: string;
  readonly cancelToken: string;
  readonly csrfHeader?: string | undefined;
  readonly csrfField?: string | undefined;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** One app as one account's access page lists it: the grant the account holds, or `null`. @public */
export interface AuthIssuerUserGrantRow {
  readonly client: AuthIssuerClientSummary;
  readonly grant: AuthClientGrant | null;
}

/** What one account's access page renders. @public */
export interface AuthIssuerUserGrantsViewProps {
  readonly user: { readonly id: string; readonly email: string };
  readonly rows: readonly AuthIssuerUserGrantRow[];
  readonly error: string | null;
  /** The app the last write invited the account to because its address is unverified, or `null` when it invited it to none. */
  readonly invitedTo: string | null;
  readonly putToken: string;
  readonly revokeToken: string;
  readonly csrfHeader?: string | undefined;
  readonly csrfField?: string | undefined;
  readonly paths: AuthAdminPaths;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** What an activity entry records: an account's security event, a change to an app or its access, or a deleted account. @public */
export type AuthIssuerActivityAction = AuthSecurityEventType | AuthClientEventAction | "account-deleted";

/** An account an activity entry names, its `email` `null` once the account is gone. @public */
export interface AuthIssuerActivityAccount {
  readonly id: string;
  readonly email: string | null;
}

/** One line of the activity log. @public */
export interface AuthIssuerActivityEntry {
  readonly id: string;
  readonly at: number;
  readonly action: AuthIssuerActivityAction;
  readonly factorKind: AuthFactorKind | null;
  /** The app the entry is about, or `null` where it is about an account alone. */
  readonly app: { readonly id: string; readonly name: string } | null;
  /** The account the entry is about, or `null` where it is about an app alone. */
  readonly account: AuthIssuerActivityAccount | null;
  /** The administrator who acted, or `null` where none did. */
  readonly admin: AuthIssuerActivityAccount | null;
}

/** What the overview renders. @public */
export interface AuthIssuerOverviewViewProps {
  readonly overview: AuthIssuerOverview;
  /** The latest changes administrators made, newest first. */
  readonly latest: readonly AuthIssuerActivityEntry[];
  /** Whether the user listing narrows by `?filter=`, which it does only under the console. */
  readonly filtersUsers: boolean;
  readonly paths: AuthAdminPaths;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** One live session on the session listing. @public */
export interface AuthIssuerSessionRow {
  readonly session: AuthIssuerSession;
  /** The names of the apps signed in to under the session. */
  readonly apps: readonly string[];
  /** Where the form ending the session posts, or `null` on the administrator's own. */
  readonly revoke: { readonly path: string; readonly csrfToken: string } | null;
}

/** What the session listing renders. @public */
export interface AuthIssuerSessionsViewProps {
  readonly rows: readonly AuthIssuerSessionRow[];
  /** The apps the listing can be narrowed to. */
  readonly apps: readonly AuthIssuerClientSummary[];
  /** The app it is narrowed to, or `null` for every session. */
  readonly app: AuthIssuerClientSummary | null;
  readonly nextCursor: string | null;
  readonly ownSessionsPath: string;
  readonly csrfHeader?: string | undefined;
  readonly csrfField?: string | undefined;
  readonly paths: AuthAdminPaths;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** Which log the activity page shows; each is paged on its own. @public */
export type AuthIssuerActivityLog = "accounts" | "apps" | "deletions";

/** What the activity page renders. @public */
export interface AuthIssuerActivityViewProps {
  readonly log: AuthIssuerActivityLog;
  /** Whether only what administrators did is shown. */
  readonly byAdmin: boolean;
  readonly entries: readonly AuthIssuerActivityEntry[];
  readonly nextCursor: string | null;
  readonly paths: AuthAdminPaths;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** The props each admin page's view receives — what a `views` override is held to. @public */
export interface AuthIssuerAdminViewProps {
  readonly overview: AuthIssuerOverviewViewProps;
  readonly sessions: AuthIssuerSessionsViewProps;
  readonly activity: AuthIssuerActivityViewProps;
  readonly clients: AuthIssuerClientsViewProps;
  readonly clientNew: AuthIssuerClientNewViewProps;
  readonly clientSecret: AuthIssuerClientSecretViewProps;
  readonly client: AuthIssuerClientViewProps;
  readonly members: AuthIssuerMembersViewProps;
  readonly userGrants: AuthIssuerUserGrantsViewProps;
}

/** Per-page markup a consumer may replace on the admin pages; an entry receives exactly the props forge's own view does. @public */
export type AuthIssuerAdminViews = { readonly [Name in keyof AuthIssuerAdminViewProps]?: FC<AuthIssuerAdminViewProps[Name]> };
