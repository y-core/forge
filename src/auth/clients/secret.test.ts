import { describe, expect, it } from "bun:test";

import { base64urlDecode } from "../../crypto/primitives/base64";
import { bytesToHex } from "../../crypto/primitives/bytes";
import { installTimingProbe } from "../factors/factors.fixture";
import { CLIENT_SECRET_BYTES, generateClientSecret, hashClientSecret, verifyClientSecret } from "./secret";

describe("generateClientSecret", () => {
  it("spells 256 random bits as unpadded base64url", () => {
    const secret = generateClientSecret();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(base64urlDecode(secret).byteLength).toBe(CLIENT_SECRET_BYTES);
    expect(generateClientSecret()).not.toBe(secret);
  });
});

describe("hashClientSecret", () => {
  it("is the 32-byte SHA-256 the clients table stores", async () => {
    const hash = await hashClientSecret("abc");
    expect(hash.byteLength).toBe(32);
    expect(bytesToHex(hash)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("verifyClientSecret", () => {
  it("names the current slot for the current secret", async () => {
    const current = generateClientSecret();
    const slots = { secretHash: await hashClientSecret(current), previousSecretHash: await hashClientSecret(generateClientSecret()) };
    expect(await verifyClientSecret(current, slots)).toEqual({ ok: true, data: "current" });
  });

  it("names the previous slot for the secret a rotation is replacing", async () => {
    const previous = generateClientSecret();
    const slots = { secretHash: await hashClientSecret(generateClientSecret()), previousSecretHash: await hashClientSecret(previous) };
    expect(await verifyClientSecret(previous, slots)).toEqual({ ok: true, data: "previous" });
  });

  it("refuses a secret in neither slot", async () => {
    const slots = {
      secretHash: await hashClientSecret(generateClientSecret()),
      previousSecretHash: await hashClientSecret(generateClientSecret()),
    };
    expect(await verifyClientSecret(generateClientSecret(), slots)).toEqual({ ok: false, error: "mismatch" });
  });

  it("refuses an unknown secret when the previous slot is empty", async () => {
    const slots = { secretHash: await hashClientSecret(generateClientSecret()), previousSecretHash: null };
    expect(await verifyClientSecret(generateClientSecret(), slots)).toEqual({ ok: false, error: "mismatch" });
  });

  it("admits the current secret when the previous slot is empty", async () => {
    const current = generateClientSecret();
    expect(await verifyClientSecret(current, { secretHash: await hashClientSecret(current), previousSecretHash: null })).toEqual({
      ok: true,
      data: "current",
    });
  });

  it.each([
    ["the current secret", "current", [true, false]],
    ["the previous secret", "previous", [false, true]],
    ["neither secret", "neither", [false, false]],
    ["the current secret and no previous slot", "alone", [true, true]],
  ])("asks the constant-time primitive about both slots for %s", async (_label, which, compared) => {
    const [current, previous] = [generateClientSecret(), generateClientSecret()];
    const slots = { secretHash: await hashClientSecret(current), previousSecretHash: which === "alone" ? null : await hashClientSecret(previous) };
    const presented = which === "neither" ? generateClientSecret() : which === "previous" ? previous : current;
    const handle = installTimingProbe();
    try {
      await verifyClientSecret(presented, slots);
    } finally {
      handle.restore();
    }
    expect(handle.probe.compared).toEqual(compared);
  });

  it.each([
    ["an empty string", ""],
    ["a padded spelling", `${generateClientSecret()}=`],
    ["a short secret", generateClientSecret().slice(0, 42)],
    ["standard base64", `${"A".repeat(41)}+/`],
  ])("refuses %s as malformed", async (_label, presented) => {
    const slots = { secretHash: await hashClientSecret(presented), previousSecretHash: null };
    expect(await verifyClientSecret(presented, slots)).toEqual({ ok: false, error: "malformed" });
  });
});
