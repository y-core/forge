import { describe, expect, it } from "bun:test";

import { isUrlKey, logSafeUrl, logSafeUrlString, urlNarrowing } from "./log-value";

describe("logSafeUrl", () => {
  it("keeps the origin and the path", () => {
    expect(logSafeUrl(new URL("https://app.example.com/reset/step-2"))).toBe("https://app.example.com/reset/step-2");
  });

  it("drops the query string, where a credential travels", () => {
    expect(logSafeUrl(new URL("https://app.example.com/reset?token=SECRET&next=/home"))).toBe("https://app.example.com/reset");
  });

  it("drops the fragment", () => {
    expect(logSafeUrl(new URL("https://app.example.com/docs#section"))).toBe("https://app.example.com/docs");
  });

  it("drops userinfo with the rest of the authority the origin omits", () => {
    expect(logSafeUrl(new URL("https://user:pw@app.example.com/x"))).toBe("https://app.example.com/x");
  });

  it("keeps a non-default port, which is part of the origin", () => {
    expect(logSafeUrl(new URL("http://localhost:8787/api/v1"))).toBe("http://localhost:8787/api/v1");
  });

  it("renders an opaque-origin URL from its scheme rather than the origin's `null`", () => {
    expect(logSafeUrl(new URL("mailto:a@b.test?subject=x"))).toBe("mailto:a@b.test");
  });
});

describe("logSafeUrlString", () => {
  const urlKeys = [
    "url",
    "href",
    "location",
    "referer",
    "referrer",
    "redirectUrl",
    "redirect_url",
    "XMLHttpURL",
    "uri",
    "redirectUri",
    "redirect_uris",
    "link",
    "returnTo",
    "return_to",
    "returnto",
  ];

  for (const key of urlKeys) {
    it(`drops the query and fragment under \`${key}\``, () => {
      expect(logSafeUrlString(key, "https://a.example/x?k=SECRET#f")).toBe("https://a.example/x");
    });
  }

  it("drops userinfo under a URL key", () => {
    expect(logSafeUrlString("url", "https://user:pw@a.example/x")).toBe("https://a.example/x");
  });

  const otherKeys = ["to", "hreflang"];

  for (const key of otherKeys) {
    it(`leaves the string as written under \`${key}\`, which has no URL key segment`, () => {
      expect(logSafeUrlString(key, "https://a.example/x?k=SECRET#f")).toBe("https://a.example/x?k=SECRET#f");
    });
  }

  const narrowedRelative: [string, string][] = [
    ["/login?next=1", "/login"],
    ["/a/b#f", "/a/b"],
    ["//cdn.example:8443/x?t=1", "//cdn.example:8443/x"],
    ["//u:p@h.example/x", "//h.example/x"],
    ["/\\evil.example/x?t=1", "//evil.example/x"],
    ["///evil.example/x?t=1", "//evil.example/x"],
    ["//h.example?t=1", "//h.example/"],
    ["/?t=1", "/"],
    ["/#f", "/"],
    ["\\\\evil.example/x?t=1", "//evil.example/x"],
    ["\\/evil.example/x?t=1", "//evil.example/x"],
    [" /login?next=1", "/login"],
    ["\t/a?t=1", "/a"],
  ];

  for (const [value, expected] of narrowedRelative) {
    it(`logs the relative reference \`${value}\` as \`${expected}\``, () => {
      expect(logSafeUrlString("location", value)).toBe(expected);
    });
  }

  const cutStrings: [string, string][] = [
    ["?t=1", ""],
    ["login?t=1", "login"],
    ["login#t=1", "login"],
    ["//exa mple/x?t=1", "//exa mple/x"],
    ["https://exa mple/x?t=1#f", "https://exa mple/x"],
    ["https://u:p@exa mple/x?t=1", "https://exa mple/x"],
    ["https://u:p@q@exa mple/a@b", "https://exa mple/a@b"],
    ["//u:p@exa mple/x", "//exa mple/x"],
  ];

  for (const [value, expected] of cutStrings) {
    it(`cuts \`${value}\`, which no parser reads as a URL, to \`${expected}\``, () => {
      expect([logSafeUrlString("location", value), logSafeUrlString("note", value)]).toEqual([expected, value]);
    });
  }

  const keptRelative = ["/login", "login", ""];

  for (const value of keptRelative) {
    it(`leaves \`${value}\` as written, with nothing to drop`, () => {
      expect(logSafeUrlString("location", value)).toBe(value);
    });
  }

  it("never logs the placeholder base a relative reference is parsed against", () => {
    const values = [...narrowedRelative.map(([value]) => value), ...keptRelative, "//log.invalid/x?t=1"];
    for (const value of values) expect(logSafeUrlString("url", value)).not.toContain("log.invalid");
  });

  it("leaves `localhost:8787` as written, which parses as a scheme and path with nothing to drop", () => {
    expect(logSafeUrlString("location", "localhost:8787")).toBe("localhost:8787");
  });

  it("leaves a URL with nothing to drop exactly as written, rather than re-serialized with a trailing slash", () => {
    expect(logSafeUrlString("url", "https://a.example")).toBe("https://a.example");
  });
});

describe("isUrlKey", () => {
  const cases: { input: string; expected: boolean; why: string }[] = [
    { input: "url", expected: true, why: "a URL segment" },
    { input: "referrerUrl", expected: true, why: "a URL segment in a compound key" },
    { input: "urls", expected: true, why: "a plural URL segment" },
    { input: "hrefs", expected: true, why: "a plural URL segment" },
    { input: "locations", expected: true, why: "a plural URL segment" },
    { input: "referers", expected: true, why: "a plural URL segment" },
    { input: "referrers", expected: true, why: "a plural URL segment" },
    { input: "redirectUrls", expected: true, why: "a plural URL segment in a compound key" },
    { input: "redirectURLs", expected: true, why: "a plural acronym segment" },
    { input: "hreflang", expected: false, why: "a URL segment inside a longer word" },
    { input: "to", expected: false, why: "no URL segment" },
    { input: "urlss", expected: false, why: "more than one plural `s`" },
    { input: "s", expected: false, why: "a bare `s`, which is no URL segment plus `s`" },
    { input: "statuses", expected: false, why: "a plural of no URL segment" },
  ];

  for (const { input, expected, why } of cases) {
    it(`reads \`${input}\` as ${expected ? "" : "not "}a URL key: ${why}`, () => {
      expect(isUrlKey(input)).toBe(expected);
    });
  }
});

describe("urlNarrowing", () => {
  it("narrows a URL value to origin and path", () => {
    expect(JSON.parse(JSON.stringify({ to: new URL("https://a.example/x?k=SECRET") }, urlNarrowing))).toStrictEqual({ to: "https://a.example/x" });
  });

  it("narrows a URL nested in an object or an array", () => {
    const value = { hops: [{ to: new URL("https://a.example/one?k=SECRET") }, new URL("https://b.example/two#f")] };
    expect(JSON.parse(JSON.stringify(value, urlNarrowing))).toStrictEqual({ hops: [{ to: "https://a.example/one" }, "https://b.example/two"] });
  });

  it("narrows a URL passed as the whole value", () => {
    expect(JSON.stringify(new URL("https://a.example/x?k=SECRET"), urlNarrowing)).toBe('"https://a.example/x"');
  });

  it("leaves a URL string under a key with no URL segment untouched", () => {
    expect(JSON.parse(JSON.stringify({ to: "https://a.example/x?k=keep" }, urlNarrowing))).toStrictEqual({ to: "https://a.example/x?k=keep" });
  });

  it("narrows a URL string under a URL key", () => {
    expect(JSON.parse(JSON.stringify({ url: "https://a.example/x?k=SECRET" }, urlNarrowing))).toStrictEqual({ url: "https://a.example/x" });
  });

  it("narrows a URL string under a URL key nested in an array element", () => {
    const value = { hops: [{ url: "https://a.example/one?k=SECRET" }] };
    expect(JSON.parse(JSON.stringify(value, urlNarrowing))).toStrictEqual({ hops: [{ url: "https://a.example/one" }] });
  });

  it("narrows every URL in a mixed array under a URL key, nested arrays included", () => {
    const value = { urls: ["https://a.example/x?k=SECRET", "/login?next=1", new URL("https://b.example/y#f"), 7, ["//c.example/z?t=1"]] };
    expect(JSON.parse(JSON.stringify(value, urlNarrowing))).toStrictEqual({
      urls: ["https://a.example/x", "/login", "https://b.example/y", 7, ["//c.example/z"]],
    });
  });

  it("leaves an array under a key with no URL segment untouched", () => {
    expect(JSON.parse(JSON.stringify({ tags: ["https://a.example/x?k=keep"] }, urlNarrowing))).toStrictEqual({
      tags: ["https://a.example/x?k=keep"],
    });
  });

  it("leaves every other value to JSON.stringify, toJSON included", () => {
    const value = { at: new Date("2026-05-31T10:00:00.000Z"), session: { toJSON: () => ({ id: "s1" }) }, n: 1, nested: { flag: false } };
    expect(JSON.parse(JSON.stringify(value, urlNarrowing))).toStrictEqual({
      at: "2026-05-31T10:00:00.000Z",
      session: { id: "s1" },
      n: 1,
      nested: { flag: false },
    });
  });
});
