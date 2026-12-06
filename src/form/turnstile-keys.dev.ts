import { TURNSTILE_TESTING_SECRETS } from "./turnstile-testing-secrets";

/** Cloudflare's published Turnstile testing site keys, secret keys and dummy token, by the outcome each forces; a dev module, so no production bundle holds the site keys or the token. */
export const TURNSTILE_TEST_KEYS = Object.freeze({
  site: Object.freeze({
    pass: "1x00000000000000000000AA",
    block: "2x00000000000000000000AB",
    invisible: "1x00000000000000000000BB",
    interactive: "3x00000000000000000000FF",
  }),
  secret: TURNSTILE_TESTING_SECRETS,
  token: "XXXX.DUMMY.TOKEN.XXXX",
} as const);
