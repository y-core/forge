import type { Middleware } from "@remix-run/fetch-router";
import type { Session, SessionStorage } from "@remix-run/session";

import { createContextVar } from "../context/accessor";
import { setPendingHeader } from "../context/pending-headers";
import { trackSessionId } from "./tracked";
import type { SessionCookieOptions, SessionMiddleware, SignedCookie } from "./types";

/** Typed accessor for the session variable set by `createSessionMiddleware`. @public */
export const sessionCtx = createContextVar<Session>("session");

/** Types `middleware` as the chain's session slot, carrying its cookie's `maxAge`. @internal */
export function brandSessionMiddleware(middleware: Middleware, maxAge: number | undefined): SessionMiddleware {
  return Object.assign(middleware, { maxAge }) as SessionMiddleware;
}

/** Reads the session cookie on the way in and writes it on the way out when the session changed, which restarts its `maxAge`, or when `rotating` finds a retired signature to upgrade. Consuming a flash value and reading the `id` of a session no cookie carries both count as a change. Throws if a session is already set or was swapped. @public */
export function createSessionMiddleware(storage: SessionStorage, cookie: SignedCookie, options?: SessionCookieOptions): SessionMiddleware {
  const reissue = options?.reissue ?? false;
  const rotating = options?.rotating ?? cookie.rotating;
  return brandSessionMiddleware(async (context, next) => {
    if (sessionCtx.getOptional(context) !== undefined) {
      throw new Error(
        "createSessionMiddleware: a session is already set on this request — a second createSessionMiddleware or createAnonymousSession whose path also matches would replace it, so mount one per request.",
      );
    }
    const reading = await cookie.read(context.request.headers.get("cookie") ?? null);
    const cookieValue = reading?.value ?? null;
    const stored = await storage.read(cookieValue);
    const session = trackSessionId(stored, cookieValue);
    sessionCtx.set(context, session);

    const res = await next();
    if (sessionCtx.getOptional(context) !== session) {
      throw new Error(
        "createSessionMiddleware: sessionCtx holds a different session from the one this middleware set, so neither is saved — change the session sessionCtx.get(c) returns rather than setting another.",
      );
    }

    // `session.dirty` is also true for an observed id, which under cookie storage every read of `session.id` is; only `stored` tells a change apart.
    const changed = stored.dirty;
    const saved = session.dirty || session.destroyed ? await storage.save(session) : null;
    // `??`, never `||`: `""` is the destroy sentinel. A `null` parse is a tampered or
    // retired-key cookie and must never be re-signed back into validity.
    const value = saved ?? (cookieValue !== null && cookieValue !== "" ? cookieValue : null);
    if (value === null) return res;

    // An id-only store answers the id the client already holds, so a saved change re-issues it or the cookie expires under a live record.
    const unchanged = !reissue && value === cookieValue && !(changed && saved !== null);
    const retired = rotating && reading !== null && !reading.current;
    if (unchanged && !retired) return res;

    // One emit point: `setPendingHeader` and `mergePendingHeaders` both append without deduping
    // by cookie name, so a second site would double-emit under `reissue`.
    setPendingHeader(context, "set-cookie", await cookie.serialize(value, value === "" ? { maxAge: 0 } : undefined), { append: true });
    return res;
  }, cookie.maxAge);
}
