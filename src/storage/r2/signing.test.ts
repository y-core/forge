import { describe, expect, it, spyOn } from "bun:test";

import { HMAC_DOMAIN, importKeyRing, importKeyRingUnder } from "../../crypto/keyring/ring";
import { resolveKeyRingKey } from "../../crypto/keyring/subkey";
import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlDecodeOrNull, base64urlEncode } from "../../crypto/primitives/base64";
import { hmacSign } from "../../crypto/primitives/hmac";
import { createSignedObjectUrl, MAX_SIGNED_URL_LIFETIME, verifySignedObjectUrl } from "./signing";

const SECRET_A = "5e1d0c7a9b3f28e46a0d91c7b52f8e3a4c6d17b09e2f5a83c1d4e6b7f9a02c58";
const SECRET_B = "c83a1f6e0d29b74a5e8f13c6d0b9a2e7f41c5d8b36a09e2f7c1b4d6e8a3f5b90";

function ringOf(...secrets: [string, ...string[]]): Promise<KeyRing> {
  return importKeyRing(secrets);
}

function purposeKey(ring: KeyRing, purpose: string): Promise<CryptoKey> {
  const key = resolveKeyRingKey(ring, { domain: HMAC_DOMAIN, kid: ring.activeKeyId, purpose }, "hmac");
  if (!key) throw new Error(`test ring has no key for "${ring.activeKeyId}"`);
  return key;
}

function signingPayloadOf(kid: string, objectKey: string, exp: number, context = "path:/"): string {
  return `${kid.length}:${kid}|${objectKey.length}:${objectKey}|${exp}|${context.length}:${context}`;
}

function withParam(url: string, name: string, value: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set(name, value);
  return parsed.toString();
}

describe("createSignedObjectUrl / verifySignedObjectUrl", () => {
  it("creates a verifiable signed URL", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://cdn.example.com/download", "photos/sunset.jpg");
    expect(await verifySignedObjectUrl(ring, url)).toEqual({ ok: true, data: "photos/sunset.jpg" });
  });

  it("includes key, exp, kid, and sig query params, the kid being the ring's active one", async () => {
    const ring = await ringOf(SECRET_A);
    const parsed = new URL(await createSignedObjectUrl(ring, "https://cdn.example.com/", "file.txt"));
    expect([...parsed.searchParams.keys()]).toEqual(["key", "exp", "kid", "sig"]);
    expect(parsed.searchParams.get("key")).toBe("file.txt");
    expect(parsed.searchParams.get("exp")).toMatch(/^\d+$/);
    expect(parsed.searchParams.get("kid")).toBe(ring.activeKeyId);
    expect(parsed.searchParams.get("sig")).not.toBe("");
  });

  it("signs under the first secret of the ring", async () => {
    const ring = await ringOf(SECRET_B, SECRET_A);
    const firstOnly = await ringOf(SECRET_B);
    const url = await createSignedObjectUrl(ring, "https://x.com/", "file.txt");
    expect(new URL(url).searchParams.get("kid")).toBe(firstOnly.activeKeyId);
  });

  it("signs the kid, object key, expiry and path in a length-prefixed layout", async () => {
    const ring = await ringOf(SECRET_A);
    const now = spyOn(Date, "now").mockReturnValue(1_790_000_000_000);
    try {
      const objectKey = "photos/sunset.jpg";
      const parsed = new URL(await createSignedObjectUrl(ring, "https://x.com/", objectKey));
      const kid = ring.activeKeyId;
      const exp = 1_790_000_000 + 3600;
      const expected = base64urlEncode(await hmacSign(await purposeKey(ring, "signed-url"), signingPayloadOf(kid, objectKey, exp)));
      expect(parsed.searchParams.get("exp")).toBe(String(exp));
      expect(parsed.searchParams.get("sig")).toBe(expected);
    } finally {
      now.mockRestore();
    }
  });

  it("signs and verifies a pinned URL byte for byte", async () => {
    const pinned = "https://x.com/?key=photos%2Fsunset.jpg&exp=1790003600&kid=VPQBGq8C&sig=ht4ya0za8Ml5kcTnWnDfl-79wZOV6Lg8j7VBsuLaaTg";
    const ring = await ringOf(SECRET_A);
    const now = spyOn(Date, "now").mockReturnValue(1_790_000_000_000);
    try {
      expect(await createSignedObjectUrl(ring, "https://x.com/", "photos/sunset.jpg")).toBe(pinned);
      expect(await verifySignedObjectUrl(ring, pinned)).toEqual({ ok: true, data: "photos/sunset.jpg" });
    } finally {
      now.mockRestore();
    }
  });

  it("refuses to sign when the ring holds no key for its active key id", async () => {
    const ring = await ringOf(SECRET_A);
    const broken: KeyRing = { activeKeyId: "missing-kid0", keys: ring.keys };
    await expect(createSignedObjectUrl(broken, "https://x.com/", "file.txt")).rejects.toThrow(/^createSignedObjectUrl:/);
  });

  it("returns invalid-signature for a tampered signature", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/", "obj.png");
    expect(await verifySignedObjectUrl(ring, withParam(url, "sig", "tampered"))).toEqual({ ok: false, error: "invalid-signature" });
  });

  it("refuses every re-spelling of a valid sig and still verifies the canonical one", async () => {
    const ring = await ringOf(SECRET_A);
    // Mint until the sig carries a `-` or `_`, so the standard-alphabet re-spelling differs from it.
    let url = "";
    let sig = "";
    for (let i = 0; !/[-_]/.test(sig); i++) {
      url = await createSignedObjectUrl(ring, "https://x.com/", `file-${i}.txt`);
      sig = new URL(url).searchParams.get("sig")!;
    }
    const last = sig.at(-1)!;
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const respellings = {
      "a flipped trailing bit": sig.slice(0, -1) + alphabet[alphabet.indexOf(last) ^ 1],
      "= padding": `${sig}=`,
      "the standard alphabet": sig.replace(/-/g, "+").replace(/_/g, "/"),
      "trailing whitespace": `${sig} `,
    };
    expect(await verifySignedObjectUrl(ring, url)).toEqual({ ok: true, data: new URL(url).searchParams.get("key")! });
    for (const [shape, respelled] of Object.entries(respellings)) {
      expect({ shape, lenient: base64urlDecodeOrNull(respelled) }).toEqual({ shape, lenient: base64urlDecodeOrNull(sig) });
      expect({ shape, verdict: await verifySignedObjectUrl(ring, withParam(url, "sig", respelled)) }).toEqual({
        shape,
        verdict: { ok: false, error: "invalid-signature" },
      });
    }
  });

  it("returns invalid-signature for a tampered key param", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/", "original.png");
    expect(await verifySignedObjectUrl(ring, withParam(url, "key", "hacked.png"))).toEqual({ ok: false, error: "invalid-signature" });
  });

  it("returns invalid-signature for an extended expiry", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/", "file.txt");
    const exp = Number(new URL(url).searchParams.get("exp"));
    expect(await verifySignedObjectUrl(ring, withParam(url, "exp", String(exp + 3600)))).toEqual({ ok: false, error: "invalid-signature" });
  });

  it("returns invalid-signature when the kid is swapped for another key in the ring", async () => {
    const ring = await ringOf(SECRET_A, SECRET_B);
    const kidB = (await ringOf(SECRET_B)).activeKeyId;
    const url = await createSignedObjectUrl(ring, "https://x.com/", "file.txt");
    expect(await verifySignedObjectUrl(ring, withParam(url, "kid", kidB))).toEqual({ ok: false, error: "invalid-signature" });
  });

  it("returns invalid-signature when the kid is swapped for another kid naming the same key", async () => {
    const base = await ringOf(SECRET_A);
    const ring: KeyRing = { activeKeyId: base.activeKeyId, keys: { ...base.keys, k2: base.keys[base.activeKeyId]! } };
    const url = await createSignedObjectUrl(ring, "https://x.com/", "file.txt");
    expect(await verifySignedObjectUrl(ring, withParam(url, "kid", "k2"))).toEqual({ ok: false, error: "invalid-signature" });
  });

  it("returns unknown-key for a kid the ring does not hold", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/", "file.txt");
    expect(await verifySignedObjectUrl(ring, withParam(url, "kid", "nosuchkid000"))).toEqual({ ok: false, error: "unknown-key" });
  });

  it("returns unknown-key ahead of invalid-signature for an unknown kid whose sig does not decode", async () => {
    const ring = await ringOf(SECRET_A);
    const url = withParam(await createSignedObjectUrl(ring, "https://x.com/", "file.txt"), "kid", "nosuchkid000");
    expect(await verifySignedObjectUrl(ring, withParam(url, "sig", "!!!"))).toEqual({ ok: false, error: "unknown-key" });
  });

  for (const kid of ["constructor", "__proto__", "toString"]) {
    it(`returns unknown-key for a prototype-named kid of ${kid}`, async () => {
      const ring = await ringOf(SECRET_A);
      const url = await createSignedObjectUrl(ring, "https://x.com/", "file.txt");
      expect(await verifySignedObjectUrl(ring, withParam(url, "kid", kid))).toEqual({ ok: false, error: "unknown-key" });
    });
  }

  it("returns invalid-format for a URL without a kid", async () => {
    const ring = await ringOf(SECRET_A);
    const parsed = new URL(await createSignedObjectUrl(ring, "https://x.com/", "file.txt"));
    parsed.searchParams.delete("kid");
    expect(await verifySignedObjectUrl(ring, parsed.toString())).toEqual({ ok: false, error: "invalid-format" });
  });

  it("verifies a URL through the whole second it expires in", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/", "file.txt", { expiresInSeconds: 60 });
    const exp = Number(new URL(url).searchParams.get("exp"));
    const now = spyOn(Date, "now").mockReturnValue(exp * 1000 + 999);
    try {
      expect(await verifySignedObjectUrl(ring, url)).toEqual({ ok: true, data: "file.txt" });
    } finally {
      now.mockRestore();
    }
  });

  it("returns expired for a URL past its expiry", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/", "file.txt", { expiresInSeconds: 60 });
    const exp = Number(new URL(url).searchParams.get("exp"));
    const now = spyOn(Date, "now").mockReturnValue((exp + 1) * 1000);
    try {
      expect(await verifySignedObjectUrl(ring, url)).toEqual({ ok: false, error: "expired" });
    } finally {
      now.mockRestore();
    }
  });

  it("returns expired, not unknown-key, for an expired URL whose key has left the ring", async () => {
    const url = await createSignedObjectUrl(await ringOf(SECRET_A), "https://x.com/", "file.txt", { expiresInSeconds: 60 });
    const exp = Number(new URL(url).searchParams.get("exp"));
    const ringB = await ringOf(SECRET_B);
    const now = spyOn(Date, "now").mockReturnValue((exp + 1) * 1000);
    try {
      expect(await verifySignedObjectUrl(ringB, url)).toEqual({ ok: false, error: "expired" });
    } finally {
      now.mockRestore();
    }
  });

  for (const lifetime of [0, -1, 1.5, MAX_SIGNED_URL_LIFETIME + 1]) {
    it(`refuses to sign a lifetime of ${lifetime} seconds`, async () => {
      const ring = await ringOf(SECRET_A);
      const signing = createSignedObjectUrl(ring, "https://x.com/", "file.txt", { expiresInSeconds: lifetime });
      await expect(signing).rejects.toThrow(/^createSignedObjectUrl:/);
    });
  }

  it("signs a lifetime of exactly MAX_SIGNED_URL_LIFETIME", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/", "file.txt", { expiresInSeconds: MAX_SIGNED_URL_LIFETIME });
    expect(await verifySignedObjectUrl(ring, url)).toEqual({ ok: true, data: "file.txt" });
  });

  for (const exp of ["123abc", "-5", "1e10"]) {
    it(`returns invalid-format for a non-digit exp of ${exp}`, async () => {
      const ring = await ringOf(SECRET_A);
      const url = await createSignedObjectUrl(ring, "https://x.com/", "file.txt");
      expect(await verifySignedObjectUrl(ring, withParam(url, "exp", exp))).toEqual({ ok: false, error: "invalid-format" });
    });
  }

  it("returns invalid-format for a malformed URL", async () => {
    const ring = await ringOf(SECRET_A);
    expect(await verifySignedObjectUrl(ring, "not-a-url")).toEqual({ ok: false, error: "invalid-format" });
  });

  it("returns invalid-format when required params are missing", async () => {
    const ring = await ringOf(SECRET_A);
    expect(await verifySignedObjectUrl(ring, "https://x.com/?key=a&exp=9999999999")).toEqual({ ok: false, error: "invalid-format" });
  });

  it("round-trips a key containing the '|' delimiter (length-prefixed payload)", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/", "weird|name|with|pipes.txt");
    expect(await verifySignedObjectUrl(ring, url)).toEqual({ ok: true, data: "weird|name|with|pipes.txt" });
  });

  it("refuses an unexpired signature over the same fields joined without their length prefixes", async () => {
    const ring = await ringOf(SECRET_A);
    const parsed = new URL(await createSignedObjectUrl(ring, "https://x.com/", "a|b"));
    const joined = `${ring.activeKeyId}|a|b|${parsed.searchParams.get("exp")}|path:/`;
    parsed.searchParams.set("sig", base64urlEncode(await hmacSign(await purposeKey(ring, "signed-url"), joined)));
    expect(await verifySignedObjectUrl(ring, parsed.toString())).toEqual({ ok: false, error: "invalid-signature" });
  });
});

describe("signed URL key rotation", () => {
  it("verifies a URL signed under the old ring during and not after the overlap", async () => {
    const url = await createSignedObjectUrl(await ringOf(SECRET_A), "https://x.com/", "file.txt");
    expect(await verifySignedObjectUrl(await ringOf(SECRET_A), url)).toEqual({ ok: true, data: "file.txt" });
    expect(await verifySignedObjectUrl(await ringOf(SECRET_B, SECRET_A), url)).toEqual({ ok: true, data: "file.txt" });
    expect(await verifySignedObjectUrl(await ringOf(SECRET_B), url)).toEqual({ ok: false, error: "unknown-key" });
  });

  it("verifies a URL signed during the overlap once the old secret is retired", async () => {
    const url = await createSignedObjectUrl(await ringOf(SECRET_B, SECRET_A), "https://x.com/", "file.txt");
    expect(await verifySignedObjectUrl(await ringOf(SECRET_B), url)).toEqual({ ok: true, data: "file.txt" });
  });
});

describe("signed URL key-ring refusals", () => {
  const AUTH_DOMAIN = { keyIdLabel: "y-core/forge/test/auth/kid", subkeyLabel: "y-core/forge/test/auth/v1" };

  it("refuses to sign under the auth key ring", async () => {
    const authRing = await importKeyRingUnder("importAuthKeyRing", AUTH_DOMAIN, [SECRET_A]);
    await expect(createSignedObjectUrl(authRing, "https://x.com/", "file.txt")).rejects.toThrow(
      `createSignedObjectUrl: active key id "${authRing.activeKeyId}" is not one importKeyRing derives`,
    );
  });

  it("refuses to verify under the auth key ring", async () => {
    const url = await createSignedObjectUrl(await ringOf(SECRET_A), "https://x.com/", "file.txt");
    const authRing = await importKeyRingUnder("importAuthKeyRing", AUTH_DOMAIN, [SECRET_A]);
    await expect(verifySignedObjectUrl(authRing, url)).rejects.toThrow(
      `verifySignedObjectUrl: active key id "${authRing.activeKeyId}" is not one importKeyRing derives`,
    );
  });
});

describe("signed URL subkey separation", () => {
  it("refuses a signature made under the same ring's csrf subkey", async () => {
    const ring = await ringOf(SECRET_A);
    const exp = Math.floor(Date.now() / 1000) + 60;
    const sig = base64urlEncode(await hmacSign(await purposeKey(ring, "csrf"), signingPayloadOf(ring.activeKeyId, "file.txt", exp)));
    const url = `https://x.com/?key=file.txt&exp=${exp}&kid=${ring.activeKeyId}&sig=${sig}`;
    expect(await verifySignedObjectUrl(ring, url)).toEqual({ ok: false, error: "invalid-signature" });
  });

  it("never signs under the root key itself", async () => {
    const ring = await ringOf(SECRET_A);
    const parsed = new URL(await createSignedObjectUrl(ring, "https://x.com/", "file.txt"));
    const root = await crypto.subtle.importKey("raw", ring.keys[ring.activeKeyId]!, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const rootSig = base64urlEncode(await hmacSign(root, signingPayloadOf(ring.activeKeyId, "file.txt", Number(parsed.searchParams.get("exp")))));
    expect(parsed.searchParams.get("sig")).not.toBe(rootSig);
  });
});

describe("signed URL context binding", () => {
  function onPath(url: string, pathname: string): string {
    const parsed = new URL(url);
    parsed.pathname = pathname;
    return parsed.toString();
  }

  it("verifies a link on the path it was minted for", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt");
    expect(await verifySignedObjectUrl(ring, url)).toEqual({ ok: true, data: "file.txt" });
  });

  const otherPaths = ["/invoices", "/avatars/", "/Avatars", "/avatars/extra", "/"];
  for (const pathname of otherPaths) {
    it(`refuses a link minted for /avatars when presented on ${pathname} under the same ring`, async () => {
      const ring = await ringOf(SECRET_A);
      const url = await createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt");
      expect(await verifySignedObjectUrl(ring, onPath(url, pathname))).toEqual({ ok: false, error: "invalid-signature" });
    });
  }

  it("binds the path alone, so the same path on another origin verifies", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://worker.example.com/avatars", "file.txt");
    const elsewhere = new URL(url);
    elsewhere.host = "cdn.example.com";
    expect(await verifySignedObjectUrl(ring, elsewhere.toString())).toEqual({ ok: true, data: "file.txt" });
  });

  it("verifies a scoped link under the same scope on any path", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt", { scope: "media" });
    expect(await verifySignedObjectUrl(ring, url, { scope: "media" })).toEqual({ ok: true, data: "file.txt" });
    expect(await verifySignedObjectUrl(ring, onPath(url, "/invoices"), { scope: "media" })).toEqual({ ok: true, data: "file.txt" });
  });

  it("refuses a link minted under one scope when verified under another", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt", { scope: "media" });
    expect(await verifySignedObjectUrl(ring, url, { scope: "billing" })).toEqual({ ok: false, error: "invalid-signature" });
  });

  it("refuses a scoped link verified with no scope, on the very path it was minted on", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt", { scope: "media" });
    expect(await verifySignedObjectUrl(ring, url)).toEqual({ ok: false, error: "invalid-signature" });
  });

  for (const scope of ["/avatars", "path:/avatars"]) {
    it(`refuses a path-bound link verified under the scope ${JSON.stringify(scope)}`, async () => {
      const ring = await ringOf(SECRET_A);
      const url = await createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt");
      expect(await verifySignedObjectUrl(ring, url, { scope })).toEqual({ ok: false, error: "invalid-signature" });
    });

    it(`refuses a link scoped ${JSON.stringify(scope)} verified by its path`, async () => {
      const ring = await ringOf(SECRET_A);
      const url = await createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt", { scope });
      expect(await verifySignedObjectUrl(ring, url)).toEqual({ ok: false, error: "invalid-signature" });
    });
  }

  it("still refuses a tampered key or a pushed expiry on a scoped link", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt", { scope: "media" });
    const exp = Number(new URL(url).searchParams.get("exp"));
    expect({
      key: await verifySignedObjectUrl(ring, withParam(url, "key", "other.txt"), { scope: "media" }),
      exp: await verifySignedObjectUrl(ring, withParam(url, "exp", String(exp + 60)), { scope: "media" }),
    }).toEqual({ key: { ok: false, error: "invalid-signature" }, exp: { ok: false, error: "invalid-signature" } });
  });

  it("still answers expired for a scoped link past its expiry", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt", { scope: "media", expiresInSeconds: 60 });
    const exp = Number(new URL(url).searchParams.get("exp"));
    const now = spyOn(Date, "now").mockReturnValue((exp + 1) * 1000);
    try {
      expect(await verifySignedObjectUrl(ring, url, { scope: "media" })).toEqual({ ok: false, error: "expired" });
    } finally {
      now.mockRestore();
    }
  });

  it("refuses to sign under an empty scope", async () => {
    const ring = await ringOf(SECRET_A);
    const signing = createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt", { scope: "" });
    await expect(signing).rejects.toBeInstanceOf(RangeError);
    await expect(signing).rejects.toThrow(
      new RangeError("createSignedObjectUrl: scope must not be empty — omit it to bind the link to the URL's path"),
    );
  });

  it("refuses to verify under an empty scope, even a link that would verify by its path", async () => {
    const ring = await ringOf(SECRET_A);
    const url = await createSignedObjectUrl(ring, "https://x.com/avatars", "file.txt");
    const verifying = verifySignedObjectUrl(ring, url, { scope: "" });
    await expect(verifying).rejects.toBeInstanceOf(RangeError);
    await expect(verifying).rejects.toThrow(
      new RangeError("verifySignedObjectUrl: scope must not be empty — omit it to bind the link to the URL's path"),
    );
  });
});
