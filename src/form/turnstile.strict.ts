import { isTurnstileTestingSecret } from "./turnstile-testing-secrets";
import type { RelaxTestingSecret } from "./types";

/** Throws on a Turnstile testing secret, which only a build armed for development admits, and answers `false` for any other secret. @internal */
export const admitsTestingSecret: RelaxTestingSecret = (secretKey) => {
  if (isTurnstileTestingSecret(secretKey)) {
    throw new Error(
      "verifyTurnstile: the secret key is one of Cloudflare's Turnstile testing secrets, which only a build armed for development admits — set the widget's real secret key, or run an armed development build with `forge cf dev`",
    );
  }
  return false;
};
