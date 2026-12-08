import { getAppContext } from "../../context/types";
import type { AppContext, RequestHandler } from "../../context/types";
import { sanitizeRedirectPath } from "../../http/redirect-path";
import { sessionCtx } from "../../session/session";
import { PKCE_METHOD } from "../clients/pkce";
import { mintAuthSignin, NO_SESSION } from "../web/identity";
import { createAuthRedirect } from "../web/redirect";
import { authBackChannelClientFor, logAuthBackChannelFailure } from "./back-channel";
import { clearAuthSignin, readAuthSignin, startAuthSignin } from "./state";
import type { AuthRelyingSettings } from "./types";

const OPERATION = "auth/relying";

const BAD_REQUEST = "Bad Request";
const UNAVAILABLE = "Service Unavailable";

function answer(status: 400 | 503): Response {
  return new Response(status === 400 ? BAD_REQUEST : UNAVAILABLE, { status, headers: { "cache-control": "no-store" } });
}

function single(params: URLSearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length === 1 && values[0] !== "" ? (values[0] ?? null) : null;
}

function redirectUri<Bindings>(c: AppContext<Bindings>, settings: AuthRelyingSettings<Bindings>): string {
  return `${c.url.origin}${settings.callbackPath}`;
}

function noStore(response: Response): Response {
  response.headers.set("cache-control", "no-store");
  return response;
}

async function redirectToAuthorize<Bindings>(c: AppContext<Bindings>, settings: AuthRelyingSettings<Bindings>, maxAge?: number): Promise<Response> {
  const next = sanitizeRedirectPath(c.url.searchParams.get(settings.returnParam), settings.settledPath);
  const { state, challenge } = await startAuthSignin(c, next, settings.settledPath);
  const target = new URL(settings.authorizeUrl);
  target.searchParams.set("client_id", settings.options.services.client.clientId);
  target.searchParams.set("redirect_uri", redirectUri(c, settings));
  target.searchParams.set("state", state);
  target.searchParams.set("code_challenge", challenge);
  target.searchParams.set("code_challenge_method", PKCE_METHOD);
  if (maxAge !== undefined) target.searchParams.set("max_age", String(maxAge));
  return noStore(createAuthRedirect(c, target.href, 302));
}

/** The sign-in and step-up routes: each sends the browser to `/authorize`, the step-up with the app's window as `max_age` (`AUTH_CENTRAL.md` §5). @internal */
export function createAuthRelyingSigninActions<Bindings>(settings: AuthRelyingSettings<Bindings>): {
  readonly signin: RequestHandler;
  readonly stepUp: RequestHandler;
} {
  return {
    signin: (context) => redirectToAuthorize(getAppContext<Bindings>(context), settings),
    stepUp: (context) => redirectToAuthorize(getAppContext<Bindings>(context), settings, settings.stepUpMaxAge),
  };
}

// Both are checked before the code is spent (`AUTH_CENTRAL.md` §2). A mismatched `state` leaves the sign-in
// cookie alone: a forged callback must not cancel the sign-in this browser really started.
/** The callback the auth host returns to: checks `state` and `iss`, redeems the code for a child session under a token minted here, and lands on the sign-in's `next`. @internal */
export function createAuthRelyingCallbackAction<Bindings>(settings: AuthRelyingSettings<Bindings>): RequestHandler {
  return async (context) => {
    const c = getAppContext<Bindings>(context);
    const params = c.url.searchParams;
    const code = single(params, "code");
    const state = single(params, "state");
    const iss = single(params, "iss");
    if (code === null || state === null || iss === null) return answer(400);

    const pending = await readAuthSignin(c, state);
    if (pending === null) return answer(400);
    await clearAuthSignin(c);
    const log = settings.logger(c);
    if (iss !== settings.issuer) {
      log.warn("auth relying callback refused", { operation: "callback", reason: "issuer-mismatch" });
      c.executionCtx.waitUntil(log.flush());
      return answer(400);
    }

    const session = sessionCtx.get(c, NO_SESSION);
    const client = await authBackChannelClientFor(c, settings.options.services.client, OPERATION, settings.timeoutMs);
    const minted = await mintAuthSignin(session);
    const redeemed = await client.redeemCode({
      code,
      codeVerifier: pending.verifier,
      redirectUri: redirectUri(c, settings),
      tokenHash: minted.tokenHash,
    });
    if (!redeemed.ok) {
      // A spent, expired or mismatched code is the visitor's to retry; any other refusal is this app's misconfiguration or an outage.
      if (redeemed.error.reason === "refused" && redeemed.error.error === "invalid_grant") return answer(400);
      logAuthBackChannelFailure(log, "token", redeemed.error);
      c.executionCtx.waitUntil(log.flush());
      return answer(503);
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
