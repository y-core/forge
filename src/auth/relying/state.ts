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
import type { AuthPendingSignin, AuthPendingSignins } from "./types";

const SIGNIN_COOKIE_MAX_AGE_SECONDS = 3600;

// 256 bits, the floor `SECURITY_HARDENING.md` §8 sets for a value an attacker must not guess.
const STATE_BYTES = 32;

// The length most browsers keep in a URL.
const NEXT_MAX = 2048;

// Enough for the tabs one visitor plausibly starts a sign-in in at once (`AUTH_CENTRAL.md` §2a).
const PENDING_MAX_ENTRIES = 3;

// Base64 grows the JSON by a third, so at this many bytes the Set-Cookie, name and attributes included, stays under the 4096 a browser keeps.
const PENDING_MAX_BYTES = 2880;

// Unsigned: `__Host-` keeps a subdomain from planting one, and script on this origin already owns the session.
// `Lax`: the callback is a top-level navigation from the auth host's site, where `Strict` withholds the cookie.
const signinCookie = createUnsignedCookie("__Host-auth-signin", { ...COOKIE_ATTRIBUTES_DEFAULT, maxAge: SIGNIN_COOKIE_MAX_AGE_SECONDS });

const pendingSigninSchema: v.GenericSchema<unknown, AuthPendingSignin> = v.object({
  state: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  verifier: v.pipe(v.string(), v.minLength(43), v.maxLength(128)),
  next: v.pipe(v.string(), v.startsWith("/"), v.maxLength(NEXT_MAX)),
});

const pendingSigninsSchema = v.pipe(v.array(pendingSigninSchema), v.minLength(1), v.maxLength(PENDING_MAX_ENTRIES));

const fits = (pending: readonly AuthPendingSignin[]): boolean => utf8Encode(JSON.stringify(pending)).length <= PENDING_MAX_BYTES;

async function readPendingSignins<Bindings>(c: AppContext<Bindings>): Promise<readonly AuthPendingSignin[]> {
  const held = await signinCookie.parse(c.request.headers.get("cookie"));
  if (held === null || held === "") return [];
  let body: unknown;
  try {
    body = JSON.parse(held);
  } catch {
    return [];
  }
  const parsed = v.safeParse(pendingSigninsSchema, body);
  return parsed.success ? parsed.output : [];
}

/** The `state` and `S256` challenge a fresh sign-in sends to `/authorize`, its verifier and `next` queued newest first in the sign-in cookie beside at most two sign-ins already pending there, or `settledPath` in place of a `next` the cookie cannot hold; the oldest go first when the cookie would outgrow either bound. @internal */
export async function startAuthSignin<Bindings>(
  c: AppContext<Bindings>,
  next: string,
  settledPath: string,
): Promise<{ readonly state: string; readonly challenge: string }> {
  const state = base64urlEncode(randomBytes(STATE_BYTES));
  const verifier = generatePkceVerifier();
  const wanted: AuthPendingSignin = { state, verifier, next };
  const fresh = next.length <= NEXT_MAX && fits([wanted]) ? wanted : { state, verifier, next: settledPath };
  const pending = [fresh, ...(await readPendingSignins(c))].slice(0, PENDING_MAX_ENTRIES);
  while (!fits(pending)) pending.pop();
  await writeAuthSignins(c, pending);
  return { state, challenge: await derivePkceChallenge(verifier) };
}

/** The pending sign-in whose `state` equals `state`, and the others the cookie holds beside it; `unknown-state` for no sign-in or a malformed cookie, `state-mismatch` when none of them matches. @internal */
export async function readAuthSignin<Bindings>(
  c: AppContext<Bindings>,
  state: string,
): Promise<Result<AuthPendingSignins, "unknown-state" | "state-mismatch">> {
  const held = await readPendingSignins(c);
  if (held.length === 0) return err("unknown-state");
  // Every entry is compared, so the time taken says nothing about which one matched.
  const matches = held.map((pending) => timingSafeEqual(pending.state, state));
  const at = matches.indexOf(true);
  const pending = held[at];
  if (pending === undefined) return err("state-mismatch");
  return ok({ pending, rest: held.filter((_, index) => index !== at) });
}

/** Queues the sign-in cookie holding `pending`, newest first, or its removal when `pending` is empty. @internal */
export async function writeAuthSignins<Bindings>(c: AppContext<Bindings>, pending: readonly AuthPendingSignin[]): Promise<void> {
  const cookie = pending.length === 0 ? await signinCookie.serialize("", { maxAge: 0 }) : await signinCookie.serialize(JSON.stringify(pending));
  setPendingHeader(c, "set-cookie", cookie, { append: true });
}
