import { describe, expect, it } from "bun:test";

import { Forge } from "../app/forge-app";
import { mapHandler } from "../testing/route";
import { createCors, matchOrigin } from "./cors";

function constructionRefusal(options: Parameters<typeof createCors>[0]): string {
  try {
    createCors(options);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error(`the options ${JSON.stringify(options)} were not refused`);
}

function makeApp(options: Parameters<typeof createCors>[0]) {
  const app = new Forge();
  app.use("*", createCors(options));
  mapHandler(app, "GET", "/test", () => new Response("ok"));
  mapHandler(app, "POST", "/test", () => new Response("ok"));
  return app;
}

describe("matchOrigin", () => {
  it("accepts a readonly pattern list", () => {
    const patterns: readonly string[] = Object.freeze(["https://example.com"]);
    expect(matchOrigin("https://example.com", patterns)).toBe(true);
  });

  it("returns true for an exact match", () => {
    expect(matchOrigin("https://example.com", ["https://example.com"])).toBe(true);
  });

  it("returns false for an origin of `null`, even when a pattern names or covers it", () => {
    expect(matchOrigin("null", ["null"])).toBe(false);
    expect(matchOrigin("null", ["*"])).toBe(false);
  });

  it("returns false for a non-matching exact origin", () => {
    expect(matchOrigin("https://evil.com", ["https://example.com"])).toBe(false);
  });

  it("returns true for a subdomain matching a wildcard pattern", () => {
    expect(matchOrigin("https://api.example.com", ["https://*.example.com"])).toBe(true);
  });

  it("returns false for a non-matching subdomain pattern", () => {
    expect(matchOrigin("https://evil.com", ["https://*.example.com"])).toBe(false);
  });

  it("returns false for the apex domain against a subdomain pattern", () => {
    expect(matchOrigin("https://example.com", ["https://*.example.com"])).toBe(false);
  });

  it("returns false when scheme does not match the pattern", () => {
    expect(matchOrigin("http://api.example.com", ["https://*.example.com"])).toBe(false);
  });

  it("returns false for evil-example.com that looks like a subdomain", () => {
    expect(matchOrigin("https://evil-example.com", ["https://*.example.com"])).toBe(false);
  });

  it("returns false for a nested subdomain (two labels) against a single-wildcard pattern", () => {
    expect(matchOrigin("https://sub.api.example.com", ["https://*.example.com"])).toBe(false);
  });

  it("refuses an origin that continues past the trusted suffix", () => {
    expect(matchOrigin("https://a.example.com.evil.test", ["https://*.example.com"])).toBe(false);
    expect(matchOrigin("https://a.example.com:8443", ["https://*.example.com"])).toBe(false);
  });

  it("does not match a pattern without a scheme inside an origin", () => {
    expect(matchOrigin("https://api.example.com", ["*.example.com"])).toBe(false);
  });

  describe("wildcard delimiter confusion", () => {
    it("returns false when a path separator precedes the trusted suffix", () => {
      expect(matchOrigin("https://a/b.example.com", ["https://*.example.com"])).toBe(false);
    });

    it("returns false when userinfo precedes the trusted suffix", () => {
      expect(matchOrigin("https://evil.com@attacker.example.com", ["https://*.example.com"])).toBe(false);
    });

    it("returns false when a port separator precedes the trusted suffix", () => {
      expect(matchOrigin("https://evil.com:8080.example.com", ["https://*.example.com"])).toBe(false);
    });

    it("returns false when a query delimiter precedes the trusted suffix", () => {
      expect(matchOrigin("https://evil.com?x.example.com", ["https://*.example.com"])).toBe(false);
    });

    it("returns false when a fragment delimiter precedes the trusted suffix", () => {
      expect(matchOrigin("https://evil.com#x.example.com", ["https://*.example.com"])).toBe(false);
    });

    it("still matches a legitimate single-label subdomain", () => {
      expect(matchOrigin("https://api.example.com", ["https://*.example.com"])).toBe(true);
    });

    it("holds a wildcard to one label's 63 characters, so a long origin costs no quadratic match", () => {
      const patterns = ["https://*-*.example.com"];
      expect(matchOrigin(`https://${"a".repeat(63)}-${"b".repeat(63)}.example.com`, patterns)).toBe(true);
      expect(matchOrigin(`https://${"a-".repeat(16_000)}a.example.com`, patterns)).toBe(false);
      expect(matchOrigin(`https://${"a".repeat(64)}.example.com`, ["https://*.example.com"])).toBe(false);
    });

    it("escapes `?` rather than making the previous character optional", () => {
      // The `*` is what reaches the regex branch; the `?` is the adversarial part of the pattern.
      expect(matchOrigin("https://x.a.example.com", ["https://*.ab?.example.com"])).toBe(false);
      expect(matchOrigin("https://x.ab.example.com", ["https://*.ab?.example.com"])).toBe(false);
    });
  });
});

describe("createCors factory", () => {
  it("throws synchronously when credentials:true combined with wildcard origin", () => {
    expect(() => createCors({ origins: ["*"], credentials: true })).toThrow('createCors: cannot use wildcard origin "*" with credentials: true');
  });

  it("returns 204 with CORS headers on a preflight for an allowed origin", async () => {
    const app = makeApp({ origins: ["https://example.com"] });
    const res = await app.request("/test", {
      method: "OPTIONS",
      headers: { Origin: "https://example.com", "Access-Control-Request-Method": "GET" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://example.com");
    expect(res.headers.get("Access-Control-Allow-Methods")).toBe("GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
    expect(res.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type");
    expect(res.headers.get("Access-Control-Max-Age")).toBe("86400");
    expect(res.headers.get("Vary")).toBe("Origin");
  });

  it("returns 204 with no CORS headers on a preflight for a disallowed origin", async () => {
    const app = makeApp({ origins: ["https://example.com"] });
    const res = await app.request("/test", { method: "OPTIONS", headers: { Origin: "https://evil.com", "Access-Control-Request-Method": "GET" } });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(null);
  });

  it("echoes the specific allowed origin and Vary on an actual request", async () => {
    const app = makeApp({ origins: ["https://example.com"] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: "https://example.com" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://example.com");
    expect(res.headers.get("Vary")).toBe("Origin");
  });

  it("does not set Access-Control-Allow-Origin for a disallowed origin", async () => {
    const app = makeApp({ origins: ["https://example.com"] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: "https://evil.com" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(null);
  });

  it("announces a fractional maxAge in whole seconds, the only form a browser reads", async () => {
    const res = await makeApp({ origins: ["https://example.com"], maxAge: 90.5 }).request("/test", {
      method: "OPTIONS",
      headers: { Origin: "https://example.com", "Access-Control-Request-Method": "GET" },
    });
    expect(res.headers.get("Access-Control-Max-Age")).toBe("90");
  });

  it("emits wildcard Access-Control-Allow-Origin when origins is ['*'] and credentials is false", async () => {
    const app = makeApp({ origins: ["*"] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: "https://anyone.example.com" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("echoes specific origin and sets credentials header for credentialed requests", async () => {
    const app = makeApp({ origins: ["https://example.com"], credentials: true });
    const res = await app.request("/test", { method: "GET", headers: { Origin: "https://example.com" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://example.com");
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
  });

  it("sends Access-Control-Allow-Credentials on a credentialed preflight, and not on one without credentials", async () => {
    const preflight = async (credentials: boolean) => {
      const res = await makeApp({ origins: ["https://example.com"], credentials }).request("/test", {
        method: "OPTIONS",
        headers: { Origin: "https://example.com", "Access-Control-Request-Method": "POST" },
      });
      return [res.status, res.headers.get("Access-Control-Allow-Credentials")];
    };
    expect(await preflight(true)).toEqual([204, "true"]);
    expect(await preflight(false)).toEqual([204, null]);
  });

  it("matches a subdomain pattern on an actual request", async () => {
    const app = makeApp({ origins: ["https://*.example.com"] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: "https://api.example.com" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://api.example.com");
  });

  it("uses custom methods on preflight", async () => {
    const app = makeApp({ origins: ["https://example.com"], methods: ["GET", "POST"] });
    const res = await app.request("/test", {
      method: "OPTIONS",
      headers: { Origin: "https://example.com", "Access-Control-Request-Method": "POST" },
    });
    expect(res.headers.get("Access-Control-Allow-Methods")).toBe("GET, POST");
  });
});

describe("createCors origins list", () => {
  const ORIGIN = "https://app.example.com";
  const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

  const REFUSED = [
    "null",
    `${ORIGIN}/`,
    `${ORIGIN}/app`,
    `${ORIGIN}:443`,
    "https://*.example.com/",
    "https://*.example.com/app",
    "http://localhost:*/",
    "*.example.com",
  ];

  for (const entry of REFUSED) {
    it(`throws synchronously on ${entry}, naming the option and the entry`, () => {
      expect(constructionRefusal({ origins: [ORIGIN, entry] })).toStartWith(`createCors: origins entry ${JSON.stringify(entry)} `);
    });
  }

  it("throws on null listed beside a bare `*`, which does not excuse it", () => {
    expect(constructionRefusal({ origins: ["*", "null"] })).toStartWith('createCors: origins entry "null" ');
  });

  for (const origins of [["*"], [`${ORIGIN}/`, "*"], ["null", "*"]]) {
    it(`refuses ${JSON.stringify(origins)} with credentials as a credentialed wildcard, before any other entry is judged`, () => {
      expect(constructionRefusal({ origins, credentials: true })).toBe('createCors: cannot use wildcard origin "*" with credentials: true');
    });
  }

  const MATCHING: { entry: string; allowed: string; refused: string }[] = [
    { entry: "http://localhost:8787", allowed: "http://localhost:8787", refused: "http://localhost:8788" },
    { entry: EXTENSION, allowed: EXTENSION, refused: "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba" },
    { entry: "http://localhost:*", allowed: "http://localhost:5173", refused: "http://localhost.evil.com:5173" },
    { entry: "https://*.example.com", allowed: "https://api.example.com", refused: "https://a.b.example.com" },
  ];

  for (const { entry, allowed, refused } of MATCHING) {
    it(`builds with ${entry}, allowing ${allowed} and refusing ${refused} and null`, async () => {
      const app = makeApp({ origins: [entry], credentials: true });
      const answers: Record<string, string | null> = {};
      for (const origin of [allowed, refused, "null"]) {
        const res = await app.request("/test", { headers: { Origin: origin } });
        answers[origin] = res.headers.get("Access-Control-Allow-Origin");
      }
      expect(answers).toEqual({ [allowed]: allowed, [refused]: null, null: null });
    });
  }

  it("builds with an empty list, which allows no origin", async () => {
    const res = await makeApp({ origins: [] }).request("/test", { headers: { Origin: ORIGIN } });
    expect({ status: res.status, acao: res.headers.get("Access-Control-Allow-Origin") }).toEqual({ status: 200, acao: null });
  });
});

describe("createCors response rebuild", () => {
  it("preserves status and body while injecting CORS headers", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/created", () => new Response("payload", { status: 201 }));
    const res = await app.request("/created", { method: "GET", headers: { Origin: "https://example.com" } });
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("payload");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://example.com");
  });

  it("does not alter the response for a disallowed origin", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/x", () => new Response("body", { status: 200 }));
    const res = await app.request("/x", { method: "GET", headers: { Origin: "https://evil.com" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("body");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});

describe("appendVary (via createCors)", () => {
  it("sets Vary: Origin when the downstream response has no Vary header", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/no-vary", () => new Response("ok"));
    const res = await app.request("/no-vary", { method: "GET", headers: { Origin: "https://example.com" } });
    expect(res.headers.get("Vary")).toBe("Origin");
  });

  it("appends Origin to an existing Vary value without dropping downstream tokens", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/with-vary", () => new Response("ok", { headers: { Vary: "Accept-Encoding" } }));
    const res = await app.request("/with-vary", { method: "GET", headers: { Origin: "https://example.com" } });
    expect(res.headers.get("Vary")).toBe("Accept-Encoding, Origin");
  });

  it("does not duplicate Origin when downstream already sends Vary: Origin", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/already-origin", () => new Response("ok", { headers: { Vary: "Origin" } }));
    const res = await app.request("/already-origin", { method: "GET", headers: { Origin: "https://example.com" } });
    expect(res.headers.get("Vary")).toBe("Origin");
  });

  it("leaves Vary: * untouched and does not append Origin", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/vary-star", () => new Response("ok", { headers: { Vary: "*" } }));
    const res = await app.request("/vary-star", { method: "GET", headers: { Origin: "https://example.com" } });
    expect(res.headers.get("Vary")).toBe("*");
  });

  it("marks Vary: Origin on a refused origin, so a cache cannot replay the refusal to an allowed one", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/disallowed", () => new Response("ok", { headers: { Vary: "Accept-Encoding" } }));
    const res = await app.request("/disallowed", { method: "GET", headers: { Origin: "https://evil.com" } });
    expect(res.headers.get("Vary")).toBe("Accept-Encoding, Origin");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("marks Vary: Origin on a request that sends no Origin at all", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/no-origin", () => new Response("ok"));
    const res = await app.request("/no-origin", { method: "GET" });
    expect(res.headers.get("Vary")).toBe("Origin");
  });

  it("marks Vary: Origin on a refused preflight", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/preflight", () => new Response("ok"));
    const res = await app.request("/preflight", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.com", "Access-Control-Request-Method": "GET" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("Vary")).toBe("Origin");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("dedupes a lowercase downstream `origin` token on the refused path", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/lower", () => new Response("ok", { headers: { Vary: "origin" } }));
    const res = await app.request("/lower", { method: "GET", headers: { Origin: "https://evil.com" } });
    expect(res.headers.get("Vary")).toBe("origin");
  });

  it("leaves Vary: * untouched on the refused path too", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["https://example.com"] }));
    mapHandler(app, "GET", "/refused-star", () => new Response("ok", { headers: { Vary: "*" } }));
    const res = await app.request("/refused-star", { method: "GET", headers: { Origin: "https://evil.com" } });
    expect(res.headers.get("Vary")).toBe("*");
  });

  it("omits Vary entirely when the allowlist is `*` without credentials", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["*"] }));
    mapHandler(app, "GET", "/star", () => new Response("ok"));
    const res = await app.request("/star", { method: "GET", headers: { Origin: "https://anywhere.example" } });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Vary")).toBeNull();
  });

  it("leaves a downstream Vary untouched when the allowlist is `*` without credentials", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: ["*"] }));
    mapHandler(app, "GET", "/star-vary", () => new Response("ok", { headers: { Vary: "Accept-Encoding" } }));
    const res = await app.request("/star-vary", { method: "GET", headers: { Origin: "https://anywhere.example" } });
    expect(res.headers.get("Vary")).toBe("Accept-Encoding");
  });
});

describe("createCors exposedHeaders", () => {
  const ORIGIN = "https://example.com";

  it("sends the joined names on an allowed actual request", async () => {
    const app = makeApp({ origins: [ORIGIN], exposedHeaders: ["ETag", "X-Total-Count"] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: ORIGIN } });
    expect(res.headers.get("Access-Control-Expose-Headers")).toBe("ETag, X-Total-Count");
  });

  it("sends the names beside Access-Control-Allow-Credentials when credentials is true", async () => {
    const app = makeApp({ origins: [ORIGIN], credentials: true, exposedHeaders: ["ETag"] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: ORIGIN } });
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(res.headers.get("Access-Control-Expose-Headers")).toBe("ETag");
  });

  it("sends the names under a wildcard origin without credentials", async () => {
    const app = makeApp({ origins: ["*"], exposedHeaders: ["ETag"] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: "https://anyone.example" } });
    expect(res.headers.get("Access-Control-Expose-Headers")).toBe("ETag");
  });

  it("sends a wildcard name when credentials is off", async () => {
    const app = makeApp({ origins: [ORIGIN], exposedHeaders: ["*"] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: ORIGIN } });
    expect(res.headers.get("Access-Control-Expose-Headers")).toBe("*");
  });

  it("never sends the header on a preflight for an allowed origin", async () => {
    const app = makeApp({ origins: [ORIGIN], exposedHeaders: ["ETag"] });
    const res = await app.request("/test", { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": "GET" } });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Expose-Headers")).toBeNull();
  });

  it("sends the header on an actual OPTIONS request, which carries no Access-Control-Request-Method", async () => {
    const app = new Forge();
    app.use("*", createCors({ origins: [ORIGIN], exposedHeaders: ["ETag"] }));
    mapHandler(app, "OPTIONS", "/test", () => new Response("options"));
    const res = await app.request("/test", { method: "OPTIONS", headers: { Origin: ORIGIN } });
    expect([res.status, await res.text(), res.headers.get("Access-Control-Expose-Headers")]).toEqual([200, "options", "ETag"]);
  });

  it("never sends the header to a disallowed origin", async () => {
    const app = makeApp({ origins: [ORIGIN], exposedHeaders: ["ETag"] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: "https://evil.com" } });
    expect(res.headers.get("Access-Control-Expose-Headers")).toBeNull();
  });

  it("never sends the header on a request without an Origin", async () => {
    const app = makeApp({ origins: [ORIGIN], exposedHeaders: ["ETag"] });
    const res = await app.request("/test", { method: "GET" });
    expect(res.headers.get("Access-Control-Expose-Headers")).toBeNull();
  });

  it("answers `*` and the expose list to a request with no Origin, so a cached copy serves a later cross-origin read", async () => {
    const res = await makeApp({ origins: ["*"], exposedHeaders: ["ETag"] }).request("/test", { method: "GET" });
    expect([res.headers.get("Access-Control-Allow-Origin"), res.headers.get("Access-Control-Expose-Headers"), res.headers.get("Vary")]).toEqual([
      "*",
      "ETag",
      null,
    ]);
  });

  it("sends no header when the option is omitted", async () => {
    const app = makeApp({ origins: [ORIGIN] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: ORIGIN } });
    expect(res.headers.get("Access-Control-Expose-Headers")).toBeNull();
  });

  it("sends no header when the option is empty", async () => {
    const app = makeApp({ origins: [ORIGIN], exposedHeaders: [] });
    const res = await app.request("/test", { method: "GET", headers: { Origin: ORIGIN } });
    expect(res.headers.get("Access-Control-Expose-Headers")).toBeNull();
  });

  it("throws synchronously when a wildcard name is combined with credentials", () => {
    expect(() => createCors({ origins: [ORIGIN], credentials: true, exposedHeaders: ["*"] })).toThrow(
      'createCors: cannot use wildcard exposedHeaders "*" with credentials: true — a credentialed response reads "*" as a header named "*", so it would expose nothing.',
    );
  });

  it("throws synchronously when a wildcard allowedHeaders is combined with credentials", () => {
    expect(() => createCors({ origins: [ORIGIN], credentials: true, allowedHeaders: ["*"] })).toThrow(
      'createCors: cannot use wildcard allowedHeaders "*" with credentials: true — a credentialed response reads "*" as a header named "*", so a preflight would allow only the CORS-safelisted request headers.',
    );
  });

  it("accepts a wildcard allowedHeaders when credentials is off", () => {
    expect(() => createCors({ origins: [ORIGIN], allowedHeaders: ["*"] })).not.toThrow();
  });

  for (const method of ["", "GET POST", "GET,POST", "PATCH\r\nX: y"]) {
    it(`throws synchronously for the non-token method ${JSON.stringify(method)}`, () => {
      expect(() => createCors({ origins: [ORIGIN], methods: [method] })).toThrow(
        `createCors: methods entry ${JSON.stringify(method)} is not a method — an RFC 9110 token`,
      );
    });
  }

  it("accepts custom token methods", () => {
    expect(() => createCors({ origins: [ORIGIN], methods: ["GET", "PROPFIND"] })).not.toThrow();
  });

  for (const name of ["", "X Total", "ETag,Link", "X-A\r\nSet-Cookie: a=b", "Über"]) {
    it(`throws synchronously for the non-token name ${JSON.stringify(name)}`, () => {
      expect(() => createCors({ origins: [ORIGIN], exposedHeaders: [name] })).toThrow(
        `createCors: exposedHeaders entry ${JSON.stringify(name)} is not a header name`,
      );
    });
  }

  it("throws for a non-token name listed after a valid one", () => {
    expect(() => createCors({ origins: [ORIGIN], exposedHeaders: ["ETag", "X Total"] })).toThrow(
      `createCors: exposedHeaders entry "X Total" is not a header name`,
    );
  });

  it("accepts every tchar class in a name", () => {
    expect(() => createCors({ origins: [ORIGIN], exposedHeaders: ["X-Custom_1.v2", "!#$%&'*+^`|~"] })).not.toThrow();
  });
});

describe("createCors allowedHeaders", () => {
  const ORIGIN = "https://example.com";

  for (const name of ["", "X Total", "Content-Type,Authorization", "X-A\r\nSet-Cookie: a=b", "Über"]) {
    it(`throws synchronously for the non-token name ${JSON.stringify(name)}`, () => {
      expect(() => createCors({ origins: [ORIGIN], allowedHeaders: [name] })).toThrow(
        `createCors: allowedHeaders entry ${JSON.stringify(name)} is not a header name — an RFC 9110 token has no whitespace, comma or control character, and one that did would split or corrupt Access-Control-Allow-Headers.`,
      );
    });
  }

  it("throws for a non-token name listed after a valid one", () => {
    expect(() => createCors({ origins: [ORIGIN], allowedHeaders: ["Content-Type", "X Total"] })).toThrow(
      `createCors: allowedHeaders entry "X Total" is not a header name`,
    );
  });

  it("accepts valid tokens and sends them on the preflight", async () => {
    const app = makeApp({ origins: [ORIGIN], allowedHeaders: ["Content-Type", "X-Custom_1.v2", "!#$%&'*+^`|~"] });
    const res = await app.request("/test", { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST" } });
    expect(res.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type, X-Custom_1.v2, !#$%&'*+^`|~");
  });
});

describe("createCors methods", () => {
  const ORIGIN = "https://example.com";

  async function allowedMethods(options: Partial<Parameters<typeof createCors>[0]>): Promise<string | null> {
    const res = await makeApp({ origins: [ORIGIN], ...options }).request("/test", {
      method: "OPTIONS",
      headers: { Origin: ORIGIN, "Access-Control-Request-Method": "PATCH" },
    });
    return res.headers.get("Access-Control-Allow-Methods");
  }

  const MISCASED: { methods: string[]; entry: string; uppercase: string }[] = [
    { methods: ["patch"], entry: "patch", uppercase: "PATCH" },
    { methods: ["Patch"], entry: "Patch", uppercase: "PATCH" },
    { methods: ["GET", "POST", "delete"], entry: "delete", uppercase: "DELETE" },
    { methods: ["GET", "pROPFIND"], entry: "pROPFIND", uppercase: "PROPFIND" },
    { methods: ["*", "m-search"], entry: "m-search", uppercase: "M-SEARCH" },
  ];

  for (const { methods, entry, uppercase } of MISCASED) {
    for (const credentials of [false, true]) {
      it(`throws synchronously on ${JSON.stringify(methods)} with credentials: ${credentials}, naming ${uppercase} as the fix`, () => {
        const message = constructionRefusal({ origins: [ORIGIN], methods, credentials });
        expect(message).toStartWith(`createCors: methods entry "${entry}" is not uppercase `);
        expect(message).toEndWith(` Write "${uppercase}".`);
      });
    }
  }

  for (const methods of [["patch it"], ["GET", "get,post"], ["patch", "GET POST"]]) {
    it(`refuses the non-token in ${JSON.stringify(methods)} as a non-token, whatever its case or its neighbor's`, () => {
      const entry = methods.at(-1);
      expect(constructionRefusal({ origins: [ORIGIN], methods })).toBe(
        `createCors: methods entry ${JSON.stringify(entry)} is not a method — an RFC 9110 token has no whitespace, comma or control character, and one that did would split or corrupt Access-Control-Allow-Methods.`,
      );
    });
  }

  for (const methods of [["*"], ["GET", "*"], ["*", "PATCH"]]) {
    it(`throws synchronously on ${JSON.stringify(methods)} with credentials, and sends it on the preflight without`, async () => {
      expect(constructionRefusal({ origins: [ORIGIN], methods, credentials: true })).toBe(
        'createCors: cannot use wildcard methods "*" with credentials: true — a credentialed response reads "*" as a method named "*", so a preflight would allow only the CORS-safelisted GET, HEAD and POST.',
      );
      expect(await allowedMethods({ methods })).toBe(methods.join(", "));
    });
  }

  it("builds with credentials on the default methods, and on uppercase custom ones", async () => {
    expect(await allowedMethods({ credentials: true })).toBe("GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
    expect(await allowedMethods({ credentials: true, methods: ["PATCH", "M-SEARCH"] })).toBe("PATCH, M-SEARCH");
  });

  it("throws at construction under an origins resolver, before any request resolves one", () => {
    let resolved = 0;
    const origins = () => {
      resolved++;
      return [ORIGIN];
    };
    expect(constructionRefusal({ origins, methods: ["patch"] })).toEndWith(' Write "PATCH".');
    expect(constructionRefusal({ origins, methods: ["*"], credentials: true })).toStartWith('createCors: cannot use wildcard methods "*" ');
    expect(constructionRefusal({ origins, maxAge: -1 })).toStartWith("createCors: maxAge is -1,");
    expect(resolved).toBe(0);
  });
});

describe("createCors maxAge", () => {
  const ORIGIN = "https://example.com";

  for (const maxAge of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5, -0.5, 1e21]) {
    it(`throws synchronously on ${maxAge}, offering 0 to disable caching`, () => {
      const message = constructionRefusal({ origins: [ORIGIN], maxAge });
      expect(message).toStartWith(`createCors: maxAge is ${maxAge}, `);
      expect(message).toEndWith(" or 0 to disable caching.");
    });
  }

  const ANNOUNCED: { options: { maxAge?: number }; expected: string }[] = [
    { options: { maxAge: 0 }, expected: "0" },
    { options: { maxAge: 0.9 }, expected: "0" },
    { options: { maxAge: 599.99 }, expected: "599" },
    { options: { maxAge: 600 }, expected: "600" },
    { options: {}, expected: "86400" },
  ];

  for (const { options, expected } of ANNOUNCED) {
    it(`announces ${expected} on the preflight for ${JSON.stringify(options)}`, async () => {
      const res = await makeApp({ origins: [ORIGIN], ...options }).request("/test", {
        method: "OPTIONS",
        headers: { Origin: ORIGIN, "Access-Control-Request-Method": "GET" },
      });
      expect({ status: res.status, maxAge: res.headers.get("Access-Control-Max-Age") }).toEqual({ status: 204, maxAge: expected });
    });
  }
});

describe("createCors origins resolver", () => {
  const ALLOWED = "https://app.example.com";

  function resolverApp(origins: Parameters<typeof createCors<{ ORIGINS: string }>>[0]["origins"], credentials = false, errors: string[] = []) {
    const app = new Forge<{ ORIGINS: string }>();
    app.setOnError((err) => {
      errors.push(err.message);
      return new Response(null, { status: 500 });
    });
    app.use("*", createCors({ origins, credentials }));
    mapHandler(app, "GET", "/test", () => new Response("ok"));
    return app;
  }

  it("hands the resolver the env alone, so an answer cannot be keyed on one request's host", () => {
    // @ts-expect-error -- the resolver is cached per env, so it is given no request to read
    const refused: Parameters<typeof resolverApp>[0] = (c: { url: URL }) => [c.url.origin];
    expect(typeof refused).toBe("function");
  });

  it("allows an origin the resolver returns, read from env", async () => {
    const app = resolverApp((env) => env.ORIGINS.split(","));
    const res = await app.request("/test", { headers: { Origin: ALLOWED } }, { ORIGINS: ALLOWED });
    expect({ acao: res.headers.get("Access-Control-Allow-Origin"), vary: res.headers.get("Vary") }).toEqual({ acao: ALLOWED, vary: "Origin" });
  });

  it("refuses an origin the resolver does not return", async () => {
    const app = resolverApp(async () => [ALLOWED]);
    const res = await app.request("/test", { headers: { Origin: "https://evil.com" } }, { ORIGINS: "" });
    expect({ acao: res.headers.get("Access-Control-Allow-Origin"), vary: res.headers.get("Vary") }).toEqual({ acao: null, vary: "Origin" });
  });

  it("sends Vary: Origin even when the resolved list is the wildcard", async () => {
    const app = resolverApp(() => ["*"]);
    const res = await app.request("/test", { headers: { Origin: ALLOWED } }, { ORIGINS: "" });
    expect({ acao: res.headers.get("Access-Control-Allow-Origin"), vary: res.headers.get("Vary") }).toEqual({ acao: "*", vary: "Origin" });
  });

  it("resolves once per env object", async () => {
    let calls = 0;
    const app = resolverApp(() => {
      calls++;
      return [ALLOWED];
    });
    const env = { ORIGINS: "" };
    await app.request("/test", { headers: { Origin: ALLOWED } }, env);
    await app.request("/test", { headers: { Origin: ALLOWED } }, env);
    expect(calls).toBe(1);
  });

  it("refuses a resolved wildcard with credentials at first resolution, as a 500", async () => {
    const app = resolverApp(() => ["*"], true);
    expect(() => createCors({ origins: () => ["*"], credentials: true })).not.toThrow();
    const res = await app.request("/test", { headers: { Origin: ALLOWED } }, { ORIGINS: "" });
    expect(res.status).toBe(500);
  });

  function corsHeadersOf(res: Response) {
    return {
      status: res.status,
      acao: res.headers.get("Access-Control-Allow-Origin"),
      credentials: res.headers.get("Access-Control-Allow-Credentials"),
      vary: res.headers.get("Vary"),
    };
  }

  const resolverCases = [
    { name: "a sync resolver allows a listed origin", origins: () => [ALLOWED], origin: ALLOWED, acao: ALLOWED },
    { name: "an async resolver allows a listed origin", origins: async () => [ALLOWED], origin: ALLOWED, acao: ALLOWED },
    { name: "a sync resolver refuses an unlisted origin", origins: () => [ALLOWED], origin: "https://evil.com", acao: null },
    { name: "an async resolver refuses an unlisted origin", origins: async () => [ALLOWED], origin: "https://evil.com", acao: null },
    {
      name: "a resolved subdomain pattern allows a matching subdomain",
      origins: async () => ["https://*.example.com"],
      origin: "https://api.example.com",
      acao: "https://api.example.com",
    },
    {
      name: "a resolved subdomain pattern refuses the apex",
      origins: async () => ["https://*.example.com"],
      origin: "https://example.com",
      acao: null,
    },
  ];

  for (const { name, origins, origin, acao } of resolverCases) {
    it(name, async () => {
      const res = await resolverApp(origins).request("/test", { headers: { Origin: origin } }, { ORIGINS: "" });
      expect(corsHeadersOf(res)).toEqual({ status: 200, acao, credentials: null, vary: "Origin" });
    });
  }

  it("sends Vary: Origin on a request with no Origin header in resolver mode", async () => {
    const res = await resolverApp(() => [ALLOWED]).request("/test", {}, { ORIGINS: "" });
    expect(corsHeadersOf(res)).toEqual({ status: 200, acao: null, credentials: null, vary: "Origin" });
  });

  it("answers a preflight for a resolved origin with the full preflight header set", async () => {
    const res = await resolverApp(async () => [ALLOWED]).request(
      "/test",
      { method: "OPTIONS", headers: { Origin: ALLOWED, "Access-Control-Request-Method": "GET" } },
      { ORIGINS: "" },
    );
    expect({ status: res.status, headers: Object.fromEntries(res.headers) }).toEqual({
      status: 204,
      headers: {
        "access-control-allow-origin": ALLOWED,
        "access-control-allow-methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": "Content-Type",
        "access-control-max-age": "86400",
        vary: "Origin",
      },
    });
  });

  it("refuses a preflight for an origin the resolver does not return, still varying on Origin", async () => {
    const res = await resolverApp(async () => [ALLOWED]).request(
      "/test",
      { method: "OPTIONS", headers: { Origin: "https://evil.com", "Access-Control-Request-Method": "GET" } },
      { ORIGINS: "" },
    );
    expect({ status: res.status, headers: Object.fromEntries(res.headers) }).toEqual({ status: 204, headers: { vary: "Origin" } });
  });

  it("resolves afresh for a new env object, and that env's list governs", async () => {
    let calls = 0;
    const app = resolverApp((env) => {
      calls++;
      return env.ORIGINS.split(",");
    });
    const first = await app.request("/test", { headers: { Origin: ALLOWED } }, { ORIGINS: ALLOWED });
    const second = await app.request("/test", { headers: { Origin: ALLOWED } }, { ORIGINS: "https://other.example.com" });
    expect({ first: corsHeadersOf(first).acao, second: corsHeadersOf(second).acao, calls }).toEqual({ first: ALLOWED, second: null, calls: 2 });
  });

  it("resolves once for two concurrent first requests under one env", async () => {
    let calls = 0;
    const app = resolverApp(async () => {
      calls++;
      await Promise.resolve();
      return [ALLOWED];
    });
    const env = { ORIGINS: "" };
    const responses = await Promise.all([
      app.request("/test", { headers: { Origin: ALLOWED } }, env),
      app.request("/test", { headers: { Origin: ALLOWED } }, env),
    ]);
    expect({ acao: responses.map((res) => corsHeadersOf(res).acao), calls }).toEqual({ acao: [ALLOWED, ALLOWED], calls: 1 });
  });

  it("answers 500 when the resolver rejects, then retries under the same env", async () => {
    let calls = 0;
    const errors: string[] = [];
    const app = resolverApp(
      async () => {
        calls++;
        if (calls === 1) throw new Error("config unavailable");
        return [ALLOWED];
      },
      false,
      errors,
    );
    const env = { ORIGINS: "" };
    const failed = await app.request("/test", { headers: { Origin: ALLOWED } }, env);
    const retried = await app.request("/test", { headers: { Origin: ALLOWED } }, env);
    expect({ failed: failed.status, retried: corsHeadersOf(retried), calls, errors }).toEqual({
      failed: 500,
      retried: { status: 200, acao: ALLOWED, credentials: null, vary: "Origin" },
      calls: 2,
      errors: ["config unavailable"],
    });
  });

  it("keeps refusing a resolved wildcard with credentials on every request, with the construction-time error", async () => {
    const errors: string[] = [];
    const app = resolverApp(() => ["*"], true, errors);
    const env = { ORIGINS: "" };
    const first = await app.request("/test", { headers: { Origin: ALLOWED } }, env);
    const second = await app.request("/test", { headers: { Origin: ALLOWED } }, env);
    const refusal = constructionRefusal({ origins: ["*"], credentials: true });
    expect({ responses: [corsHeadersOf(first), corsHeadersOf(second)], errors }).toEqual({
      responses: [
        { status: 500, acao: null, credentials: null, vary: null },
        { status: 500, acao: null, credentials: null, vary: null },
      ],
      errors: [refusal, refusal],
    });
  });

  it("refuses a resolved list mixing an origin and the wildcard with credentials on a preflight", async () => {
    const errors: string[] = [];
    const res = await resolverApp(() => [ALLOWED, "*"], true, errors).request(
      "/test",
      { method: "OPTIONS", headers: { Origin: ALLOWED, "Access-Control-Request-Method": "GET" } },
      { ORIGINS: "" },
    );
    expect({ headers: corsHeadersOf(res), errors }).toEqual({
      headers: { status: 500, acao: null, credentials: null, vary: null },
      errors: [constructionRefusal({ origins: ["*"], credentials: true })],
    });
  });

  it("serves a resolved explicit list with credentials, echoing the origin", async () => {
    const res = await resolverApp(() => [ALLOWED], true).request("/test", { headers: { Origin: ALLOWED } }, { ORIGINS: "" });
    expect(corsHeadersOf(res)).toEqual({ status: 200, acao: ALLOWED, credentials: "true", vary: "Origin" });
  });

  describe("answering a malformed list", () => {
    const listOf = (env: { ORIGINS: string }) => env.ORIGINS.split(",");
    const REFUSED_HEADERS = { status: 500, acao: null, credentials: null, vary: null };

    for (const entry of ["null", `${ALLOWED}/`, "https://*.example.com/app"]) {
      it(`fails the request and its preflight as a 500 with no CORS header on ${entry}, with the construction-time error`, async () => {
        const errors: string[] = [];
        const app = resolverApp(listOf, true, errors);
        const env = { ORIGINS: `${ALLOWED},${entry}` };
        const actual = await app.request("/test", { headers: { Origin: entry } }, env);
        const preflight = await app.request(
          "/test",
          { method: "OPTIONS", headers: { Origin: ALLOWED, "Access-Control-Request-Method": "GET" } },
          env,
        );
        const refusal = constructionRefusal({ origins: [ALLOWED, entry], credentials: true });
        expect({ responses: [corsHeadersOf(actual), corsHeadersOf(preflight)], errors }).toEqual({
          responses: [REFUSED_HEADERS, REFUSED_HEADERS],
          errors: [refusal, refusal],
        });
      });
    }

    it("never reaches the handler", async () => {
      let ran = 0;
      const app = new Forge();
      app.setOnError(() => new Response(null, { status: 500 }));
      app.use("*", createCors({ origins: () => ["null"] }));
      mapHandler(app, "POST", "/test", () => new Response(String(++ran)));
      const res = await app.request("/test", { method: "POST", headers: { Origin: "null" } }, {});
      expect({ status: res.status, ran }).toEqual({ status: 500, ran: 0 });
    });

    it("recovers under the same env once its list is corrected, then resolves no more", async () => {
      let calls = 0;
      const app = resolverApp((env) => {
        calls++;
        return listOf(env);
      });
      const env = { ORIGINS: "null" };
      const ask = async () => corsHeadersOf(await app.request("/test", { headers: { Origin: ALLOWED } }, env));
      const broken = [await ask(), await ask()];
      env.ORIGINS = ALLOWED;
      const corrected = [await ask(), await ask()];
      const allowed = { status: 200, acao: ALLOWED, credentials: null, vary: "Origin" };
      expect({ broken, corrected, calls }).toEqual({ broken: [REFUSED_HEADERS, REFUSED_HEADERS], corrected: [allowed, allowed], calls: 3 });
    });

    it("fails only the env whose list is malformed, whichever env is asked first", async () => {
      const app = resolverApp(listOf);
      const broken = { ORIGINS: `${ALLOWED}/` };
      const sound = { ORIGINS: ALLOWED };
      const statuses: number[] = [];
      for (const env of [broken, sound, broken, sound]) {
        statuses.push((await app.request("/test", { headers: { Origin: ALLOWED } }, env)).status);
      }
      expect(statuses).toEqual([500, 200, 500, 200]);
    });
  });
});
