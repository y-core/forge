import { sanitizeRedirectPath } from "../../http/redirect-path";
import { isSerializedHttpsOrigin } from "../../security/url";
import { AUTH_FRESH_STEP_UP_MS, AUTH_SESSION_MAX_MS } from "../config";
import { resolveAuthLimit } from "../limits";
import { resolveAuthPublicOrigin } from "../web/options";
import { assertAuthClientId, resolveAuthBackChannelTimeout, relyingFallbackLogger } from "./back-channel";
import type { AuthRelyingRouteOptions, AuthRelyingRoutes, AuthRelyingSettings } from "./types";

const OPERATION = "registerAuthRelying";

const STEP_UP_MIN_MS = 1_000;

/** Throws unless `issuer` is the auth host's serialized https origin. @internal */
export function assertAuthIssuer(operation: string, issuer: string): void {
  if (isSerializedHttpsOrigin(issuer)) return;
  throw new Error(
    `${operation}: \`issuer\` must be the auth host's https origin, such as "https://auth.example.com", with no path or trailing slash — a callback's \`iss\` is compared to it character for character.`,
  );
}

/** Throws unless `path` is a same-origin path starting with `/`, answering it unchanged. @internal */
export function assertAuthRelyingPath(operation: string, option: string, path: string): string {
  if (sanitizeRedirectPath(path, "") === path) return path;
  throw new Error(`${operation}: \`${option}\` must be a same-origin path starting with "/" (got ${JSON.stringify(path)}).`);
}

function stepUpMaxAge(requested: number | undefined): number {
  const ms = requested ?? AUTH_FRESH_STEP_UP_MS;
  if (ms === 0) return 0;
  const bounded = resolveAuthLimit(OPERATION, "stepUpMaxAgeMs", ms, {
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
  const authorizePath = assertAuthRelyingPath(OPERATION, "issuerPaths.authorize", options.issuerPaths?.authorize ?? "/authorize");
  const signoutPath = assertAuthRelyingPath(OPERATION, "issuerPaths.signout", options.issuerPaths?.signout ?? "/signout");
  const logger = options.logger ?? (() => relyingFallbackLogger);
  const { issuer } = options.services;
  return {
    options,
    issuer,
    authorizeUrl: `${issuer}${authorizePath}`,
    signoutUrl: `${issuer}${signoutPath}`,
    callbackPath: routes.callback.href(),
    signinPath: routes.signin.href(),
    publicOrigin: resolveAuthPublicOrigin(OPERATION, options.publicOrigin),
    stepUpMaxAge: stepUpMaxAge(options.stepUpMaxAgeMs),
    settledPath: assertAuthRelyingPath(OPERATION, "settledPath", options.settledPath ?? "/"),
    signedOutPath: assertAuthRelyingPath(OPERATION, "signedOutPath", options.signedOutPath ?? "/"),
    returnParam: options.returnParam ?? "next",
    timeoutMs: resolveAuthBackChannelTimeout(OPERATION, options.timeoutMs),
    logger,
  };
}
