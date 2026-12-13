import { describe, expect, it } from "bun:test";

import { base32Decode } from "../../crypto/primitives/base32";
import { AUTH_RECOVERY_CODE_BYTES, AUTH_RECOVERY_CODE_COUNT } from "../config";
import { normalizeRecoveryCode } from "./recovery-code";
import { decodeWrittenTotpSecret, deriveRecoveryCodesFromSecret } from "./recovery-code-derivation";

// RFC 4648 §6: "JBSWY3DPEHPK3PXP" is the base32 of these ten bytes, "Hello!" then 0xDEADBEEF.
const secretBytes = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x21, 0xde, 0xad, 0xbe, 0xef]);
const otherSecretBytes = base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
const CODE_SHAPE = /^[A-Z2-7]{4}(-[A-Z2-7]{4}){5}$/;

async function labelMacs(): Promise<Uint8Array[]> {
  const key = await crypto.subtle.importKey("raw", secretBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const labels = Array.from({ length: AUTH_RECOVERY_CODE_COUNT }, (_, index) => `forge-fixture-recovery-code:${index}`);
  const macs = await Promise.all(labels.map((label) => crypto.subtle.sign("HMAC", key, new TextEncoder().encode(label))));
  return macs.map((mac) => new Uint8Array(mac).slice(0, AUTH_RECOVERY_CODE_BYTES));
}

describe("deriveRecoveryCodesFromSecret", () => {
  it("derives the configured count of distinct codes in the shape the factor issues and accepts", async () => {
    const codes = await deriveRecoveryCodesFromSecret(secretBytes);
    expect([codes.length, new Set(codes).size]).toEqual([AUTH_RECOVERY_CODE_COUNT, AUTH_RECOVERY_CODE_COUNT]);
    expect(codes.filter((code) => !CODE_SHAPE.test(code) || normalizeRecoveryCode(code) === null)).toEqual([]);
  });

  it("derives the same codes every time", async () => {
    expect(await deriveRecoveryCodesFromSecret(secretBytes)).toEqual(await deriveRecoveryCodesFromSecret(secretBytes));
  });

  it("derives a disjoint set from a different secret", async () => {
    const theirs = new Set(await deriveRecoveryCodesFromSecret(otherSecretBytes));
    expect((await deriveRecoveryCodesFromSecret(secretBytes)).filter((code) => theirs.has(code))).toEqual([]);
  });

  it("spells the first bytes of HMAC-SHA-256 over the indexed label, keyed by the secret", async () => {
    const codes = await deriveRecoveryCodesFromSecret(secretBytes);
    expect(codes.map((code) => base32Decode(code.replaceAll("-", "")))).toEqual(await labelMacs());
    expect([codes[0], codes[AUTH_RECOVERY_CODE_COUNT - 1]]).toEqual(["J24J-VHR2-4OAS-MSM3-UTH2-NFHJ", "RX5U-NAVH-WFI7-W2LU-B6PB-XJBI"]);
  });

  it("refuses a zero-byte secret", async () => {
    await expect(deriveRecoveryCodesFromSecret(new Uint8Array())).rejects.toThrow("deriveRecoveryCodes: the secret is empty");
  });
});

describe("decodeWrittenTotpSecret", () => {
  it.each(["JBSWY3DPEHPK3PXP", "jbsw y3dp ehpk 3pxp", "JBSWY3DP\tEHPK3PXP\n"])("decodes %p to the secret's bytes", (written) => {
    expect(decodeWrittenTotpSecret(written)).toEqual(secretBytes);
  });

  it("refuses a secret that is not base32", () => {
    expect(() => decodeWrittenTotpSecret("not base32!")).toThrow();
  });
});
