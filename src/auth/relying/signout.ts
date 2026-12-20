import { getAppContext } from "../../context/types";
import type { AppContext, RequestHandler } from "../../context/types";
import { sanitizeRedirectPath } from "../../http/redirect-path";
import { err, ok } from "../../result/result";
import { sessionCtx } from "../../session/session";
import type { AuthBackChannelRevokeScope } from "../clients/types";
import { AuthStoreError } from "../errors";
import { clearAuthSession, NO_SESSION } from "../web/identity";
import { createAuthRedirect, createAuthReload } from "../web/redirect";
import { resolveAuthBackChannelClient, logAuthBackChannelFailure } from "./back-channel";
import type { AuthRelyingSettings } from "./types";

const OPERATION = "registerAuthRelying";

const NO_STORE = { "cache-control": "no-store" } as const;

function signedOutFrom<Bindings>(c: AppContext<Bindings>, settings: AuthRelyingSettings<Bindings>): string {
  // Only a path on this app's public origin, so a forged `Referer` sends nobody off it.
  const referer = c.request.headers.get("referer");
  if (referer === null || !URL.canParse(referer)) return settings.signedOutPath;
  const page = new URL(referer);
  if (page.origin !== settings.publicOrigin(c)) return settings.signedOutPath;
  return sanitizeRedirectPath(`${page.pathname}${page.search}`, settings.signedOutPath);
}

function answerInPlace<Bindings>(c: AppContext<Bindings>, settings: AuthRelyingSettings<Bindings>): Response {
  const response = createAuthReload(c, signedOutFrom(c, settings));
  response.headers.set("cache-control", "no-store");
  return response;
}

function frontChannelSignout<Bindings>(
  c: AppContext<Bindings>,
  settings: AuthRelyingSettings<Bindings>,
  postLogout: "signed-out-path" | "none",
): Response {
  const target = new URL(settings.signoutUrl);
  // A back-channel app registers no post-logout URI, and the auth host refuses an unregistered one.
  if (postLogout === "signed-out-path") {
    target.searchParams.set("client_id", settings.options.services.client.clientId);
    target.searchParams.set("post_logout_redirect_uri", `${settings.publicOrigin(c)}${settings.signedOutPath}`);
  }
  return createAuthRedirect(c, target.href);
}

// Revoking first and clearing the cookie only once it went: a sign-out that answered success while the
// auth host still resolved the token would leave a session behind that a copied cookie could use.
/** The sign-out: deletes this app's child session over the binding, clears the session, and lands on `signedOutPath` — or, with `signOut.global`, ends every app's session, through the auth host's sign-out page, or over the binding and back on the page signed out from with `"back-channel"`, falling back to the auth host's sign-out page when the parent revoke answers `false`, clearing the session, or fails, keeping it (`AUTH_CENTRAL.md` §5). @internal */
export function createAuthRelyingSignoutAction<Bindings>(settings: AuthRelyingSettings<Bindings>): RequestHandler {
  const { signOut } = settings.options;
  const scope: AuthBackChannelRevokeScope = signOut?.global === "back-channel" ? "parent" : "child";
  return async (context) => {
    const c = getAppContext<Bindings>(context);
    const session = sessionCtx.get(c, NO_SESSION);
    const client = await resolveAuthBackChannelClient(c, settings.options.services.client, OPERATION, settings.timeoutMs);
    const log = settings.logger(c);
    // A parent revoke that ended nothing, or failed, falls back to the auth host's sign-out, whose parent deletion takes this child too.
    let parentEnded = true;
    const revoking = {
      async remove(tokenHash: Uint8Array<ArrayBuffer>) {
        const revoked = await client.revokeSession(tokenHash, scope);
        settings.options.services.evictSession(tokenHash);
        if (revoked.ok) {
          parentEnded = revoked.data;
          return ok(revoked.data);
        }
        logAuthBackChannelFailure(log, "revoke", revoked.error);
        c.executionCtx.waitUntil(log.flush());
        return err(new AuthStoreError("unavailable", "relying.revokeSession"));
      },
    };
    const cleared = await clearAuthSession(session, revoking, signOut?.keepVisitorData === true ? { keepVisitorData: true } : undefined);
    if (!cleared.ok) {
      return scope === "parent"
        ? frontChannelSignout(c, settings, "none")
        : new Response("Service Unavailable", { status: 503, headers: NO_STORE });
    }
    if (signOut?.global === "back-channel") return parentEnded ? answerInPlace(c, settings) : frontChannelSignout(c, settings, "none");
    if (signOut?.global !== true) return createAuthRedirect(c, settings.signedOutPath);
    return frontChannelSignout(c, settings, "signed-out-path");
  };
}
