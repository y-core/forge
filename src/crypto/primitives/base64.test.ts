import { describe, expect, it } from "bun:test";

import {
  base64DecodeCanonicalOrNull,
  base64DecodeOrNull,
  base64Encode,
  base64urlDecode,
  base64urlDecodeCanonicalOrNull,
  base64urlDecodeOrNull,
  base64urlEncode,
} from "./base64";

describe("base64urlEncode / base64urlDecode", () => {
  it("round-trips arbitrary bytes", () => {
    const original = new Uint8Array([0, 1, 2, 127, 128, 255]);
    expect(base64urlDecode(base64urlEncode(original))).toEqual(original);
  });

  it("produces no padding characters", () => {
    for (let len = 1; len <= 6; len++) {
      const bytes = new Uint8Array(len).fill(0xab);
      const encoded = base64urlEncode(bytes);
      expect(encoded).not.toContain("=");
      expect(encoded).not.toContain("+");
      expect(encoded).not.toContain("/");
    }
  });

  it("decodes padded base64url (1-byte input)", () => {
    const bytes = new Uint8Array([42]);
    const encoded = base64urlEncode(bytes);
    expect(base64urlDecode(encoded)).toEqual(bytes);
  });

  it("decodes padded base64url (2-byte input)", () => {
    const bytes = new Uint8Array([0xde, 0xad]);
    expect(base64urlDecode(base64urlEncode(bytes))).toEqual(bytes);
  });

  it("accepts ArrayBuffer input", () => {
    const buf = new Uint8Array([10, 20, 30]).buffer;
    expect(base64urlDecode(base64urlEncode(buf))).toEqual(new Uint8Array([10, 20, 30]));
  });
});

describe("base64urlDecodeOrNull", () => {
  it("decodes what base64urlDecode decodes", () => {
    const bytes = new Uint8Array([0, 1, 2, 127, 128, 255]);
    expect(base64urlDecodeOrNull(base64urlEncode(bytes))).toEqual(bytes);
  });

  it("answers null for a string base64urlDecode throws on", () => {
    expect(() => base64urlDecode("a*b")).toThrow();
    expect(base64urlDecodeOrNull("a*b")).toBeNull();
  });

  it("answers an empty array for an empty string", () => {
    expect(base64urlDecodeOrNull("")).toEqual(new Uint8Array(0));
  });
});

describe("base64urlEncode against base64Encode", () => {
  it("is the standard encoding with +, / and = substituted", () => {
    for (let len = 0; len <= 32; len++) {
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = (i * 37 + len * 11) % 256;
      expect(base64urlEncode(bytes)).toBe(base64Encode(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, ""));
    }
  });

  it("differs from the standard encoding exactly where the alphabets do", () => {
    const bytes = new Uint8Array([0xfb, 0xff, 0xbf, 0x01]);
    expect(base64Encode(bytes)).toBe("+/+/AQ==");
    expect(base64urlEncode(bytes)).toBe("-_-_AQ");
  });
});

describe("base64Encode / base64DecodeOrNull", () => {
  it("round-trips arbitrary bytes", () => {
    const original = new Uint8Array([0, 1, 2, 127, 128, 255]);
    expect(base64DecodeOrNull(base64Encode(original))).toEqual(original);
  });

  it("uses the standard alphabet and retains padding", () => {
    expect(base64Encode(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe("+/+/");
    expect(base64Encode(new Uint8Array([1]))).toBe("AQ==");
    expect(base64Encode(new Uint8Array([1, 2]))).toBe("AQI=");
  });

  it("accepts ArrayBuffer input", () => {
    const buf = new Uint8Array([10, 20, 30]).buffer;
    expect(base64DecodeOrNull(base64Encode(buf))).toEqual(new Uint8Array([10, 20, 30]));
  });

  it("answers null for a non-base64 string", () => {
    expect(base64DecodeOrNull("!!!!")).toBeNull();
    expect(base64DecodeOrNull("====")).toBeNull();
    expect(base64DecodeOrNull("a*b")).toBeNull();
  });

  it("rejects the base64url alphabet rather than remapping it", () => {
    expect(base64DecodeOrNull("-_-_")).toBeNull();
  });

  it("answers an empty array for an empty string", () => {
    expect(base64DecodeOrNull("")).toEqual(new Uint8Array(0));
  });
});

describe("base64DecodeCanonicalOrNull", () => {
  // RFC 4648 §10's test vectors, written without their padding.
  const canonical: { input: string; expected: string }[] = [
    { input: "", expected: "" },
    { input: "Zg", expected: "f" },
    { input: "Zm8", expected: "fo" },
    { input: "Zm9v", expected: "foo" },
    { input: "Zm9vYg", expected: "foob" },
    { input: "Zm9vYmE", expected: "fooba" },
    { input: "Zm9vYmFy", expected: "foobar" },
  ];

  for (const { input, expected } of canonical) {
    it(`decodes the canonical spelling ${JSON.stringify(input)} to ${JSON.stringify(expected)}`, () => {
      expect(base64DecodeCanonicalOrNull(input)).toEqual(new TextEncoder().encode(expected));
    });
  }

  it("round-trips every byte value through the standard alphabet, padding stripped", () => {
    for (let len = 0; len <= 34; len++) {
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = (i * 151 + len * 29 + 255) % 256;
      expect(base64DecodeCanonicalOrNull(base64Encode(bytes).replace(/=+$/, ""))).toEqual(bytes);
    }
  });

  it("decodes both standard-alphabet symbols", () => {
    expect(base64DecodeCanonicalOrNull("+/+/AQ")).toEqual(new Uint8Array([0xfb, 0xff, 0xbf, 0x01]));
  });

  // Each spelling is one `atob` decodes to the same bytes as the canonical one, which is what makes it a second spelling.
  const respelled: { name: string; input: string; sameBytesAs: string }[] = [
    { name: "two padding characters", input: "Zg==", sameBytesAs: "f" },
    { name: "one padding character", input: "Zm8=", sameBytesAs: "fo" },
    { name: "padding on a longer value", input: "Zm9vYmE=", sameBytesAs: "fooba" },
    { name: "non-zero trailing bits after one byte", input: "Zh", sameBytesAs: "f" },
    { name: "non-zero trailing bits after two bytes", input: "Zm9", sameBytesAs: "fo" },
    { name: "non-zero trailing bits after five bytes", input: "Zm9vYmF", sameBytesAs: "fooba" },
    { name: "an inner space", input: "Zm9v Yg", sameBytesAs: "foob" },
    { name: "an inner tab", input: "Zm9v\tYg", sameBytesAs: "foob" },
    { name: "an inner CRLF", input: "Zm9v\r\nYmFy", sameBytesAs: "foobar" },
    { name: "an inner form feed", input: "Zm9v\fYg", sameBytesAs: "foob" },
    { name: "a trailing space", input: "Zm9vYg ", sameBytesAs: "foob" },
    { name: "a trailing newline", input: "Zm9vYg\n", sameBytesAs: "foob" },
    { name: "a leading tab", input: "\tZm9v", sameBytesAs: "foo" },
  ];

  for (const { name, input, sameBytesAs } of respelled) {
    it(`answers null for ${name}, a spelling the lenient decoder reads as ${JSON.stringify(sameBytesAs)}`, () => {
      expect({ lenient: base64DecodeOrNull(input), canonical: base64DecodeCanonicalOrNull(input) }).toEqual({
        lenient: new TextEncoder().encode(sameBytesAs),
        canonical: null,
      });
    });
  }

  const malformed: { name: string; input: string }[] = [
    { name: "a character outside the alphabet", input: "Zm9v!" },
    { name: "the base64url dash", input: "Zm-v" },
    { name: "the base64url underscore", input: "Zm_v" },
    { name: "a length of one more than a multiple of four", input: "Zm9vY" },
    { name: "a lone padding character", input: "=" },
    { name: "partial padding", input: "Zg=" },
    { name: "padding mid-string", input: "Zg==Zg" },
    { name: "a non-ASCII character", input: "Zm9vé" },
  ];

  for (const { name, input } of malformed) {
    it(`answers null for ${name}`, () => {
      expect(base64DecodeCanonicalOrNull(input)).toBeNull();
    });
  }
});

describe("base64urlDecodeCanonicalOrNull", () => {
  it("round-trips the canonical unpadded spelling for every length 0-34", () => {
    for (let n = 0; n <= 34; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 97 + 251) & 0xff);
      expect(base64urlDecodeCanonicalOrNull(base64urlEncode(bytes))).toEqual(bytes);
    }
  });

  it("refuses a spelling the lenient decoder reads as the same bytes", () => {
    // Four bytes give six characters, the last carrying four unused bits; 0xfb 0xff yields `-` and `_`.
    const canonical = base64urlEncode(new Uint8Array([0xfb, 0xff, 0xbf, 0x01]));
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const flipped = canonical.slice(0, -1) + alphabet[alphabet.indexOf(canonical.at(-1)!) ^ 1];
    expect(canonical).toMatch(/[-_]/);
    for (const respelled of [flipped, `${canonical}==`, canonical.replace(/-/g, "+").replace(/_/g, "/"), ` ${canonical} `]) {
      expect(base64urlDecodeOrNull(respelled)).not.toBeNull();
      expect(base64urlDecodeCanonicalOrNull(respelled)).toBeNull();
    }
  });

  it("answers null for a string that is not base64url at all", () => {
    expect(base64urlDecodeCanonicalOrNull("a")).toBeNull();
    expect(base64urlDecodeCanonicalOrNull("ab!c")).toBeNull();
  });
});
