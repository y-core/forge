import { setPendingHeader } from "../../context/pending-headers";
import type { AppContext } from "../../context/types";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { randomBytes, utf8Encode } from "../../crypto/primitives/bytes";
import { timingSafeEqual } from "../../crypto/primitives/timing";
import { COOKIE_ATTRIBUTES_DEFAULT, createUnsignedCookie } from "../../http/cookie";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { v } from "../../validation/validation";
import { derivePkceChallenge, generatePkceVerifier } from "../clients/pkce";
import type { AuthPendingSignin, AuthSigninMode } from "./types";

const SIGNIN_COOKIE_MAX_AGE_SECONDS = 900;

// 256 bits, the floor `SECURITY_HARDENING.md` §8 sets for a value an attacker must not guess.
const STATE_BYTES = 32;

// The length most browsers keep in a URL.
const NEXT_MAX = 2048;

// Base64 grows the JSON by a third, so at this many bytes the Set-Cookie, name and attributes included, stays under the 4096 a browser keeps.
const PENDING_MAX_BYTES = 2880;

// Unsigned: `__Host-` keeps a subdomain from planting one, and script on this origin already owns the session.
// `Lax`: the callback is a top-level navigation from the auth host's site, where `Strict` withholds the cookie.
const signinCookie = createUnsignedCookie("__Host-auth-signin", { ...COOKIE_ATTRIBUTES_DEFAULT, maxAge: SIGNIN_COOKIE_MAX_AGE_SECONDS });

const pendingSigninSchema: v.GenericSchema<unknown, AuthPendingSignin> = v.object({
  state: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  verifier: v.pipe(v.string(), v.minLength(43), v.maxLength(128)),
  next: v.pipe(v.string(), v.startsWith("/"), v.maxLength(NEXT_MAX)),
  mode: v.picklist(["page", "popup"]),
});

/** The `state` and `S256` challenge a fresh sign-in sends to `/authorize`, its verifier, `mode` and `next` queued in the sign-in cookie, or `settledPath` in place of a `next` the cookie cannot hold. @internal */
export async function startAuthSignin<Bindings>(
  c: AppContext<Bindings>,
  next: string,
  settledPath: string,
  mode: AuthSigninMode,
): Promise<{ readonly state: string; readonly challenge: string }> {
  const state = base64urlEncode(randomBytes(STATE_BYTES));
  const verifier = generatePkceVerifier();
  const wanted = JSON.stringify({ state, verifier, next: next.slice(0, NEXT_MAX), mode } satisfies AuthPendingSignin);
  const pending =
    utf8Encode(wanted).length <= PENDING_MAX_BYTES
      ? wanted
      : JSON.stringify({ state, verifier, next: settledPath, mode } satisfies AuthPendingSignin);
  setPendingHeader(c, "set-cookie", await signinCookie.serialize(pending), { append: true });
  return { state, challenge: await derivePkceChallenge(verifier) };
}

/** The sign-in this browser started, when its `state` equals `state`; `unknown-state` for no sign-in or a malformed one, `state-mismatch` for another state. @internal */
export async function readAuthSignin<Bindings>(
  c: AppContext<Bindings>,
  state: string,
): Promise<Result<AuthPendingSignin, "unknown-state" | "state-mismatch">> {
  const held = await signinCookie.parse(c.request.headers.get("cookie"));
  if (held === null || held === "") return err("unknown-state");
  let body: unknown;
  try {
    body = JSON.parse(held);
  } catch {
    return err("unknown-state");
  }
  const parsed = v.safeParse(pendingSigninSchema, body);
  if (!parsed.success) return err("unknown-state");
  return timingSafeEqual(parsed.output.state, state) ? ok(parsed.output) : err("state-mismatch");
}

/** Queues removal of the sign-in cookie, once a callback has matched it. @internal */
export async function clearAuthSignin<Bindings>(c: AppContext<Bindings>): Promise<void> {
  setPendingHeader(c, "set-cookie", await signinCookie.serialize("", { maxAge: 0 }), { append: true });
}
