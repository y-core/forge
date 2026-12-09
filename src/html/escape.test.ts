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
});
