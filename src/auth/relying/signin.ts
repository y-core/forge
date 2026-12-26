import { getAppContext } from "../../context/types";
import type { AppContext, RequestHandler } from "../../context/types";
import { sanitizeRedirectPath } from "../../http/redirect-path";
import { sessionCtx } from "../../session/session";
import { isThemePref } from "../../ui/contracts/theme-toggle-contract";
import { AUTHORIZE_DENIAL } from "../clients/denial-contract";
import { PKCE_METHOD } from "../clients/pkce";
import { AUTH_THEME_PARAM } from "../theme-link-contract";
import { mintAuthSignin, NO_SESSION } from "../web/identity";
import { authWithQuery } from "../web/paths";
import { createAuthRedirect } from "../web/redirect";
import { resolveAuthBackChannelClient, logAuthBackChannelFailure } from "./back-channel";
import { renderAuthRelyingFailure } from "./failure";
import { readAuthSignin, startAuthSignin, writeAuthSignins } from "./state";
import type { AuthRelyingFailure, AuthRelyingSettings } from "./types";

const OPERATION = "registerAuthRelying";

function signinAgainHref<Bindings>(settings: AuthRelyingSettings<Bindings>, next: string | undefined): string {
  // Only a sign-in the callback matched holds a `next` this browser chose; before the match there is none to trust (`AUTH_CENTRAL.md` §2d).
  if (next === undefined) return settings.signinPath;
  return authWithQuery(settings.signinPath, settings.returnParam, sanitizeRedirectPath(next, settings.settledPath));
}

async function fail<Bindings>(
  c: AppContext<Bindings>,
  settings: AuthRelyingSettings<Bindings>,
  failure: AuthRelyingFailure,
  next?: string,
): Promise<Response> {
  const rendered = await settings.options.onFailure?.(c, failure);
  if (rendered === undefined) return renderAuthRelyingFailure(c, failure.status, signinAgainHref(settings, next));
  const headers = new Headers(rendered.headers);
  headers.set("cache-control", "no-store");
  // The status is forge's whatever the hook answered: a 200 here would tell a cache or a monitor the sign-in worked.
  return new Response(rendered.body, { status: failure.status, headers });
}

// warden-allow libs-boundaries-typed-service-input — a query reader at the boundary
function single(params: URLSearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length === 1 && values[0] !== "" ? (values[0] ?? null) : null;
}

function redirectUri<Bindings>(c: AppContext<Bindings>, settings: AuthRelyingSettings<Bindings>): string {
  return `${settings.publicOrigin(c)}${settings.callbackPath}`;
}

function noStore(response: Response): Response {
  response.headers.set("cache-control", "no-store");
  return response;
}

interface AuthorizeAsk {
  readonly maxAge?: number;
  readonly signup?: true;
}

async function redirectToAuthorize<Bindings>(
  c: AppContext<Bindings>,
  settings: AuthRelyingSettings<Bindings>,
  ask: AuthorizeAsk,
): Promise<Response> {
  const { maxAge } = ask;
  const next = sanitizeRedirectPath(c.url.searchParams.get(settings.returnParam), settings.settledPath);
  const { state, challenge } = await startAuthSignin(c, next, settings.settledPath);
  const target = new URL(settings.authorizeUrl);
  target.searchParams.set("client_id", settings.options.services.client.clientId);
  target.searchParams.set("redirect_uri", redirectUri(c, settings));
  target.searchParams.set("state", state);
  target.searchParams.set("code_challenge", challenge);
  target.searchParams.set("code_challenge_method", PKCE_METHOD);
  if (maxAge !== undefined) target.searchParams.set("max_age", String(maxAge));
  if (ask.signup === true) target.searchParams.set("prompt", "create");
  if (settings.options.returnDenials === true) target.searchParams.set(AUTHORIZE_DENIAL.param, AUTHORIZE_DENIAL.value);
  // Only on the URL: the auth host paints with it, and the callback has nothing to do with it.
  const theme = c.url.searchParams.get(AUTH_THEME_PARAM);
  if (isThemePref(theme)) target.searchParams.set(AUTH_THEME_PARAM, theme);
  return noStore(createAuthRedirect(c, target.href, 302));
}

/** The sign-in, sign-up and step-up routes: each sends the browser to `/authorize`, the sign-up with `prompt=create` (`AUTH_CENTRAL.md` §2), the step-up with the app's window as `max_age` (§5). @internal */
export function createAuthRelyingSigninActions<Bindings>(settings: AuthRelyingSettings<Bindings>): {
  readonly signin: RequestHandler;
  readonly signup: RequestHandler;
  readonly stepUp: RequestHandler;
} {
  const sending =
    (ask: AuthorizeAsk): RequestHandler =>
    (context) =>
      redirectToAuthorize(getAppContext<Bindings>(context), settings, ask);
  return { signin: sending({}), signup: sending({ signup: true }), stepUp: sending({ maxAge: settings.stepUpMaxAge }) };
}

// A `state` matching no pending sign-in leaves the sign-in cookie alone: a forged callback must not cancel the
// sign-ins this browser really started.
/** The callback the auth host returns to: matches `state` among the pending sign-ins and consumes that one alone, checks `iss`, answers a denial as `access-denied` or redeems the code for a child session under a token minted here, and lands on the sign-in's `next`. @internal */
export function createAuthRelyingCallbackAction<Bindings>(settings: AuthRelyingSettings<Bindings>): RequestHandler {
  return async (context) => {
    const c = getAppContext<Bindings>(context);
    const log = settings.logger(c);
    const refused = (failure: AuthRelyingFailure, next?: string): Promise<Response> => {
      log.info("auth relying callback refused", { operation: "callback", reason: failure.reason });
      c.executionCtx.waitUntil(log.flush());
      return fail(c, settings, failure, next);
    };
    const params = c.url.searchParams;
    const code = single(params, "code");
    const error = single(params, "error");
    const state = single(params, "state");
    const iss = single(params, "iss");
    if (params.has("code") === params.has("error") || (code ?? error) === null || state === null || iss === null) {
      return refused({ status: 400, reason: "missing-params" });
    }

    const read = await readAuthSignin(c, state);
    if (!read.ok) return refused({ status: 400, reason: read.error });
    const { pending, rest } = read.data;
    await writeAuthSignins(c, rest);
    if (iss !== settings.issuer) {
      log.warn("auth relying callback refused", { operation: "callback", reason: "issuer-mismatch" });
      c.executionCtx.waitUntil(log.flush());
      return fail(c, settings, { status: 400, reason: "issuer-mismatch" }, pending.next);
    }

    if (error === "access_denied") return refused({ status: 403, reason: "access-denied" }, pending.next);
    if (code === null) return refused({ status: 400, reason: "missing-params" }, pending.next);

    const session = sessionCtx.get(c, NO_SESSION);
    const client = await resolveAuthBackChannelClient(c, settings.options.services.client, OPERATION, settings.timeoutMs);
    const minted = await mintAuthSignin(session);
    const redeemed = await client.redeemCode({
      code,
      codeVerifier: pending.verifier,
      redirectUri: redirectUri(c, settings),
      tokenHash: minted.tokenHash,
    });
    if (!redeemed.ok) {
      // A spent, expired or mismatched code is the visitor's to retry; any other refusal is this app's misconfiguration or an outage.
      if (redeemed.error.reason === "refused" && redeemed.error.error === "invalid_grant") {
        return refused({ status: 400, reason: "invalid-grant" }, pending.next);
      }
      logAuthBackChannelFailure(log, "token", redeemed.error);
      c.executionCtx.waitUntil(log.flush());
      return fail(c, settings, { status: 503, reason: "unavailable" }, pending.next);
    }

    // The child this browser held before is replaced; one the auth host cannot revoke now ends with its parent.
    if (minted.replaces !== null) {
      const revoked = await client.revokeSession(minted.replaces);
      settings.options.services.evictSession(minted.replaces);
      if (!revoked.ok) {
        logAuthBackChannelFailure(log, "revoke", revoked.error);
        c.executionCtx.waitUntil(log.flush());
      }
    }
    minted.apply();
    return noStore(createAuthRedirect(c, sanitizeRedirectPath(pending.next, settings.settledPath)));
  };
}
