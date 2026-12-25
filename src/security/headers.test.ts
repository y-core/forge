import { describe, expect, it } from "bun:test";

import type { Middleware } from "@remix-run/fetch-router";

import { Forge } from "../app/forge-app";
import { setPendingHeader } from "../context/pending-headers";
import { mapHandler } from "../testing/route";
import {
  addFormActionOrigin,
  applySecurityHeaders,
  listAssetSecurityHeaders,
  createRouteSecurityHeaders,
  createSecurityHeaders,
  getNonce,
  mergeSecurityHeaders,
} from "./headers";
import { nonceKey, TURNSTILE_CSP } from "./nonce";
import type { CspOptions, CspSourceValue, SecurityHeadersOptions } from "./types";
import { unsafeEval, unsafeHashes, unsafeInline, wasmUnsafeEval } from "./unsafe";

const tokenMessage = (name: string) =>
  `Invalid CSP directive "${name}": source entries must be single CSP source tokens (no whitespace, ';', ',' or control characters)`;

const unsafeMessage = (name: string, token: string, exportName: string) =>
  `Invalid CSP directive "${name}": ${token} is never permitted as a string — import ${exportName} from "@y-core/forge/security" to opt in deliberately`;

const inertInlineMessage = (name: string) =>
  `Invalid CSP directive "${name}": unsafeInline has no effect beside a nonce or hash source, which CSP Level 3 has the browser ignore it next to — remove the nonce or hash from this directive, or remove unsafeInline`;

const UNSAFE_CASES: readonly { token: string; exportName: string; placeholder: CspSourceValue }[] = [
  { token: "'unsafe-inline'", exportName: "unsafeInline", placeholder: unsafeInline },
  { token: "'unsafe-eval'", exportName: "unsafeEval", placeholder: unsafeEval },
  { token: "'unsafe-hashes'", exportName: "unsafeHashes", placeholder: unsafeHashes },
  { token: "'wasm-unsafe-eval'", exportName: "wasmUnsafeEval", placeholder: wasmUnsafeEval },
];

const optOutSources = (placeholder: CspSourceValue): CspSourceValue[] =>
  placeholder === unsafeInline ? ["'self'", placeholder] : ["'self'", nonceKey, placeholder];

const D = applySecurityHeaders(new Response("ok"), { nonce: "abc" }).headers.get("content-security-policy") ?? "";

const dRo = D.replace("; upgrade-insecure-requests", "");

const R = "https://r.example/csp";

const hardenedWith = (options: SecurityHeadersOptions) => applySecurityHeaders(new Response("ok"), { ...options, nonce: "abc" }).headers;

const nonceIn = (csp: string | null) => /'nonce-([^']+)'/.exec(csp ?? "")?.[1] ?? "";

async function headersFor(middleware: ReturnType<typeof createSecurityHeaders>) {
  const app = new Forge();
  app.use("*", middleware);
  mapHandler(app, "GET", "/", () => new Response("ok"));
  const res = await app.request("/");
  return res.headers;
}

describe("createSecurityHeaders — defaults", () => {
  it("sets strict-transport-security with default max-age", async () => {
    const headers = await headersFor(createSecurityHeaders());
    expect(headers.get("strict-transport-security")).toBe("max-age=63072000; includeSubDomains; preload");
  });

  it("sets content-security-policy", async () => {
    const headers = await headersFor(createSecurityHeaders());
    const csp = headers.get("content-security-policy");
    expect(csp).not.toBeNull();
    expect(csp).toContain("default-src 'self'");
  });

  it("includes a nonce in the CSP script-src", async () => {
    const headers = await headersFor(createSecurityHeaders());
    const csp = headers.get("content-security-policy") ?? "";
    expect(csp).toContain("'nonce-");
  });

  it("sets referrer-policy", async () => {
    const headers = await headersFor(createSecurityHeaders());
    expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });

  it("sets x-content-type-options", async () => {
    const headers = await headersFor(createSecurityHeaders());
    expect(headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("sets x-frame-options to DENY", async () => {
    const headers = await headersFor(createSecurityHeaders());
    expect(headers.get("x-frame-options")).toBe("DENY");
  });

  it("does not include any hashes or external origins by default", async () => {
    const headers = await headersFor(createSecurityHeaders());
    const csp = headers.get("content-security-policy") ?? "";
    expect(csp).not.toContain("sha256-");
    expect(csp).not.toContain("http");
  });

  it("sets cross-origin-opener-policy to same-origin by default", async () => {
    const headers = await headersFor(createSecurityHeaders());
    expect(headers.get("cross-origin-opener-policy")).toBe("same-origin");
  });

  it("sets cross-origin-resource-policy to same-origin by default", async () => {
    const headers = await headersFor(createSecurityHeaders());
    expect(headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("does not set cross-origin-embedder-policy by default (opt-in only)", async () => {
    const headers = await headersFor(createSecurityHeaders());
    expect(headers.get("cross-origin-embedder-policy")).toBeNull();
  });
});

describe("createSecurityHeaders — custom options", () => {
  it("overrides the HSTS max-age, keeping both default tokens", async () => {
    const headers = await headersFor(createSecurityHeaders({ hsts: { maxAge: 31536000 } }));
    expect(headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains; preload");
  });

  it("emits the default HSTS string for an empty hsts object", async () => {
    const headers = await headersFor(createSecurityHeaders({ hsts: {} }));
    expect(headers.get("strict-transport-security")).toBe("max-age=63072000; includeSubDomains; preload");
  });

  it("treats an hsts field given as undefined as omitted, keeping its default", async () => {
    const headers = await headersFor(createSecurityHeaders({ hsts: { maxAge: undefined, includeSubDomains: undefined, preload: undefined } }));
    expect(headers.get("strict-transport-security")).toBe("max-age=63072000; includeSubDomains; preload");
  });

  it("omits strict-transport-security when hsts is false", async () => {
    const headers = await headersFor(createSecurityHeaders({ hsts: false }));
    expect(headers.get("strict-transport-security")).toBeNull();
    expect(headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("drops only includeSubDomains when that flag is false", async () => {
    const headers = await headersFor(createSecurityHeaders({ hsts: { includeSubDomains: false } }));
    expect(headers.get("strict-transport-security")).toBe("max-age=63072000; preload");
  });

  it("drops only preload when that flag is false", async () => {
    const headers = await headersFor(createSecurityHeaders({ hsts: { preload: false } }));
    expect(headers.get("strict-transport-security")).toBe("max-age=63072000; includeSubDomains");
  });

  it("prints max-age alone when both flags are false", async () => {
    const headers = await headersFor(createSecurityHeaders({ hsts: { maxAge: 0, includeSubDomains: false, preload: false } }));
    expect(headers.get("strict-transport-security")).toBe("max-age=0");
  });

  for (const maxAge of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`rejects an HSTS maxAge of ${String(maxAge)} at factory time`, () => {
      expect(() => createSecurityHeaders({ hsts: { maxAge } })).toThrow(
        `Invalid HSTS maxAge ${String(maxAge)}: must be a non-negative integer number of seconds`,
      );
    });
  }

  it("overrides scriptSrc", async () => {
    const headers = await headersFor(createSecurityHeaders({ scriptSrc: ["'self'", "https://cdn.example.com"] }));
    const csp = headers.get("content-security-policy") ?? "";
    expect(csp).toContain("cdn.example.com");
  });

  it("overrides connectSrc", async () => {
    const headers = await headersFor(createSecurityHeaders({ connectSrc: ["'self'", "https://api.example.com"] }));
    const csp = headers.get("content-security-policy") ?? "";
    expect(csp).toContain("api.example.com");
  });

  it("overrides frameSrc", async () => {
    const headers = await headersFor(createSecurityHeaders({ frameSrc: ["'self'", "https://embed.example.com"] }));
    const csp = headers.get("content-security-policy") ?? "";
    expect(csp).toContain("embed.example.com");
  });

  it("overrides styleSrc", async () => {
    const headers = await headersFor(createSecurityHeaders({ styleSrc: ["'self'", "https://fonts.googleapis.com"] }));
    const csp = headers.get("content-security-policy") ?? "";
    expect(csp).toContain("style-src 'self' https://fonts.googleapis.com;");
  });

  it("overrides fontSrc", async () => {
    const headers = await headersFor(createSecurityHeaders({ fontSrc: ["'self'", "https://fonts.gstatic.com"] }));
    const csp = headers.get("content-security-policy") ?? "";
    expect(csp).toContain("font-src 'self' https://fonts.gstatic.com;");
  });

  it("overrides cross-origin-opener-policy for popup flows", async () => {
    const headers = await headersFor(createSecurityHeaders({ crossOriginOpenerPolicy: "same-origin-allow-popups" }));
    expect(headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
  });

  it("overrides cross-origin-resource-policy for embeddable resources", async () => {
    const headers = await headersFor(createSecurityHeaders({ crossOriginResourcePolicy: "cross-origin" }));
    expect(headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  });

  it("refuses a cross-origin-resource-policy outside its literal set, a newline-bearing one included", () => {
    const injected = "same-origin\n/*\n  Access-Control-Allow-Origin: *";
    expect(() => createSecurityHeaders({ crossOriginResourcePolicy: injected as "same-origin" })).toThrow(
      `Invalid crossOriginResourcePolicy ${JSON.stringify(injected)}: must be one of same-origin, same-site, cross-origin`,
    );
    expect(() => createSecurityHeaders({ crossOriginResourcePolicy: "same-host" as "same-origin" })).toThrow(
      'Invalid crossOriginResourcePolicy "same-host"',
    );
  });

  it("tightens referrer-policy to same-origin", async () => {
    const headers = await headersFor(createSecurityHeaders({ referrerPolicy: "same-origin" }));
    expect(headers.get("referrer-policy")).toBe("same-origin");
  });

  it("refuses a referrer policy looser than the default at the type level", () => {
    // @ts-expect-error -- `no-referrer` strips the same-origin Referer that origin checks fall back to
    expect(hardenedWith({ referrerPolicy: "no-referrer" }).get("referrer-policy")).toBe("no-referrer");
    // @ts-expect-error -- `unsafe-url` sends the full URL cross-origin
    expect(hardenedWith({ referrerPolicy: "unsafe-url" }).get("referrer-policy")).toBe("unsafe-url");
  });

  it("emits cross-origin-embedder-policy only when opted in", async () => {
    const headers = await headersFor(createSecurityHeaders({ crossOriginEmbedderPolicy: "require-corp" }));
    expect(headers.get("cross-origin-embedder-policy")).toBe("require-corp");
  });
});

describe("createSecurityHeaders — directive validation", () => {
  const emptyEntries: ReadonlyArray<[keyof SecurityHeadersOptions, string[]]> = [
    ["scriptSrc", ["'self'", ""]],
    ["connectSrc", ["   "]],
    ["styleSrc", ["'self'", ""]],
    ["fontSrc", ["'self'", ""]],
  ];

  for (const [directive, sources] of emptyEntries) {
    it(`refuses an empty or whitespace-only ${directive} entry by the non-empty rule`, () => {
      expect(() => createSecurityHeaders({ [directive]: sources })).toThrow(
        `Invalid CSP directive "${directive}": source entries must be non-empty strings`,
      );
    });
  }

  it("names the directive and the non-empty rule for a whitespace-only entry", () => {
    expect(() => createSecurityHeaders({ styleSrc: ["   "] })).toThrow(
      'Invalid CSP directive "styleSrc": source entries must be non-empty strings',
    );
  });

  it("rejects a source smuggling a second directive after a semicolon", () => {
    expect(() => createSecurityHeaders({ styleSrc: ["'self'; script-src-elem 'unsafe-inline'"] })).toThrow(tokenMessage("styleSrc"));
  });

  it("rejects a scriptSrc source smuggling a second directive after a semicolon", () => {
    expect(() => createSecurityHeaders({ scriptSrc: ["'self'; script-src-elem 'unsafe-inline'"] })).toThrow(tokenMessage("scriptSrc"));
  });

  it("rejects a semicolon in a source that carries no whitespace", () => {
    expect(() => createSecurityHeaders({ imgSrc: ["https://a.test;script-src"] })).toThrow(tokenMessage("imgSrc"));
  });

  it("rejects a symbol that is not one of forge's own placeholders", () => {
    const foreign = Symbol("unsafeInline") as unknown as CspSourceValue;
    expect(() => createSecurityHeaders({ scriptSrc: ["'self'", foreign] })).toThrow("Invalid CSP source: unknown placeholder symbol");
  });

  it("rejects a source carrying an internal space", () => {
    expect(() => createSecurityHeaders({ styleSrc: ["'self' 'unsafe-inline'"] })).toThrow(tokenMessage("styleSrc"));
  });

  it("rejects a source carrying a CRLF header break", () => {
    expect(() => createSecurityHeaders({ styleSrc: ["'self'\r\nx-injected: 1"] })).toThrow(tokenMessage("styleSrc"));
  });

  it("rejects a source carrying a comma", () => {
    expect(() => createSecurityHeaders({ styleSrc: ["https://a.example,https://b.example"] })).toThrow(tokenMessage("styleSrc"));
  });

  for (const { token, exportName } of UNSAFE_CASES) {
    it(`rejects the ${token} string spelling on scriptSrc, naming ${exportName}`, () => {
      expect(() => createSecurityHeaders({ scriptSrc: ["'self'", token] })).toThrow(unsafeMessage("scriptSrc", token, exportName));
    });
  }

  it("rejects 'unsafe-inline' spelled in upper case, reporting the lowercase token", () => {
    expect(() => createSecurityHeaders({ styleSrc: ["'UNSAFE-INLINE'"] })).toThrow(unsafeMessage("styleSrc", "'unsafe-inline'", "unsafeInline"));
  });

  it("rejects 'unsafe-eval' spelled in upper case, reporting the lowercase token", () => {
    expect(() => createSecurityHeaders({ scriptSrc: ["'UNSAFE-EVAL'"] })).toThrow(unsafeMessage("scriptSrc", "'unsafe-eval'", "unsafeEval"));
  });

  it("rejects 'unsafe-eval' on workerSrc, so the rule is not scriptSrc-only", () => {
    expect(() => createSecurityHeaders({ workerSrc: ["'self'", "'unsafe-eval'"] })).toThrow(
      unsafeMessage("workerSrc", "'unsafe-eval'", "unsafeEval"),
    );
  });

  it("accepts the nonceKey placeholder, which is not a string source", () => {
    expect(() => createSecurityHeaders({ scriptSrc: ["'self'", nonceKey] })).not.toThrow();
  });

  for (const { token, placeholder } of UNSAFE_CASES) {
    it(`accepts the opt-out placeholder for ${token}`, () => {
      expect(() => createSecurityHeaders({ scriptSrc: optOutSources(placeholder) })).not.toThrow();
    });
  }

  it("rejects unsafeInline beside the nonce placeholder", () => {
    expect(() => createSecurityHeaders({ scriptSrc: ["'self'", nonceKey, unsafeInline] })).toThrow(inertInlineMessage("scriptSrc"));
  });

  it("rejects unsafeInline beside a hash source with no nonce present", () => {
    expect(() => createSecurityHeaders({ scriptSrc: ["'sha256-abc='", unsafeInline] })).toThrow(inertInlineMessage("scriptSrc"));
  });

  it("rejects the same pair through applySecurityHeaders", () => {
    expect(() => applySecurityHeaders(new Response("ok"), { scriptSrc: ["'self'", nonceKey, unsafeInline] })).toThrow(
      inertInlineMessage("scriptSrc"),
    );
  });

  it("rejects a merged scriptSrc, because the merge backfills the nonce-bearing default", () => {
    expect(() => createSecurityHeaders(mergeSecurityHeaders({}, { scriptSrc: [unsafeInline] }))).toThrow(inertInlineMessage("scriptSrc"));
  });

  it("accepts unsafeInline stated in the merge's base, which extra sources append to", () => {
    const merged = mergeSecurityHeaders({ scriptSrc: ["'self'", unsafeInline] }, { scriptSrc: ["https://cdn.example"] });
    expect(merged.scriptSrc).toEqual(["'self'", unsafeInline, "https://cdn.example"]);
    expect(() => createSecurityHeaders(merged)).not.toThrow();
  });

  it("accepts unsafeInline on scriptSrc stated without a nonce", () => {
    expect(() => createSecurityHeaders({ scriptSrc: ["'self'", unsafeInline] })).not.toThrow();
  });

  it("accepts unsafeInline on styleSrc, whose default carries no nonce", () => {
    expect(() => createSecurityHeaders({ styleSrc: ["'self'", unsafeInline] })).not.toThrow();
  });

  it("accepts unsafeHashes beside a nonce, which CSP does not ignore", () => {
    expect(() => createSecurityHeaders({ scriptSrc: ["'self'", nonceKey, unsafeHashes] })).not.toThrow();
  });

  it("does not treat 'wasm-unsafe-eval' as a prefix match of 'unsafe-eval'", () => {
    expect(() => createSecurityHeaders({ scriptSrc: ["'self'", "'wasm-unsafe-eval'"] })).toThrow(
      unsafeMessage("scriptSrc", "'wasm-unsafe-eval'", "wasmUnsafeEval"),
    );
  });
});

describe("createSecurityHeaders — unsafe-source opt-outs", () => {
  for (const { token, placeholder } of UNSAFE_CASES) {
    it(`renders ${token} into script-src from its placeholder`, async () => {
      const headers = await headersFor(createSecurityHeaders({ scriptSrc: optOutSources(placeholder) }));
      const csp = headers.get("content-security-policy") ?? "";
      const nonce = /'nonce-([^']+)'/.exec(csp)?.[1] ?? "";
      const prefix = placeholder === unsafeInline ? "script-src 'self'" : `script-src 'self' 'nonce-${nonce}'`;
      expect(csp).toContain(`${prefix} ${token};`);
    });

    it(`renders ${token} through applySecurityHeaders with a fixed nonce`, () => {
      const hardened = applySecurityHeaders(new Response("ok"), { scriptSrc: optOutSources(placeholder), nonce: "fixed" });
      const prefix = placeholder === unsafeInline ? "script-src 'self'" : "script-src 'self' 'nonce-fixed'";
      expect(hardened.headers.get("content-security-policy")).toContain(`${prefix} ${token};`);
    });
  }

  it("renders an opt-out in a non-default directive too", async () => {
    const headers = await headersFor(createSecurityHeaders({ workerSrc: ["'self'", wasmUnsafeEval] }));
    expect(headers.get("content-security-policy")).toContain("worker-src 'self' 'wasm-unsafe-eval'");
  });

  it("survives mergeSecurityHeaders and reaches the header", async () => {
    const merged = mergeSecurityHeaders({ scriptSrc: ["'self'", nonceKey] }, { scriptSrc: [wasmUnsafeEval] });
    const headers = await headersFor(createSecurityHeaders(merged));
    const csp = headers.get("content-security-policy") ?? "";
    expect(csp).toContain("'wasm-unsafe-eval'");
  });
});

describe("getNonce", () => {
  it("returns exactly the empty string when createSecurityHeaders did not run", async () => {
    let observed: string | undefined;
    const app = new Forge();
    mapHandler(app, "GET", "/", (context) => {
      observed = getNonce(context);
      return new Response("ok");
    });
    await app.request("/");
    expect(observed).toBe("");
  });

  it("is stable within a request and matches the CSP header", async () => {
    let observed = "";
    let observedAgain = "";
    const app = new Forge();
    app.use("*", createSecurityHeaders());
    mapHandler(app, "GET", "/", (context) => {
      observed = getNonce(context);
      observedAgain = getNonce(context);
      return new Response("ok");
    });
    const res = await app.request("/");
    expect(observed).not.toBe("");
    expect(observed).toBe(observedAgain);
    expect(res.headers.get("content-security-policy")).toContain(`'nonce-${observed}'`);
  });

  it("differs across requests", async () => {
    const seen: string[] = [];
    const app = new Forge();
    app.use("*", createSecurityHeaders());
    mapHandler(app, "GET", "/", (context) => {
      seen.push(getNonce(context));
      return new Response("ok");
    });
    await app.request("/");
    await app.request("/");
    expect(seen[0]).not.toBe(seen[1]);
  });
});

describe("applySecurityHeaders", () => {
  it("embeds an explicit nonce and renders the exact default CSP", () => {
    const hardened = applySecurityHeaders(new Response("oops", { status: 500 }), { nonce: "test-nonce-abc" });
    expect(hardened.headers.get("content-security-policy")).toBe(
      "default-src 'self'; script-src 'self' 'nonce-test-nonce-abc'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; frame-src 'self'; object-src 'none'; base-uri 'self'; upgrade-insecure-requests",
    );
  });

  it("mints a fresh base64url nonce when options.nonce is omitted", () => {
    const hardened = applySecurityHeaders(new Response("ok"));
    const csp = hardened.headers.get("content-security-policy") ?? "";
    const match = csp.match(/'nonce-([A-Za-z0-9_-]{22})'/);
    expect(match).not.toBeNull();
  });

  it("mints distinct nonces across calls", () => {
    const extract = (r: Response) => (r.headers.get("content-security-policy") ?? "").match(/'nonce-([A-Za-z0-9_-]+)'/)?.[1];
    const first = extract(applySecurityHeaders(new Response("a")));
    const second = extract(applySecurityHeaders(new Response("b")));
    expect(first).not.toBe(second);
  });

  it("combines header options with an explicit nonce", () => {
    const hardened = applySecurityHeaders(new Response("ok"), {
      scriptSrc: ["'self'", nonceKey, "https://cdn.example.com"],
      hsts: { maxAge: 31536000 },
      nonce: "fixed",
    });
    const csp = hardened.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self' 'nonce-fixed' https://cdn.example.com");
    expect(hardened.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains; preload");
  });

  it("omits strict-transport-security when hsts is false", () => {
    expect(applySecurityHeaders(new Response("ok"), { hsts: false }).headers.get("strict-transport-security")).toBeNull();
  });

  it("rejects a negative HSTS maxAge", () => {
    expect(() => applySecurityHeaders(new Response("ok"), { hsts: { maxAge: -1 } })).toThrow(
      "Invalid HSTS maxAge -1: must be a non-negative integer number of seconds",
    );
  });

  it("accepts a base64url nonce with padding", () => {
    const csp = applySecurityHeaders(new Response("ok"), { nonce: "ab+/_-cd==" }).headers.get("content-security-policy") ?? "";
    expect(csp).toContain("'nonce-ab+/_-cd=='");
  });

  it("rejects a nonce that would close the quoted source and append a directive source", () => {
    expect(() => applySecurityHeaders(new Response("ok"), { nonce: "abc' 'unsafe-inline" })).toThrow(
      "Invalid CSP nonce: must be a non-empty base64 or base64url value (no quotes, whitespace or CSP separators)",
    );
  });

  it("rejects an empty nonce", () => {
    expect(() => applySecurityHeaders(new Response("ok"), { nonce: "" })).toThrow("Invalid CSP nonce");
  });

  it("validates its directives at call time, not only at factory time", () => {
    expect(() => applySecurityHeaders(new Response("ok"), { styleSrc: ["'self'; script-src-elem 'unsafe-inline'"], nonce: "n" })).toThrow(
      tokenMessage("styleSrc"),
    );
  });

  it("rejects 'unsafe-inline' passed straight to the response hardener", () => {
    expect(() => applySecurityHeaders(new Response("ok"), { scriptSrc: ["'unsafe-inline'"], nonce: "n" })).toThrow(
      unsafeMessage("scriptSrc", "'unsafe-inline'", "unsafeInline"),
    );
  });

  it("rejects 'unsafe-eval' passed straight to the response hardener", () => {
    expect(() => applySecurityHeaders(new Response("ok"), { scriptSrc: ["'unsafe-eval'"], nonce: "n" })).toThrow(
      unsafeMessage("scriptSrc", "'unsafe-eval'", "unsafeEval"),
    );
  });

  it("appends a response's own CSP after forge's instead of overwriting it", () => {
    const own = new Response("ok", { headers: { "content-security-policy": "sandbox" } });
    const hardened = applySecurityHeaders(own, { nonce: "abc" });
    expect(hardened.headers.get("content-security-policy")).toBe(`${D}, sandbox`);
  });

  it("preserves status, statusText, body, and pre-existing headers", async () => {
    const original = new Response("teapot body", { status: 418, statusText: "I'm a teapot", headers: { "x-custom": "kept" } });
    const hardened = applySecurityHeaders(original, { nonce: "n" });
    expect(hardened.status).toBe(418);
    expect(hardened.statusText).toBe("I'm a teapot");
    expect(hardened.headers.get("x-custom")).toBe("kept");
    expect(hardened.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await hardened.text()).toBe("teapot body");
  });
});

describe("applySecurityHeaders — a 304", () => {
  const CSP = "content-security-policy";
  const REPORT_ONLY = "content-security-policy-report-only";
  const options: SecurityHeadersOptions = { reportOnly: { imgSrc: ["'none'"] }, reporting: { endpoint: R } };
  const respond = (status: number, own: Record<string, string> = {}) => {
    const headers = new Headers({ etag: '"v1"', vary: "Origin", ...own });
    headers.append("set-cookie", "a=1; Path=/; HttpOnly");
    headers.append("set-cookie", "b=2; Path=/");
    return new Response(null, { status, headers });
  };

  it("carries every header the 200 does, except both CSP headers", () => {
    const own = { [CSP]: "sandbox", [REPORT_ONLY]: "font-src 'none'" };
    const fresh = applySecurityHeaders(respond(200, own), { ...options, nonce: "abc" }).headers;
    const revalidated = applySecurityHeaders(respond(304, own), { ...options, nonce: "abc" });

    expect(revalidated.status).toBe(304);
    expect([...revalidated.headers]).toEqual([...fresh].filter(([name]) => name !== CSP && name !== REPORT_ONLY));
    expect([fresh.has(CSP), fresh.has(REPORT_ONLY)]).toEqual([true, true]);
  });

  it("keeps its ETag, Vary and each Set-Cookie, and gains HSTS and Reporting-Endpoints", () => {
    const { headers } = applySecurityHeaders(respond(304), options);

    expect(headers.get("etag")).toBe('"v1"');
    expect(headers.get("vary")).toBe("Origin");
    expect(headers.getSetCookie()).toEqual(["a=1; Path=/; HttpOnly", "b=2; Path=/"]);
    expect(headers.get("strict-transport-security")).toBe("max-age=63072000; includeSubDomains; preload");
    expect(headers.get("reporting-endpoints")).toBe(`csp-endpoint="${R}"`);
  });

  for (const name of [CSP, REPORT_ONLY]) {
    it(`drops its own ${name} when the options state no Report-Only policy`, () => {
      const { headers } = applySecurityHeaders(respond(304, { [name]: "sandbox" }));

      expect([headers.get(CSP), headers.get(REPORT_ONLY)]).toEqual([null, null]);
    });
  }

  for (const status of [200, 302, 303]) {
    it(`leaves a ${status} both policies, its own included`, () => {
      const { headers } = applySecurityHeaders(respond(status, { [CSP]: "sandbox", [REPORT_ONLY]: "font-src 'none'" }), { nonce: "abc" });

      expect([headers.get(CSP), headers.get(REPORT_ONLY)]).toEqual([`${D}, sandbox`, "font-src 'none'"]);
    });
  }

  it("still refuses an invalid nonce, though the 304 would not carry it", () => {
    expect(() => applySecurityHeaders(respond(304), { nonce: "abc' 'unsafe-inline" })).toThrow(
      "Invalid CSP nonce: must be a non-empty base64 or base64url value (no quotes, whitespace or CSP separators)",
    );
  });

  it("still refuses an invalid CSP directive, though the 304 would not carry it", () => {
    expect(() => applySecurityHeaders(respond(304), { scriptSrc: ["'unsafe-inline'"] })).toThrow(
      unsafeMessage("scriptSrc", "'unsafe-inline'", "unsafeInline"),
    );
  });

  it("still refuses an invalid option outside the CSP", () => {
    expect(() => applySecurityHeaders(respond(304), { hsts: { maxAge: -1 } })).toThrow(
      "Invalid HSTS maxAge -1: must be a non-negative integer number of seconds",
    );
  });
});

describe("the security-header middleware — a handler's own 304", () => {
  const CSP = "content-security-policy";
  const REPORT_ONLY = "content-security-policy-report-only";

  async function answer(status: number, extra: Middleware[], own: Record<string, string> = {}) {
    const app = new Forge();
    app.use("*", createSecurityHeaders({ reportOnly: { imgSrc: ["'none'"] }, reporting: { endpoint: R } }), ...extra);
    app.use("*", (context, next) => {
      setPendingHeader(context, "vary", "HX-Request", { append: true });
      setPendingHeader(context, "set-cookie", "queued=1; Path=/; HttpOnly", { append: true });
      return next();
    });
    mapHandler(app, "GET", "/", () => {
      const headers = { etag: '"v1"', vary: "Origin", "set-cookie": "own=1; Path=/", ...own };
      return new Response(null, { status, headers });
    });
    const res = await app.request("/");
    expect(res.status).toBe(status);
    return res.headers;
  }

  const chains: Array<{ name: string; extra: Middleware[]; scriptSrc: string }> = [
    { name: "createSecurityHeaders", extra: [], scriptSrc: "script-src 'self' 'nonce-N'" },
    {
      name: "createRouteSecurityHeaders",
      extra: [createRouteSecurityHeaders({ scriptSrc: [wasmUnsafeEval] })],
      scriptSrc: "script-src 'self' 'nonce-N' 'wasm-unsafe-eval'",
    },
    {
      name: "addFormActionOrigin",
      extra: [
        (context, next) => {
          addFormActionOrigin(context, "https://auth.example.com");
          return next();
        },
      ],
      scriptSrc: "script-src 'self' 'nonce-N'",
    },
  ];

  for (const { name, extra, scriptSrc } of chains) {
    for (const own of [{}, { [CSP]: "sandbox" }, { [REPORT_ONLY]: "font-src 'none'" }]) {
      it(`carries no CSP behind ${name}, own headers ${JSON.stringify(own)}, and keeps the rest`, async () => {
        const headers = await answer(304, extra, own);

        expect([headers.get(CSP), headers.get(REPORT_ONLY)]).toEqual([null, null]);
        expect(headers.get("strict-transport-security")).toBe("max-age=63072000; includeSubDomains; preload");
        expect(headers.get("reporting-endpoints")).toBe(`csp-endpoint="${R}"`);
        expect(headers.get("x-content-type-options")).toBe("nosniff");
        expect(headers.get("etag")).toBe('"v1"');
        expect(headers.get("vary")).toBe("Origin, HX-Request");
        expect(headers.getSetCookie()).toEqual(["own=1; Path=/", "queued=1; Path=/; HttpOnly"]);
      });
    }

    for (const status of [200, 302]) {
      it(`carries both policies on a ${status} behind ${name}, the handler's own CSP after the app's`, async () => {
        const headers = await answer(status, extra, { [CSP]: "sandbox" });

        const directives = (header: string) => (headers.get(header) ?? "").replace(/'nonce-[^']+'/, "'nonce-N'").split("; ");
        expect(directives(CSP)).toContain(scriptSrc);
        expect(directives(CSP).at(-1)).toEndWith(", sandbox");
        expect(directives(REPORT_ONLY)).toContain(scriptSrc);
        expect(directives(REPORT_ONLY)).toContain("img-src 'none'");
      });
    }
  }
});

describe("createSecurityHeaders — permissions-policy", () => {
  it("defaults to fail-closed for all four features", async () => {
    const headers = await headersFor(createSecurityHeaders());
    expect(headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=(), payment=()");
  });

  it("enables microphone with self keyword", async () => {
    const headers = await headersFor(createSecurityHeaders({ permissionsPolicy: { microphone: ["self"] } }));
    const policy = headers.get("permissions-policy") ?? "";
    expect(policy).toContain("microphone=(self)");
    expect(policy).toContain("camera=()");
  });

  it("quotes non-keyword origins in the allowlist", async () => {
    const headers = await headersFor(createSecurityHeaders({ permissionsPolicy: { microphone: ["https://example.com"] } }));
    const policy = headers.get("permissions-policy") ?? "";
    expect(policy).toContain('microphone=("https://example.com")');
  });
});

describe("createSecurityHeaders — permissions-policy allowlist entries", () => {
  const entryMessage = (feature: string, entry: string) =>
    `Invalid permissionsPolicy.${feature} entry ${JSON.stringify(entry)}: must be self, *, src or an origin scheme://host[:port], optionally *. before the host`;

  it("refuses a quote that would close the origin and append microphone=(*) to the header", () => {
    const injected = 'https://a.example"), microphone=(*), x=("';
    expect(() => applySecurityHeaders(new Response("x"), { permissionsPolicy: { camera: [injected] } })).toThrow(entryMessage("camera", injected));
    expect(() => createSecurityHeaders({ permissionsPolicy: { camera: [injected] } })).toThrow(entryMessage("camera", injected));
  });

  const REFUSED: { entry: string; shape: string }[] = [
    { entry: 'https://a.example"', shape: "a double quote" },
    { entry: "https://a\\.example", shape: "a backslash" },
    { entry: "https://a.example https://b.example", shape: "a space" },
    { entry: "https://a.example\t", shape: "a tab" },
    { entry: "https://a.example\r\nx-injected: 1", shape: "a CRLF header break" },
    { entry: "https://a.example\u0000", shape: "a NUL" },
    { entry: "https://a.example\u007f", shape: "a DEL" },
    { entry: "a.example", shape: "no scheme" },
    { entry: "//a.example", shape: "a scheme-relative origin" },
    { entry: "https://", shape: "no host" },
    { entry: "https://a.example/", shape: "a path" },
    { entry: "https://a.example?x=1", shape: "a query" },
    { entry: "https://user@a.example", shape: "userinfo" },
    { entry: "https://a.example:", shape: "an empty port" },
    { entry: "https://a.example:443x", shape: "a non-numeric port" },
    { entry: "https://*", shape: "a bare wildcard host" },
    { entry: "https://a.*.example", shape: "a wildcard inside the host" },
    { entry: "https://a..example", shape: "an empty host label" },
    { entry: "https://a.example:0", shape: "port 0" },
    { entry: "https://a.example:99999", shape: "a port above 65535" },
    { entry: "https://a.example:65536", shape: "the first port above the range" },
    { entry: "https://-", shape: "a hyphen-only host" },
    { entry: "https://-a.example", shape: "a label starting with a hyphen" },
    { entry: "https://a-.example", shape: "a label ending with a hyphen" },
    { entry: "https://[:::]", shape: "a malformed IPv6 literal" },
    { entry: "'self'", shape: "the CSP spelling of self" },
    { entry: "none", shape: "a keyword Permissions-Policy does not define" },
    { entry: "", shape: "an empty entry" },
  ];

  for (const { entry, shape } of REFUSED) {
    it(`refuses an origin with ${shape}, naming the feature and the entry`, () => {
      expect(() => createSecurityHeaders({ permissionsPolicy: { microphone: ["self", entry] } })).toThrow(entryMessage("microphone", entry));
    });
  }

  it("accepts the lowest and the highest port", async () => {
    const headers = await headersFor(createSecurityHeaders({ permissionsPolicy: { camera: ["https://a.example:1", "https://a.example:65535"] } }));
    expect(headers.get("permissions-policy")).toContain('camera=("https://a.example:1" "https://a.example:65535")');
  });

  it("names each feature the bad entry was configured under", () => {
    for (const feature of ["camera", "microphone", "geolocation", "payment"] as const) {
      expect(() => createSecurityHeaders({ permissionsPolicy: { [feature]: ["a.example"] } })).toThrow(entryMessage(feature, "a.example"));
    }
  });

  it("renders the keywords bare and each valid origin quoted, wildcard, port and IPv6 included", async () => {
    const headers = await headersFor(
      createSecurityHeaders({
        permissionsPolicy: {
          camera: ["self", "src"],
          microphone: ["*"],
          geolocation: ["https://a.example", "https://*.example.com", "http://localhost:8080"],
          payment: ["https://[::1]:8443", "https://[2001:db8::1]", "https://*.pay.example:443"],
        },
      }),
    );
    expect(headers.get("permissions-policy")).toBe(
      'camera=(self src), microphone=(*), geolocation=("https://a.example" "https://*.example.com" "http://localhost:8080"), payment=("https://[::1]:8443" "https://[2001:db8::1]" "https://*.pay.example:443")',
    );
  });
});

describe("mergeSecurityHeaders — permissionsPolicy", () => {
  it("merges features independently, extra overrides base per-feature", () => {
    const base = { permissionsPolicy: { camera: ["self"] as string[] } };
    const merged = mergeSecurityHeaders(base, { permissionsPolicy: { microphone: ["self"] } });
    expect(merged.permissionsPolicy?.camera).toEqual(["self"]);
    expect(merged.permissionsPolicy?.microphone).toEqual(["self"]);
  });

  it("does not mutate base permissionsPolicy", () => {
    const base = { permissionsPolicy: { camera: ["self"] as string[] } };
    mergeSecurityHeaders(base, { permissionsPolicy: { camera: ["*"] } });
    expect(base.permissionsPolicy?.camera).toEqual(["self"]);
  });
});

describe("mergeSecurityHeaders", () => {
  it("concatenates sources onto a single directive", () => {
    const base = { scriptSrc: ["'self'"], connectSrc: ["'self'"] };
    const merged = mergeSecurityHeaders(base, { scriptSrc: ["'sha256-abc='"] });
    expect(merged.scriptSrc).toEqual(["'self'", "'sha256-abc='"]);
  });

  it("leaves untouched directives intact", () => {
    const base = { scriptSrc: ["'self'"], connectSrc: ["'self'", "https://api.example.com"] };
    const merged = mergeSecurityHeaders(base, { scriptSrc: ["'sha256-abc='"] });
    expect(merged.connectSrc).toEqual(["'self'", "https://api.example.com"]);
  });

  it("returns base unchanged for empty extra", () => {
    const base: SecurityHeadersOptions = { scriptSrc: ["'self'"], connectSrc: ["'self'"], hsts: { maxAge: 100 } };
    const merged = mergeSecurityHeaders(base, {});
    expect(merged).toEqual({ scriptSrc: ["'self'"], connectSrc: ["'self'"], hsts: { maxAge: 100 } });
  });

  it("does not mutate base", () => {
    const base = { scriptSrc: ["'self'"] };
    mergeSecurityHeaders(base, { scriptSrc: ["'sha256-abc='"] });
    expect(base.scriptSrc).toEqual(["'self'"]);
  });

  it("concatenates styleSrc and fontSrc onto a base list", () => {
    const base: SecurityHeadersOptions = { styleSrc: ["'self'"], fontSrc: ["'self'"] };
    const merged = mergeSecurityHeaders(base, { styleSrc: ["https://fonts.googleapis.com"], fontSrc: ["https://fonts.gstatic.com"] });
    expect(merged.styleSrc).toEqual(["'self'", "https://fonts.googleapis.com"]);
    expect(merged.fontSrc).toEqual(["'self'", "https://fonts.gstatic.com"]);
  });

  it("falls back to the styleSrc default when the base omits the directive", () => {
    expect(mergeSecurityHeaders({}, { styleSrc: ["https://cdn.example.com"] }).styleSrc).toEqual(["'self'", "https://cdn.example.com"]);
  });

  it("retains 'self' and the nonce placeholder when the base omits scriptSrc", () => {
    expect(mergeSecurityHeaders({}, { scriptSrc: ["https://cdn.example.com"] }).scriptSrc).toEqual(["'self'", nonceKey, "https://cdn.example.com"]);
  });

  it("keeps workerSrc default-free, emitting exactly the extra sources", () => {
    expect(mergeSecurityHeaders({}, { workerSrc: ["blob:"] }).workerSrc).toEqual(["blob:"]);
  });

  it("keeps childSrc default-free, emitting exactly the extra sources", () => {
    expect(mergeSecurityHeaders({}, { childSrc: ["https://embed.example.com"] }).childSrc).toEqual(["https://embed.example.com"]);
  });

  it("falls back to the imgSrc default, which carries two sources", () => {
    expect(mergeSecurityHeaders({}, { imgSrc: ["https://images.example.com"] }).imgSrc).toEqual(["'self'", "data:", "https://images.example.com"]);
  });

  it("merges an hsts object onto a base hsts object field by field", () => {
    const base: SecurityHeadersOptions = { hsts: { maxAge: 100, preload: false } };
    expect(mergeSecurityHeaders(base, { hsts: { maxAge: 200 } }).hsts).toEqual({ maxAge: 200, preload: false });
  });

  it("keeps a base hsts field the extra gives as undefined", () => {
    const base: SecurityHeadersOptions = { hsts: { maxAge: 100, preload: false } };
    expect(mergeSecurityHeaders(base, { hsts: { maxAge: undefined, preload: undefined } }).hsts).toEqual({ maxAge: 100, preload: false });
  });

  it("leaves the base hsts object untouched when merging onto it", () => {
    const base: SecurityHeadersOptions = { hsts: { maxAge: 100 } };
    mergeSecurityHeaders(base, { hsts: { preload: false } });
    expect(base.hsts).toEqual({ maxAge: 100 });
  });

  it("lets an extra hsts false replace a base hsts object", () => {
    expect(mergeSecurityHeaders({ hsts: { maxAge: 100 } }, { hsts: false }).hsts).toBe(false);
  });

  it("lets an extra hsts object replace a base hsts false", () => {
    expect(mergeSecurityHeaders({ hsts: false }, { hsts: { preload: false } }).hsts).toEqual({ preload: false });
  });

  it("keeps a base hsts false when the extra omits hsts", () => {
    expect(mergeSecurityHeaders({ hsts: false }, {}).hsts).toBe(false);
  });

  it("overrides cross-origin policies when provided, preserving unset ones", () => {
    const base: SecurityHeadersOptions = { crossOriginOpenerPolicy: "same-origin" };
    const merged = mergeSecurityHeaders(base, { crossOriginOpenerPolicy: "same-origin-allow-popups", crossOriginEmbedderPolicy: "credentialless" });
    expect(merged.crossOriginOpenerPolicy).toBe("same-origin-allow-popups");
    expect(merged.crossOriginEmbedderPolicy).toBe("credentialless");
    expect(merged.crossOriginResourcePolicy).toBeUndefined();
  });

  it("overrides referrerPolicy when provided, preserving the base's when omitted", () => {
    expect(mergeSecurityHeaders({ referrerPolicy: "strict-origin" }, { referrerPolicy: "same-origin" }).referrerPolicy).toBe("same-origin");
    expect(mergeSecurityHeaders({ referrerPolicy: "strict-origin" }, {}).referrerPolicy).toBe("strict-origin");
  });
});

describe("createSecurityHeaders — pending-header precedence", () => {
  it("lets a middleware registered deeper win an overlapping header name", async () => {
    const app = new Forge();
    app.use("*", createSecurityHeaders());
    app.use("*", (context, next) => {
      setPendingHeader(context, "referrer-policy", "unsafe-url");
      return next();
    });
    mapHandler(app, "GET", "/", () => new Response("ok"));

    const res = await app.request("/");

    expect(res.headers.get("referrer-policy")).toBe("unsafe-url");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("still wins over a header the route handler set on the Response itself", async () => {
    const app = new Forge();
    app.use("*", createSecurityHeaders());
    mapHandler(app, "GET", "/", () => new Response("ok", { headers: { "referrer-policy": "unsafe-url" } }));

    const res = await app.request("/");

    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });

  it("combines a CSP the route handler set with the app's, so the handler's can only tighten it", async () => {
    const app = new Forge();
    app.use("*", createSecurityHeaders());
    mapHandler(app, "GET", "/", () => new Response("ok", { headers: { "content-security-policy": "sandbox" } }));

    const res = await app.request("/");

    const policies = (res.headers.get("content-security-policy") ?? "").split(", ");
    expect(policies).toHaveLength(2);
    expect(policies[0]).toStartWith("default-src 'self'");
    expect(policies[1]).toBe("sandbox");
  });

  it("reaches the error page when a guard registered deeper throws", async () => {
    const app = new Forge();
    app.use("*", createSecurityHeaders());
    app.use("*", () => {
      throw new Error("guard exploded");
    });
    mapHandler(app, "GET", "/", () => new Response("unreached"));

    const res = await app.request("/");

    expect(res.status).toBe(500);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(res.headers.get("strict-transport-security")).toBe("max-age=63072000; includeSubDomains; preload");
  });
});

describe("createSecurityHeaders — precomputed headers", () => {
  it("differs between two requests only in the nonce", async () => {
    const middleware = createSecurityHeaders();
    const first = await headersFor(middleware);
    const second = await headersFor(middleware);

    const firstCsp = first.get("content-security-policy") ?? "";
    const secondCsp = second.get("content-security-policy") ?? "";
    const nonceOf = (csp: string) => /'nonce-([^']+)'/.exec(csp)?.[1] ?? "";
    expect(nonceOf(firstCsp)).not.toBe("");
    expect(nonceOf(firstCsp)).not.toBe(nonceOf(secondCsp));
    expect(firstCsp.replaceAll(nonceOf(firstCsp), "N")).toBe(secondCsp.replaceAll(nonceOf(secondCsp), "N"));

    for (const name of [
      "strict-transport-security",
      "referrer-policy",
      "x-content-type-options",
      "permissions-policy",
      "x-frame-options",
      "cross-origin-opener-policy",
      "cross-origin-resource-policy",
    ]) {
      expect(first.get(name)).toBe(second.get(name));
    }
  });

  it("refuses a source containing NUL, so the nonce placeholder is unreachable", () => {
    expect(() => createSecurityHeaders({ scriptSrc: ["'self'", "https://cdn.example\u0000"] })).toThrow(tokenMessage("scriptSrc"));
  });

  it("renders a CSP containing no NUL", async () => {
    const headers = await headersFor(createSecurityHeaders());
    expect(headers.get("content-security-policy")?.includes("\u0000")).toBe(false);
  });
});

describe("createSecurityHeaders — Trusted Types", () => {
  it("emits require-trusted-types-for and the policy names", () => {
    expect(hardenedWith({ trustedTypes: { policies: ["forge", "dompurify"] } }).get("content-security-policy")).toBe(
      `${D}; require-trusted-types-for 'script'; trusted-types forge dompurify`,
    );
  });

  it("appends 'allow-duplicates' when asked", () => {
    expect(hardenedWith({ trustedTypes: { policies: ["forge"], allowDuplicates: true } }).get("content-security-policy")).toBe(
      `${D}; require-trusted-types-for 'script'; trusted-types forge 'allow-duplicates'`,
    );
  });

  it("omits require-trusted-types-for when require is false", () => {
    expect(hardenedWith({ trustedTypes: { policies: ["forge"], require: false } }).get("content-security-policy")).toBe(
      `${D}; trusted-types forge`,
    );
  });

  it("renders an empty policy list as 'none'", () => {
    expect(hardenedWith({ trustedTypes: { policies: [] } }).get("content-security-policy")).toBe(
      `${D}; require-trusted-types-for 'script'; trusted-types 'none'`,
    );
  });

  it("reaches the response through the middleware", async () => {
    const headers = await headersFor(createSecurityHeaders({ trustedTypes: { policies: ["forge"] } }));
    expect(headers.get("content-security-policy")).toEndWith("; require-trusted-types-for 'script'; trusted-types forge");
  });
});

describe("createSecurityHeaders — Trusted Types and reporting validation", () => {
  for (const name of ["my policy", "*", "'none'", "a;script-src"]) {
    it(`rejects the policy name ${JSON.stringify(name)}`, () => {
      expect(() => createSecurityHeaders({ trustedTypes: { policies: [name] } })).toThrow(
        `Invalid Trusted Types policy name ${JSON.stringify(name)}: must be one or more of A-Z a-z 0-9 - # = _ / @ . %`,
      );
    });
  }

  it("accepts a policy name drawing on every permitted character class", () => {
    expect(() => createSecurityHeaders({ trustedTypes: { policies: ["a-Z0_9#=/@.%"] } })).not.toThrow();
  });

  it("rejects allowDuplicates with no policy names", () => {
    expect(() => createSecurityHeaders({ trustedTypes: { policies: [], allowDuplicates: true } })).toThrow(
      "Invalid trustedTypes: allowDuplicates needs at least one policy name",
    );
  });

  const BAD_ENDPOINTS = [
    "http://r.example/csp",
    "csp",
    "https://r.example/a,b",
    "https://r.example/a;b",
    'https://r.example/a"b',
    "https://r.example/a\\b",
    "https://r.example/a b",
    "//evil.example/r",
    "r/x",
    "./r",
    "/r;x",
  ];
  for (const endpoint of BAD_ENDPOINTS) {
    it(`rejects the reporting endpoint ${JSON.stringify(endpoint)}`, () => {
      expect(() => createSecurityHeaders({ reporting: { endpoint } })).toThrow(
        `Invalid CSP reporting endpoint ${JSON.stringify(endpoint)}: must be an absolute https URL or a root-relative path with no whitespace, ';', ',', '"' or '\\'`,
      );
    });
  }

  for (const group of ["CSP", "1csp", "csp endpoint"]) {
    it(`rejects the reporting group ${JSON.stringify(group)}`, () => {
      expect(() => createSecurityHeaders({ reporting: { endpoint: R, group } })).toThrow(
        `Invalid CSP reporting group ${JSON.stringify(group)}: must be a lowercase letter followed by lowercase letters, digits, '_' or '-'`,
      );
    });
  }

  it("rejects an unsafe string source in reportOnly, naming the reportOnly directive", () => {
    expect(() => createSecurityHeaders({ reportOnly: { scriptSrc: ["'self'", "'unsafe-eval'"] } })).toThrow(
      unsafeMessage("reportOnly.scriptSrc", "'unsafe-eval'", "unsafeEval"),
    );
  });

  it("rejects unsafeInline beside a nonce in reportOnly", () => {
    expect(() => createSecurityHeaders({ reportOnly: { scriptSrc: ["'self'", nonceKey, unsafeInline] } })).toThrow(
      inertInlineMessage("reportOnly.scriptSrc"),
    );
  });

  it("validates Trusted Types and reporting on every applySecurityHeaders call", () => {
    expect(() => applySecurityHeaders(new Response("ok"), { trustedTypes: { policies: ["*"] } })).toThrow("Invalid Trusted Types policy name");
    expect(() => applySecurityHeaders(new Response("ok"), { reporting: { endpoint: "csp" } })).toThrow("Invalid CSP reporting endpoint");
  });
});

describe("createSecurityHeaders — reporting", () => {
  it("appends report-uri and report-to to the CSP", () => {
    expect(hardenedWith({ reporting: { endpoint: R } }).get("content-security-policy")).toBe(`${D}; report-uri ${R}; report-to csp-endpoint`);
  });

  it("names the endpoint in Reporting-Endpoints under the default group", () => {
    expect(hardenedWith({ reporting: { endpoint: R } }).get("reporting-endpoints")).toBe(`csp-endpoint="${R}"`);
  });

  it("uses a stated group in both headers", () => {
    const headers = hardenedWith({ reporting: { endpoint: R, group: "notes-csp" } });
    expect(headers.get("content-security-policy")).toBe(`${D}; report-uri ${R}; report-to notes-csp`);
    expect(headers.get("reporting-endpoints")).toBe(`notes-csp="${R}"`);
  });

  it("emits a root-relative endpoint verbatim in both headers", () => {
    const headers = hardenedWith({ reporting: { endpoint: "/_csp-report" } });
    expect(headers.get("content-security-policy")).toBe(`${D}; report-uri /_csp-report; report-to csp-endpoint`);
    expect(headers.get("reporting-endpoints")).toBe('csp-endpoint="/_csp-report"');
  });

  it("emits neither the header nor the directives without reporting", () => {
    const headers = hardenedWith({});
    expect(headers.get("reporting-endpoints")).toBeNull();
    expect(headers.get("content-security-policy")).toBe(D);
  });
});

describe("createSecurityHeaders — Report-Only", () => {
  it("emits no Report-Only header by default", () => {
    expect(hardenedWith({}).get("content-security-policy-report-only")).toBeNull();
  });

  it("builds the Report-Only policy from the enforced one plus the stated fields", () => {
    const headers = hardenedWith({ reportOnly: { trustedTypes: { policies: ["forge"] } } });
    expect(headers.get("content-security-policy-report-only")).toBe(`${dRo}; require-trusted-types-for 'script'; trusted-types forge`);
    expect(headers.get("content-security-policy")).toBe(D);
  });

  it("never carries upgrade-insecure-requests, which browsers ignore in Report-Only", () => {
    const headers = hardenedWith({ reportOnly: { connectSrc: ["'self'"] } });
    expect(headers.get("content-security-policy-report-only")).not.toContain("upgrade-insecure-requests");
  });

  it("shares the request's nonce with the enforced policy", async () => {
    let observed = "";
    const app = new Forge();
    app.use("*", createSecurityHeaders({ reportOnly: { trustedTypes: { policies: ["forge"] } } }));
    mapHandler(app, "GET", "/", (context) => {
      observed = getNonce(context);
      return new Response("ok");
    });
    const res = await app.request("/");
    expect(observed).not.toBe("");
    expect(nonceIn(res.headers.get("content-security-policy"))).toBe(observed);
    expect(nonceIn(res.headers.get("content-security-policy-report-only"))).toBe(observed);
  });

  it("replaces a stated field and inherits an unstated one", () => {
    const headers = hardenedWith({
      scriptSrc: ["'self'", nonceKey, TURNSTILE_CSP],
      connectSrc: ["'self'", "https://api.example"],
      reportOnly: { scriptSrc: ["'self'", nonceKey] },
    });
    const enforced = headers.get("content-security-policy") ?? "";
    const reportOnly = headers.get("content-security-policy-report-only") ?? "";
    expect(enforced).toContain(`script-src 'self' 'nonce-abc' ${TURNSTILE_CSP};`);
    expect(reportOnly).toContain("script-src 'self' 'nonce-abc';");
    expect(reportOnly).not.toContain(TURNSTILE_CSP);
    expect(reportOnly).toContain("connect-src 'self' https://api.example;");
  });

  it("reports the Report-Only policy's violations to the same endpoint", () => {
    const headers = hardenedWith({ reporting: { endpoint: R }, reportOnly: { connectSrc: ["'self'"] } });
    expect(headers.get("content-security-policy-report-only")).toBe(`${dRo}; report-uri ${R}; report-to csp-endpoint`);
  });
});

describe("mergeSecurityHeaders — CSP family", () => {
  it("concatenates Trusted Types policies, letting the extra's stated flags win", () => {
    const merged = mergeSecurityHeaders(
      { trustedTypes: { policies: ["forge"], allowDuplicates: false, require: false } },
      { trustedTypes: { policies: ["dompurify"], allowDuplicates: true } },
    );
    expect(merged.trustedTypes).toEqual({ policies: ["forge", "dompurify"], allowDuplicates: true, require: false });
  });

  it("takes the extra's Trusted Types when the base has none", () => {
    expect(mergeSecurityHeaders({}, { trustedTypes: { policies: ["forge"] } }).trustedTypes).toEqual({ policies: ["forge"] });
  });

  it("replaces reporting", () => {
    const merged = mergeSecurityHeaders({ reporting: { endpoint: R, group: "old" } }, { reporting: { endpoint: "https://s.example/csp" } });
    expect(merged.reporting).toEqual({ endpoint: "https://s.example/csp" });
  });

  it("concatenates a Report-Only directive onto the base's Report-Only list", () => {
    const merged = mergeSecurityHeaders({ reportOnly: { connectSrc: ["'self'"] } }, { reportOnly: { connectSrc: ["https://beta.example"] } });
    expect(merged.reportOnly?.connectSrc).toEqual(["'self'", "https://beta.example"]);
  });

  it("backfills a Report-Only directive the base never stated from the merged enforced list", () => {
    const merged = mergeSecurityHeaders(
      { connectSrc: ["'self'"] },
      { connectSrc: ["https://api.example"], reportOnly: { connectSrc: ["https://beta.example"] } },
    );
    expect(merged.reportOnly?.connectSrc).toEqual(["'self'", "https://api.example", "https://beta.example"]);
  });

  it("keeps the base's Report-Only options when the extra states none", () => {
    const base: SecurityHeadersOptions = { reportOnly: { scriptSrc: ["'self'", nonceKey] } };
    expect(mergeSecurityHeaders(base, { connectSrc: ["https://api.example"] }).reportOnly).toEqual({ scriptSrc: ["'self'", nonceKey] });
  });

  it("leaves the base's Trusted Types policies untouched", () => {
    const base: SecurityHeadersOptions = { trustedTypes: { policies: ["forge"] } };
    mergeSecurityHeaders(base, { trustedTypes: { policies: ["dompurify"] } });
    expect(base.trustedTypes?.policies).toEqual(["forge"]);
  });
});

describe("createRouteSecurityHeaders", () => {
  async function routeHeaders(path: string, extra: CspOptions, base?: SecurityHeadersOptions) {
    let nonce = "";
    let error: Error | undefined;
    const app = new Forge();
    app.setOnError((err) => {
      error = err;
      return new Response("error", { status: 500 });
    });
    app.use("*", createSecurityHeaders(base));
    app.use("/workers/*", createRouteSecurityHeaders(extra));
    const handler = (context: Parameters<typeof getNonce>[0]) => {
      nonce = getNonce(context);
      return new Response("ok");
    };
    mapHandler(app, "GET", "/", handler);
    mapHandler(app, "GET", "/workers/x.js", handler);
    const res = await app.request(path);
    return { res, nonce, error };
  }

  it("adds the extra sources on its route only", async () => {
    const worker = await routeHeaders("/workers/x.js", { scriptSrc: [wasmUnsafeEval] });
    expect(worker.res.headers.get("content-security-policy")).toContain(`script-src 'self' 'nonce-${worker.nonce}' 'wasm-unsafe-eval';`);
    const page = await routeHeaders("/", { scriptSrc: [wasmUnsafeEval] });
    expect(page.res.headers.get("content-security-policy")).not.toContain("wasm-unsafe-eval");
  });

  it("renders the request's own nonce", async () => {
    const { res, nonce } = await routeHeaders("/workers/x.js", { scriptSrc: [wasmUnsafeEval] });
    expect(nonce).not.toBe("");
    expect(nonceIn(res.headers.get("content-security-policy"))).toBe(nonce);
  });

  it("merges over the app's options rather than the defaults", async () => {
    const { res, nonce } = await routeHeaders("/workers/x.js", { scriptSrc: [wasmUnsafeEval] }, { scriptSrc: ["'self'", nonceKey, TURNSTILE_CSP] });
    expect(res.headers.get("content-security-policy")).toContain(`script-src 'self' 'nonce-${nonce}' ${TURNSTILE_CSP} 'wasm-unsafe-eval';`);
  });

  it("replaces the app's reporting outright with a root-relative endpoint on its route", async () => {
    const { res } = await routeHeaders("/workers/x.js", { reporting: { endpoint: "/_csp-report" } }, { reporting: { endpoint: R, group: "old" } });
    expect(res.headers.get("content-security-policy")).toEndWith("; report-uri /_csp-report; report-to csp-endpoint");
    expect(res.headers.get("reporting-endpoints")).toBe('csp-endpoint="/_csp-report"');
  });

  it("re-queues the Report-Only policy, inheriting the merged enforced list", async () => {
    const { res, nonce } = await routeHeaders(
      "/workers/x.js",
      { scriptSrc: [wasmUnsafeEval] },
      { reportOnly: { trustedTypes: { policies: ["forge"] } } },
    );
    const reportOnly = res.headers.get("content-security-policy-report-only") ?? "";
    expect(reportOnly).toContain(`script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval';`);
    expect(reportOnly).toEndWith("; trusted-types forge");
  });

  it("rejects an unsafe string source at construction", () => {
    expect(() => createRouteSecurityHeaders({ scriptSrc: ["'wasm-unsafe-eval'"] })).toThrow(
      unsafeMessage("scriptSrc", "'wasm-unsafe-eval'", "wasmUnsafeEval"),
    );
  });

  it("fails the request when createSecurityHeaders has not run before it", async () => {
    let error: Error | undefined;
    const app = new Forge();
    app.setOnError((err) => {
      error = err;
      return new Response("error", { status: 500 });
    });
    app.use("*", createRouteSecurityHeaders({ scriptSrc: [wasmUnsafeEval] }));
    mapHandler(app, "GET", "/", () => new Response("ok"));

    const res = await app.request("/");

    expect(res.status).toBe(500);
    expect(error?.message).toBe("createRouteSecurityHeaders: createSecurityHeaders must run earlier on this request");
  });

  it("fails the request when the merge produces an invalid policy", async () => {
    const { res, error } = await routeHeaders("/workers/x.js", { scriptSrc: [unsafeInline] });
    expect(res.status).toBe(500);
    expect(error?.message).toBe(inertInlineMessage("scriptSrc"));
  });
});

describe("listAssetSecurityHeaders", () => {
  const assetHeaders = (options?: SecurityHeadersOptions) => new Headers(listAssetSecurityHeaders(options).map(([name, value]) => [name, value]));

  const ASSET_CSP = "default-src 'none'; frame-ancestors 'none'; sandbox";

  it("carries HSTS, nosniff, same-origin CORP and a script-free CSP by default", () => {
    expect(listAssetSecurityHeaders()).toEqual([
      ["strict-transport-security", "max-age=63072000; includeSubDomains; preload"],
      ["x-content-type-options", "nosniff"],
      ["cross-origin-resource-policy", "same-origin"],
      ["content-security-policy", ASSET_CSP],
    ]);
  });

  it("omits HSTS under hsts: false", () => {
    expect(listAssetSecurityHeaders({ hsts: false }).map(([name]) => name)).toEqual([
      "x-content-type-options",
      "cross-origin-resource-policy",
      "content-security-policy",
    ]);
  });

  it("shapes HSTS from an hsts object", () => {
    const headers = assetHeaders({ hsts: { maxAge: 300, preload: false } });
    expect(headers.get("strict-transport-security")).toBe("max-age=300; includeSubDomains");
  });

  it("refuses an hsts maxAge that is not a non-negative integer", () => {
    expect(() => listAssetSecurityHeaders({ hsts: { maxAge: -1 } })).toThrow(
      "Invalid HSTS maxAge -1: must be a non-negative integer number of seconds",
    );
  });

  it("follows a crossOriginResourcePolicy override", () => {
    const headers = assetHeaders({ crossOriginResourcePolicy: "cross-origin" });
    expect(headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  });

  it("refuses a newline-bearing crossOriginResourcePolicy, which would add a _headers rule for every path", () => {
    const injected = "same-origin\n/*\n  Access-Control-Allow-Origin: *";
    expect(() => listAssetSecurityHeaders({ crossOriginResourcePolicy: injected as "same-origin" })).toThrow(
      `Invalid crossOriginResourcePolicy ${JSON.stringify(injected)}: must be one of same-origin, same-site, cross-origin`,
    );
  });

  it("refuses a crossOriginResourcePolicy outside its literal set", () => {
    expect(() => listAssetSecurityHeaders({ crossOriginResourcePolicy: "same-host" as "same-origin" })).toThrow(
      'Invalid crossOriginResourcePolicy "same-host"',
    );
  });

  it("accepts an explicit same-origin crossOriginResourcePolicy on the asset path and the middleware path alike", async () => {
    const options: SecurityHeadersOptions = { crossOriginResourcePolicy: "same-origin" };
    expect(assetHeaders(options).get("cross-origin-resource-policy")).toBe("same-origin");
    expect((await headersFor(createSecurityHeaders(options))).get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("carries no document-only header, and the page CSP's sources never reach the asset CSP", () => {
    const headers = assetHeaders({
      scriptSrc: ["'self'", nonceKey, "https://cdn.example"],
      referrerPolicy: "same-origin",
      reporting: { endpoint: "/_csp-report" },
      crossOriginOpenerPolicy: "same-origin-allow-popups",
    });
    expect(headers.get("content-security-policy")).toBe(ASSET_CSP);
    for (const name of ["referrer-policy", "permissions-policy", "x-frame-options", "cross-origin-opener-policy", "reporting-endpoints"]) {
      expect(headers.get(name)).toBeNull();
    }
  });

  it("matches the middleware's value for every header the two share", async () => {
    const options: SecurityHeadersOptions = { hsts: { maxAge: 600, includeSubDomains: false }, crossOriginResourcePolicy: "same-site" };
    const page = await headersFor(createSecurityHeaders(options));
    for (const [name, value] of listAssetSecurityHeaders(options)) {
      if (name !== "content-security-policy") expect(page.get(name)).toBe(value);
    }
  });
});

const DEFAULT_CSP =
  "default-src 'self'; script-src 'self' 'nonce-abc'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; frame-src 'self'; object-src 'none'; base-uri 'self'; upgrade-insecure-requests";

const AUTH = "https://auth.example.com";

const PAY = "https://pay.example";

const cspWithFormAction = (sources: string, nonce = "abc") =>
  DEFAULT_CSP.replace("form-action 'self';", `form-action ${sources};`).replace("'nonce-abc'", `'nonce-${nonce}'`);

const reportOnlyOf = (csp: string) => csp.replace("; upgrade-insecure-requests", "");

const formActionMessage = (name: string, shown: string) =>
  `Invalid CSP directive "${name}": ${shown} is not 'self' or a serialized https origin — form-action admits no wildcard, scheme, keyword, path or placeholder (write an origin as "https://auth.example.com")`;

const emptyFormActionMessage = (name: string) =>
  `Invalid CSP directive "${name}": form-action lists no source — list 'self', an https origin, or both`;

const addRefusedMessage = (shown: string) =>
  `addFormActionOrigin: ${shown} is not a serialized https origin, such as "https://app.example.com" with no path or trailing slash`;

const MALFORMED_ORIGINS: readonly { source: string; shown: string }[] = [
  { source: "*", shown: '"*"' },
  { source: "https://*.example.com", shown: '"https://*.example.com"' },
  { source: "https:", shown: '"https:"' },
  { source: "data:", shown: '"data:"' },
  { source: "blob:https://a.com/x", shown: '"blob:https://a.com/x"' },
  { source: "http://a.com", shown: '"http://a.com"' },
  { source: "'none'", shown: `"'none'"` },
  { source: "'SELF'", shown: `"'SELF'"` },
  { source: "'unsafe-inline'", shown: `"'unsafe-inline'"` },
  { source: "https://a.com/", shown: '"https://a.com/"' },
  { source: "https://a.com/x", shown: '"https://a.com/x"' },
  { source: "https://A.com", shown: '"https://A.com"' },
  { source: "https://a.com:443", shown: '"https://a.com:443"' },
  { source: "https://u@a.com", shown: '"https://u@a.com"' },
  // Hosts `URL` keeps as written: each would add a directive, split the policy, or expand as a replacement pattern.
  { source: "https://a;sandbox", shown: '"https://a;sandbox"' },
  { source: "https://a;frame-ancestors", shown: '"https://a;frame-ancestors"' },
  { source: "https://a,b.example", shown: '"https://a,b.example"' },
  { source: "https://a$`.example", shown: '"https://a$`.example"' },
  // A control character, which JSON quoting shows escaped rather than raw in the message.
  { source: "\u0001", shown: '"\\u0001"' },
];

const REFUSED_FORM_ACTION: readonly { label: string; sources: string[]; shown: string }[] = [
  ...MALFORMED_ORIGINS.map(({ source, shown }) => ({ label: shown, sources: [source], shown })),
  { label: "an origin with a path after 'self'", sources: ["'self'", "https://a.com/"], shown: '"https://a.com/"' },
  { label: "nonceKey", sources: [nonceKey as unknown as string], shown: "a placeholder symbol" },
  { label: "unsafeInline", sources: [unsafeInline as unknown as string], shown: "a placeholder symbol" },
];

const ACCEPTED_ORIGINS = ["https://[::1]:8443", "https://xn--bcher-kva.example", "https://a.com:8443"] as const;

const FORM_ACTION_ENTRY_POINTS: readonly { label: string; build: (options: CspOptions) => unknown }[] = [
  { label: "createSecurityHeaders", build: (options) => createSecurityHeaders(options) },
  { label: "applySecurityHeaders", build: (options) => applySecurityHeaders(new Response("ok"), options) },
  { label: "createRouteSecurityHeaders", build: (options) => createRouteSecurityHeaders(options) },
];

const FORM_ACTION_POSITIONS: readonly { name: string; place: (sources: string[]) => CspOptions }[] = [
  { name: "formAction", place: (sources) => ({ formAction: sources }) },
  { name: "reportOnly.formAction", place: (sources) => ({ reportOnly: { formAction: sources } }) },
];

describe("formAction — rendering", () => {
  it("renders form-action 'self' alone by default, before frame-ancestors", async () => {
    const headers = await headersFor(createSecurityHeaders());
    const csp = headers.get("content-security-policy") ?? "";
    expect({ applied: hardenedWith({}).get("content-security-policy"), mounted: csp }).toEqual({
      applied: DEFAULT_CSP,
      mounted: cspWithFormAction("'self'", nonceIn(csp)),
    });
  });

  it.each<{ sources: string[]; expected: string }>([
    { sources: ["'self'", AUTH], expected: `'self' ${AUTH}` },
    { sources: [AUTH, "'self'"], expected: `${AUTH} 'self'` },
    { sources: [PAY], expected: PAY },
  ])("renders formAction $sources in the order stated", ({ sources, expected }) => {
    expect(hardenedWith({ formAction: sources }).get("content-security-policy")).toBe(cspWithFormAction(expected));
  });

  it("lets reportOnly.formAction replace the enforced list in the Report-Only policy alone", () => {
    const headers = hardenedWith({ formAction: ["'self'", AUTH], reportOnly: { formAction: ["'self'", PAY] } });
    expect({ enforced: headers.get("content-security-policy"), reportOnly: headers.get("content-security-policy-report-only") }).toEqual({
      enforced: cspWithFormAction(`'self' ${AUTH}`),
      reportOnly: reportOnlyOf(cspWithFormAction(`'self' ${PAY}`)),
    });
  });

  it("inherits the enforced formAction in the Report-Only policy when reportOnly states none", () => {
    const headers = hardenedWith({ formAction: ["'self'", AUTH], reportOnly: { connectSrc: ["'self'"] } });
    expect(headers.get("content-security-policy-report-only")).toBe(reportOnlyOf(cspWithFormAction(`'self' ${AUTH}`)));
  });

  it.each(ACCEPTED_ORIGINS)("accepts and renders the serialized https origin %s", (origin) => {
    expect(hardenedWith({ formAction: ["'self'", origin] }).get("content-security-policy")).toBe(cspWithFormAction(`'self' ${origin}`));
  });
});

describe("formAction — refused at construction", () => {
  for (const entry of FORM_ACTION_ENTRY_POINTS) {
    for (const position of FORM_ACTION_POSITIONS) {
      for (const { label, sources, shown } of REFUSED_FORM_ACTION) {
        it(`${entry.label} refuses ${label} at ${position.name}`, () => {
          expect(() => entry.build(position.place(sources))).toThrow(formActionMessage(position.name, shown));
        });
      }

      it(`${entry.label} refuses an empty list at ${position.name}`, () => {
        expect(() => entry.build(position.place([]))).toThrow(emptyFormActionMessage(position.name));
      });
    }
  }
});

describe("mergeSecurityHeaders — formAction", () => {
  it.each<{ label: string; base: SecurityHeadersOptions; extra: string[]; expected: string[] }>([
    { label: "lays an extra origin after the default 'self'", base: {}, extra: [AUTH], expected: ["'self'", AUTH] },
    { label: "lays an extra origin after a stated base, dropping the default", base: { formAction: [PAY] }, extra: [AUTH], expected: [PAY, AUTH] },
    {
      label: "collapses a source already in the base, keeping first-seen order",
      base: { formAction: ["'self'", AUTH] },
      extra: [AUTH, "'self'", PAY],
      expected: ["'self'", AUTH, PAY],
    },
  ])("$label", ({ base, extra, expected }) => {
    expect(mergeSecurityHeaders(base, { formAction: extra }).formAction).toEqual(expected);
  });

  it("backfills a Report-Only formAction the base never stated from the merged enforced list", () => {
    const merged = mergeSecurityHeaders({ formAction: [PAY] }, { formAction: [AUTH], reportOnly: { formAction: ["https://beta.example"] } });
    expect(merged.reportOnly?.formAction).toEqual([PAY, AUTH, "https://beta.example"]);
  });

  it("lays a Report-Only formAction onto the base's own Report-Only list", () => {
    const merged = mergeSecurityHeaders({ reportOnly: { formAction: ["'self'", PAY] } }, { reportOnly: { formAction: [AUTH] } });
    expect(merged.reportOnly?.formAction).toEqual(["'self'", PAY, AUTH]);
  });

  it("leaves formAction unstated when the extra states none", () => {
    expect(Object.hasOwn(mergeSecurityHeaders({}, { connectSrc: [PAY] }), "formAction")).toBe(false);
  });
});

function formActionApp(stages: readonly Middleware[], add: (context: Parameters<typeof addFormActionOrigin>[0]) => void) {
  const seen: { nonce: string; refusal: string | undefined } = { nonce: "", refusal: undefined };
  const app = new Forge();
  for (const stage of stages) app.use("*", stage);
  mapHandler(app, "GET", "/", (context) => {
    seen.nonce = getNonce(context);
    try {
      add(context);
    } catch (error) {
      seen.refusal = (error as Error).message;
    }
    return new Response("ok");
  });
  return { app, seen };
}

function cspFamily(headers: Headers) {
  return { enforced: headers.get("content-security-policy"), reportOnly: headers.get("content-security-policy-report-only") };
}

const TRUSTED_REPORT_ONLY: SecurityHeadersOptions = { reportOnly: { trustedTypes: { policies: ["forge"] } } };

const withTrustedTypes = (csp: string) => `${reportOnlyOf(csp)}; require-trusted-types-for 'script'; trusted-types forge`;

describe("createRouteSecurityHeaders — formAction", () => {
  it("lists the route's origin in both CSP headers under the request's nonce", async () => {
    const { app, seen } = formActionApp([createSecurityHeaders(TRUSTED_REPORT_ONLY), createRouteSecurityHeaders({ formAction: [AUTH] })], () => {});
    const res = await app.request("/");
    expect(cspFamily(res.headers)).toEqual({
      enforced: cspWithFormAction(`'self' ${AUTH}`, seen.nonce),
      reportOnly: withTrustedTypes(cspWithFormAction(`'self' ${AUTH}`, seen.nonce)),
    });
  });
});

describe("addFormActionOrigin", () => {
  it("throws when createSecurityHeaders has not run, queuing no CSP", async () => {
    const { app, seen } = formActionApp([], (context) => addFormActionOrigin(context, AUTH));
    const res = await app.request("/");
    expect({ refusal: seen.refusal, csp: res.headers.get("content-security-policy") }).toEqual({
      refusal: "addFormActionOrigin: createSecurityHeaders must run earlier on this request",
      csp: null,
    });
  });

  it.each([...MALFORMED_ORIGINS, { source: "'self'", shown: `"'self'"` }])(
    "throws for $shown, leaving the queued CSP as it was",
    async ({ source, shown }) => {
      const { app, seen } = formActionApp([createSecurityHeaders()], (context) => addFormActionOrigin(context, source));
      const res = await app.request("/");
      expect({ refusal: seen.refusal, csp: res.headers.get("content-security-policy") }).toEqual({
        refusal: addRefusedMessage(shown),
        csp: cspWithFormAction("'self'", seen.nonce),
      });
    },
  );

  it.each(ACCEPTED_ORIGINS)("adds the serialized https origin %s", async (origin) => {
    const { app, seen } = formActionApp([createSecurityHeaders()], (context) => addFormActionOrigin(context, origin));
    const res = await app.request("/");
    expect({ refusal: seen.refusal, csp: res.headers.get("content-security-policy") }).toEqual({
      refusal: undefined,
      csp: cspWithFormAction(`'self' ${origin}`, seen.nonce),
    });
  });

  it("lists the origin in the enforced and Report-Only policies under the request's unchanged nonce", async () => {
    const { app, seen } = formActionApp([createSecurityHeaders(TRUSTED_REPORT_ONLY)], (context) => addFormActionOrigin(context, AUTH));
    const res = await app.request("/");
    expect(seen.nonce).not.toBe("");
    expect(cspFamily(res.headers)).toEqual({
      enforced: cspWithFormAction(`'self' ${AUTH}`, seen.nonce),
      reportOnly: withTrustedTypes(cspWithFormAction(`'self' ${AUTH}`, seen.nonce)),
    });
  });

  it("leaves every header outside the CSP family exactly as createSecurityHeaders queued it", async () => {
    const options: SecurityHeadersOptions = { ...TRUSTED_REPORT_ONLY, reporting: { endpoint: R } };
    const outsideCsp = (headers: Headers) => [...headers].filter(([name]) => !name.startsWith("content-security-policy"));
    const added = await formActionApp([createSecurityHeaders(options)], (context) => addFormActionOrigin(context, AUTH)).app.request("/");
    const untouched = await formActionApp([createSecurityHeaders(options)], () => {}).app.request("/");
    expect(outsideCsp(added.headers)).toEqual(outsideCsp(untouched.headers));
  });

  it.each([
    { label: "lists an origin added twice once", origins: [AUTH, AUTH], expected: `'self' ${AUTH}` },
    { label: "keeps two origins in call order", origins: [AUTH, PAY], expected: `'self' ${AUTH} ${PAY}` },
    { label: "keeps two origins in call order, reversed", origins: [PAY, AUTH], expected: `'self' ${PAY} ${AUTH}` },
  ])("$label", async ({ origins, expected }) => {
    const { app, seen } = formActionApp([createSecurityHeaders()], (context) => {
      for (const origin of origins) addFormActionOrigin(context, origin);
    });
    const res = await app.request("/");
    expect(res.headers.get("content-security-policy")).toBe(cspWithFormAction(expected, seen.nonce));
  });

  it("adds after a route's own formAction when called behind createRouteSecurityHeaders", async () => {
    const { app, seen } = formActionApp(
      [createSecurityHeaders(TRUSTED_REPORT_ONLY), createRouteSecurityHeaders({ formAction: [PAY] })],
      (context) => addFormActionOrigin(context, AUTH),
    );
    const res = await app.request("/");
    expect(cspFamily(res.headers)).toEqual({
      enforced: cspWithFormAction(`'self' ${PAY} ${AUTH}`, seen.nonce),
      reportOnly: withTrustedTypes(cspWithFormAction(`'self' ${PAY} ${AUTH}`, seen.nonce)),
    });
  });

  it("survives a createRouteSecurityHeaders that re-queues the CSP after it", async () => {
    const addingFirst: Middleware = (context, next) => {
      addFormActionOrigin(context, AUTH);
      return next();
    };
    const { app, seen } = formActionApp(
      [createSecurityHeaders(TRUSTED_REPORT_ONLY), addingFirst, createRouteSecurityHeaders({ formAction: [PAY] })],
      () => {},
    );
    const res = await app.request("/");
    expect(cspFamily(res.headers)).toEqual({
      enforced: cspWithFormAction(`'self' ${PAY} ${AUTH}`, seen.nonce),
      reportOnly: withTrustedTypes(cspWithFormAction(`'self' ${PAY} ${AUTH}`, seen.nonce)),
    });
  });

  it("does not carry an origin into the next request", async () => {
    const { app, seen } = formActionApp([createSecurityHeaders()], (context) => {
      if (new URL(context.request.url).searchParams.has("add")) addFormActionOrigin(context, AUTH);
    });
    const first = await app.request("/?add");
    const firstNonce = seen.nonce;
    const second = await app.request("/");
    expect([first.headers.get("content-security-policy"), second.headers.get("content-security-policy")]).toEqual([
      cspWithFormAction(`'self' ${AUTH}`, firstNonce),
      cspWithFormAction("'self'", seen.nonce),
    ]);
  });
});
