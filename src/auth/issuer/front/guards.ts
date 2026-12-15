import type { Middleware } from "@remix-run/fetch-router";

import type { MiddlewareGuardGroup } from "../../../app/types";
import { createAuthFormShape, deriveEnrollmentOptions, requireAuth, requireEnrollment, webReturnParam } from "../../web/guards";
import type { AuthIssuerGuardOptions } from "./types";

const PROMPT_PARAM = "prompt";

function promptsSignup(url: URL): boolean {
  // OpenID Connect "Initiating User Registration": `prompt` is a space-delimited list, and `create` in it asks for sign-up.
  return (url.searchParams.get(PROMPT_PARAM) ?? "").split(" ").includes("create");
}

function requireAuthOrSignup(signin: Middleware, signup: Middleware): Middleware {
  return (context, next) => (promptsSignup(context.url) ? signup(context, next) : signin(context, next));
}

// Sign-out carries no `require-auth`: an app sends a browser there whether or not the auth host
// still holds its session, and a sign-in demanded first would be a detour to sign out.
/** The contribution guarding the front channel: `/authorize` behind `requireAuth`, which sends an anonymous visitor to sign-up instead when `prompt` lists `create`, and `requireEnrollment`, the sign-out pair behind the origin check, and both behind the per-IP limit. @public */
export function createAuthIssuerGuards<Bindings = Record<string, unknown>>(
  options: AuthIssuerGuardOptions<Bindings>,
): { readonly guards: readonly MiddlewareGuardGroup<Bindings>[]; readonly sessionMaxAgeAtLeastMs: number } {
  const { routes, rateLimit, enrollment } = options;
  const medium = "html";
  const refuse = options.onRefuse === undefined ? {} : { onRefuse: options.onRefuse };
  const authorizeAuth = {
    ...options.auth,
    ...webReturnParam(options.web),
    factors: enrollment.factors,
    stepUpPath: enrollment.stepUpPath,
    ...(enrollment.stepUpMaxAgeMs === undefined ? {} : { stepUpMaxAgeMs: enrollment.stepUpMaxAgeMs }),
    medium,
    ...refuse,
  } as const;
  const signoutPaths = [...new Set([routes.signout.show.pattern.source, routes.signout.submit.pattern.source])];
  return {
    guards: [
      {
        paths: [routes.authorize.pattern.source],
        rateLimit,
        guards: [
          requireAuthOrSignup(
            requireAuth<Bindings>(authorizeAuth),
            requireAuth<Bindings>({ ...authorizeAuth, signinPath: options.web.paths.auth.signup() }),
          ),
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
