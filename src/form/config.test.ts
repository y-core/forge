import { describe, expect, it } from "bun:test";

import { AUTH_SESSION_IDLE_MS } from "../auth/config";
import { v } from "../validation/validation";
import { CSRF_MAX_AGE_MS_DEFAULT, TurnstileConfigSchema } from "./config";

describe("TurnstileConfigSchema", () => {
  it("accepts valid secretKey and siteKey", () => {
    const result = v.safeParse(TurnstileConfigSchema, { secretKey: "secret", siteKey: "site" });
    expect(result.success).toBe(true);
  });

  it("rejects when secretKey is missing", () => {
    const result = v.safeParse(TurnstileConfigSchema, { siteKey: "site" });
    expect(result.success).toBe(false);
  });

  it("rejects when siteKey is missing", () => {
    const result = v.safeParse(TurnstileConfigSchema, { secretKey: "secret" });
    expect(result.success).toBe(false);
  });
});

describe("CSRF_MAX_AGE_MS_DEFAULT", () => {
  it("is 24 hours, past the 20 hours WCAG 2.2.1 exempts", () => {
    expect(CSRF_MAX_AGE_MS_DEFAULT).toBe(24 * 60 * 60 * 1000);
  });

  it("equals the auth session's idle bound, so a form open in a live session is not refused for its age", () => {
    expect(CSRF_MAX_AGE_MS_DEFAULT).toBe(AUTH_SESSION_IDLE_MS);
  });
});
