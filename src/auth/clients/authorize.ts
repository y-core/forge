import { v } from "../../validation/validation";
import { AUTHORIZE_DENIAL } from "./denial-contract";
import { PKCE_CHALLENGE_SHAPE, PKCE_METHOD } from "./pkce";
import { CLIENT_ID_LENGTH, CLIENT_URI_MAX, createBoundedTextSchema } from "./registration";
import type { AuthorizePrompt, AuthorizeRequest } from "./types";

const STATE_MAX = 512;

// Ten digits hold any `max_age` in seconds a session could reach, and refuse one that would lose precision as a number.
const MAX_AGE_SHAPE = /^\d{1,10}$/;

const PROMPTS = ["create", "none"] as const satisfies readonly AuthorizePrompt[];

// `v.object` drops a parameter it does not name, as RFC 6749 §3.1 has a server ignore one it does not
// recognize; so a `nonce` is never read, since no ID token exists to carry it (`AUTH_CENTRAL.md` §8).
/** The `/authorize` query, read with `S256` as its only challenge method, `code` as its only `response_type`, `max_age` as whole seconds and one `prompt` value at most. */
export function createAuthorizeQuerySchema() {
  return v.pipe(
    v.object({
      client_id: createBoundedTextSchema(CLIENT_ID_LENGTH),
      redirect_uri: createBoundedTextSchema(CLIENT_URI_MAX),
      state: createBoundedTextSchema(STATE_MAX),
      code_challenge: v.pipe(v.string(), v.regex(PKCE_CHALLENGE_SHAPE)),
      code_challenge_method: v.literal(PKCE_METHOD),
      max_age: v.optional(v.pipe(v.string(), v.regex(MAX_AGE_SHAPE), v.transform(Number))),
      response_type: v.optional(v.literal("code")),
      prompt: v.optional(v.picklist(PROMPTS)),
      [AUTHORIZE_DENIAL.param]: v.optional(v.literal(AUTHORIZE_DENIAL.value)),
    }),
    v.transform((query): AuthorizeRequest => ({
      clientId: query.client_id,
      redirectUri: query.redirect_uri,
      state: query.state,
      codeChallenge: query.code_challenge,
      codeChallengeMethod: query.code_challenge_method,
      ...(query.max_age === undefined ? {} : { maxAge: query.max_age }),
      ...(query.prompt === undefined ? {} : { prompt: query.prompt }),
      ...(query.denial === undefined ? {} : { returnsDenial: true }),
    })),
  );
}
