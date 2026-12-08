import { v } from "../../validation/validation";
import { PKCE_CHALLENGE_SHAPE, PKCE_METHOD } from "./pkce";
import type { AuthorizeRequest } from "./types";

// Bounded, so a crafted parameter cannot become an unbounded lookup key.
const CLIENT_ID_MAX = 128;

// The length most browsers and proxies carry in a URL, which a redirect URI must fit inside.
const REDIRECT_URI_MAX = 2048;

const STATE_MAX = 512;

// Ten digits hold any `max_age` in seconds a session could reach, and refuse one that would lose precision as a number.
const MAX_AGE_SHAPE = /^\d{1,10}$/;

function boundedText(max: number) {
  return v.pipe(v.string(), v.minLength(1), v.maxLength(max));
}

// `v.object` drops a parameter it does not name, as RFC 6749 §3.1 has a server ignore one it does not
// recognize; so a `nonce` is never read, since no ID token exists to carry it (`AUTH_CENTRAL.md` §2).
/** The `/authorize` query, read with `S256` as its only challenge method and `max_age` as whole seconds. */
export function createAuthorizeQuerySchema() {
  return v.pipe(
    v.object({
      client_id: boundedText(CLIENT_ID_MAX),
      redirect_uri: boundedText(REDIRECT_URI_MAX),
      state: boundedText(STATE_MAX),
      code_challenge: v.pipe(v.string(), v.regex(PKCE_CHALLENGE_SHAPE)),
      code_challenge_method: v.literal(PKCE_METHOD),
      max_age: v.optional(v.pipe(v.string(), v.regex(MAX_AGE_SHAPE), v.transform(Number))),
    }),
    v.transform((query): AuthorizeRequest => ({
      clientId: query.client_id,
      redirectUri: query.redirect_uri,
      state: query.state,
      codeChallenge: query.code_challenge,
      codeChallengeMethod: query.code_challenge_method,
      ...(query.max_age === undefined ? {} : { maxAge: query.max_age }),
    })),
  );
}
