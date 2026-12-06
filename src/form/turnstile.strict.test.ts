import { describe, expect, it } from "bun:test";

import { TURNSTILE_TESTING_SECRETS } from "./turnstile-testing-secrets";
import { admitsTestingSecret } from "./turnstile.strict";

const REFUSAL =
  "verifyTurnstile: the secret key is one of Cloudflare's Turnstile testing secrets, which only a build armed for development admits — set the widget's real secret key, or run an armed development build with `forge cf dev`";

describe("admitsTestingSecret", () => {
  it("throws on each published testing secret, naming the problem and the fix", () => {
    for (const secret of Object.values(TURNSTILE_TESTING_SECRETS)) {
      expect(() => admitsTestingSecret(secret)).toThrow(REFUSAL);
    }
  });

  it("answers false for a real secret, which is compared in full", () => {
    expect(admitsTestingSecret("0x4AAAAAAA-real-secret")).toBe(false);
  });

  const LOOKALIKES = [
    { input: "1x0000000000000000000000000000000AB", shape: "a testing secret one character off" },
    { input: "1X0000000000000000000000000000000AA", shape: "a testing secret in another case" },
    { input: "1x000000000000000000000000000000AA", shape: "a testing secret one zero short" },
    { input: "4x0000000000000000000000000000000AA", shape: "the testing pattern under an unpublished outcome digit" },
    { input: "1x00000000000000000000AA", shape: "the passing testing site key" },
  ];

  for (const { input, shape } of LOOKALIKES) {
    it(`answers false for ${shape}, which only resembles a testing secret`, () => {
      expect(admitsTestingSecret(input)).toBe(false);
    });
  }
});
