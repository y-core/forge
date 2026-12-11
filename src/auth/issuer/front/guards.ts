import type { MiddlewareGuardGroup } from "../../../app/types";
import { createAuthFormShape, deriveEnrollmentOptions, requireAuth, requireEnrollment, webReturnParam } from "../../web/guards";
import type { AuthIssuerGuardOptions } from "./types";

// Sign-out carries no `require-auth`: an app sends a browser there whether or not the auth host
// still holds its session, and a sign-in demanded first would be a detour to sign out.
/** The contribution guarding the front channel: `/authorize` behind `requireAuth` and `requireEnrollment`, the sign-out pair behind the origin check, and both behind the per-IP limit. @public */
export function createAuthIssuerGuards<Bindings = Record<string, unknown>>(
  options: AuthIssuerGuardOptions<Bindings>,
): { readonly guards: readonly MiddlewareGuardGroup<Bindings>[]; readonly sessionMaxAgeAtLeastMs: number } {
  const { routes, rateLimit, enrollment } = options;
  const medium = "html";
  const refuse = options.onRefuse === undefined ? {} : { onRefuse: options.onRefuse };
  const signoutPaths = [...new Set([routes.signout.show.pattern.source, routes.signout.submit.pattern.source])];
  return {
    guards: [
      {
        paths: [routes.authorize.pattern.source],
        rateLimit,
        guards: [
          requireAuth<Bindings>({
            ...options.auth,
            ...webReturnParam(options.web),
            factors: enrollment.factors,
            stepUpPath: enrollment.stepUpPath,
            ...(enrollment.stepUpMaxAgeMs === undefined ? {} : { stepUpMaxAgeMs: enrollment.stepUpMaxAgeMs }),
            medium,
            ...refuse,
          }),
          requireEnrollment<Bindings>({ ...deriveEnrollmentOptions(options), medium, ...refuse }),
        ],
        ...refuse,
      },
      {
        paths: signoutPaths,
        shape: createAuthFormShape(),
        origin: options.origin,
        rateLimit,
        csrfCovers: [routes.signout.submit.href()],
        ...refuse,
      },
    ],
    sessionMaxAgeAtLeastMs: options.auth.services.absoluteLifetimeMs,
  };
}
