import { getAppContext } from "../../context/types";
import type { RequestHandler } from "../../context/types";
import { err, ok } from "../../result/result";
import { sessionCtx } from "../../session/session";
import { AuthStoreError } from "../errors";
import { clearAuthSession, NO_SESSION } from "../web/identity";
import { createAuthRedirect } from "../web/redirect";
import { resolveAuthBackChannelClient, logAuthBackChannelFailure } from "./back-channel";
import type { AuthRelyingSettings } from "./types";

const OPERATION = "registerAuthRelying";

// Revoking the child first and clearing the cookie only once it went: a sign-out that answered success
// while the auth host still resolved the token would leave a session behind that a copied cookie could use.
/** The sign-out: deletes this app's child session over the binding, clears the session, and lands on `signedOutPath` — or, with `signOut.global`, on the auth host's sign-out, which ends every app's session (`AUTH_CENTRAL.md` §5). @internal */
export function createAuthRelyingSignoutAction<Bindings>(settings: AuthRelyingSettings<Bindings>): RequestHandler {
  const { signOut } = settings.options;
  return async (context) => {
    const c = getAppContext<Bindings>(context);
    const session = sessionCtx.get(c, NO_SESSION);
    const client = await resolveAuthBackChannelClient(c, settings.options.services.client, OPERATION, settings.timeoutMs);
    const log = settings.logger(c);
    const revoking = {
      async remove(tokenHash: Uint8Array<ArrayBuffer>) {
        const revoked = await client.revokeSession(tokenHash);
        settings.options.services.evictSession(tokenHash);
        if (revoked.ok) return ok(revoked.data);
        logAuthBackChannelFailure(log, "revoke", revoked.error);
        c.executionCtx.waitUntil(log.flush());
        return err(new AuthStoreError("unavailable", "relying.revokeSession"));
      },
    };
    const cleared = await clearAuthSession(session, revoking, signOut?.keepVisitorData === true ? { keepVisitorData: true } : undefined);
    if (!cleared.ok) return new Response("Service Unavailable", { status: 503, headers: { "cache-control": "no-store" } });
    if (signOut?.global !== true) return createAuthRedirect(c, settings.signedOutPath);

    const target = new URL(settings.signoutUrl);
    target.searchParams.set("client_id", settings.options.services.client.clientId);
    target.searchParams.set("post_logout_redirect_uri", `${settings.publicOrigin(c)}${settings.signedOutPath}`);
    return createAuthRedirect(c, target.href);
  };
}
