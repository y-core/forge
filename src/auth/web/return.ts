import type { Session } from "@remix-run/session";

import { setPendingHeader } from "../../context/pending-headers";
import type { AppContext } from "../../context/types";
import { COOKIE_ATTRIBUTES_DEFAULT, createUnsignedCookie, decodePayload, readWire } from "../../http/cookie";
import { AUTH_SESSION_MAX_MS, AUTH_UUID_SHAPE } from "../config";
import type { AuthSessionStore, AuthStoreResult } from "../types";
import { clearAuthSession } from "./identity";

// Unsigned: a forged id can only name another registered app, which `resolveReturn` vets, and `__Host-` keeps a subdomain from planting one.
const returnCookie = createUnsignedCookie("__Host-auth-return", { ...COOKIE_ATTRIBUTES_DEFAULT, maxAge: AUTH_SESSION_MAX_MS / 1000 });

/** The client id an earlier `?client=` left in `__Host-auth-return`, or `null` where none is held or it is not UUID-shaped. @internal */
export function readAuthReturnCookie(c: AppContext<unknown>): string | null {
  const wire = readWire(c.request.headers.get("cookie"), returnCookie.name);
  const stored = wire === null ? null : decodePayload(wire);
  return stored !== null && AUTH_UUID_SHAPE.test(stored) ? stored : null;
}

/** Queues `__Host-auth-return` holding `clientId`, so every later account page links back to that app. @internal */
export async function rememberAuthReturn(c: AppContext<unknown>, clientId: string): Promise<void> {
  setPendingHeader(c, "set-cookie", await returnCookie.serialize(clientId), { append: true });
}

/** Queues removal of `__Host-auth-return`, which a sign-out owes. @internal */
export async function forgetAuthReturn(c: AppContext<unknown>): Promise<void> {
  setPendingHeader(c, "set-cookie", await returnCookie.serialize("", { maxAge: 0 }), { append: true });
}

/** Ends the auth host's session as `clearAuthSession` does and, once it has, queues removal of `__Host-auth-return` — the one path every auth-host sign-out takes. @internal */
export async function signOutAuthHost(
  c: AppContext<unknown>,
  session: Session,
  sessions: Pick<AuthSessionStore, "remove">,
  signOut?: { readonly keepVisitorData?: true | undefined },
): Promise<AuthStoreResult<void>> {
  const cleared = await clearAuthSession(session, sessions, signOut);
  if (cleared.ok) await forgetAuthReturn(c);
  return cleared;
}
