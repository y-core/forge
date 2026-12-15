import type { MiddlewareGuardGroup } from "../../../app/types";
import type { AppContext, RefuseHook } from "../../../context/types";
import type { Logger } from "../../../logging/types";
import type { FC } from "../../../render/jsx/types";
import type { AuthEnrollmentGuardOptions, AuthGuardOptions, AuthPerRequest, AuthWebOptions } from "../../web/types";
import type { AuthBrand, AuthReturnLink } from "../../web/views/types";
import type { AuthClientGrantStore, AuthClientStore, AuthCodeStore } from "../types";
import type { defineAuthIssuerRoutes } from "./routes";

/** The route map `defineAuthIssuerRoutes` builds. @public */
export type AuthIssuerRoutes = ReturnType<typeof defineAuthIssuerRoutes<string>>;

/** The issuer stores the front channel reads and writes on one request. @public */
export interface AuthIssuerStores {
  readonly clients: Pick<AuthClientStore, "findById">;
  readonly grants: Pick<AuthClientGrantStore, "find" | "grantOpenDefault">;
  readonly codes: Pick<AuthCodeStore, "put">;
}

/** What `registerAuthIssuer` mounts `/authorize` and the global sign-out with. @public */
export interface AuthIssuerOptions<Bindings = Record<string, unknown>> {
  /** The options the auth host's own pages are registered with: its services, paths, views, clock and sign-out behavior. */
  readonly auth: AuthWebOptions<Bindings>;
  /** Built per request, since the stores are built over a Worker binding. */
  readonly stores: (c: AppContext<Bindings>) => AuthIssuerStores | Promise<AuthIssuerStores>;
  /** Markup a consumer replaces page by page; an entry receives exactly the props forge's own view does, and forge keeps the status and headers. */
  readonly views?: AuthIssuerViews | undefined;
  /** The auth host's public https origin, sent as `iss` on every code redirect. Defaults to the request's origin. */
  readonly publicOrigin?: AuthPerRequest<Bindings, string> | undefined;
}

/** What `createAuthIssuerJourney` resolves a sign-in journey's return-to against. @public */
export interface AuthIssuerJourneyOptions<Bindings = Record<string, unknown>> {
  /** The issuer's route map, whose `authorize` path is the only return-to resolved. */
  readonly routes: AuthIssuerRoutes;
  /** The stores `registerAuthIssuer` is given; only `clients.findById` is read. */
  readonly stores: (c: AppContext<Bindings>) => AuthIssuerStores | Promise<AuthIssuerStores>;
  /** Where a failed client read is logged. Defaults to a logger named `auth/issuer`. */
  readonly logger?: ((c: AppContext<Bindings>) => Logger) | undefined;
}

/** Why a front-channel request was refused on the auth host's own page rather than sent back to an app. @public */
export type AuthIssuerRefusal = "malformed" | "unknown-client" | "unregistered-redirect" | "unregistered-post-logout";

/** What the page a refused front-channel request lands on renders. @public */
export interface AuthIssuerRefusedViewProps {
  readonly refusal: AuthIssuerRefusal;
  /** `AuthWebOptions.brand`, which the top bar draws. */
  readonly brand?: AuthBrand | undefined;
}

/** What the page a signed-in visitor holding no grant for the client lands on renders. @public */
export interface AuthIssuerDeniedViewProps {
  readonly clientName: string;
  readonly email: string;
  /** The auth host's sign-out page, for a visitor signed in to the wrong account. */
  readonly signoutPath: string;
  /** The link back to the app, at the origin of its first registered redirect URI, or null when that is not an https origin. */
  readonly returnTo: AuthReturnLink | null;
  /** `AuthWebOptions.brand`, which the top bar draws. */
  readonly brand?: AuthBrand | undefined;
}

/** The props each front-channel page's view receives — what a `views` override is held to. @public */
export interface AuthIssuerViewProps {
  readonly refused: AuthIssuerRefusedViewProps;
  readonly denied: AuthIssuerDeniedViewProps;
}

/** Per-page markup a consumer may replace on the front channel; an entry receives exactly the props forge's own view does. @public */
export type AuthIssuerViews = { readonly [Name in keyof AuthIssuerViewProps]?: FC<AuthIssuerViewProps[Name]> };

/** What `createAuthIssuerGuards` wires the front channel's middleware groups from. @public */
export interface AuthIssuerGuardOptions<Bindings = Record<string, unknown>> {
  readonly routes: AuthIssuerRoutes;
  /** The `requireAuth` options the auth host's own signed-in pages are guarded with, so `/authorize` signs a visitor in through the same flow. */
  readonly auth: Omit<
    AuthGuardOptions<Bindings>,
    "factors" | "stepUpPath" | "stepUpMaxAgeMs" | "clearsStepUp" | "medium" | "returnParam" | "onRefuse"
  >;
  /** The options `createAuthGuards` takes as `enrollment`. */
  readonly enrollment: Omit<AuthEnrollmentGuardOptions<Bindings>, "returnParam" | "onRefuse">;
  /** The `AuthWebOptions` the auth host's pages are registered with, whose `returnParam` the guards write the return-to under and whose sign-up page a `prompt=create` sends an anonymous visitor to. */
  readonly web: Pick<AuthWebOptions<Bindings>, "returnParam" | "paths">;
  /** Origin/Referer allowlist for the sign-out submission; forge cannot pick your origins. */
  readonly origin: NonNullable<MiddlewareGuardGroup<Bindings>["origin"]>;
  /** The limit every front-channel request spends, keyed by the client IP unless it names a `key` of its own. Forge picks no numbers. */
  readonly rateLimit: NonNullable<MiddlewareGuardGroup<Bindings>["rateLimit"]>;
  /** Answers the groups' origin, rate-limit and CSRF refusals and the auth guards' 503, declining with `undefined` to the chain's. */
  readonly onRefuse?: RefuseHook<Bindings> | undefined;
}
