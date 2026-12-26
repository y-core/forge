import { getAppContext } from "../../../context/types";
import type { AppContext, RequestHandler } from "../../../context/types";
import { base64urlEncode } from "../../../crypto/primitives/base64";
import { randomBytes } from "../../../crypto/primitives/bytes";
import { v } from "../../../validation/validation";
import { createAuthorizeQuerySchema } from "../../clients/authorize";
import { matchClientRedirectUri } from "../../clients/redirect";
import type { AuthorizeRequest } from "../../clients/types";
import type { AuthStoreResult } from "../../types";
import { authAdmitted, stepUpHolds } from "../../web/guards";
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
    throw new Error(
      "authorize: no identity on this request — mount `createAuthIssuerGuards`, whose `requireAuth` establishes it, ahead of the route.",
    );
  }
  return identity;
}

function withoutMaxAge(c: AppContext<unknown>): string {
  const params = new URLSearchParams(c.url.search);
  params.delete(MAX_AGE_PARAM);
  return `${c.url.pathname}?${params.toString()}`;
}

async function trustedClient(stores: AuthIssuerStores, request: AuthorizeRequest): Promise<AuthClient | AuthIssuerRefusal | "unavailable"> {
  const found = await stores.clients.findById(request.clientId);
  if (!found.ok) return "unavailable";
  const client = found.data;
  if (client === null || client.disabledAt !== null) return "unknown-client";
  return matchClientRedirectUri(request.redirectUri, client.redirectUris).ok ? client : "unregistered-redirect";
}

async function findOrMakeGrant(
  stores: AuthIssuerStores,
  client: AuthClient,
  userId: string,
  at: number,
): Promise<AuthStoreResult<AuthClientGrant | null>> {
  const member = { userId, clientId: client.id };
  const found = await stores.grants.find(member);
  if (!found.ok || found.data !== null) return found;
  const claimed = await stores.grants.claimInvitation(member, at);
  if (!claimed.ok || claimed.data !== null || client.access.policy === "invite") return claimed;
  return stores.grants.grantOpenDefault(member, at);
}

function redirectWithCode(c: AppContext<unknown>, request: AuthorizeRequest, code: string, iss: string): Response {
  const target = new URL(request.redirectUri);
  target.searchParams.set("code", code);
  target.searchParams.set("state", request.state);
  target.searchParams.set("iss", iss);
  const response = createAuthRedirect(c, target.href, 302);
  response.headers.set("cache-control", "no-store");
  return response;
}

// Every refusal up to a trusted `redirect_uri` renders here and redirects nowhere: until the address
// is known to be the client's, sending the browser there would hand an attacker the answer.
/** The `/authorize` handler: refuses locally, denies a visitor without a grant, demands the step-up `max_age` asks, else redirects with a fresh code. @internal */
export function createAuthorizeAction<Bindings>(options: AuthIssuerOptions<Bindings>, signoutPath: string): RequestHandler {
  const issuerOrigin = resolveAuthPublicOrigin("registerAuthIssuer", options.publicOrigin);
  return async (context) => {
    const c = getAppContext<Bindings>(context);
    const request = readAuthorizeQuery(c.url.searchParams);
    if (request === null) return renderAuthIssuerRefused(c, "malformed", options.views, options.auth.brand);

    const stores = await options.stores(c);
    const client = await trustedClient(stores, request);
    if (client === "unavailable") return unavailable();
    if (typeof client === "string") return renderAuthIssuerRefused(c, client, options.views, options.auth.brand);

    const identity = admittedIdentity(c);
    const grant = await findOrMakeGrant(stores, client, identity.userId, authNow(options.auth));
    if (!grant.ok) return unavailable();
    if (grant.data === null)
      return renderAuthIssuerDenied(
        c,
        { clientName: client.name, email: identity.email, signoutPath, returnTo: deriveAuthClientReturn(client) },
        options.views,
        options.auth.brand,
      );

    if (request.maxAge !== undefined && !stepUpHolds(identity.stepUpAt, request.maxAge * 1000, authNow(options.auth))) {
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
    return put.ok ? redirectWithCode(c, request, code, issuerOrigin(c)) : unavailable();
  };
}
