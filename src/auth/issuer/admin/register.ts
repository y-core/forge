import type { Forge } from "../../../app/forge-app";
import { createAuthIssuerClientActions } from "./clients";
import { createAuthIssuerGrantActions } from "./grants";
import type { AuthIssuerAdminOptions, AuthIssuerAdminRoutes } from "./types";

/** Mounts the app pages and the access pages on `app`; `createAuthIssuerAdminGuards` guards them. @public */
export function registerAuthIssuerAdmin<Bindings extends object>(
  app: Forge<Bindings>,
  routes: AuthIssuerAdminRoutes,
  options: AuthIssuerAdminOptions<Bindings>,
): void {
  const { members, addMember, ...grants } = createAuthIssuerGrantActions(options, routes);
  app.map(routes.clients, { actions: { ...createAuthIssuerClientActions(options, routes), members, addMember } });
  app.map(routes.grants, { actions: grants });
}
