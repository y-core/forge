import { describe, expect, it } from "bun:test";

import { parseEnv } from "../validation/parse-env";
import { v } from "../validation/validation";
import { assertOrigins, BaseUrlConfigSchema, deriveAllowedOrigins, parseUrl } from "./url";

describe("parseUrl", () => {
  it("extracts origin from a valid URL", () => {
    const result = parseUrl("https://example.com");
    expect(result.origin).toBe("https://example.com");
  });

  it("extracts hostname from a valid URL", () => {
    const result = parseUrl("https://example.com");
    expect(result.hostname).toBe("example.com");
  });

  it("extracts protocol including the trailing colon", () => {
    const result = parseUrl("https://example.com");
    expect(result.protocol).toBe("https:");
  });

  it("strips path and query from origin", () => {
    const result = parseUrl("https://example.com/some/path?q=1");
    expect(result.origin).toBe("https://example.com");
  });

  it("throws on an invalid URL", () => {
    expect(() => parseUrl("not-a-url")).toThrow();
  });

  it("handles non-standard ports", () => {
    const result = parseUrl("http://localhost:8787");
    expect(result.origin).toBe("http://localhost:8787");
    expect(result.hostname).toBe("localhost");
  });
});

describe("deriveAllowedOrigins", () => {
  it("includes the base origin", () => {
    const parsed = parseUrl("https://example.com");
    expect(deriveAllowedOrigins(parsed)).toContain("https://example.com");
  });

  it("returns only the base origin by default (no www variant)", () => {
    const parsed = parseUrl("https://example.com");
    const origins = deriveAllowedOrigins(parsed);
    expect(origins).toHaveLength(1);
    expect(origins[0]).toBe("https://example.com");
  });

  it("adds www variant when includeWww: true for a non-www hostname", () => {
    const parsed = parseUrl("https://example.com");
    expect(deriveAllowedOrigins(parsed, { includeWww: true })).toContain("https://www.example.com");
  });

  it("returns exactly two origins for a non-www hostname when includeWww: true", () => {
    const parsed = parseUrl("https://example.com");
    expect(deriveAllowedOrigins(parsed, { includeWww: true })).toHaveLength(2);
  });

  it("returns only the base origin for a www hostname even when includeWww: true", () => {
    const parsed = parseUrl("https://www.example.com");
    const origins = deriveAllowedOrigins(parsed, { includeWww: true });
    expect(origins).toHaveLength(1);
    expect(origins[0]).toBe("https://www.example.com");
  });

  it("preserves protocol in the www variant", () => {
    const parsed = parseUrl("http://example.com");
    expect(deriveAllowedOrigins(parsed, { includeWww: true })).toEqual(["http://example.com", "http://www.example.com"]);
  });

  it("takes no `dev` option, so extra origins are admitted by the origin guards alone", () => {
    // @ts-expect-error — `deriveAllowedOrigins` takes no `dev` option
    deriveAllowedOrigins(parseUrl("https://example.com"), { dev: ["https://b.example"] });
  });

  it("preserves a non-default port in the www variant", () => {
    const parsed = parseUrl("https://example.com:8443");
    expect(deriveAllowedOrigins(parsed, { includeWww: true })).toEqual(["https://example.com:8443", "https://www.example.com:8443"]);
  });

  it("omits a default port from the www variant", () => {
    const parsed = parseUrl("https://example.com:443");
    expect(deriveAllowedOrigins(parsed, { includeWww: true })).toEqual(["https://example.com", "https://www.example.com"]);
  });
});

describe("BaseUrlConfigSchema", () => {
  it("accepts a valid https URL", () => {
    const result = v.safeParse(BaseUrlConfigSchema, "https://example.com");
    expect(result.success).toBe(true);
  });

  it("accepts http://localhost for local development", () => {
    const result = v.safeParse(BaseUrlConfigSchema, "http://localhost:8787");
    expect(result.success).toBe(true);
  });

  it("rejects a plain http non-localhost URL", () => {
    const result = v.safeParse(BaseUrlConfigSchema, "http://example.com");
    expect(result.success).toBe(false);
  });

  for (const url of ["http://localhost.evil.test", "http://127.0.0.1.evil.test"]) {
    it(`rejects ${url}, whose host only starts as a loopback one`, () => {
      expect(v.safeParse(BaseUrlConfigSchema, url).success).toBe(false);
    });
  }

  it("accepts http://127.0.0.1 for local development", () => {
    const result = v.safeParse(BaseUrlConfigSchema, "http://127.0.0.1:8787");
    expect(result.success).toBe(true);
  });

  it("names both loopback allowances in the rejection message", () => {
    const result = v.safeParse(BaseUrlConfigSchema, "http://example.com");
    expect(result.issues?.[0]?.message).toBe("must use https: (http://localhost and http://127.0.0.1 are allowed for local development)");
  });

  it("rejects a ws:// loopback URL", () => {
    const result = v.safeParse(BaseUrlConfigSchema, "ws://localhost:8787");
    expect(result.success).toBe(false);
    expect(result.issues?.[0]?.message).toBe("must use https: (http://localhost and http://127.0.0.1 are allowed for local development)");
  });

  it("rejects a non-URL string", () => {
    const result = v.safeParse(BaseUrlConfigSchema, "not-a-url");
    expect(result.success).toBe(false);
  });

  it("transforms to a BaseUrlConfig with allowedOrigins", () => {
    const result = v.safeParse(BaseUrlConfigSchema, "https://example.com");
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.output.origin).toBe("https://example.com");
      expect(result.output.allowedOrigins).toEqual(["https://example.com"]);
    }
  });

  it("derives allowedOrigins with no extra origins — the schema takes no options", () => {
    const result = v.safeParse(BaseUrlConfigSchema, "https://localhost:8787");
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.output.allowedOrigins).toEqual(["https://localhost:8787"]);
    }
  });
});

describe("BaseUrlConfigSchema in an env refusal", () => {
  const Schema = v.object({ site: v.object({ url: BaseUrlConfigSchema }) });

  it("states the requirement, and names no env key — which key supplies the value is the consumer's choice", () => {
    expect(() => parseEnv(Schema, { site: { url: "http://example.com" } })).toThrow(
      new Error("Invalid environment: site.url: must use https: (http://localhost and http://127.0.0.1 are allowed for local development)"),
    );
  });

  it("reproduces none of the rejected origin, which is what the narrowing was for", () => {
    expect(() => parseEnv(Schema, { site: { url: "http://secret-staging.example" } })).toThrow(
      new Error("Invalid environment: site.url: must use https: (http://localhost and http://127.0.0.1 are allowed for local development)"),
    );
  });
});

function refusalOf(origins: readonly string[], options?: { wildcards?: boolean }): string {
  try {
    assertOrigins("createGuard", "allowed", origins, options);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`the list ${JSON.stringify(origins)} was not refused`);
}

const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

describe("assertOrigins", () => {
  const ORIGINS = [
    "https://app.example.com",
    "https://app.example.com:8443",
    "http://localhost:8787",
    "http://127.0.0.1:8787",
    "http://[::1]:8787",
    EXTENSION,
    "capacitor://localhost",
  ];

  for (const origin of ORIGINS) {
    it(`passes ${origin}, with and without wildcards`, () => {
      expect(() => assertOrigins("createGuard", "allowed", [origin])).not.toThrow();
      expect(() => assertOrigins("createGuard", "allowed", [origin], { wildcards: true })).not.toThrow();
    });
  }

  it("passes an empty list, with and without wildcards", () => {
    expect(() => assertOrigins("createGuard", "allowed", [])).not.toThrow();
    expect(() => assertOrigins("createGuard", "allowed", [], { wildcards: true })).not.toThrow();
  });

  const CORRECTABLE: { entry: string; origin: string }[] = [
    { entry: "https://app.example.com/", origin: "https://app.example.com" },
    { entry: "https://app.example.com/login", origin: "https://app.example.com" },
    { entry: "https://app.example.com?next=1", origin: "https://app.example.com" },
    { entry: "https://app.example.com#top", origin: "https://app.example.com" },
    { entry: "https://app.example.com:443", origin: "https://app.example.com" },
    { entry: "http://localhost:80", origin: "http://localhost" },
    { entry: "HTTPS://App.Example.com", origin: "https://app.example.com" },
    { entry: " https://app.example.com", origin: "https://app.example.com" },
    { entry: "https://app.example.com\n", origin: "https://app.example.com" },
    { entry: "https:app.example.com", origin: "https://app.example.com" },
    { entry: "wss://chat.example.com", origin: "https://chat.example.com" },
    { entry: "ws://localhost:8787", origin: "http://localhost:8787" },
    { entry: "https://bücher.example", origin: "https://xn--bcher-kva.example" },
  ];

  for (const { entry, origin } of CORRECTABLE) {
    it(`refuses ${JSON.stringify(entry)}, naming ${origin} as what to write`, () => {
      const message = refusalOf([entry]);
      expect(message).toStartWith(`createGuard: allowed entry ${JSON.stringify(entry)} `);
      expect(message).toEndWith(`write ${JSON.stringify(origin)}.`);
      expect(refusalOf([entry], { wildcards: true })).toBe(message);
    });
  }

  const UNCORRECTABLE = [
    "",
    "NULL",
    "app.example.com",
    "app.example.com:8443",
    "//app.example.com",
    "https://",
    "capacitor://",
    "data:text/html,hello",
    `${EXTENSION}/`,
    `${EXTENSION}/popup.html`,
    `${EXTENSION}?tab=1`,
    `${EXTENSION}#top`,
    "chrome-extension://abc def",
    "Capacitor://localhost",
    "ftp://files.example.com",
    "file://localhost",
  ];

  for (const entry of UNCORRECTABLE) {
    it(`refuses ${JSON.stringify(entry)}, naming the shape an origin takes`, () => {
      const message = refusalOf([entry]);
      expect(message).toStartWith(`createGuard: allowed entry ${JSON.stringify(entry)} `);
      expect(message).toContain("write scheme://host");
    });
  }

  it('refuses "null" with and without wildcards, naming the sandboxed iframes it would admit', () => {
    const message = refusalOf(["null"]);
    expect(message).toStartWith('createGuard: allowed entry "null" ');
    expect(message).toContain("sandboxed iframe");
    expect(refusalOf(["null"], { wildcards: true })).toBe(message);
  });

  const CREDENTIALED = [
    { entry: "https://user:secret@app.example.com", quoted: "https://***@app.example.com", fix: 'write "https://app.example.com"' },
    { entry: "https:user:secret@app.example.com", quoted: "https:***@app.example.com", fix: 'write "https://app.example.com"' },
    { entry: "https://user:se/cret@app.example.com", quoted: "https://***@app.example.com", fix: "write scheme://host" },
    { entry: "https://user:secret@*.example.com", quoted: "https://***@*.example.com", fix: 'write "https://*.example.com"' },
    { entry: "chrome-extension://user:secret@abcdef", quoted: "chrome-extension://***@abcdef", fix: "write scheme://host" },
    { entry: "user:secret@app.example.com", quoted: "***@app.example.com", fix: "write scheme://host" },
  ];

  for (const { entry, quoted, fix } of CREDENTIALED) {
    it(`refuses ${entry} without repeating its credential`, () => {
      const message = refusalOf([entry], { wildcards: true });
      expect(message).toStartWith(`createGuard: allowed entry ${JSON.stringify(quoted)} `);
      expect(message).toContain(fix);
      expect(message).not.toMatch(/user:|cret/);
    });
  }

  it("refuses a malformed entry listed after valid ones, naming that entry", () => {
    expect(refusalOf(["https://app.example.com", EXTENSION, "https://b.example.com/"])).toStartWith(
      'createGuard: allowed entry "https://b.example.com/" ',
    );
  });

  it("passes every list BaseUrlConfigSchema and deriveAllowedOrigins build", () => {
    for (const baseUrl of ["https://example.com/", "https://example.com:443/path?q=1", "HTTPS://Example.com:8443", "http://localhost:8787/"]) {
      const { origin, allowedOrigins } = v.parse(BaseUrlConfigSchema, baseUrl);
      expect(allowedOrigins).toContain(origin);
      expect(() => assertOrigins("createGuard", "allowed", allowedOrigins)).not.toThrow();
      expect(() => assertOrigins("createGuard", "allowed", deriveAllowedOrigins(parseUrl(baseUrl), { includeWww: true }))).not.toThrow();
    }
  });
});

describe("assertOrigins on an entry holding `*`", () => {
  const PATTERNS = [
    "*",
    "http://localhost:*",
    "https://*.example.com",
    "https://*.example.com:8443",
    "https://*.example.com:*",
    "http://localhost:80*",
    "http://*:*",
    "https://*.*:*",
    "http://192.168.*.*:*",
    "chrome-extension://*",
  ];

  for (const pattern of PATTERNS) {
    it(`passes ${pattern} with wildcards, and without them refuses it as one only createCors reads`, () => {
      expect(() => assertOrigins("createGuard", "allowed", [pattern], { wildcards: true })).not.toThrow();
      const message = refusalOf([pattern]);
      expect(message).toStartWith(`createGuard: allowed entry ${JSON.stringify(pattern)} `);
      expect(message).toContain("only createCors reads");
    });
  }

  const MALFORMED = [
    { entry: "https://*.example.com/", fix: 'write "https://*.example.com"' },
    { entry: "https://*.example.com/app", fix: 'write "https://*.example.com"' },
    { entry: "https://*.example.com:443", fix: 'write "https://*.example.com"' },
    { entry: "https://app.example.com/*", fix: 'write "https://app.example.com"' },
    { entry: "http://localhost:*/", fix: "write scheme://host" },
    { entry: "*.example.com", fix: "write scheme://host" },
    { entry: "chrome-extension://*/", fix: "write scheme://host" },
  ];

  for (const { entry, fix } of MALFORMED) {
    it(`refuses ${entry} even with wildcards, naming the fix`, () => {
      const message = refusalOf([entry], { wildcards: true });
      expect(message).toStartWith(`createGuard: allowed entry ${JSON.stringify(entry)} `);
      expect(message).toContain(fix);
    });
  }
});
