import { Route } from "@remix-run/fetch-router/routes";
import type { RouteMap } from "@remix-run/fetch-router/routes";

import type { MiddlewareGuardGroup } from "../../../app/types";
import { deriveEnrollmentOptions, requireAdmin, requireAuth, requireEnrollment, requireFreshStepUp, webReturnParam } from "../../web/guards";
import type { AuthEnrollmentGuardOptions } from "../../web/types";
import type { AuthIssuerAdminGuardOptions } from "./types";

function leaves(routeMap: RouteMap): Route[] {
  return Object.values(routeMap).flatMap((value) => (value instanceof Route ? [value] : leaves(value)));
}

// The stack and its order are the `admin.users` group's in `AUTH_ROUTE_GROUPS`, so an app's secret
// and a user's access are held to exactly what an account's role is.
/** The contribution guarding the app and access pages: `requireAuth`, `requireEnrollment`, `requireAdmin` and `requireFreshStepUp`, the origin check and the limit, on every route. @public */
export function createAuthIssuerAdminGuards<Bindings = Record<string, unknown>>(
  options: AuthIssuerAdminGuardOptions<Bindings>,
): { readonly guards: readonly MiddlewareGuardGroup<Bindings>[]; readonly sessionMaxAgeAtLeastMs: number } {
  const { routes, enrollment } = options;
  const all = leaves(routes);
  const medium = "html";
  const enrollmentGuard: AuthEnrollmentGuardOptions<Bindings> = { ...deriveEnrollmentOptions(options), medium };
  const guards = [
    requireAuth<Bindings>({
      ...options.auth,
      ...webReturnParam(options.web),
      factors: enrollment.factors,
      stepUpPath: enrollment.stepUpPath,
      ...(enrollment.stepUpMaxAgeMs === undefined ? {} : { stepUpMaxAgeMs: enrollment.stepUpMaxAgeMs }),
      medium,
    }),
    requireEnrollment<Bindings>(enrollmentGuard),
    requireAdmin<Bindings>({ onRefuse: options.onRefuse }),
    requireFreshStepUp<Bindings>(enrollmentGuard),
  ];
  const paths = [...new Set(all.map((leaf) => leaf.pattern.source))];
  const group: MiddlewareGuardGroup<Bindings> = {
    paths,
    origin: options.origin,
    rateLimit: options.rateLimit,
    guards,
    csrfCovers: paths.map((path) => path.replaceAll(/:(\w+)/g, "$1")),
    ...(options.onRefuse === undefined ? {} : { onRefuse: options.onRefuse }),
  };
  return { guards: [group], sessionMaxAgeAtLeastMs: options.auth.services.absoluteLifetimeMs };
}
