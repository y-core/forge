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
  it("passes through http and https URLs unchanged", () => {
    expect(sanitizeUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(sanitizeUrl("http://example.com")).toBe("http://example.com");
  });

  it("passes through mailto and tel URLs unchanged", () => {
    expect(sanitizeUrl("mailto:a@b.com")).toBe("mailto:a@b.com");
    expect(sanitizeUrl("tel:+15551234")).toBe("tel:+15551234");
  });

  it("passes through relative, fragment, and query URLs unchanged", () => {
    expect(sanitizeUrl("/path/to/page")).toBe("/path/to/page");
    expect(sanitizeUrl("../up")).toBe("../up");
    expect(sanitizeUrl("#section")).toBe("#section");
    expect(sanitizeUrl("?q=1")).toBe("?q=1");
  });

  it("neutralizes the javascript: scheme", () => {
    expect(sanitizeUrl("javascript:alert(1)")).toBe("#");
  });

  it("neutralizes mixed-case, whitespace-padded, and control-char-obscured javascript:", () => {
    expect(sanitizeUrl("JaVaScRiPt:alert(1)")).toBe("#");
    expect(sanitizeUrl("  javascript:alert(1)")).toBe("#");
    expect(sanitizeUrl("java\tscript:alert(1)")).toBe("#");
    expect(sanitizeUrl("\njavascript:alert(1)")).toBe("#");
  });

  it("neutralizes data: and vbscript: schemes", () => {
    expect(sanitizeUrl("data:text/html,<script>alert(1)</script>")).toBe("#");
    expect(sanitizeUrl("vbscript:msgbox(1)")).toBe("#");
  });

  it("neutralizes protocol-relative URLs starting with //", () => {
    expect(sanitizeUrl("//evil.com")).toBe("#");
  });

  it("neutralizes protocol-relative URLs starting with double backslash", () => {
    expect(sanitizeUrl("\\\\evil.com")).toBe("#");
  });

  it("neutralizes mixed-slash protocol-relative URLs (/\\)", () => {
    expect(sanitizeUrl("/\\evil.com")).toBe("#");
  });

  it("passes a single leading slash (root-relative path) unchanged", () => {
    expect(sanitizeUrl("/path")).toBe("/path");
  });

  it("passes an https URL unchanged", () => {
    expect(sanitizeUrl("https://example.com")).toBe("https://example.com");
  });

  it("passes a mailto URL unchanged", () => {
    expect(sanitizeUrl("mailto:a@b.com")).toBe("mailto:a@b.com");
  });

  it("passes a plain relative URL unchanged", () => {
    expect(sanitizeUrl("foo/bar")).toBe("foo/bar");
  });

  // The same table `src/ui/contracts/bind-contract.test.ts` asserts against `sanitizeBindAttrValue`:
  // `ui/contracts` is a leaf and may not import `html`, so this is what pins its copy to this one.
  it("applies the shared scheme rule to every case in the table", () => {
    for (const { input, expected } of URL_SCHEME_CASES) {
      expect(sanitizeUrl(input)).toBe(expected);
    }
  });
});
