import { describe, expect, it } from "bun:test";

import { escapeHtml, sanitizeUrl } from "./escape";
import { URL_SCHEME_CASES } from "./escape.fixture";

describe("escapeHtml", () => {
  it("escapes ampersands", () => {
    expect(escapeHtml("a & b")).toBe("a &amp; b");
  });

  it("escapes less-than", () => {
    expect(escapeHtml("<div>")).toBe("&lt;div&gt;");
  });

  it("escapes greater-than", () => {
    expect(escapeHtml("a > b")).toBe("a &gt; b");
  });

  it("escapes double quotes", () => {
    expect(escapeHtml('say "hi"')).toBe("say &quot;hi&quot;");
  });

  it("escapes single quotes", () => {
    expect(escapeHtml("it's")).toBe("it&#39;s");
  });

  it("escapes a combined XSS payload", () => {
    expect(escapeHtml('"><script>alert(1)</script>')).toBe("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("returns a safe string unchanged", () => {
    expect(escapeHtml("Hello, world!")).toBe("Hello, world!");
  });

  it("returns an empty string unchanged", () => {
    expect(escapeHtml("")).toBe("");
  });
});

describe("sanitizeUrl", () => {
  it("applies the shared scheme rule to every case in the table", () => {
    for (const { input, expected } of URL_SCHEME_CASES) {
      expect(sanitizeUrl(input)).toBe(expected);
    }
  });

  it("reads past every C0 and C1 control, the space and DEL inside a scheme, and no character beside those ranges", () => {
    const readPast = Array.from({ length: 0x101 }, (_, code) => code).filter(
      (code) => sanitizeUrl(`java${String.fromCharCode(code)}script:alert(1)`) === "#",
    );
    const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
    // A scheme character makes another unknown scheme, and `:` ends one named `java`; both are refused as well.
    const schemeCharacters = [0x2b, 0x2d, 0x2e, ...range(0x30, 0x39), 0x3a, ...range(0x41, 0x5a), ...range(0x61, 0x7a)];
    expect(readPast).toEqual([...range(0x00, 0x20), ...schemeCharacters, ...range(0x7f, 0x9f)]);
  });

  it("keeps a relative URL whose path or query names a scheme after its start", () => {
    expect(["/docs/javascript:void", "?next=javascript:x"].map(sanitizeUrl)).toEqual(["/docs/javascript:void", "?next=javascript:x"]);
  });
});
