import { admitsMissingFetchMetadata } from "#relax/cop";
import { disclosedErrorMessage } from "#relax/error-page";
import { devExtraOrigins } from "#relax/origin";
import { admitsAbsentLimiter } from "#relax/rate-limit";
import { admitsTestingSecret } from "#relax/turnstile";

import { TURNSTILE_TESTING_SECRETS } from "../../../src/form/turnstile-testing-secrets";

function thrownOr<T>(answer: () => T): T | "thrown" {
  try {
    return answer();
  } catch {
    return "thrown";
  }
}

export default {
  fetch: async (_request: Request, env: Record<string, unknown>): Promise<Response> =>
    Response.json({
      absentLimiter: admitsAbsentLimiter(),
      missingFetchMetadata: admitsMissingFetchMetadata(),
      extraOrigins: devExtraOrigins(env),
      testingSecrets: Object.values(TURNSTILE_TESTING_SECRETS).map((secret) => thrownOr(() => admitsTestingSecret(secret))),
      disclosed: disclosedErrorMessage(new Error("refused")) ?? null,
    }),
};
