import { getAppContext } from "../../../context/types";
import type { AppContext, RequestHandler } from "../../../context/types";
import { base64urlEncode } from "../../../crypto/primitives/base64";
import { randomBytes } from "../../../crypto/primitives/bytes";
import { ok } from "../../../result/result";
import { v } from "../../../validation/validation";
import { createAuthorizeQuerySchema } from "../../clients/authorize";
import { matchClientRedirectUri } from "../../clients/redirect";
import type { AuthorizeRequest } from "../../clients/types";
import type { AuthStoreResult } from "../../types";
import { authAdmitted, authOwed, stepUpHolds } from "../../web/guards";
import { authCtx } from "../../web/identity";
import { authNow, resolveAuthPublicOrigin, unavailable } from "../../web/options";
import { createAuthRedirect } from "../../web/redirect";
import type { AuthIdentity } from "../../web/types";
import type { AuthClient, AuthClientGrant } from "../types";
import { deriveAuthClientReturn } from "./journey";
import type { AuthIssuerOptions, AuthIssuerRefusal, AuthIssuerStores } from "./types";
import { renderAuthIssuerDenied, renderAuthIssuerRefused } from "./views";

// 256 bits, the floor `SECURITY_HARDENING.md` §8 sets for a secret; a code is one for its sixty seconds.
const AUTH_CODE_BYTES = 32;

const MAX_AGE_PARAM = "max_age";

const authorizeQuerySchema = createAuthorizeQuerySchema();

/** The `/authorize` query as a request, or `null` when a parameter repeats or any fails its schema. @internal */
// warden-allow libs-boundaries-typed-service-input — the query parser at the boundary
export function readAuthorizeQuery(params: URLSearchParams): AuthorizeRequest | null {
  const names = [...params.keys()];
  // RFC 6749 §3.1 forbids a repeated parameter.
  if (new Set(names).size !== names.length) return null;
  const parsed = v.safeParse(authorizeQuerySchema, Object.fromEntries(params));
  return parsed.success ? parsed.output : null;
}

function admittedIdentity(c: AppContext<unknown>): AuthIdentity {
  const identity = authCtx.getOptional(c);
  if (identity === undefined || !authAdmitted(c)) {
    throw new Error("authorize: no identity on this request — mount `createAuthIssuerGuards`, whose guards establish it, ahead of the route.");
  }
  return identity;
}

function withoutMaxAge(c: AppContext<unknown>): string {
  const params = new URLSearchParams(c.url.search);
  params.delete(MAX_AGE_PARAM);
  return `${c.url.pathname}?${params.toString()}`;
}

function trustedClient(found: AuthStoreResult<AuthClient | null>, request: AuthorizeRequest): AuthClient | AuthIssuerRefusal | "unavailable" {
  if (!found.ok) return "unavailable";
  const client = found.data;
  if (client === null || client.disabledAt !== null) return "unknown-client";
  return matchClientRedirectUri(request.redirectUri, client.redirectUris).ok ? client : "unregistered-redirect";
}

async function heldOrMadeGrant(
  stores: AuthIssuerStores,
  found: AuthStoreResult<AuthClientGrant | null>,
  client: AuthClient,
  userId: string,
  at: number,
): Promise<AuthStoreResult<AuthClientGrant | null>> {
  const member = { userId, clientId: client.id };
  if (!found.ok || found.data !== null) return found;
  const claimed = await stores.grants.claimInvitation(member, at);
  if (!claimed.ok || claimed.data !== null || client.access.policy === "invite") return claimed;
  return stores.grants.grantOpenDefault(member, at);
}

type AuthorizeAnswer =
  | { readonly code: string }
  // RFC 6749 §4.1.2.1's code, and OpenID Connect Core §3.1.2.6's two for `prompt=none`.
  | { readonly error: "access_denied" | "login_required" | "interaction_required" };

function redirectToApp(c: AppContext<unknown>, request: AuthorizeRequest, answer: AuthorizeAnswer, iss: string): Response {
  const target = new URL(request.redirectUri);
  for (const [name, value] of Object.entries(answer)) target.searchParams.set(name, value);
  target.searchParams.set("state", request.state);
  target.searchParams.set("iss", iss);
  const response = createAuthRedirect(c, target.href, 302);
  response.headers.set("cache-control", "no-store");
  return response;
}

// Every refusal up to a trusted `redirect_uri` renders here and redirects nowhere: until the address
// is known to be the client's, sending the browser there would hand an attacker the answer.
/** The `/authorize` handler: refuses locally, denies a visitor without a grant, demands the step-up `max_age` asks, else redirects with a fresh code; `prompt=none` turns the sign-in, enrollment, step-up and denial into an error on the callback. @internal */
export function createAuthorizeAction<Bindings>(options: AuthIssuerOptions<Bindings>, signoutPath: string): RequestHandler {
  const issuerOrigin = resolveAuthPublicOrigin("registerAuthIssuer", options.publicOrigin);
  return async (context) => {
    const c = getAppContext<Bindings>(context);
    const request = readAuthorizeQuery(c.url.searchParams);
    if (request === null) return renderAuthIssuerRefused(c, "malformed", options.views, options.auth.brand);

    const stores = await options.stores(c);
    const visitor = authAdmitted(c) ? authCtx.getOptional(c) : undefined;
    // Read together to save a round trip, and judged client first: an untrusted client is refused whatever the grant read answered.
    const [registered, held] = await Promise.all([
      stores.clients.findById(request.clientId),
      visitor === undefined ? ok(null) : stores.grants.find({ userId: visitor.userId, clientId: request.clientId }),
    ]);
    const client = trustedClient(registered, request);
    if (client === "unavailable") return unavailable();
    if (typeof client === "string") return renderAuthIssuerRefused(c, client, options.views, options.auth.brand);

    const silent = request.prompt === "none";
    const owed = silent ? authOwed(c) : undefined;
    if (owed !== undefined) {
      return redirectToApp(c, request, { error: owed === "sign-in" ? "login_required" : "interaction_required" }, issuerOrigin(c));
    }

    const identity = admittedIdentity(c);
    const grant = await heldOrMadeGrant(stores, held, client, identity.userId, authNow(options.auth));
    if (!grant.ok) return unavailable();
    if (grant.data === null) {
      if (silent || request.returnsDenial === true) return redirectToApp(c, request, { error: "access_denied" }, issuerOrigin(c));
      return renderAuthIssuerDenied(
        c,
        { clientName: client.name, email: identity.email, signoutPath, returnTo: deriveAuthClientReturn(client) },
        options.views,
        options.auth.brand,
      );
    }

    if (request.maxAge !== undefined && !stepUpHolds(identity.stepUpAt, request.maxAge * 1000, authNow(options.auth))) {
      if (silent) return redirectToApp(c, request, { error: "interaction_required" }, issuerOrigin(c));
      const { auth } = options.auth.paths;
      const next = { [options.auth.returnParam ?? "next"]: withoutMaxAge(c) };
      return createAuthRedirect(c, auth.verify.show({}, { searchParams: next }), 302);
    }

    const code = base64urlEncode(randomBytes(AUTH_CODE_BYTES));
    const put = await stores.codes.put(code, {
      clientId: client.id,
      userId: identity.userId,
      sessionId: identity.sessionId,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
    });
    return put.ok ? redirectToApp(c, request, { code }, issuerOrigin(c)) : unavailable();
  };
}
