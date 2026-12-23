import { beforeAll, describe, expect, it } from "bun:test";

import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { utf8Encode } from "../../crypto/primitives/bytes";
import { AUTH_OTP_UNLOCK_TTL_MS } from "../config";
import { importAuthKeyRing } from "../keys/ring";
import { sealAuthToken } from "../keys/token";
import type { AuthKeyPurpose } from "../keys/types";
import { decodeAuthOtpUnlockToken, encodeAuthOtpUnlockToken } from "./email-otp-unlock";

const USER_ID = "0192f0c0-0000-7000-8000-000000000001";
const AT = 1_760_000_000_000;

let keys: KeyRing;

beforeAll(async () => {
  keys = await importAuthKeyRing(["17bd3b2b6521b7cfde60fad521de43d2860704680c51641152e6e05aa786d162"]);
});

function sealed(fields: readonly string[], purpose: AuthKeyPurpose = "unlock"): Promise<string> {
  const payload = fields.map((field) => base64urlEncode(utf8Encode(field))).join(".");
  return sealAuthToken(keys, purpose, payload, AUTH_OTP_UNLOCK_TTL_MS, { now: AT });
}

describe("encodeAuthOtpUnlockToken / decodeAuthOtpUnlockToken", () => {
  it("reads back the account and the lock's stamp the link was minted for", async () => {
    const token = await encodeAuthOtpUnlockToken(keys, { userId: USER_ID, lockedAt: AT - 5 }, AT);
    expect(await decodeAuthOtpUnlockToken(keys, token, AT)).toEqual({ ok: true, data: { userId: USER_ID, lockedAt: AT - 5 } });
  });

  it("holds the link for its lifetime and not a millisecond past it", async () => {
    const token = await encodeAuthOtpUnlockToken(keys, { userId: USER_ID, lockedAt: AT }, AT);
    expect([
      await decodeAuthOtpUnlockToken(keys, token, AT + AUTH_OTP_UNLOCK_TTL_MS - 1),
      await decodeAuthOtpUnlockToken(keys, token, AT + AUTH_OTP_UNLOCK_TTL_MS),
    ]).toEqual([
      { ok: true, data: { userId: USER_ID, lockedAt: AT } },
      { ok: false, error: "expired" },
    ]);
  });

  it("refuses any other payload under the same purpose as unrecognized", async () => {
    const refused = [
      await sealed(["email-change", USER_ID, String(AT)]),
      await sealed(["otp-unlock", USER_ID]),
      await sealed(["otp-unlock", USER_ID, String(AT), "extra"]),
      await sealed(["approve", USER_ID, "held@example.test", String(AT), "new@example.test"]),
      await sealed(["otp-unlock", USER_ID.toUpperCase().replace(/-/g, ""), String(AT)]),
      await sealed(["otp-unlock", "not-a-uuid", String(AT)]),
      await sealed(["otp-unlock", USER_ID, `0${AT}`]),
      await sealed(["otp-unlock", USER_ID, `${AT}.5`]),
      await sealed(["otp-unlock", USER_ID, "9007199254740993"]),
    ];
    refused.push(await sealAuthToken(keys, "unlock", "not*base64url", AUTH_OTP_UNLOCK_TTL_MS, { now: AT }));
    const outcomes = await Promise.all(refused.map((token) => decodeAuthOtpUnlockToken(keys, token, AT)));
    expect(outcomes).toEqual(refused.map(() => ({ ok: false, error: "unrecognized" })));
  });

  it("refuses a well-formed unlock payload sealed under the email-change link's `identity` purpose", async () => {
    const borrowed = await sealed(["otp-unlock", USER_ID, String(AT)], "identity");
    expect(await decodeAuthOtpUnlockToken(keys, borrowed, AT)).toEqual({ ok: false, error: "unrecognized" });
  });

  it("refuses a token sealed for another purpose, a tampered one and one under an unknown key", async () => {
    const token = await encodeAuthOtpUnlockToken(keys, { userId: USER_ID, lockedAt: AT }, AT);
    const other = await importAuthKeyRing(["5c1f0e2a9b7d4c3e8f6a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6a"]);
    const flipped = `${token.slice(0, -2)}${token.at(-2) === "A" ? "B" : "A"}${token.at(-1)}`;
    const outcomes = [
      await decodeAuthOtpUnlockToken(keys, await sealed(["otp-unlock", USER_ID, String(AT)], "verify"), AT),
      await decodeAuthOtpUnlockToken(keys, flipped, AT),
      await decodeAuthOtpUnlockToken(other, token, AT),
      await decodeAuthOtpUnlockToken(keys, "not a token", AT),
    ];
    expect(outcomes).toEqual(outcomes.map(() => ({ ok: false, error: "unrecognized" })));
  });
});
