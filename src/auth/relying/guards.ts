import type { MiddlewareGuardGroup } from "../../app/types";
import { AUTH_SESSION_MAX_MS } from "../config";
import { createAuthFormShape } from "../web/guards";
import type { AuthRelyingGuardOptions } from "./types";

// The sign-ins, sign-ups, callback and step-ups are navigations that change nothing until the auth host answers,
// and the callback arrives from the auth host's site, so the origin check guards the sign-out alone.
/** The contribution guarding an app's central-mode routes: the sign-ins, sign-ups, callback and step-ups behind the per-IP limit, and the sign-out behind the form-encoding check (415 otherwise), the origin check, CSRF and the limit, with the issuer origin added to every page's `form-action`. @public */
export function createAuthRelyingGuards<Bindings = Record<string, unknown>>(
  options: AuthRelyingGuardOptions<Bindings>,
): { readonly guards: readonly MiddlewareGuardGroup<Bindings>[]; readonly sessionMaxAgeAtLeastMs: number; readonly formAction: readonly string[] } {
  const { routes, rateLimit } = options;
  const refuse = options.onRefuse === undefined ? {} : { onRefuse: options.onRefuse };
  const navigations = [routes.signin.pattern.source, routes.signup.pattern.source, routes.callback.pattern.source, routes.stepUp.pattern.source];
  return {
    guards: [
      { paths: navigations, rateLimit, ...refuse },
      {
        paths: [routes.signout.pattern.source],
        shape: createAuthFormShape(),
        origin: options.origin,
        rateLimit,
        csrfCovers: [routes.signout.href()],
        ...refuse,
      },
    ],
    // A parent session lives at most this long, so a shorter cookie would sign the visitor out of the app first.
    sessionMaxAgeAtLeastMs: AUTH_SESSION_MAX_MS,
    formAction: [options.services.issuer],
  };
}
