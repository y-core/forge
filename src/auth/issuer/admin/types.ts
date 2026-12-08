import type { MiddlewareGuardGroup } from "../../../app/types";
import type { AppContext, RefuseHook } from "../../../context/types";
import type { ForgeIcon } from "../../../ui/core/types";
import type { AuthEnrollmentGuardOptions, AuthGuardOptions, AuthWebOptions } from "../../web/types";
import type { AuthClient, AuthClientGrant, AuthClientGrantStore, AuthClientStore } from "../types";
import type { defineAuthIssuerAdminRoutes } from "./routes";

/** The route map `defineAuthIssuerAdminRoutes` builds. @public */
export type AuthIssuerAdminRoutes = ReturnType<typeof defineAuthIssuerAdminRoutes<string>>;

/** The issuer stores the admin pages read and write on one request. @public */
export interface AuthIssuerAdminStores {
  readonly clients: AuthClientStore;
  readonly grants: AuthClientGrantStore;
}

/** What `registerAuthIssuerAdmin` mounts the app and access pages with. @public */
export interface AuthIssuerAdminOptions<Bindings = Record<string, unknown>> {
  /** The options the auth host's own pages are registered with: its services, paths, icon and clock. */
  readonly auth: AuthWebOptions<Bindings>;
  /** Built per request, since the stores are built over a Worker binding. */
  readonly stores: (c: AppContext<Bindings>) => AuthIssuerAdminStores | Promise<AuthIssuerAdminStores>;
}

/** What `createAuthIssuerAdminGuards` wires the admin pages' one guard group from: the `auth`, `enrollment`, `web` and `origin` options `createAuthGuards` takes. @public */
export interface AuthIssuerAdminGuardOptions<Bindings = Record<string, unknown>> {
  readonly routes: AuthIssuerAdminRoutes;
  readonly auth: Omit<AuthGuardOptions<Bindings>, "factors" | "stepUpPath" | "stepUpMaxAgeMs" | "clearsStepUp" | "medium" | "returnParam">;
  /** The options `createAuthGuards` takes as `enrollment`. */
  readonly enrollment: Omit<AuthEnrollmentGuardOptions<Bindings>, "returnParam">;
  /** The `AuthWebOptions` the auth host's pages are registered with, whose `returnParam` the guards write the return-to under. */
  readonly web: Pick<AuthWebOptions<Bindings>, "returnParam">;
  /** Origin/Referer allowlist for every submission; forge cannot pick your origins. */
  readonly origin: NonNullable<MiddlewareGuardGroup<Bindings>["origin"]>;
  /** The limit every admin request spends. Forge picks no numbers. */
  readonly rateLimit: NonNullable<MiddlewareGuardGroup<Bindings>["rateLimit"]>;
  /** Answers the group's origin, rate-limit, CSRF and `require-admin` refusals, declining with `undefined` to the chain's. */
  readonly onRefuse?: RefuseHook<Bindings> | undefined;
}

/** The glyphs the admin pages draw. @internal */
export type AuthIssuerAdminIcon = ForgeIcon<"alert" | "chevron-right" | "key">;

/** The fields of the registration and address forms, as typed. @internal */
export interface AuthIssuerClientFields {
  readonly name: string;
  readonly slug: string;
  readonly redirectUris: string;
  readonly postLogoutUris: string;
}

/** A form field that was refused, by its field name, with what to do about it. @internal */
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

/** What the registered-apps listing renders. @internal */
export interface AuthIssuerClientsViewProps {
  readonly clients: readonly AuthClient[];
  readonly nextCursor: string | null;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** What the registration form renders. @internal */
export interface AuthIssuerClientNewViewProps {
  readonly values: AuthIssuerClientFields;
  readonly fieldError: AuthIssuerFieldError | null;
  readonly csrfToken: string;
  readonly csrfHeader?: string | undefined;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** What the page showing a fresh client secret, once, renders. @internal */
export interface AuthIssuerClientSecretViewProps {
  readonly client: AuthClient;
  readonly secret: string;
  /** Whether the secret replaced one, which keeps working until it is retired. */
  readonly rotated: boolean;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** One CSRF token per form on the app page, each minted for that form's own path. @internal */
export interface AuthIssuerClientTokens {
  readonly uris: string;
  readonly rotate: string;
  readonly retire: string;
  readonly status: string;
}

/** What one registered app's page renders. @internal */
export interface AuthIssuerClientViewProps {
  readonly client: AuthClient;
  /** The address lists as typed, kept across a refusal. */
  readonly uris: Pick<AuthIssuerClientFields, "redirectUris" | "postLogoutUris">;
  readonly fieldError: AuthIssuerFieldError | null;
  readonly tokens: AuthIssuerClientTokens;
  readonly csrfHeader?: string | undefined;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** One grant on an app, with the address of the account holding it, or `null` once that account is gone. @internal */
export interface AuthIssuerMember {
  readonly grant: AuthClientGrant;
  readonly email: string | null;
}

/** What an app's member listing renders. @internal */
export interface AuthIssuerMembersViewProps {
  readonly client: AuthClient;
  readonly members: readonly AuthIssuerMember[];
  readonly nextCursor: string | null;
  readonly email: string;
  /** The role the add-a-member form offers, as typed. */
  readonly grantRole: string;
  readonly fieldError: AuthIssuerFieldError | null;
  readonly csrfToken: string;
  readonly csrfHeader?: string | undefined;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}

/** One app as one account's access page lists it: the grant the account holds, or `null`. @internal */
export interface AuthIssuerUserGrantRow {
  readonly client: AuthClient;
  readonly grant: AuthClientGrant | null;
}

/** What one account's access page renders. @internal */
export interface AuthIssuerUserGrantsViewProps {
  readonly user: { readonly id: string; readonly email: string };
  readonly rows: readonly AuthIssuerUserGrantRow[];
  readonly error: string | null;
  readonly putToken: string;
  readonly revokeToken: string;
  readonly csrfHeader?: string | undefined;
  readonly routes: AuthIssuerAdminRoutes;
  readonly icon: AuthIssuerAdminIcon;
}
