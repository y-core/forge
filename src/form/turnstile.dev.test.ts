import { afterEach, describe, expect, it } from "bun:test";

import { verifyTurnstileWith } from "./turnstile";
import { TURNSTILE_TESTING_SECRETS } from "./turnstile-testing-secrets";
import { admitsTestingSecret } from "./turnstile.dev";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("admitsTestingSecret", () => {
  it("throws before siteverify is called on every published testing secret, in a run that does not arm the development build", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return Response.json({ success: true, hostname: "example.com" });
    }) as unknown as typeof fetch;
    const fd = new FormData();
    fd.append("cf-turnstile-response", "solved");

    for (const secret of Object.values(TURNSTILE_TESTING_SECRETS)) {
      await expect(verifyTurnstileWith(fd, secret, { expectedHostname: "example.com" }, admitsTestingSecret)).rejects.toThrow(
        "Cloudflare's Turnstile testing secrets",
      );
    }
    expect(calls).toBe(0);
  });

  it("answers false for a real secret in that run", () => {
    expect(admitsTestingSecret("0x4AAAAAAA-real-secret")).toBe(false);
  });
});
