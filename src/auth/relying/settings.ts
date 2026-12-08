import { sanitizeRedirectPath } from "../../http/redirect-path";
import { createLogger } from "../../logging/logger";
import { AUTH_FRESH_STEP_UP_MS, AUTH_SESSION_MAX_MS } from "../config";
import { authLimit } from "../limits";
import { assertAuthClientId, authBackChannelTimeout } from "./back-channel";
import type { AuthRelyingRouteOptions, AuthRelyingRoutes, AuthRelyingSettings } from "./types";

const OPERATION = "registerAuthRelying";

const STEP_UP_MIN_MS = 1_000;

const fallbackLogger = createLogger("auth/relying");

function assertIssuer(issuer: string): void {
  const url = URL.canParse(issuer) ? new URL(issuer) : null;
  if (url?.protocol === "https:" && url.origin === issuer) return;
  throw new Error(
    `${OPERATION}: \`issuer\` must be the auth host's https origin, such as "https://auth.example.com", with no path or trailing slash — a callback's \`iss\` is compared to it character for character.`,
  );
}

function assertPath(option: string, path: string): string {
  if (sanitizeRedirectPath(path, "") === path) return path;
  throw new Error(`${OPERATION}: \`${option}\` must be a same-origin path starting with "/" (got ${JSON.stringify(path)}).`);
}

function stepUpMaxAge(requested: number | undefined): number {
  const ms = requested ?? AUTH_FRESH_STEP_UP_MS;
  if (ms === 0) return 0;
  const bounded = authLimit(OPERATION, "stepUpMaxAgeMs", ms, {
    fallback: AUTH_FRESH_STEP_UP_MS,
    min: STEP_UP_MIN_MS,
    max: AUTH_SESSION_MAX_MS,
    unit: "millisecond",
    floor: "pass `0` to demand a fresh ceremony on every step-up",
    ceiling: "no session outlives the longest absolute lifetime",
  });
  return Math.floor(bounded / 1000);
}

/** Checks `options` against `routes` and resolves the defaults, throwing on a value no request could be served with. @internal */
export function resolveAuthRelyingSettings<Bindings>(
  options: AuthRelyingRouteOptions<Bindings>,
  routes: AuthRelyingRoutes,
): AuthRelyingSettings<Bindings> {
  assertAuthClientId(OPERATION, options.services.client.clientId);
  assertIssuer(options.issuer);
  const authorizePath = assertPath("issuerPaths.authorize", options.issuerPaths?.authorize ?? "/authorize");
  const signoutPath = assertPath("issuerPaths.signout", options.issuerPaths?.signout ?? "/signout");
  const logger = options.logger ?? (() => fallbackLogger);
  return {
    options,
    issuer: options.issuer,
    authorizeUrl: `${options.issuer}${authorizePath}`,
    signoutUrl: `${options.issuer}${signoutPath}`,
    callbackPath: routes.callback.href(),
    stepUpMaxAge: stepUpMaxAge(options.stepUpMaxAgeMs),
    settledPath: assertPath("settledPath", options.settledPath ?? "/"),
    signedOutPath: assertPath("signedOutPath", options.signedOutPath ?? "/"),
    returnParam: options.returnParam ?? "next",
    timeoutMs: authBackChannelTimeout(OPERATION, options.timeoutMs),
    logger,
  };
}
