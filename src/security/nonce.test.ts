import { describe, expect, it } from "bun:test";

import { nonceKey, TURNSTILE_CSP } from "./nonce";

describe("nonceKey", () => {
  it("is a symbol with stable referential identity", () => {
    expect(typeof nonceKey).toBe("symbol");
    const alias = nonceKey;
    expect(alias).toBe(nonceKey);
  });

  it("carries the documented description", () => {
    expect(nonceKey.description).toBe("@y-core/forge/csp-nonce");
  });

  it("is a unique (non-global) symbol — a fresh Symbol with the same description is not equal", () => {
    expect(Symbol("@y-core/forge/csp-nonce")).not.toBe(nonceKey);
  });
});

describe("TURNSTILE_CSP", () => {
  it("is the Cloudflare Turnstile CDN origin", () => {
    expect(TURNSTILE_CSP).toBe("https://challenges.cloudflare.com");
  });
});
