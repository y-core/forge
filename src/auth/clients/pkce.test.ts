import { describe, expect, it } from "bun:test";

import { installTimingProbe } from "../factors/factors.fixture";
import { derivePkceChallenge, generatePkceVerifier, PKCE_CHALLENGE_SHAPE, verifyPkceProof } from "./pkce";

// RFC 7636 Appendix B: the verifier and the S256 challenge it derives.
const RFC_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const RFC_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("derivePkceChallenge", () => {
  it("derives RFC 7636 Appendix B's challenge from its verifier", async () => {
    expect(await derivePkceChallenge(RFC_VERIFIER)).toBe(RFC_CHALLENGE);
  });
});

describe("generatePkceVerifier", () => {
  it("spells 256 random bits as 43 unreserved characters", () => {
    const verifier = generatePkceVerifier();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generatePkceVerifier()).not.toBe(verifier);
  });

  it("round-trips through its own challenge", async () => {
    const verifier = generatePkceVerifier();
    const challenge = await derivePkceChallenge(verifier);
    expect(challenge).toMatch(PKCE_CHALLENGE_SHAPE);
    expect(await verifyPkceProof({ verifier, challenge, method: "S256" })).toEqual({ ok: true, data: undefined });
  });
});

describe("verifyPkceProof", () => {
  it("admits RFC 7636 Appendix B's verifier against its challenge", async () => {
    expect((await verifyPkceProof({ verifier: RFC_VERIFIER, challenge: RFC_CHALLENGE, method: "S256" })).ok).toBe(true);
  });

  it("refuses the plain method, even when the verifier equals the challenge", async () => {
    expect(await verifyPkceProof({ verifier: RFC_VERIFIER, challenge: RFC_VERIFIER, method: "plain" })).toEqual({
      ok: false,
      error: "method-unsupported",
    });
  });

  it("refuses a method spelled in another case", async () => {
    expect(await verifyPkceProof({ verifier: RFC_VERIFIER, challenge: RFC_CHALLENGE, method: "s256" })).toEqual({
      ok: false,
      error: "method-unsupported",
    });
  });

  it("refuses a verifier of another client", async () => {
    expect(await verifyPkceProof({ verifier: generatePkceVerifier(), challenge: RFC_CHALLENGE, method: "S256" })).toEqual({
      ok: false,
      error: "mismatch",
    });
  });

  it.each([
    ["its own verifier", RFC_VERIFIER, true],
    ["another verifier", "a".repeat(43), false],
  ])("asks the constant-time primitive to compare the challenge with that of %s", async (_label, verifier, matches) => {
    const handle = installTimingProbe();
    try {
      await verifyPkceProof({ verifier, challenge: RFC_CHALLENGE, method: "S256" });
    } finally {
      handle.restore();
    }
    expect(handle.probe.compared).toEqual([matches]);
  });

  it.each([
    ["42 characters", "a".repeat(42)],
    ["129 characters", "a".repeat(129)],
    ["a reserved character", `${"a".repeat(42)}+`],
    ["a space", `${"a".repeat(42)} `],
  ])("refuses a verifier of %s before hashing it", async (_label, verifier) => {
    expect(await verifyPkceProof({ verifier, challenge: RFC_CHALLENGE, method: "S256" })).toEqual({ ok: false, error: "malformed-verifier" });
  });

  it("admits a verifier at either length bound", async () => {
    for (const verifier of ["a".repeat(43), `${"A".repeat(124)}-._~`]) {
      const challenge = await derivePkceChallenge(verifier);
      expect((await verifyPkceProof({ verifier, challenge, method: "S256" })).ok).toBe(true);
    }
  });
});
