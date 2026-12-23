import { Route } from "@remix-run/fetch-router/routes";
import type { RouteMap } from "@remix-run/fetch-router/routes";

import type { AuthFactorKind } from "../types";
import type { AuthEnrollmentPaths, AuthEntryPaths, AuthPathMap } from "./types";

// When the control was pressed and never the outcome: the visitor already knows the one, so it is
// safe on a URL a shoulder or a log can read, and the other would bin an address list.
/** The query parameter the resend redirect carries: when a code was asked for. @internal */
export const AUTH_RESENT_PARAM = "resent";

/** The query flag a step-up by recovery code lands on the factors page with. @internal */
export const AUTH_RECOVERED_PARAM = "recovered";

/** The query flag the unlock action lands on sign-in with. @internal */
export const AUTH_UNLOCKED_PARAM = "unlocked";

/** The query flag a sign-in that timed out before its first second factor lands on sign-in with. @internal */
export const AUTH_SIGNIN_EXPIRED_PARAM = "expired";

/** The query parameter an emailed-code unlock link carries its token in. @internal */
export const AUTH_UNLOCK_TOKEN_PARAM = "token";

/** The query parameter an email-change confirmation link carries its token in. @internal */
export const AUTH_EMAIL_CHANGE_TOKEN_PARAM = "token";

/** The query flag a replacement lands back on the authenticator-app page with when the row it was replacing went first. @internal */
export const AUTH_TOTP_REMOVED_PARAM = "removed";

/** The query parameter naming which confirmed factor the verify page asks for. @internal */
export const AUTH_FACTOR_PARAM = "factor";

/** The query parameter carrying the return-to path onto the approval prompt and back off it. @internal */
export const APPROVAL_RETURN_PARAM = "next";

/** The query parameter naming the registered client a page links back to. @internal */
export const AUTH_RETURN_PARAM = "client";

/** The session flash key an account write leaves its `AuthNotice` under, for the page it redirects to. @internal */
export const AUTH_NOTICE_SESSION_KEY = "auth:notice";

/** `path` with `name=value` added to whatever query it already carries; an href builder takes `searchParams` instead. @internal */
export function authWithQuery(path: string, name: string, value: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams({ [name]: value }).toString()}`;
}

function bindHref(leaf: Route): (...args: Parameters<Route["href"]>) => string {
  return (...args) => leaf.href(...args);
}

/** Reads every href back off a built route map. @public */
export function createAuthPaths<routes extends RouteMap>(routeMap: routes): AuthPathMap<routes> {
  const paths: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(routeMap)) {
    paths[name] = value instanceof Route ? bindHref(value) : createAuthPaths(value);
  }
  return paths as AuthPathMap<routes>;
}

// Total over the kinds a user enrolls in deliberately — email-OTP's enrollment is a verified address
// and has no page — so a chain wired from this cannot own an enrollment it has nowhere to send.
/** Every enrollment page `defineAuthRoutes` mounts, keyed by the factor kind it enrolls. @public */
export function listAuthEnrollmentPaths(paths: AuthEntryPaths): AuthEnrollmentPaths {
  return { kinds: { passkey: paths.enroll.passkey(), "totp-app": paths.enroll.totp() } };
}

// Every owed kind must be enrolled, so there is nothing to choose: the first is enrolled, and the
// resolution after it owes the next.
/** The page of the first kind among `kinds` that has one, or `undefined` when none does. @internal */
export function authEnrollTarget(enrollmentPaths: AuthEnrollmentPaths, kinds: readonly AuthFactorKind[]): string | undefined {
  return kinds.flatMap((kind) => enrollmentPaths.kinds[kind] ?? [])[0];
}
