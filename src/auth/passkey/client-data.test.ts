import { describe, expect, it } from "bun:test";

import { base64urlEncode } from "../../crypto/primitives/base64";
import { utf8Encode } from "../../crypto/primitives/bytes";
import { installTimingProbe } from "../factors/factors.fixture";
import { parseClientData, verifyClientData } from "./client-data";
import type { ClientDataExpectation } from "./types";

const fixedChallenge = base64urlEncode(new Uint8Array(32).fill(9));
const ORIGIN = "https://example.com";

function clientData(overrides: Record<string, unknown> = {}): Uint8Array<ArrayBuffer> {
  return utf8Encode(JSON.stringify({ type: "webauthn.get", challenge: fixedChallenge, origin: ORIGIN, ...overrides }));
}

const EXPECTED: ClientDataExpectation = { ceremony: "authenticate", challenge: fixedChallenge, origin: ORIGIN };

describe("parseClientData", () => {
  it("reads the four fields it uses", () => {
    expect(parseClientData(clientData({ crossOrigin: false }))).toEqual({
      ok: true,
      data: { type: "webauthn.get", challenge: fixedChallenge, origin: ORIGIN, crossOrigin: false },
    });
  });

  it("omits crossOrigin when the authenticator sent none", () => {
    expect(parseClientData(clientData())).toEqual({ ok: true, data: { type: "webauthn.get", challenge: fixedChallenge, origin: ORIGIN } });
  });

  it("refuses a `crossOrigin` that is not a boolean or a `topOrigin` that is not a string, rather than dropping it unread", () => {
    for (const mistyped of [{ crossOrigin: "true" }, { crossOrigin: 1 }, { crossOrigin: null }, { topOrigin: 7 }, { topOrigin: null }]) {
      expect(verifyClientData(clientData(mistyped), EXPECTED)).toEqual({ ok: false, error: "malformed" });
    }
  });

  it("refuses bytes that are not JSON, are not an object, or lack a required field", () => {
    expect(parseClientData(utf8Encode("not json"))).toEqual({ ok: false, error: "malformed" });
    expect(parseClientData(utf8Encode("[1,2]"))).toEqual({ ok: false, error: "malformed" });
    expect(parseClientData(utf8Encode("null"))).toEqual({ ok: false, error: "malformed" });
    expect(parseClientData(utf8Encode(JSON.stringify({ type: "webauthn.get", origin: ORIGIN })))).toEqual({ ok: false, error: "malformed" });
    for (const mistyped of [{ type: 7 }, { challenge: 7 }, { origin: 7 }]) {
      expect(parseClientData(clientData(mistyped))).toEqual({ ok: false, error: "malformed" });
    }
  });
});

describe("verifyClientData — the ceremony type", () => {
  it("accepts webauthn.get for an authentication and webauthn.create for a registration", () => {
    expect(verifyClientData(clientData(), EXPECTED).ok).toBe(true);
    expect(verifyClientData(clientData({ type: "webauthn.create" }), { ...EXPECTED, ceremony: "register" }).ok).toBe(true);
  });

  it("refuses a registration's client data presented to an authentication, and the reverse", () => {
    expect(verifyClientData(clientData({ type: "webauthn.create" }), EXPECTED)).toEqual({ ok: false, error: "type-mismatch" });
    expect(verifyClientData(clientData(), { ...EXPECTED, ceremony: "register" })).toEqual({ ok: false, error: "type-mismatch" });
  });

  it("refuses a type it does not know", () => {
    expect(verifyClientData(clientData({ type: "webauthn.other" }), EXPECTED)).toEqual({ ok: false, error: "type-mismatch" });
  });
});

describe("verifyClientData — the origin", () => {
  it("accepts the exact configured origin", () => {
    expect(verifyClientData(clientData(), EXPECTED).ok).toBe(true);
  });

  it("refuses every near-miss an attacker can register", () => {
    const rows: readonly string[] = [
      "https://example.com.evil.test",
      "https://example.com.evil.test/",
      "https://evil.test/https://example.com",
      "https://example.com:8443",
      "http://example.com",
      "https://sub.example.com",
      "https://example.com/",
      "https://Example.com",
      "https://xn--exmple-cua.com",
      "",
    ];
    for (const origin of rows) {
      expect(`${origin}: ${verifyClientData(clientData({ origin }), EXPECTED).ok ? "accepted" : "refused"}`).toBe(`${origin}: refused`);
    }
  });

  it("names origin-mismatch specifically, so a regression cannot hide behind another check", () => {
    expect(verifyClientData(clientData({ origin: "https://example.com.evil.test" }), EXPECTED)).toEqual({ ok: false, error: "origin-mismatch" });
  });
});

describe("verifyClientData — the challenge", () => {
  it("refuses a challenge from another ceremony", () => {
    const other = base64urlEncode(new Uint8Array(32).fill(8));
    expect(verifyClientData(clientData({ challenge: other }), EXPECTED)).toEqual({ ok: false, error: "challenge-mismatch" });
  });

  it("refuses a truncated prefix of the right challenge", () => {
    expect(verifyClientData(clientData({ challenge: fixedChallenge.slice(0, 20) }), EXPECTED)).toEqual({ ok: false, error: "challenge-mismatch" });
  });

  it("refuses the right challenge with anything appended", () => {
    expect(verifyClientData(clientData({ challenge: `${fixedChallenge}AA` }), EXPECTED)).toEqual({ ok: false, error: "challenge-mismatch" });
  });

  it("refuses an empty challenge", () => {
    expect(verifyClientData(clientData({ challenge: "" }), EXPECTED)).toEqual({ ok: false, error: "challenge-mismatch" });
  });
});

describe("verifyClientData — cross-origin", () => {
  it("accepts crossOrigin: false and an absent crossOrigin", () => {
    expect(verifyClientData(clientData({ crossOrigin: false }), EXPECTED).ok).toBe(true);
    expect(verifyClientData(clientData(), EXPECTED).ok).toBe(true);
  });

  it("refuses a ceremony run inside a third party's frame", () => {
    expect(verifyClientData(clientData({ crossOrigin: true }), EXPECTED)).toEqual({ ok: false, error: "cross-origin" });
  });

  it("refuses a reported topOrigin rather than dropping it unread", () => {
    expect(verifyClientData(clientData({ topOrigin: "https://embedder.test" }), EXPECTED)).toEqual({ ok: false, error: "top-origin" });
    expect(verifyClientData(clientData({ crossOrigin: true, topOrigin: "https://embedder.test" }), EXPECTED)).toEqual({
      ok: false,
      error: "cross-origin",
    });
  });

  it("keeps topOrigin on the parse, so the refusal above has something to judge", () => {
    expect(parseClientData(clientData({ topOrigin: "https://embedder.test" }))).toEqual({
      ok: true,
      data: { type: "webauthn.get", challenge: fixedChallenge, origin: ORIGIN, topOrigin: "https://embedder.test" },
    });
  });
});

describe("verifyClientData — the challenge comparison", () => {
  it.each([
    ["the expected challenge", fixedChallenge, true],
    ["another challenge", base64urlEncode(new Uint8Array(32).fill(8)), false],
  ])("asks the constant-time primitive about %s", (_label, challenge, matches) => {
    const handle = installTimingProbe();
    try {
      verifyClientData(clientData({ challenge }), EXPECTED);
    } finally {
      handle.restore();
    }
    expect(handle.probe.compared).toEqual([matches]);
  });
});
