import type { Middleware } from "@remix-run/fetch-router";

import type { MiddlewareGuardGroup } from "../../../app/types";
import { admitAuthSilently, createAuthFormShape, deriveEnrollmentOptions, requireAuth, requireEnrollment, webReturnParam } from "../../web/guards";
import type { AuthIssuerGuardOptions } from "./types";

const PROMPT_PARAM = "prompt";

function promptsSignup(url: URL): boolean {
  return url.searchParams.get(PROMPT_PARAM) === "create";
}

function promptsNone(url: URL): boolean {
  // `none` beside another value or in a repeated parameter counts too: the handler refuses that request, and until then it may show no page.
  return url.searchParams.getAll(PROMPT_PARAM).some((value) => value.split(" ").includes("none"));
}

function when(asks: (url: URL) => boolean, then: Middleware, otherwise: Middleware): Middleware {
  return (context, next) => (asks(context.url) ? then(context, next) : otherwise(context, next));
}

const passOn: Middleware = (_context, next) => next();

// Sign-out carries no `require-auth`: an app sends a browser there whether or not the auth host
// still holds its session, and a sign-in demanded first would be a detour to sign out.
/** The contribution guarding the front channel: `/authorize` behind `requireAuth`, which sends an anonymous visitor to sign-up instead when `prompt` is `create`, and `requireEnrollment`, neither redirecting anyone for `prompt=none`, the sign-out pair behind the origin check, and both behind the per-IP limit. @public */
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
  const authorizeEnrollment = { ...deriveEnrollmentOptions(options), medium, ...refuse } as const;
  const signoutPaths = [...new Set([routes.signout.show.pattern.source, routes.signout.submit.pattern.source])];
  return {
    guards: [
      {
        paths: [routes.authorize.pattern.source],
        rateLimit,
        guards: [
          when(
            promptsNone,
            admitAuthSilently<Bindings>({ ...authorizeEnrollment, ...authorizeAuth }),
            when(
              promptsSignup,
              requireAuth<Bindings>({ ...authorizeAuth, signinPath: options.web.paths.auth.signup() }),
              requireAuth<Bindings>(authorizeAuth),
            ),
          ),
          when(promptsNone, passOn, requireEnrollment<Bindings>(authorizeEnrollment)),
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
