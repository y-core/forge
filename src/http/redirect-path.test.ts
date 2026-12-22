import { describe, expect, it } from "bun:test";

import { sanitizeRedirectPath } from "./redirect-path";

const FALLBACK = "/home";

const CASES: readonly { name: string; candidate: string; expected: string }[] = [
  { name: "a bare path", candidate: "/dashboard", expected: "/dashboard" },
  { name: "a path with query and fragment", candidate: "/dashboard?tab=1#top", expected: "/dashboard?tab=1#top" },
  { name: "the root path", candidate: "/", expected: "/" },
  { name: "a protocol-relative authority", candidate: "//evil.example", expected: FALLBACK },
  { name: "a backslash-slash authority, which a browser resolves as //", candidate: "/\\evil.example", expected: FALLBACK },
  { name: "a backslash-only prefix", candidate: "\\evil.example", expected: FALLBACK },
  { name: "a doubled backslash prefix", candidate: "\\\\evil.example", expected: FALLBACK },
  { name: "an absolute https URL", candidate: "https://evil.example/x", expected: FALLBACK },
  { name: "a javascript: URL", candidate: "javascript:alert(1)", expected: FALLBACK },
  { name: "a scheme split by a tab", candidate: "java\tscript:alert(1)", expected: FALLBACK },
  { name: "a scheme split by a newline", candidate: "jav\nascript:alert(1)", expected: FALLBACK },
  { name: "a mailto: URL", candidate: "mailto:aurora@example.test", expected: FALLBACK },
  {
    name: "a percent-encoded double slash, which stays one same-origin segment",
    candidate: "/%2F%2Fevil.example",
    expected: "/%2F%2Fevil.example",
  },
  { name: "a protocol-relative form carrying userinfo", candidate: "//user:pass@evil.example", expected: FALLBACK },
  { name: "the empty string", candidate: "", expected: FALLBACK },
  { name: "a lone question mark", candidate: "?", expected: FALLBACK },
  { name: "a fragment-only value", candidate: "#top", expected: FALLBACK },
  { name: "an embedded NUL control character", candidate: "/a\u0000b", expected: "/ab" },
  { name: "leading whitespace before a path", candidate: "  /ok", expected: "/ok" },
  { name: "a traversal segment, resolved away", candidate: "/foo/../bar", expected: "/bar" },
  { name: "a traversal segment that normalizes to a protocol-relative authority", candidate: "/..//evil.com/x", expected: FALLBACK },
  { name: "a dot segment that normalizes to a protocol-relative authority", candidate: "/.//evil", expected: FALLBACK },
  { name: "a deeper traversal that normalizes to a protocol-relative authority", candidate: "/a/..//evil.com", expected: FALLBACK },
  { name: "a traversal onto a percent-encoded double slash, which stays one segment", candidate: "/a/../%2F%2Fevil", expected: "/%2F%2Fevil" },
  { name: "a traversal to a sibling", candidate: "/a/../b", expected: "/b" },
  {
    name: "an absolute URL in the query, which is only a query value",
    candidate: "/next?to=https://evil.example",
    expected: "/next?to=https://evil.example",
  },
];

describe("sanitizeRedirectPath", () => {
  it("returns the exact string for every candidate in the table", () => {
    for (const { name, candidate, expected } of CASES) {
      expect(`${name}: ${sanitizeRedirectPath(candidate, FALLBACK)}`).toBe(`${name}: ${expected}`);
    }
  });

  it("falls back for a null or undefined candidate", () => {
    expect(sanitizeRedirectPath(null, FALLBACK)).toBe(FALLBACK);
    expect(sanitizeRedirectPath(undefined, FALLBACK)).toBe(FALLBACK);
  });

  it("returns the caller's fallback verbatim, whatever it is", () => {
    expect(sanitizeRedirectPath("//evil.example", "/account/security")).toBe("/account/security");
  });

  it("never returns a value a browser would resolve off-origin", () => {
    for (const { candidate } of CASES) {
      const resolved = new URL(sanitizeRedirectPath(candidate, FALLBACK), "https://app.example");
      expect(resolved.origin).toBe("https://app.example");
    }
  });
});
