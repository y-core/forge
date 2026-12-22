import { describe, expect, it } from "bun:test";

import { createTestContext } from "../testing/context";
import { mergePendingHeaders, pendingCookieValue, replacePendingCookie, setPendingHeader } from "./pending-headers";

describe("setPendingHeader / mergePendingHeaders", () => {
  it("preserves two appended set-cookie values as distinct cookies on the response", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "set-cookie", "session=abc; Path=/; HttpOnly", { append: true });
    setPendingHeader(c, "set-cookie", "theme=dark; Path=/; SameSite=Lax", { append: true });

    const headers = mergePendingHeaders(c, new Response("body"));

    expect(headers?.getSetCookie()).toEqual(["session=abc; Path=/; HttpOnly", "theme=dark; Path=/; SameSite=Lax"]);
  });

  it("set-overwrites a single-valued header so it appears exactly once (no duplication)", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "referrer-policy", "strict-origin-when-cross-origin");

    const headers = mergePendingHeaders(c, new Response("body", { headers: { "referrer-policy": "unsafe-url" } }));

    expect(headers?.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect([...(headers ?? [])].filter(([name]) => name === "referrer-policy")).toHaveLength(1);
  });

  it("flushes the value queued last under a name, once, when two are queued", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "x-frame-options", "DENY");
    setPendingHeader(c, "x-frame-options", "SAMEORIGIN");

    const headers = mergePendingHeaders(c, new Response("body"));

    expect([...(headers ?? [])].filter(([name]) => name === "x-frame-options")).toEqual([["x-frame-options", "SAMEORIGIN"]]);
  });

  it("combines a response's own CSP after the queued one", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "content-security-policy", "default-src 'self'");

    const headers = mergePendingHeaders(c, new Response("body", { headers: { "content-security-policy": "default-src 'none'" } }));

    expect(headers?.get("content-security-policy")).toBe("default-src 'self', default-src 'none'");
    expect([...(headers ?? [])].filter(([name]) => name === "content-security-policy")).toHaveLength(1);
  });

  it("leaves a response's own CSP untouched when only other headers are queued", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "referrer-policy", "no-referrer");

    const headers = mergePendingHeaders(c, new Response("body", { headers: { "content-security-policy": "sandbox" } }));

    expect(headers?.get("content-security-policy")).toBe("sandbox");
  });

  it("appends a queued Vary after the response's own instead of replacing it", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "vary", "HX-Request", { append: true });

    const headers = mergePendingHeaders(c, new Response("body", { headers: { vary: "Origin" } }));

    expect(headers?.get("vary")).toBe("Origin, HX-Request");
  });

  it("joins every queued Vary in order on a response that has none", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "vary", "HX-Request", { append: true });
    setPendingHeader(c, "vary", "HX-Request-Type", { append: true });

    const headers = mergePendingHeaders(c, new Response("body"));

    expect(headers?.get("vary")).toBe("HX-Request, HX-Request-Type");
  });

  it("names a Vary token queued twice only once", () => {
    const c = createTestContext(new Request("http://test/"));
    for (const name of ["HX-Request", "HX-Request-Type", "HX-Request"]) setPendingHeader(c, "vary", name, { append: true });

    const headers = mergePendingHeaders(c, new Response("body"));

    expect(headers?.get("vary")).toBe("HX-Request, HX-Request-Type");
  });

  it("drops a queued Vary token the response already names, whatever its case", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "vary", "HX-Request", { append: true });
    setPendingHeader(c, "vary", "hx-boosted", { append: true });
    setPendingHeader(c, "vary", "HX-BOOSTED", { append: true });

    const headers = mergePendingHeaders(c, new Response("body", { headers: { vary: "Origin, hx-request" } }));

    expect(headers?.get("vary")).toBe("Origin, hx-request, hx-boosted");
  });

  const varyMergeCases: Array<{ name: string; own?: string; queued: string[]; expected: string | null }> = [
    {
      name: "skips the empty members of the response's list",
      own: "Origin ,, HX-Request ,",
      queued: ["HX-Boosted"],
      expected: "Origin, HX-Request, HX-Boosted",
    },
    { name: "starts the list on a response whose Vary is empty", own: "", queued: ["HX-Request"], expected: "HX-Request" },
    { name: "splits and trims a queued value naming several headers", queued: [" HX-Target , ,HX-Source "], expected: "HX-Target, HX-Source" },
    { name: "adds no Vary when every queued value is blank", queued: [" ", ","], expected: null },
    {
      name: "keeps the response's spelling when it names every queued header",
      own: "Origin, Hx-Request",
      queued: ["HX-REQUEST", "origin"],
      expected: "Origin, Hx-Request",
    },
  ];

  for (const { name, own, queued, expected } of varyMergeCases) {
    it(`Vary merge ${name}`, () => {
      const c = createTestContext(new Request("http://test/"));
      for (const value of queued) setPendingHeader(c, "vary", value, { append: true });

      const headers = mergePendingHeaders(c, new Response("body", own === undefined ? undefined : { headers: { vary: own } }));

      expect(headers?.get("vary")).toBe(expected);
    });
  }

  it("leaves a response's own Vary untouched when only other headers are queued", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "referrer-policy", "no-referrer");

    const headers = mergePendingHeaders(c, new Response("body", { headers: { vary: "Origin" } }));

    expect(headers?.get("vary")).toBe("Origin");
  });

  it("returns null when no headers are pending", () => {
    const c = createTestContext(new Request("http://test/"));

    expect(mergePendingHeaders(c, new Response("hello", { headers: { "x-test": "kept" } }))).toBeNull();
  });

  it("keeps the response's own headers beside the queued ones", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "referrer-policy", "no-referrer");

    const headers = mergePendingHeaders(c, new Response("body", { headers: { "x-test": "kept" } }));

    expect(headers?.get("x-test")).toBe("kept");
    expect(headers?.get("referrer-policy")).toBe("no-referrer");
  });
});

describe("pendingCookieValue", () => {
  it("is null when nothing is queued", () => {
    const c = createTestContext(new Request("http://test/"));

    expect(pendingCookieValue(c, "flash")).toBeNull();
  });

  it("is null when only another cookie is queued", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "set-cookie", "session=abc", { append: true });

    expect(pendingCookieValue(c, "flash")).toBeNull();
  });

  it("is null for a cookie whose name only starts with the one asked for", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "set-cookie", "flashy=1", { append: true });

    expect(pendingCookieValue(c, "flash")).toBeNull();
  });

  it("reads the value of the last cookie queued under the name", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "set-cookie", "flash=one; Path=/", { append: true });
    setPendingHeader(c, "set-cookie", "flash=two; Path=/", { append: true });

    expect(pendingCookieValue(c, "flash")).toBe("two");
  });

  it("reads an empty value as the empty string, not null", () => {
    const c = createTestContext(new Request("http://test/"));
    setPendingHeader(c, "set-cookie", "flash=", { append: true });

    expect(pendingCookieValue(c, "flash")).toBe("");
  });
});

describe("replacePendingCookie", () => {
  it("swaps the named cookie out while keeping the others in their order", () => {
    const c = createTestContext(new Request("http://test/"));
    for (const cookie of ["session=abc", "flash=one", "theme=dark"]) setPendingHeader(c, "set-cookie", cookie, { append: true });

    replacePendingCookie(c, "flash=two; Path=/");

    expect(mergePendingHeaders(c, new Response("body"))?.getSetCookie()).toEqual(["session=abc", "theme=dark", "flash=two; Path=/"]);
  });

  it("queues the cookie when nothing was queued before", () => {
    const c = createTestContext(new Request("http://test/"));

    replacePendingCookie(c, "flash=two; Path=/");

    expect(mergePendingHeaders(c, new Response("body"))?.getSetCookie()).toEqual(["flash=two; Path=/"]);
  });
});
