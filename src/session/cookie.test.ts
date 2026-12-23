import { describe, expect, it, spyOn } from "bun:test";

import { HMAC_DOMAIN, importKeyRing, importKeyRingUnder } from "../crypto/keyring/ring";
import { resolveKeyRingKey } from "../crypto/keyring/subkey";
import type { KeyRing } from "../crypto/keyring/types";
import { base64DecodeOrNull, base64Encode } from "../crypto/primitives/base64";
import { hmacSign } from "../crypto/primitives/hmac";
import { createUnsignedCookie } from "../http/cookie";
import { createSignedCookie } from "./cookie";
import type { SignedCookie, SignedCookieOptions } from "./types";

const SECRET = "b256a7d7b96e6d3a4b0af43f66e603b82cbc9099daf2fa5ea155af03f0f26fd6";
const OTHER = "60b88f866b08ade0b7078fc11af89214271cbe56417919986ffd20d21b7d317f";
const SPARE = "df7bc215d10b817ca5757fe2b023738f06d7ccb1de2f33087c06428643c8ee3b";

const ring = await importKeyRing([SECRET]);
const otherRing = await importKeyRing([OTHER]);
const rotated = await importKeyRing([OTHER, SECRET]);

function back(setCookieHeader: string): string {
  return setCookieHeader.split(";")[0] as string;
}

async function signatureUnder(under: KeyRing, name: string, kid: string, signed: string): Promise<string> {
  const key = resolveKeyRingKey(under, { domain: HMAC_DOMAIN, kid, purpose: `signed-cookie/${name}` }, "hmac");
  if (!key) throw new Error(`test ring has no key for "${kid}"`);
  return base64Encode(await hmacSign(await key, signed)).replace(/=+$/, "");
}

async function forgeWire(covered: string, kid: string = ring.activeKeyId, under: KeyRing = ring): Promise<string> {
  return `c=${covered}.${kid}.${await signatureUnder(under, "c", kid, `${covered}.${kid}`)}`;
}

async function at<T>(ms: number, run: () => Promise<T> | T): Promise<T> {
  const now = spyOn(Date, "now").mockReturnValue(ms);
  try {
    return await run();
  } finally {
    now.mockRestore();
  }
}

const MINTED_AT = 1_790_000_000_000;
const MINTED_EXPIRY = 1_790_000_600;

const GOLDEN = {
  hello: { unsigned: "c=aGVsbG8=", signed: "c=1790000600.aGVsbG8=.k5EfTANi.0/7ER1fjodlzGKS1lou+1wf67ckuyscBFoa9kmoOG5k" },
  "a+b/c=d": { unsigned: "c=YStiL2M9ZA==", signed: "c=1790000600.YStiL2M9ZA==.k5EfTANi.jyxbuzg6mo0Yiazka+sMgMpw5h6RcB5corNP5exYjQo" },
  café: { unsigned: "c=Y2Fmw6k=", signed: "c=1790000600.Y2Fmw6k=.k5EfTANi.zeuW/j2QAAO4+NtTdEau7xe6EbzlDbt5tGL79qmqb1E" },
  "🎉": { unsigned: "c=8J+OiQ==", signed: "c=1790000600.8J+OiQ==.k5EfTANi.gDdEHLphPXdaxkOSW+/P2gE7In+c8AhsudSEQqy37+s" },
  '{"i":"abc","d":{}}': {
    unsigned: "c=eyJpIjoiYWJjIiwiZCI6e319",
    signed: "c=1790000600.eyJpIjoiYWJjIiwiZCI6e319.k5EfTANi.ko+0jx3mz+aNx316ExF14ThXFMinh4d2uCfSZEwgvFY",
  },
  "ÿÿÿ~": { unsigned: "c=w7/Dv8O/fg==", signed: "c=1790000600.w7/Dv8O/fg==.k5EfTANi.4sIkU13lWoZp+zGstjyYBCBKDxy+sYRe+WzvofH0gew" },
} as const;

const LEGACY = {
  hello: "c=aGVsbG8=.k5EfTANi.RDhqvc13hjo33Dq+9Kozr2zu3ZxXhZk+k4WV0jkOWTE",
  "a+b/c=d": "c=YStiL2M9ZA==.k5EfTANi.sR4dNixynT+ujRCbkuQ0/S8JOib0MczaGqrKfKFGZLk",
  café: "c=Y2Fmw6k=.k5EfTANi.ECsaMB65gu2lFwVA9uUAArdhM3oE0J1ZwXiKItpcBhc",
  "🎉": "c=8J+OiQ==.k5EfTANi.uk0kTwuK0psM5yrP2Cq+AspmT4/4okLNrGguKpDQleg",
  '{"i":"abc","d":{}}': "c=eyJpIjoiYWJjIiwiZCI6e319.k5EfTANi.02SPSu4me/WlCmc9hgsM/BDeLL63gWB01hhhDSh+Qnc",
  "ÿÿÿ~": "c=w7/Dv8O/fg==.k5EfTANi.8kO5itbYDE77zWWZhtPlOSaiT4xtPIoVqBuuBch3cLE",
} as const;

describe("wire format — golden vectors", () => {
  for (const [value, expected] of Object.entries(GOLDEN)) {
    it(`serializes ${JSON.stringify(value)} to its pinned bytes`, async () => {
      expect(back(await createUnsignedCookie("c").serialize(value))).toBe(expected.unsigned);
      const signed = await at(MINTED_AT, () => createSignedCookie("c", { ring, lifetime: 600 }).serialize(value));
      expect(back(signed)).toBe(expected.signed);
    });

    it(`parses the pinned wire bytes of ${JSON.stringify(value)} back to the value`, async () => {
      expect(await createUnsignedCookie("c").parse(expected.unsigned)).toBe(value);
      const cookie = createSignedCookie("c", { ring, lifetime: 600 });
      expect(await at(MINTED_AT, () => cookie.parse(expected.signed))).toBe(value);
    });
  }

  for (const [value, wire] of Object.entries(LEGACY)) {
    it(`refuses the pre-expiry wire bytes of ${JSON.stringify(value)}, though their signature still verifies`, async () => {
      const cookie = createSignedCookie("c", { ring, lifetime: 600 });
      expect({ parsed: await cookie.parse(wire), read: await cookie.read(wire) }).toEqual({ parsed: null, read: { value: null, current: true } });
    });
  }

  it("signs a maxAge cookie to the same bytes as a lifetime one, announcing Max-Age besides", async () => {
    const header = await at(MINTED_AT, () => createSignedCookie("c", { ring, maxAge: 600 }).serialize("hello"));
    expect(header).toBe(`${GOLDEN.hello.signed}; HttpOnly; Max-Age=600; Path=/; SameSite=Lax; Secure`);
  });

  it("uses the standard alphabet, padding retained", async () => {
    const payload = back(await createUnsignedCookie("c").serialize("a+b/c=d")).slice(2);
    expect(payload).toBe("YStiL2M9ZA==");
    expect(payload[1]).toBe("S");
    expect(payload[4]).toBe("L");
    expect(payload.endsWith("==")).toBe(true);
  });

  it("puts the ring's active key id between the payload and the signature", async () => {
    const header = await at(MINTED_AT, () => createSignedCookie("c", { ring: rotated, lifetime: 600 }).serialize("hello"));
    const [expiry, payload, kid, signature] = back(header).slice(2).split(".");
    expect({ expiry, payload, kid, signature }).toEqual({
      expiry: String(MINTED_EXPIRY),
      payload: "aGVsbG8=",
      kid: rotated.activeKeyId,
      signature: await signatureUnder(rotated, "c", rotated.activeKeyId, `${MINTED_EXPIRY}.aGVsbG8=.${rotated.activeKeyId}`),
    });
  });

  it("strips the signature's padding to 43 characters", async () => {
    const wire = back(await createSignedCookie("c", { ring, lifetime: 600 }).serialize("hello")).slice(2);
    const signature = wire.slice(wire.lastIndexOf(".") + 1);
    expect(signature).toHaveLength(43);
    expect(signature).not.toContain("=");
  });

  it("signs the expiry, payload and kid under the cookie name's HKDF subkey, so the pinned bytes are reproducible", async () => {
    for (const { unsigned, signed } of Object.values(GOLDEN)) {
      const covered = `${MINTED_EXPIRY}.${unsigned.slice(2)}.${ring.activeKeyId}`;
      expect(`c=${covered}.${await signatureUnder(ring, "c", ring.activeKeyId, covered)}`).toBe(signed);
    }
  });
});

describe("round trip", () => {
  const values = ["", "hello", "café", "日本語", "🎉🚀", "a+b/c=d", "semi;colon", 'quotes "x"', "x".repeat(2048)];

  it("round-trips through an unsigned cookie", async () => {
    const cookie = createUnsignedCookie("c");
    for (const value of values) {
      expect(await cookie.parse(back(await cookie.serialize(value)))).toBe(value);
    }
  });

  it("round-trips through a signed cookie", async () => {
    const cookie = createSignedCookie("c", { ring, lifetime: 600 });
    for (const value of values) {
      expect(await cookie.parse(back(await cookie.serialize(value)))).toBe(value);
    }
  });
});

describe("parse — never throws on malformed input", () => {
  const cookie = createSignedCookie("c", { ring, lifetime: 600 });
  const unsigned = createUnsignedCookie("c");

  it("answers null for a falsy header", async () => {
    expect(await cookie.parse(null)).toBeNull();
    expect(await cookie.parse("")).toBeNull();
  });

  it("answers null when the name is absent", async () => {
    expect(await cookie.parse("d=value")).toBeNull();
  });

  it("answers null for a signed value with no dot", async () => {
    expect(await cookie.parse("c=aGVsbG8=")).toBeNull();
  });

  it("answers null for a bad signature", async () => {
    expect(await cookie.parse("c=aGVsbG8=.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).toBeNull();
  });

  it("answers null for a non-base64 signature", async () => {
    expect(await cookie.parse("c=aGVsbG8=.!!!!")).toBeNull();
  });

  it("answers null for a signature from a foreign secret", async () => {
    const foreign = back(await createSignedCookie("c", { ring: otherRing, lifetime: 600 }).serialize("hello"));
    expect(await cookie.parse(foreign)).toBeNull();
  });

  it("answers null for a tampered payload", async () => {
    const wire = back(await cookie.serialize("hello"));
    expect(await cookie.parse(wire.replace("c=", "c=X"))).toBeNull();
  });

  it("answers the empty string for an empty value without verifying", async () => {
    expect(await cookie.parse("c=")).toBe("");
    expect(await unsigned.parse("c=")).toBe("");
  });
});

describe("serialize — the empty-value sentinel", () => {
  it("emits `name=` with no encode and no HMAC", async () => {
    const cookie = createSignedCookie("c", { ring, lifetime: 600 });
    expect(back(await cookie.serialize(""))).toBe("c=");
  });

  it("keeps the overridden Path while clearing", async () => {
    const cookie = createSignedCookie("c", { ring, path: "/", lifetime: 600 });
    expect(await cookie.serialize("", { path: "/x" })).toContain("Path=/x");
  });
});

describe("serialize — attribute override", () => {
  it("emits Max-Age=0 rather than dropping it as falsy", async () => {
    const cookie = createSignedCookie("c", { ring, maxAge: 60 });
    expect(await cookie.serialize("", { maxAge: 0, path: "/" })).toContain("Max-Age=0");
  });

  it("leaves untouched fields at their construction defaults", async () => {
    const cookie = createSignedCookie("c", { ring, path: "/app", maxAge: 60, sameSite: "Strict" });
    const header = await cookie.serialize("v", { maxAge: 30 });
    expect(header).toContain("Path=/app");
    expect(header).toContain("SameSite=Strict");
    expect(header).toContain("Max-Age=30");
  });

  it("throws on a per-call sameSite of None that slipped past the type", async () => {
    const cookie = createSignedCookie("c", { ring, lifetime: 600 });
    // @ts-expect-error -- `sameSite` is not part of SignedCookieAttributes
    await expect(cookie.serialize("v", { sameSite: "None" })).rejects.toThrow(/sameSite must be "Strict" or "Lax"/);
  });

  it("keeps HttpOnly and Secure over a per-call attempt to drop them", async () => {
    const cookie = createSignedCookie("c", { ring, lifetime: 600 });
    // @ts-expect-error -- `httpOnly` is not part of SignedCookieAttributes
    const loose = await cookie.serialize("v", { httpOnly: false });
    expect(loose).toMatch(/; HttpOnly(;|$)/);
    expect(loose).toContain("SameSite=Lax");
    // @ts-expect-error -- `secure` is not part of SignedCookieAttributes
    expect(await cookie.serialize("v", { secure: false })).toMatch(/; Secure(;|$)/);
  });

  it("throws at construction on a sameSite of None that slipped past the type", () => {
    // @ts-expect-error -- `"None"` is not a SignedCookieOptions sameSite
    expect(() => createSignedCookie("c", { ring, lifetime: 600, sameSite: "None" })).toThrow(/sameSite must be "Strict" or "Lax"/);
  });
});

describe("createSignedCookie — read", () => {
  const cookie = createSignedCookie("c", { ring: rotated, lifetime: 600 });

  it("tells an absent cookie apart from one whose value did not verify", async () => {
    expect(await cookie.read(null)).toBeNull();
    expect(await cookie.read("d=value")).toBeNull();
    expect(await cookie.read(`c=aGVsbG8=.${rotated.activeKeyId}.AAAA`)).toEqual({ value: null, current: false });
  });

  it("reports a value signed under the active key as current", async () => {
    expect(await cookie.read(back(await cookie.serialize("hello")))).toEqual({ value: "hello", current: true });
  });

  it("verifies a value signed under a retired key still on the ring, as not current", async () => {
    const retired = back(await createSignedCookie("c", { ring, lifetime: 600 }).serialize("hello"));
    expect(retired.split(".").at(-2)).toBe(ring.activeKeyId);
    expect(await cookie.read(retired)).toEqual({ value: "hello", current: false });
  });

  it("rejects a value whose key has been dropped from the ring", async () => {
    const dropped = back(await createSignedCookie("c", { ring, lifetime: 600 }).serialize("hello"));
    expect(await createSignedCookie("c", { ring: otherRing, lifetime: 600 }).read(dropped)).toEqual({ value: null, current: false });
  });
});

describe("createSignedCookie — the key id on the wire", () => {
  const cookie = createSignedCookie("c", { ring: rotated, lifetime: 600 });

  it("rejects a tampered payload, key id or signature", async () => {
    const wire = back(await cookie.serialize("hello"));
    const [expiry, payload, kid, signature] = wire.slice(2).split(".") as [string, string, string, string];
    const retiredKid = ring.activeKeyId;
    const flipped = `${signature.startsWith("A") ? "B" : "A"}${signature.slice(1)}`;
    expect(await cookie.parse(wire)).toBe("hello");
    expect(await cookie.parse(`c=${expiry}.Y2Fmw6k=.${kid}.${signature}`)).toBeNull();
    expect(await cookie.parse(`c=${expiry}.${payload}.${retiredKid}.${signature}`)).toBeNull();
    expect(await cookie.parse(`c=${expiry}.${payload}.${kid}.${flipped}`)).toBeNull();
    expect(await cookie.parse(`c=${expiry}.${payload}.${signature}`)).toBeNull();
  });

  it("does not verify one cookie name's value under another name, because the subkey is per name", async () => {
    const theme = back(await createSignedCookie("theme", { ring: rotated, lifetime: 600 }).serialize("hello")).replace(/^theme=/, "c=");
    expect(await cookie.parse(theme)).toBeNull();
  });

  for (const kid of ["constructor", "__proto__", "toString", ""]) {
    it(`rejects the key id ${JSON.stringify(kid)}, which no ring declares`, async () => {
      const shadowed: KeyRing = { activeKeyId: rotated.activeKeyId, keys: { ...rotated.keys, [kid]: rotated.keys[rotated.activeKeyId]! } };
      expect(await cookie.parse(await forgeWire("aGVsbG8=", kid, shadowed))).toBeNull();
    });
  }

  it("reports rotating only when the ring holds more than one key", () => {
    expect(createSignedCookie("c", { ring, lifetime: 600 }).rotating).toBe(false);
    expect(cookie.rotating).toBe(true);
  });
});

describe("createSignedCookie — one wire spelling per signature", () => {
  const cookie = createSignedCookie("c", { ring, lifetime: 600 });
  const wire = GOLDEN.hello.signed;
  const signed = wire.slice(0, wire.lastIndexOf(".") + 1);
  const signature = wire.slice(wire.lastIndexOf(".") + 1);
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  // 43 characters carry 258 bits for a 256-bit MAC, so the last character's low two bits are unused.
  const lastBitFlipped = `${signature.slice(0, -1)}${ALPHABET[ALPHABET.indexOf(signature.at(-1) ?? "") ^ 1]}`;

  it("reads the canonical wire bytes as the value", async () => {
    expect(await at(MINTED_AT, () => cookie.read(wire))).toEqual({ value: "hello", current: true });
  });

  const respellings: { name: string; signature: string }[] = [
    { name: "its unused trailing bits set", signature: lastBitFlipped },
    { name: "its padding restored", signature: `${signature}=` },
    { name: "a space inside it", signature: `${signature.slice(0, 20)} ${signature.slice(20)}` },
    { name: "a tab inside it", signature: `${signature.slice(0, 20)}\t${signature.slice(20)}` },
  ];

  for (const { name, signature: respelled } of respellings) {
    it(`refuses the same MAC with ${name}, as a cookie sent but not verified`, async () => {
      expect(base64DecodeOrNull(respelled)).toEqual(base64DecodeOrNull(signature));
      expect(await at(MINTED_AT, () => cookie.read(`${signed}${respelled}`))).toEqual({ value: null, current: false });
    });
  }
});

describe("createSignedCookie — the auth key ring", () => {
  const AUTH_DOMAIN = { keyIdLabel: "y-core/forge/test/auth/kid", subkeyLabel: "y-core/forge/test/auth/v1" };

  it("refuses to sign under it", async () => {
    const authRing = await importKeyRingUnder("importAuthKeyRing", AUTH_DOMAIN, [SPARE]);
    await expect(createSignedCookie("c", { ring: authRing, lifetime: 600 }).serialize("hello")).rejects.toThrow(
      `serialize: active key id "${authRing.activeKeyId}" is not one importKeyRing derives`,
    );
  });

  it("refuses to verify under it", async () => {
    const authRing = await importKeyRingUnder("importAuthKeyRing", AUTH_DOMAIN, [SPARE]);
    await expect(createSignedCookie("c", { ring: authRing, lifetime: 600 }).parse(`c=aGVsbG8=.${authRing.activeKeyId}.AAAA`)).rejects.toThrow(
      `parse: active key id "${authRing.activeKeyId}" is not one importKeyRing derives`,
    );
  });

  it("refuses to read under it", async () => {
    const authRing = await importKeyRingUnder("importAuthKeyRing", AUTH_DOMAIN, [SPARE]);
    await expect(createSignedCookie("c", { ring: authRing, lifetime: 600 }).read(`c=aGVsbG8=.${authRing.activeKeyId}.AAAA`)).rejects.toThrow(
      `read: active key id "${authRing.activeKeyId}" is not one importKeyRing derives`,
    );
  });
});

describe("createSignedCookie — the signed expiry", () => {
  const bounded = createSignedCookie("c", { ring, maxAge: 600 });

  async function restamp(value: string, expiry: string): Promise<string> {
    const wire = back(await bounded.serialize(value)).slice(2);
    return `c=${expiry}${wire.slice(wire.indexOf("."))}`;
  }

  it("parses a value still inside its window", async () => {
    expect(await bounded.parse(back(await bounded.serialize("hello")))).toBe("hello");
  });

  it("round-trips the destroy sentinel under a configured lifetime", async () => {
    expect(await bounded.parse(back(await bounded.serialize("")))).toBe("");
  });

  it("answers null from the instant the value reaches its expiry", async () => {
    const brief = createSignedCookie("c", { ring, maxAge: 2 });
    const wire = back(await at(MINTED_AT, () => brief.serialize("hello")));
    expect({ before: await at(MINTED_AT + 1_999, () => brief.parse(wire)), at: await at(MINTED_AT + 2_000, () => brief.parse(wire)) }).toEqual({
      before: "hello",
      at: null,
    });
  });

  it("answers null for an expiry pushed forward, because the HMAC covers it", async () => {
    expect(await bounded.parse(await restamp("hello", "4102444800"))).toBeNull();
  });

  it("answers null for a correctly signed value carrying no expiry at all, under each of maxAge, expires and lifetime", async () => {
    const unbounded = await forgeWire("aGVsbG8=");
    const cookies = [
      bounded,
      createSignedCookie("c", { ring, expires: new Date(Date.now() + 60_000) }),
      createSignedCookie("c", { ring, lifetime: 600 }),
    ];
    expect(await Promise.all(cookies.map((cookie) => cookie.parse(unbounded)))).toEqual([null, null, null]);
  });

  it("accepts a correctly signed decimal expiry, so the forging helper below proves what it claims", async () => {
    expect(await bounded.parse(await forgeWire("4102444800.aGVsbG8="))).toBe("hello");
  });

  it("answers null for a signed but non-decimal expiry segment", async () => {
    // Each is a second spelling of an instant `Number` would accept, so a second wire form for one expiry.
    for (const spelling of ["0x7fffffff", "1e12", "+1789000000", " 1789000000 ", "Infinity", "17890000000000"]) {
      expect(await bounded.parse(await forgeWire(`${spelling}.aGVsbG8=`))).toBeNull();
    }
  });

  it("moves the embedded expiry with a per-call maxAge override, so the header never outlives the value", async () => {
    const wire = back(await bounded.serialize("hello", { maxAge: 1 })).slice(2);
    const embedded = Number(wire.slice(0, wire.indexOf(".")));
    expect(embedded - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(1);
  });

  it("signs a per-call expires in place of the cookie's own maxAge, leaving no Max-Age to outrank it", async () => {
    const daily = createSignedCookie("c", { ring, maxAge: 86_400 });
    const expires = new Date(MINTED_AT + 60_000);
    const header = await at(MINTED_AT, () => daily.serialize("hello", { expires }));
    expect({ expiry: back(header).slice(2).split(".")[0], rest: header.split("; ").slice(1) }).toEqual({
      expiry: "1790000060",
      rest: [`Expires=${expires.toUTCString()}`, "HttpOnly", "Path=/", "SameSite=Lax", "Secure"],
    });
  });

  it("signs a per-call maxAge in place of the cookie's own expires", async () => {
    const dated = createSignedCookie("c", { ring, expires: new Date(Date.now() + 86_400_000) });
    const header = await at(MINTED_AT, () => dated.serialize("hello", { maxAge: 60 }));
    expect({ expiry: back(header).slice(2).split(".")[0], rest: header.split("; ").slice(1) }).toEqual({
      expiry: "1790000060",
      rest: ["HttpOnly", "Max-Age=60", "Path=/", "SameSite=Lax", "Secure"],
    });
  });

  it("signs, announces and carries a fractional maxAge as one whole number of seconds", async () => {
    const fractional = createSignedCookie("c", { ring, maxAge: 90.5 });
    const header = await at(MINTED_AT, () => fractional.serialize("hello"));
    expect({
      expiry: back(header).slice(2).split(".")[0],
      announced: header.split("; ").find((part) => part.startsWith("Max-Age=")),
      carried: fractional.maxAge,
    }).toEqual({ expiry: "1790000090", announced: "Max-Age=90", carried: 90 });
  });

  it("honors expires where no maxAge is given", async () => {
    const future = createSignedCookie("c", { ring, expires: new Date(Date.now() + 60_000) });
    const wire = back(await future.serialize("hello")).slice(2);
    expect(wire.slice(0, wire.indexOf("."))).toMatch(/^\d{10}$/);
    expect(await future.parse(`c=${wire}`)).toBe("hello");
  });

  it("puts an expiry segment on the wire under each of maxAge, expires and lifetime", async () => {
    const cookies = [
      bounded,
      createSignedCookie("c", { ring, expires: new Date(Date.now() + 60_000) }),
      createSignedCookie("c", { ring, lifetime: 600 }),
    ];
    const segments = await Promise.all(
      cookies.map(
        async (cookie) =>
          back(await cookie.serialize("hello"))
            .slice(2)
            .split(".").length,
      ),
    );
    expect(segments).toEqual([4, 4, 4]);
  });

  it("refuses an elapsed expires rather than signing values that verify forever", () => {
    expect(() => createSignedCookie("c", { ring, expires: new Date(Date.now() - 60_000) })).toThrow(
      "createSignedCookie: expires must be in the future",
    );
  });

  it("refuses an expires equal to the current second, and accepts the next one", async () => {
    const expiringAt = (ms: number) => () => createSignedCookie("c", { ring, expires: new Date(ms) });
    await at(MINTED_AT, () => {
      expect(expiringAt(MINTED_AT)).toThrow("createSignedCookie: expires must be in the future");
      expect(expiringAt(MINTED_AT + 1_000)).not.toThrow();
    });
  });

  it("accepts an expiry of exactly 9999999999 epoch seconds, and refuses one second more", async () => {
    const latest = createSignedCookie("c", { ring, expires: new Date(9_999_999_999_000) });
    expect(await latest.parse(back(await latest.serialize("hello")))).toBe("hello");
    expect(() => createSignedCookie("c", { ring, expires: new Date(10_000_000_000_000) })).toThrow(
      "createSignedCookie: the expiry must be at most 9999999999 epoch seconds (got 10000000000)",
    );
  });

  it("refuses a per-call override that leaves a bounded cookie nothing to embed", async () => {
    await expect(bounded.serialize("hello", { maxAge: 0 })).rejects.toThrow('serialize: "c" carries a lifetime');
    await expect(bounded.serialize("hello", { maxAge: 0.5 })).rejects.toThrow('serialize: "c" carries a lifetime');
    const byExpires = createSignedCookie("c", { ring, expires: new Date(Date.now() + 60_000) });
    await expect(byExpires.serialize("hello", { expires: new Date(Date.now() - 60_000) })).rejects.toThrow("expires must be in the future");
    expect(back(await bounded.serialize("", { maxAge: 0 }))).toBe("c=");
  });

  it("refuses a non-finite maxAge rather than signing NaN", () => {
    expect(() => createSignedCookie("c", { ring, maxAge: Number.NaN })).toThrow("must be a finite number");
    expect(() => createSignedCookie("c", { ring, expires: new Date("nonsense") })).toThrow("must be a valid date");
  });

  it("refuses a maxAge whose expiry would not fit the segment", async () => {
    expect(() => createSignedCookie("c", { ring, maxAge: 60 * 60 * 24 * 365 * 1000 })).toThrow("at most 9999999999 epoch seconds");
    const brief = createSignedCookie("c", { ring, maxAge: 60 });
    await expect(brief.serialize("hello", { maxAge: 60 * 60 * 24 * 365 * 1000 })).rejects.toThrow("at most 9999999999 epoch seconds");
  });

  it("clears with Max-Age=0 rather than carrying the construction lifetime onto the clearing header", async () => {
    const yearly = createSignedCookie("c", { ring, maxAge: 31_536_000 });
    expect(await yearly.serialize("", { maxAge: 0 })).toBe("c=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure");
    expect(await yearly.serialize("")).toContain("Max-Age=31536000");
  });
});

function refusal(got: string): Error {
  return new Error(
    `createSignedCookie: "c" takes exactly one of maxAge, expires or lifetime, so every value it signs carries an expiry (got ${got})`,
  );
}

describe("createSignedCookie — every value expires", () => {
  const later = new Date(Date.now() + 60_000);

  it("refuses a cookie given none of maxAge, expires or lifetime", () => {
    // @ts-expect-error -- one of maxAge, expires or lifetime is required
    expect(() => createSignedCookie("c", { ring })).toThrow(refusal("none"));
  });

  it("refuses the same for a caller the type never saw", () => {
    const untyped = { ring } as unknown as SignedCookieOptions;
    expect(() => createSignedCookie("c", untyped)).toThrow(refusal("none"));
  });

  it("refuses more than one of maxAge, expires and lifetime, naming which", () => {
    // @ts-expect-error -- maxAge excludes lifetime
    expect(() => createSignedCookie("c", { ring, maxAge: 60, lifetime: 60 })).toThrow(refusal("maxAge and lifetime"));
    // @ts-expect-error -- expires excludes lifetime
    expect(() => createSignedCookie("c", { ring, expires: later, lifetime: 60 })).toThrow(refusal("expires and lifetime"));
    // @ts-expect-error -- maxAge excludes expires
    expect(() => createSignedCookie("c", { ring, maxAge: 60, expires: later })).toThrow(refusal("maxAge and expires"));
    // @ts-expect-error -- the three exclude one another
    expect(() => createSignedCookie("c", { ring, maxAge: 60, expires: later, lifetime: 60 })).toThrow(refusal("maxAge and expires and lifetime"));
  });

  const lifetimes = [
    { lifetime: 0, message: "createSignedCookie: lifetime is 0, below the 1-second floor — a value signed under it would expire as it is minted." },
    {
      lifetime: 0.5,
      message: "createSignedCookie: lifetime is 0.5, below the 1-second floor — a value signed under it would expire as it is minted.",
    },
    {
      lifetime: -1,
      message: "createSignedCookie: lifetime is -1, below the 1-second floor — a value signed under it would expire as it is minted.",
    },
    { lifetime: Number.NaN, message: "createSignedCookie: lifetime is NaN, which is not a finite number." },
    { lifetime: Number.POSITIVE_INFINITY, message: "createSignedCookie: lifetime is Infinity, which is not a finite number." },
    { lifetime: 1e12, message: "createSignedCookie: the expiry must be at most 9999999999 epoch seconds (got 1001790000000)" },
  ];
  for (const { lifetime, message } of lifetimes) {
    it(`refuses a lifetime of ${lifetime}`, async () => {
      await at(MINTED_AT, () => expect(() => createSignedCookie("c", { ring, lifetime })).toThrow(new Error(message)));
    });
  }

  it("accepts a lifetime of one second, the floor", async () => {
    const header = await at(MINTED_AT, () => createSignedCookie("c", { ring, lifetime: 1 }).serialize("hello"));
    expect(back(header).slice(2).split(".")[0]).toBe("1790000001");
  });

  for (const maxAge of [0, -5]) {
    it(`refuses a construction maxAge of ${maxAge}, which would delete the cookie rather than bound it`, () => {
      expect(() => createSignedCookie("c", { ring, maxAge })).toThrow(
        new Error(
          `createSignedCookie: maxAge is ${maxAge}, which deletes the cookie rather than bounding it — give a positive maxAge, a future expires or a lifetime.`,
        ),
      );
    });
  }

  it("refuses a construction maxAge under one second, which would mint values already expired", () => {
    expect(() => createSignedCookie("c", { ring, maxAge: 0.5 })).toThrow(
      new Error("createSignedCookie: maxAge is 0.5, below the 1-second floor — a value signed under it would expire as it is minted."),
    );
  });

  it("accepts a construction maxAge of exactly one second", () => {
    expect(createSignedCookie("c", { ring, maxAge: 1 }).maxAge).toBe(1);
  });
});

describe("createSignedCookie — a lifetime with no Max-Age", () => {
  const cookie = createSignedCookie("c", { ring, lifetime: 600 });

  it("signs the expiry into the value while announcing neither Max-Age nor Expires", async () => {
    const header = await at(MINTED_AT, () => cookie.serialize("hello"));
    expect({ header, maxAge: cookie.maxAge }).toEqual({
      header: `${GOLDEN.hello.signed}; HttpOnly; Path=/; SameSite=Lax; Secure`,
      maxAge: undefined,
    });
  });

  const readings = [
    { at: MINTED_AT + 599_000, parsed: "hello", read: { value: "hello", current: true } },
    { at: MINTED_AT + 600_000, parsed: null, read: { value: null, current: true } },
    { at: MINTED_AT + 601_000, parsed: null, read: { value: null, current: true } },
  ];
  for (const reading of readings) {
    it(`reads the value ${reading.at - MINTED_AT} ms after it was signed as ${JSON.stringify(reading.parsed)}`, async () => {
      const outcome = await at(reading.at, async () => ({
        parsed: await cookie.parse(GOLDEN.hello.signed),
        read: await cookie.read(GOLDEN.hello.signed),
      }));
      expect(outcome).toEqual({ parsed: reading.parsed, read: reading.read });
    });
  }

  it("embeds and announces a per-call maxAge in place of the lifetime", async () => {
    const header = await at(MINTED_AT, () => cookie.serialize("hello", { maxAge: 30 }));
    const covered = `1790000030.aGVsbG8=.${ring.activeKeyId}`;
    expect(header).toBe(
      `c=${covered}.${await signatureUnder(ring, "c", ring.activeKeyId, covered)}; HttpOnly; Max-Age=30; Path=/; SameSite=Lax; Secure`,
    );
  });

  it("embeds a per-call expires in place of the lifetime", async () => {
    const expires = new Date(MINTED_AT + 900_000);
    const header = await at(MINTED_AT, () => cookie.serialize("hello", { expires }));
    expect({ expiry: back(header).slice(2).split(".")[0], announced: header.split("; ").find((part) => part.startsWith("Expires=")) }).toEqual({
      expiry: "1790000900",
      announced: `Expires=${expires.toUTCString()}`,
    });
  });

  it("refuses a per-call maxAge of 0 for a non-empty value", async () => {
    await expect(cookie.serialize("hello", { maxAge: 0 })).rejects.toThrow(
      new Error('serialize: "c" carries a lifetime, so a non-empty value needs a positive maxAge or a future expires'),
    );
  });

  it("clears with Max-Age=0", async () => {
    expect(await cookie.serialize("", { maxAge: 0 })).toBe("c=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure");
  });
});

describe("createSignedCookie — returned cookie", () => {
  it("returns a cookie object with the provided name", () => {
    expect(createSignedCookie("auth-session", { ring, lifetime: 600 }).name).toBe("auth-session");
  });

  it("defaults sameSite to Lax when not specified", async () => {
    expect(await createSignedCookie("session", { ring, lifetime: 600 }).serialize("value")).toContain("SameSite=Lax");
  });

  it("respects a Strict sameSite override", async () => {
    expect(await createSignedCookie("session", { ring, sameSite: "Strict", lifetime: 600 }).serialize("value")).toContain("SameSite=Strict");
  });

  it("always sets HttpOnly on the serialized cookie", async () => {
    expect(await createSignedCookie("session", { ring, lifetime: 600 }).serialize("value")).toContain("HttpOnly");
  });

  it("always sets Secure, and takes no option that could drop it", async () => {
    expect(await createSignedCookie("session", { ring, lifetime: 600 }).serialize("value")).toContain("Secure");
    // @ts-expect-error -- `secure` is not part of SignedCookieOptions
    const relaxed = createSignedCookie("session", { ring, secure: false, lifetime: 600 });
    expect(await relaxed.serialize("value")).toContain("Secure");
  });

  it("re-forces HttpOnly and Secure over a serialize-time override that drops them", async () => {
    const cookie = createSignedCookie("session", { ring, lifetime: 600 });
    // @ts-expect-error -- neither is part of SignedCookieAttributes; this is the untyped caller
    const header = await cookie.serialize("value", { httpOnly: false, secure: false });
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
  });
});

describe("createSignedCookie — the shared attributes", () => {
  it("serializes with exactly HttpOnly, Path=/, SameSite=Lax and Secure under its defaults", async () => {
    expect((await createSignedCookie("session", { ring, lifetime: 600 }).serialize("value")).split("; ").slice(1)).toEqual([
      "HttpOnly",
      "Path=/",
      "SameSite=Lax",
      "Secure",
    ]);
  });
});

describe("createSignedCookie — the construction-time maxAge", () => {
  it("carries the maxAge it was built with, which serialize announces as Max-Age", async () => {
    const cookie = createSignedCookie("session", { ring, maxAge: 3600 });
    const header = await cookie.serialize("value");
    expect({ maxAge: cookie.maxAge, announced: header.split("; ").find((part) => part.startsWith("Max-Age=")) }).toEqual({
      maxAge: 3600,
      announced: "Max-Age=3600",
    });
  });

  it("carries undefined when built with no maxAge", () => {
    expect(createSignedCookie("session", { ring, lifetime: 600 }).maxAge).toBeUndefined();
  });

  it("keeps its construction-time maxAge after a serialize-time override", async () => {
    const cookie = createSignedCookie("session", { ring, maxAge: 3600 });
    await cookie.serialize("", { maxAge: 0 });
    expect(cookie.maxAge).toBe(3600);
  });
});

describe("serialize — the browser's size cap", () => {
  async function largestFitting(cookie: SignedCookie): Promise<string> {
    let low = 0;
    let high = 4096;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      try {
        await cookie.serialize("x".repeat(mid));
        low = mid;
      } catch {
        high = mid - 1;
      }
    }
    return "x".repeat(low);
  }

  it("serializes a payload that still fits, and reads it back whole", async () => {
    const cookie = createSignedCookie("session", { ring, lifetime: 600 });
    const value = await largestFitting(cookie);
    expect(value.length).toBeGreaterThan(2048);
    expect(await cookie.parse(back(await cookie.serialize(value)))).toBe(value);
  });

  it("throws naming the measured size once one character more is asked for", async () => {
    const cookie = createSignedCookie("session", { ring, lifetime: 600 });
    const over = `${await largestFitting(cookie)}x`;
    const message = await cookie.serialize(over).then(
      () => "",
      (thrown: Error) => thrown.message,
    );
    expect(message).toContain('the Set-Cookie for "session" must be at most 4096 bytes');
    expect(Number(/\(got (\d+)\)/.exec(message)?.[1])).toBeGreaterThan(4096);
  });

  it("caps an unsigned cookie by the same measure", async () => {
    const cookie = createUnsignedCookie("theme");
    await expect(cookie.serialize("x".repeat(4096))).rejects.toThrow("must be at most 4096 bytes");
  });

  it("never trips on the destroy path, however large the value it replaces", async () => {
    const cookie = createSignedCookie("session", { ring, maxAge: 600 });
    expect(await cookie.serialize("", { maxAge: 0 })).toContain("Max-Age=0");
  });
});

describe("construction guards", () => {
  it("throws on an empty name", () => {
    expect(() => createSignedCookie("", { ring, lifetime: 600 })).toThrow("must not be empty");
    expect(() => createUnsignedCookie("")).toThrow("must not be empty");
  });

  it("throws on a lone surrogate rather than substituting U+FFFD", async () => {
    await expect(createUnsignedCookie("c").serialize("\uD83D")).rejects.toThrow("lone surrogates");
    await expect(createSignedCookie("c", { ring, lifetime: 600 }).serialize("bad \uDC00 here")).rejects.toThrow("lone surrogates");
  });
});

describe("createSignedCookie — the __Host- prefix", () => {
  it("refuses a domain at construction", () => {
    expect(() => createSignedCookie("__Host-s", { ring, domain: "example.com", lifetime: 600 })).toThrow(
      'createSignedCookie: "__Host-s" is a __Host- cookie, so it must not carry a domain (got example.com)',
    );
  });

  it("refuses a path other than / at construction", () => {
    expect(() => createSignedCookie("__Host-s", { ring, path: "/app", lifetime: 600 })).toThrow(
      'createSignedCookie: "__Host-s" is a __Host- cookie, so its path must be "/" (got /app)',
    );
  });

  it("refuses a domain or a path other than / on a per-call override", async () => {
    const cookie = createSignedCookie("__Host-s", { ring, lifetime: 600 });
    await expect(cookie.serialize("v", { domain: "example.com" })).rejects.toThrow(
      'serialize: "__Host-s" is a __Host- cookie, so it must not carry a domain',
    );
    await expect(cookie.serialize("v", { path: "/app" })).rejects.toThrow('serialize: "__Host-s" is a __Host- cookie, so its path must be "/"');
  });

  it("serializes with Path=/, Secure and no Domain under its defaults", async () => {
    const header = await createSignedCookie("__Host-s", { ring, lifetime: 600 }).serialize("v");
    expect(header.startsWith("__Host-s=")).toBe(true);
    expect(header).toContain("Path=/");
    expect(header).toContain("Secure");
    expect(header).not.toContain("Domain");
  });
});

describe("createSignedCookie — the __Secure- prefix", () => {
  it("serializes with Secure even when an untyped caller asks to drop it", async () => {
    // @ts-expect-error -- `secure` is not part of SignedCookieOptions
    const cookie = createSignedCookie("__Secure-s", { ring, secure: false, lifetime: 600 });
    expect((await cookie.serialize("v")).split("; ").slice(1)).toEqual(["HttpOnly", "Path=/", "SameSite=Lax", "Secure"]);
    // @ts-expect-error -- `secure` is not part of SignedCookieAttributes
    expect((await cookie.serialize("v", { secure: false })).split("; ").slice(1)).toEqual(["HttpOnly", "Path=/", "SameSite=Lax", "Secure"]);
  });

  it("accepts a domain and a path other than /, which only __Host- forbids", async () => {
    const header = await createSignedCookie("__Secure-s", { ring, domain: "example.com", path: "/app", lifetime: 600 }).serialize("v");
    expect(header.split("; ").slice(1)).toEqual(["Domain=example.com", "HttpOnly", "Path=/app", "SameSite=Lax", "Secure"]);
  });
});

describe("key cache", () => {
  async function countImports(run: () => Promise<unknown>): Promise<number> {
    const original = crypto.subtle.importKey.bind(crypto.subtle);
    let calls = 0;
    // eslint-disable-next-line typescript/no-explicit-any -- overload-heavy WebCrypto signature
    crypto.subtle.importKey = ((...args: any[]) => {
      calls++;
      // eslint-disable-next-line typescript/no-explicit-any -- forwarding the same arguments
      return (original as any)(...args);
    }) as typeof crypto.subtle.importKey;
    try {
      await run();
    } finally {
      crypto.subtle.importKey = original;
    }
    return calls;
  }

  it("derives and imports a key on first use, then never again", async () => {
    const cookie = createSignedCookie("c", { ring: await importKeyRing([SPARE]), lifetime: 600 });
    const first = await countImports(async () => {
      await cookie.parse(back(await cookie.serialize("warm")));
    });
    expect(first).toBeGreaterThan(0);
    const rest = await countImports(async () => {
      for (let i = 0; i < 5; i++) await cookie.parse(back(await cookie.serialize(`v${i}`)));
    });
    expect(rest).toBe(0);
  });

  it("imports no more under concurrent first use than under one", async () => {
    const single = createSignedCookie("c", { ring: await importKeyRing([SPARE]), lifetime: 600 });
    const once = await countImports(() => single.serialize("a"));
    const concurrent = createSignedCookie("c", { ring: await importKeyRing([SPARE]), lifetime: 600 });
    const calls = await countImports(() => Promise.all([concurrent.serialize("a"), concurrent.serialize("b"), concurrent.serialize("c")]));
    expect(calls).toBe(once);
  });
});

describe("createSignedCookie — an attribute passed as undefined", () => {
  it("serializes path and sameSite given as undefined exactly as left out, keeping the defaults", async () => {
    const attributesOf = (header: string): string => header.slice(header.indexOf(";"));
    const omitted = createSignedCookie("pref", { ring, maxAge: 60 });
    const undefinedGiven = createSignedCookie("pref", { ring, maxAge: 60, path: undefined, sameSite: undefined });
    expect(attributesOf(await undefinedGiven.serialize("v"))).toBe(attributesOf(await omitted.serialize("v")));
    expect(attributesOf(await undefinedGiven.serialize("v"))).toBe("; HttpOnly; Max-Age=60; Path=/; SameSite=Lax; Secure");
  });
});
