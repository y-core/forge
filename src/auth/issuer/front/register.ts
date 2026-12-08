import type { Forge } from "../../../app/forge-app";
import { createAuthorizeAction } from "./authorize";
import { createIssuerSignoutActions } from "./signout";
import type { AuthIssuerOptions, AuthIssuerRoutes } from "./types";

// One `app.map` per guard group `createAuthIssuerGuards` cuts, as `registerAuth` maps one per group of its table.
/** Mounts `/authorize` and the global sign-out on `app`; `createAuthIssuerGuards` guards them. @public */
export function registerAuthIssuer<Bindings extends object>(
  app: Forge<Bindings>,
  routes: AuthIssuerRoutes,
  options: AuthIssuerOptions<Bindings>,
): void {
  app.map(routes, { actions: { authorize: createAuthorizeAction(options, routes.signout.show.href()) } });
  app.map(routes.signout, { actions: createIssuerSignoutActions(options, routes) });
}
