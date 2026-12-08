import type { Forge } from "../../app/forge-app";
import { resolveAuthRelyingSettings } from "./settings";
import { createAuthRelyingCallbackAction, createAuthRelyingSigninActions } from "./signin";
import { createAuthRelyingSignoutAction } from "./signout";
import type { AuthRelyingRouteOptions, AuthRelyingRoutes } from "./types";

/** Mounts the sign-in, callback, step-up and sign-out on `app`, checking `options` once here; `createAuthRelyingGuards` guards them. @public */
export function registerAuthRelying<Bindings extends object>(
  app: Forge<Bindings>,
  routes: AuthRelyingRoutes,
  options: AuthRelyingRouteOptions<Bindings>,
): void {
  const settings = resolveAuthRelyingSettings(options, routes);
  app.map(routes, {
    actions: {
      ...createAuthRelyingSigninActions(settings),
      callback: createAuthRelyingCallbackAction(settings),
      signout: createAuthRelyingSignoutAction(settings),
    },
  });
}
