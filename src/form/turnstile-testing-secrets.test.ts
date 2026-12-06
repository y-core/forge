import { describe, expect, it } from "bun:test";

import { TURNSTILE_TEST_KEYS } from "./turnstile-keys.dev";
import { isTurnstileTestingSecret, TURNSTILE_TESTING_SECRETS } from "./turnstile-testing-secrets";

describe("TURNSTILE_TESTING_SECRETS", () => {
  it("carries Cloudflare's published testing secrets, by outcome, frozen", () => {
    expect([TURNSTILE_TESTING_SECRETS, Object.isFrozen(TURNSTILE_TESTING_SECRETS)]).toEqual([
      { pass: "1x0000000000000000000000000000000AA", fail: "2x0000000000000000000000000000000AA", spent: "3x0000000000000000000000000000000AA" },
      true,
    ]);
  });

  it("is the very object the dev-only testing keys carry, so each string exists once", () => {
    expect(TURNSTILE_TEST_KEYS.secret).toBe(TURNSTILE_TESTING_SECRETS);
  });
});

describe("isTurnstileTestingSecret", () => {
  it("admits each of Cloudflare's published testing secrets", () => {
    expect(Object.values(TURNSTILE_TESTING_SECRETS).map(isTurnstileTestingSecret)).toEqual([true, true, true]);
  });

  it("refuses a real secret and a lookalike", () => {
    expect([isTurnstileTestingSecret("0x4AAAAAAA-real-secret"), isTurnstileTestingSecret("1x0000000000000000000000000000000AB")]).toEqual([
      false,
      false,
    ]);
  });
});
