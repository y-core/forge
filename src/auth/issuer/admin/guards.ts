import { Route } from "@remix-run/fetch-router/routes";
import type { RouteMap } from "@remix-run/fetch-router/routes";

import type { MiddlewareGuardGroup } from "../../../app/types";
import { createAuthFormShape, createAuthGuardMiddleware, listRouteForms } from "../../web/guards";
import { AUTH_ROUTE_GROUPS } from "../../web/routes";
import type { AuthRouteGroup } from "../../web/types";
import type { AuthIssuerAdminGuardOptions } from "./types";

function leaves(routeMap: RouteMap): Route[] {
  return Object.values(routeMap).flatMap((value) => (value instanceof Route ? [value] : leaves(value)));
}

function findAdminUsersGroup(): AuthRouteGroup {
  const group = AUTH_ROUTE_GROUPS.find((each) => each.path.join(".") === "admin.users");
  if (group === undefined) throw new Error("createAuthIssuerAdminGuards: `AUTH_ROUTE_GROUPS` holds no `admin.users` group to take the stack from.");
  return group;
}

/** The contribution guarding every page of the issuer's admin map with the `admin.users` group's guards, in its order, the origin check and the limit, on every route. @public */
export function createAuthIssuerAdminGuards<Bindings = Record<string, unknown>>(
  options: AuthIssuerAdminGuardOptions<Bindings>,
): { readonly guards: readonly MiddlewareGuardGroup<Bindings>[]; readonly sessionMaxAgeAtLeastMs: number } {
  const all = leaves(options.routes);
  const source = findAdminUsersGroup();
  const guards = source.guards.map((name) => createAuthGuardMiddleware<Bindings>(name, options, source));
  const paths = [...new Set(all.map((leaf) => leaf.pattern.source))];
  const group: MiddlewareGuardGroup<Bindings> = {
    paths,
    shape: createAuthFormShape(),
    origin: options.origin,
    rateLimit: options.rateLimit,
    guards,
    csrfCovers: listRouteForms(options.routes),
    ...(options.onRefuse === undefined ? {} : { onRefuse: options.onRefuse }),
  };
  return { guards: [group], sessionMaxAgeAtLeastMs: options.auth.services.absoluteLifetimeMs };
}
