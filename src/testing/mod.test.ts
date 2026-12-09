import { describe, expect, it } from "bun:test";

import { TURNSTILE_TEST_KEYS as homeTurnstileKeys } from "../form/turnstile-keys.dev";
import { TURNSTILE_TEST_KEYS } from "./mod";

describe("testing barrel", () => {
  it("hands the Turnstile test keys out as the same object", () => {
    expect(TURNSTILE_TEST_KEYS).toBe(homeTurnstileKeys);
  });
});
