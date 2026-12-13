import { describe, expect, it } from "bun:test";

import { deriveRecoveryCodes, deriveTotpCodes } from "./totp";

// RFC 6238 Appendix B's seeds, base32-encoded; the codes are that appendix's and RFC 4226 Appendix D's.
const SHA1_SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const SHA256_SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";
const SHA512_SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA";

const uri = (params: Record<string, string>): string => `otpauth://totp/Forge:ada@example.com?${new URLSearchParams(params).toString()}`;

describe("deriveTotpCodes", () => {
  it("reads SHA-1, six digits and a 30-second period when the URI names none", async () => {
    expect(await deriveTotpCodes(uri({ secret: SHA1_SEED }), 59_000)).toEqual({ previous: "755224", current: "287082" });
  });

  it("keeps a code's leading zero", async () => {
    expect((await deriveTotpCodes(uri({ secret: SHA1_SEED, digits: "8" }), 1_111_111_109_000)).current).toBe("07081804");
  });

  it("uses the algorithm the URI names", async () => {
    expect((await deriveTotpCodes(uri({ secret: SHA256_SEED, digits: "8", algorithm: "SHA256" }), 59_000)).current).toBe("46119246");
    expect((await deriveTotpCodes(uri({ secret: SHA512_SEED, digits: "8", algorithm: "SHA512" }), 59_000)).current).toBe("90693936");
  });

  it("steps by the period the URI names", async () => {
    expect(await deriveTotpCodes(uri({ secret: SHA1_SEED, period: "60" }), 119_000)).toEqual({ previous: "755224", current: "287082" });
  });

  it("refuses an algorithm RFC 6238 does not define", async () => {
    await expect(deriveTotpCodes(uri({ secret: SHA1_SEED, algorithm: "MD5" }), 59_000)).rejects.toThrow(
      "deriveTotpCodes: unsupported algorithm MD5",
    );
  });
});

describe("deriveRecoveryCodes", () => {
  it("reads the same secret from its bare, lowercased-and-spaced and otpauth URI forms", async () => {
    const bare = await deriveRecoveryCodes(SHA1_SEED);
    const spaced = SHA1_SEED.toLowerCase().replace(/(.{4})/g, "$1 ");
    expect([await deriveRecoveryCodes(spaced), await deriveRecoveryCodes(uri({ secret: SHA1_SEED }))]).toEqual([bare, bare]);
  });

  it.each([
    { name: "a secret that is not base32", input: "not-base32!0189", message: `base32Decode: "-" is not a base32 character` },
    { name: "an empty secret", input: "", message: "deriveRecoveryCodes: the secret is empty" },
    { name: "an otpauth URI with no secret", input: uri({ issuer: "Forge" }), message: "deriveRecoveryCodes: the secret is empty" },
  ])("refuses $name", async ({ input, message }) => {
    await expect(deriveRecoveryCodes(input)).rejects.toThrow(message);
  });
});
