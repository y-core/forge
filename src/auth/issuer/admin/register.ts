import type { Forge } from "../../../app/forge-app";
import { createAuthIssuerClientActions } from "./clients";
import { createAuthIssuerFleetActions } from "./fleet";
import { createAuthIssuerGrantActions } from "./grants";
import type { AuthIssuerAdminOptions, AuthIssuerAdminRoutes } from "./types";

/** Mounts the overview, session, activity, app and access pages on `app`; `createAuthIssuerAdminGuards` guards them. @public */
export function registerAuthIssuerAdmin<Bindings extends object>(
  app: Forge<Bindings>,
  routes: AuthIssuerAdminRoutes,
  options: AuthIssuerAdminOptions<Bindings>,
): void {
  const { members, addMember, cancelInvitation, ...grants } = createAuthIssuerGrantActions(options, routes);
  app.map(routes, { actions: createAuthIssuerFleetActions(options, routes) });
  app.map(routes.clients, { actions: { ...createAuthIssuerClientActions(options, routes), members, addMember, cancelInvitation } });
  app.map(routes.grants, { actions: grants });
}
