import type { MiddlewareGuardGroup } from "../../../app/types";
import type { AppContext, RefuseHook } from "../../../context/types";
import type { AuthEnrollmentGuardOptions, AuthGuardOptions, AuthWebOptions } from "../../web/types";
import type { AuthClientGrantStore, AuthClientStore, AuthCodeStore } from "../types";
import type { defineAuthIssuerRoutes } from "./routes";

/** The route map `defineAuthIssuerRoutes` builds. @public */
export type AuthIssuerRoutes = ReturnType<typeof defineAuthIssuerRoutes<string>>;

/** The issuer stores the front channel reads and writes on one request. @public */
export interface AuthIssuerStores {
  readonly clients: Pick<AuthClientStore, "findById">;
  readonly grants: Pick<AuthClientGrantStore, "find">;
  readonly codes: Pick<AuthCodeStore, "put">;
}

/** What `registerAuthIssuer` mounts `/authorize` and the global sign-out with. @public */
export interface AuthIssuerOptions<Bindings = Record<string, unknown>> {
  /** The options the auth host's own pages are registered with: its services, paths, views, clock and sign-out behavior. */
  readonly auth: AuthWebOptions<Bindings>;
  /** Built per request, since the stores are built over a Worker binding. */
  readonly stores: (c: AppContext<Bindings>) => AuthIssuerStores | Promise<AuthIssuerStores>;
}

/** Why a front-channel request was refused on the auth host's own page rather than sent back to an app. @internal */
export type AuthIssuerRefusal = "malformed" | "unknown-client" | "unregistered-redirect" | "unregistered-post-logout";

/** What the page a refused front-channel request lands on renders. @internal */
export interface AuthIssuerRefusedViewProps {
  readonly refusal: AuthIssuerRefusal;
}

/** What the page a signed-in visitor holding no grant for the client lands on renders. @internal */
export interface AuthIssuerDeniedViewProps {
  readonly clientName: string;
  readonly email: string;
  /** The auth host's sign-out page, for a visitor signed in to the wrong account. */
  readonly signoutPath: string;
}

/** What `createAuthIssuerGuards` wires the front channel's middleware groups from. @public */
export interface AuthIssuerGuardOptions<Bindings = Record<string, unknown>> {
  readonly routes: AuthIssuerRoutes;
  /** The `requireAuth` options the auth host's own signed-in pages are guarded with, so `/authorize` signs a visitor in through the same flow. */
  readonly auth: Omit<AuthGuardOptions<Bindings>, "factors" | "stepUpPath" | "stepUpMaxAgeMs" | "clearsStepUp" | "medium" | "returnParam">;
  /** The options `createAuthGuards` takes as `enrollment`. */
  readonly enrollment: Omit<AuthEnrollmentGuardOptions<Bindings>, "returnParam">;
  /** The `AuthWebOptions` the auth host's pages are registered with, whose `returnParam` the guards write the return-to under. */
  readonly web: Pick<AuthWebOptions<Bindings>, "returnParam">;
  /** Origin/Referer allowlist for the sign-out submission; forge cannot pick your origins. */
  readonly origin: NonNullable<MiddlewareGuardGroup<Bindings>["origin"]>;
  /** The limit every front-channel request spends, keyed by the client IP unless it names a `key` of its own. Forge picks no numbers. */
  readonly rateLimit: NonNullable<MiddlewareGuardGroup<Bindings>["rateLimit"]>;
  /** Answers the groups' origin, rate-limit and CSRF refusals, declining with `undefined` to the chain's. */
  readonly onRefuse?: RefuseHook<Bindings> | undefined;
}
