import { getAppContext } from "../../context/types";
import type { AppContext, RequestHandler } from "../../context/types";
import { sanitizeRedirectPath } from "../../http/redirect-path";
import { sessionCtx } from "../../session/session";
import { PKCE_METHOD } from "../clients/pkce";
import { mintAuthSignin, NO_SESSION } from "../web/identity";
import { createAuthRedirect } from "../web/redirect";
import { resolveAuthBackChannelClient, logAuthBackChannelFailure } from "./back-channel";
import { renderAuthSigninPopupDone } from "./popup";
import { clearAuthSignin, readAuthSignin, startAuthSignin } from "./state";
import type { AuthRelyingFailure, AuthRelyingSettings, AuthSigninMode } from "./types";

const OPERATION = "registerAuthRelying";

const BAD_REQUEST = "Bad Request";
const UNAVAILABLE = "Service Unavailable";

function plainAnswer(status: 400 | 503): Response {
  return new Response(status === 400 ? BAD_REQUEST : UNAVAILABLE, { status, headers: { "cache-control": "no-store" } });
}

async function fail<Bindings>(c: AppContext<Bindings>, settings: AuthRelyingSettings<Bindings>, failure: AuthRelyingFailure): Promise<Response> {
  const rendered = await settings.options.onFailure?.(c, failure);
  if (rendered === undefined) return plainAnswer(failure.status);
  const headers = new Headers(rendered.headers);
  headers.set("cache-control", "no-store");
  // The status is forge's whatever the hook answered: a 200 here would tell a cache or a monitor the sign-in worked.
  return new Response(rendered.body, { status: failure.status, headers });
}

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

async function redirectToAuthorize<Bindings>(
  c: AppContext<Bindings>,
  settings: AuthRelyingSettings<Bindings>,
  mode: AuthSigninMode,
  maxAge?: number,
): Promise<Response> {
  const next = sanitizeRedirectPath(c.url.searchParams.get(settings.returnParam), settings.settledPath);
  const { state, challenge } = await startAuthSignin(c, next, settings.settledPath, mode);
  const target = new URL(settings.authorizeUrl);
  target.searchParams.set("client_id", settings.options.services.client.clientId);
  target.searchParams.set("redirect_uri", redirectUri(c, settings));
  target.searchParams.set("state", state);
  target.searchParams.set("code_challenge", challenge);
  target.searchParams.set("code_challenge_method", PKCE_METHOD);
  if (maxAge !== undefined) target.searchParams.set("max_age", String(maxAge));
  return noStore(createAuthRedirect(c, target.href, 302));
}

/** The sign-in, popup sign-in and step-up routes: each sends the browser to `/authorize`, the popup one marking its sign-in for a popup (`AUTH_CENTRAL.md` §2a), the step-up with the app's window as `max_age` (`AUTH_CENTRAL.md` §5). @internal */
export function createAuthRelyingSigninActions<Bindings>(settings: AuthRelyingSettings<Bindings>): {
  readonly signin: RequestHandler;
  readonly signinPopup: RequestHandler;
  readonly stepUp: RequestHandler;
} {
  return {
    signin: (context) => redirectToAuthorize(getAppContext<Bindings>(context), settings, "page"),
    signinPopup: (context) => redirectToAuthorize(getAppContext<Bindings>(context), settings, "popup"),
    stepUp: (context) => redirectToAuthorize(getAppContext<Bindings>(context), settings, "page", settings.stepUpMaxAge),
  };
}

// A mismatched `state` leaves the sign-in cookie alone: a forged callback must not cancel the sign-in this
// browser really started.
/** The callback the auth host returns to: checks `state` and `iss`, redeems the code for a child session under a token minted here, and lands on the sign-in's `next`, or on the page that signals the opener when the sign-in ran in a popup. @internal */
export function createAuthRelyingCallbackAction<Bindings>(settings: AuthRelyingSettings<Bindings>): RequestHandler {
  return async (context) => {
    const c = getAppContext<Bindings>(context);
    const params = c.url.searchParams;
    const code = single(params, "code");
    const state = single(params, "state");
    const iss = single(params, "iss");
    if (code === null || state === null || iss === null) return fail(c, settings, { status: 400, reason: "missing-params" });

    const read = await readAuthSignin(c, state);
    if (!read.ok) return fail(c, settings, { status: 400, reason: read.error });
    const pending = read.data;
    await clearAuthSignin(c);
    const log = settings.logger(c);
    if (iss !== settings.issuer) {
      log.warn("auth relying callback refused", { operation: "callback", reason: "issuer-mismatch" });
      c.executionCtx.waitUntil(log.flush());
      return fail(c, settings, { status: 400, reason: "issuer-mismatch" });
    }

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
        return fail(c, settings, { status: 400, reason: "invalid-grant" });
      }
      logAuthBackChannelFailure(log, "token", redeemed.error);
      c.executionCtx.waitUntil(log.flush());
      return fail(c, settings, { status: 503, reason: "unavailable" });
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
    const next = sanitizeRedirectPath(pending.next, settings.settledPath);
    return noStore(pending.mode === "popup" ? renderAuthSigninPopupDone(c, next) : createAuthRedirect(c, next));
  };
}
