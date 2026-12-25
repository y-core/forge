import { describe, expect, it, spyOn } from "bun:test";

import { Forge } from "../app/forge-app";
import type { Refusal, RefuseHook } from "../context/types";
import { RequestContext } from "../context/types";
import { requestLog } from "../logging/request-logger";
import { createTestContext } from "../testing/context";
import { captureLogs } from "../testing/logs";
import { mapHandler } from "../testing/route";
import { isExemptFromOriginCheck, createOriginGuard, verifyOrigin, appendExtraOrigins } from "./origin";
import { loggedApp, originLine } from "./origin-guards.fixture";
import type { OriginRefusal } from "./types";
import { readDevOrigins } from "./url.dev";

function makeApp(allowed: string[]) {
  const app = new Forge();
  app.use("*", (context, next) => {
    requestLog.set(context, captureLogs().logger);
    return next();
  });
  app.use("*", createOriginGuard(allowed));
  mapHandler(app, "ANY", "/test", () => new Response("ok"));
  return app;
}

describe("createOriginGuard middleware", () => {
  const ALLOWED = ["https://example.com"];

  it("allows a request with a matching Origin", async () => {
    const app = makeApp(ALLOWED);
    const res = await app.request("/test", { method: "POST", headers: { Origin: "https://example.com" } });
    expect(res.status).toBe(200);
  });

  it("returns 403 for a mismatched Origin", async () => {
    const app = makeApp(ALLOWED);
    const res = await app.request("/test", { method: "POST", headers: { Origin: "https://evil.com" } });
    expect(res.status).toBe(403);
  });

  it("returns 403 when both Origin and Referer are missing on POST", async () => {
    const app = makeApp(ALLOWED);
    const res = await app.request("/test", { method: "POST" });
    expect(res.status).toBe(403);
  });

  it("GET without Origin or Referer passes (safe method)", async () => {
    const app = makeApp(ALLOWED);
    const res = await app.request("/test", { method: "GET" });
    expect(res.status).toBe(200);
  });

  it("HEAD without Origin or Referer passes (safe method)", async () => {
    const app = makeApp(ALLOWED);
    const res = await app.request("/test", { method: "HEAD" });
    expect(res.status).toBe(200);
  });

  it("lets OPTIONS and TRACE from a foreign Origin through as safe methods", async () => {
    const app = makeApp(ALLOWED);
    for (const method of ["OPTIONS", "TRACE"]) {
      const res = await app.request("/test", { method, headers: { Origin: "https://evil.com" } });
      expect({ method, status: res.status, body: await res.text() }).toEqual({ method, status: 200, body: "ok" });
    }
  });

  it("refuses PUT, PATCH and DELETE from a foreign Origin with 403 Forbidden", async () => {
    const app = makeApp(ALLOWED);
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const res = await app.request("/test", { method, headers: { Origin: "https://evil.com" } });
      expect({ method, status: res.status, body: await res.text() }).toEqual({ method, status: 403, body: "Forbidden" });
    }
  });

  it("judges a method by its meaning, not its case: a lowercase safe method passes and a lowercase unsafe one is refused", async () => {
    const results: Record<string, { status: number; body: string }> = {};
    for (const method of ["options", "get", "patch", "delete", "post"]) {
      const context = createTestContext(deliveredAs(method, { headers: { Origin: "https://evil.com" } }));
      requestLog.set(context, captureLogs().logger);
      const res = await createOriginGuard(ALLOWED)(context as never, async () => new Response("ok"));
      results[method] = { status: res.status, body: await res.text() };
    }
    expect(results).toEqual({
      options: { status: 200, body: "ok" },
      get: { status: 200, body: "ok" },
      patch: { status: 403, body: "Forbidden" },
      delete: { status: 403, body: "Forbidden" },
      post: { status: 403, body: "Forbidden" },
    });
  });
});

function deliveredAs(method: string, init: RequestInit = {}): Request {
  // Bun's Request rewrites a non-canonical method to GET; Workers hands `patch` or an extension method through as sent.
  return Object.defineProperty(new Request("https://example.com/test", init), "method", { value: method });
}

describe("createOriginGuard on a WebSocket upgrade", () => {
  const ALLOWED = ["https://example.com"];
  const UPGRADE = { Upgrade: "websocket", Connection: "Upgrade" };

  it("passes a same-origin upgrade", async () => {
    const app = makeApp(ALLOWED);
    const res = await app.request("/test", { method: "GET", headers: { ...UPGRADE, Origin: "https://example.com" } });
    expect(res.status).toBe(200);
  });

  it("returns 403 for an upgrade from a foreign Origin", async () => {
    const app = makeApp(ALLOWED);
    const res = await app.request("/test", { method: "GET", headers: { ...UPGRADE, Origin: "https://evil.com" } });
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Forbidden");
  });

  it("returns 403 for an upgrade with no Origin, even beside an allowed Referer", async () => {
    const app = makeApp(ALLOWED);
    const bare = await app.request("/test", { method: "GET", headers: UPGRADE });
    expect(bare.status).toBe(403);
    const withReferer = await app.request("/test", { method: "GET", headers: { ...UPGRADE, Referer: "https://example.com/page" } });
    expect(withReferer.status).toBe(403);
  });

  it("leaves a plain GET from a foreign Origin unchecked", async () => {
    const app = makeApp(ALLOWED);
    const res = await app.request("/test", { method: "GET", headers: { Origin: "https://evil.com" } });
    expect(res.status).toBe(200);
  });
});

describe("isExemptFromOriginCheck", () => {
  const request = (method: string, headers: Record<string, string> = {}) => new Request("https://example.com/live", { method, headers });

  it("exempts a safe method that is not an upgrade", () => {
    for (const method of ["GET", "HEAD", "OPTIONS", "TRACE"]) expect(isExemptFromOriginCheck(request(method))).toBe(true);
  });

  it("exempts a safe method whatever its case, and holds an unsafe one whatever its case", () => {
    const verdicts = Object.fromEntries(
      ["trace", "Options", "patch", "Delete"].map((method) => [method, isExemptFromOriginCheck(deliveredAs(method))]),
    );
    expect(verdicts).toEqual({ trace: true, Options: true, patch: false, Delete: false });
  });

  it("holds PUT, PATCH and DELETE to the check", () => {
    for (const method of ["PUT", "PATCH", "DELETE"]) expect(isExemptFromOriginCheck(request(method))).toBe(false);
  });

  it("holds a WebSocket upgrade and a state-changing method to the check", () => {
    expect(isExemptFromOriginCheck(request("GET", { Upgrade: "websocket" }))).toBe(false);
    expect(isExemptFromOriginCheck(request("POST"))).toBe(false);
  });
});

const ALLOWED = ["https://example.com", "https://www.example.com"];

describe("verifyOrigin", () => {
  it("allows a matching Origin header", () => {
    const req = new Request("https://example.com/api/contact", { method: "POST", headers: { Origin: "https://example.com" } });
    expect(verifyOrigin(req, ALLOWED)).toEqual({ ok: true });
  });

  it("rejects a disallowed Origin", () => {
    const req = new Request("https://example.com/api/contact", { method: "POST", headers: { Origin: "https://evil.com" } });
    expect(verifyOrigin(req, ALLOWED)).toEqual({ ok: false, error: "disallowed" });
  });

  it("falls back to Referer when Origin is absent and Referer matches", () => {
    const req = new Request("https://example.com/api/contact", { method: "POST", headers: { Referer: "https://example.com/page" } });
    expect(verifyOrigin(req, ALLOWED)).toEqual({ ok: true });
  });

  it("rejects when Referer origin does not match", () => {
    const req = new Request("https://example.com/api/contact", { method: "POST", headers: { Referer: "https://evil.com/page" } });
    expect(verifyOrigin(req, ALLOWED)).toEqual({ ok: false, error: "disallowed" });
  });

  for (const referer of ["https://example.com.evil.test/p", "https://example.company/p", "about"]) {
    it(`rejects the Referer ${referer} as disallowed`, () => {
      const req = new Request("https://example.com/api/contact", { method: "POST", headers: { Referer: referer } });
      expect(verifyOrigin(req, ALLOWED)).toEqual({ ok: false, error: "disallowed" });
    });
  }

  it("rejects when both Origin and Referer are absent", () => {
    const req = new Request("https://example.com/api/contact", { method: "POST" });
    expect(verifyOrigin(req, ALLOWED)).toEqual({ ok: false, error: "missing" });
  });

  it("Origin takes precedence over Referer", () => {
    const req = new Request("https://example.com/api/contact", {
      method: "POST",
      headers: { Origin: "https://evil.com", Referer: "https://example.com/page" },
    });
    expect(verifyOrigin(req, ALLOWED)).toEqual({ ok: false, error: "disallowed" });
  });

  it("returns missing for GET requests without Origin (no safe-method bypass)", () => {
    const req = new Request("https://example.com/api/contact", { method: "GET" });
    expect(verifyOrigin(req, ALLOWED)).toEqual({ ok: false, error: "missing" });
  });

  it("returns missing for HEAD requests without Origin (no safe-method bypass)", () => {
    const req = new Request("https://example.com/api/contact", { method: "HEAD" });
    expect(verifyOrigin(req, ALLOWED)).toEqual({ ok: false, error: "missing" });
  });

  it("ignores a Referer on a WebSocket upgrade and returns missing", () => {
    const req = new Request("https://example.com/live", { headers: { Upgrade: "websocket", Referer: "https://example.com/page" } });
    expect(verifyOrigin(req, ALLOWED)).toEqual({ ok: false, error: "missing" });
  });
});

describe("verifyOrigin on an opaque origin", () => {
  const LISTS_NULL = ["https://example.com", "null"];
  const verdictOn = (headers: Record<string, string>) =>
    verifyOrigin(new Request("https://example.com/api/contact", { method: "POST", headers }), LISTS_NULL);

  it("rejects `Origin: null` as disallowed even when the list names it", () => {
    expect(verdictOn({ Origin: "null" })).toEqual({ ok: false, error: "disallowed" });
  });

  it("rejects `Origin: null` beside an allowed Referer, which cannot stand in for it", () => {
    expect(verdictOn({ Origin: "null", Referer: "https://example.com/page" })).toEqual({ ok: false, error: "disallowed" });
  });

  for (const referer of ["data:text/html,hello", "about:blank"]) {
    it(`rejects the Referer ${referer}, whose origin is null, as disallowed even when the list names null`, () => {
      expect(new URL(referer).origin).toBe("null");
      expect(verdictOn({ Referer: referer })).toEqual({ ok: false, error: "disallowed" });
    });
  }

  it("still allows the real origin listed beside null, by Origin and by Referer", () => {
    expect(verdictOn({ Origin: "https://example.com" })).toEqual({ ok: true });
    expect(verdictOn({ Referer: "https://example.com/page" })).toEqual({ ok: true });
  });
});

describe("createOriginGuard's allowlist", () => {
  const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const REFUSED = ["null", "https://example.com/", "https://example.com/app", "https://example.com:443", "https://*.example.com", "*"];

  for (const entry of REFUSED) {
    it(`throws at construction on ${entry}, naming the option and the entry`, () => {
      expect(() => createOriginGuard(["https://example.com", entry])).toThrow(`createOriginGuard: allowedOrigins entry ${JSON.stringify(entry)} `);
    });
  }

  for (const origin of ["http://localhost:8787", EXTENSION]) {
    it(`builds with ${origin} and admits a request from it`, async () => {
      const res = await makeApp([origin]).request("/test", { method: "POST", headers: { Origin: origin } });
      expect({ status: res.status, body: await res.text() }).toEqual({ status: 200, body: "ok" });
    });
  }

  it("builds with an empty list, which refuses every origin", async () => {
    const res = await makeApp([]).request("/test", { method: "POST", headers: { Origin: "https://example.com" } });
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 403, body: "Forbidden" });
  });
});

describe("appendExtraOrigins", () => {
  const TUNNEL = "https://tunnel.example";
  const CONFIGURED = ["https://example.com"];
  const request = new Request("https://example.com/test", { method: "POST" });

  it("appends the origins the relaxation reads from this request's bindings", () => {
    const context = createTestContext(request, { env: { FORGE_DEV_ORIGINS: TUNNEL } });
    expect(appendExtraOrigins(context, CONFIGURED, readDevOrigins)).toEqual([...CONFIGURED, TUNNEL]);
  });

  it("returns the allowlist itself when the relaxation finds nothing", () => {
    const context = createTestContext(request, { env: {} });
    expect(appendExtraOrigins(context, CONFIGURED, readDevOrigins)).toBe(CONFIGURED);
  });

  it("stays strict on a bare router, which carries no bindings", () => {
    expect(appendExtraOrigins(new RequestContext(request), CONFIGURED, readDevOrigins)).toBe(CONFIGURED);
  });

  it("appends nothing by default in a build not armed for development, whatever `FORGE_DEV_ORIGINS` names", () => {
    const context = createTestContext(request, { env: { FORGE_DEV_ORIGINS: TUNNEL } });
    expect(appendExtraOrigins(context, CONFIGURED)).toBe(CONFIGURED);
  });

  it("leaves `createOriginGuard` refusing a `FORGE_DEV_ORIGINS` origin in a build not armed for development", async () => {
    const res = await makeApp(CONFIGURED).request("/test", { method: "POST", headers: { Origin: TUNNEL } }, { FORGE_DEV_ORIGINS: TUNNEL });
    expect(res.status).toBe(403);
  });
});

const UPGRADE = { Upgrade: "websocket", Connection: "Upgrade" };

const ORIGIN_REFUSED: { name: string; reason: OriginRefusal; init: RequestInit }[] = [
  { name: "a POST from a foreign Origin", reason: "disallowed", init: { method: "POST", headers: { Origin: "https://evil.com" } } },
  { name: "a POST with a foreign Referer", reason: "disallowed", init: { method: "POST", headers: { Referer: "https://evil.com/page" } } },
  { name: "a POST with neither header", reason: "missing", init: { method: "POST" } },
  { name: "an upgrade from a foreign Origin", reason: "disallowed", init: { method: "GET", headers: { ...UPGRADE, Origin: "https://evil.com" } } },
  { name: "an upgrade with no Origin", reason: "missing", init: { method: "GET", headers: UPGRADE } },
];

const ORIGIN_ADMITTED: { name: string; init: RequestInit }[] = [
  { name: "a POST from a listed Origin", init: { method: "POST", headers: { Origin: "https://example.com" } } },
  { name: "a POST with a listed Referer", init: { method: "POST", headers: { Referer: "https://example.com/page" } } },
  { name: "an upgrade from a listed Origin", init: { method: "GET", headers: { ...UPGRADE, Origin: "https://example.com" } } },
  { name: "an exempt GET from a foreign Origin", init: { method: "GET", headers: { Origin: "https://evil.com" } } },
];

describe("createOriginGuard — what a refusal logs and which hook answers it", () => {
  for (const { name, reason, init } of ORIGIN_REFUSED) {
    it(`logs ${name} once as ${reason} and answers with the published hook`, async () => {
      const seen: Refusal[] = [];
      const logged = loggedApp(
        createOriginGuard(["https://example.com"]),
        (_c, refusal) => (seen.push(refusal), new Response("chain", { status: 418 })),
      );
      const res = await logged.app.request("/test", init);
      expect({ status: res.status, body: await res.text(), seen, warnings: logged.warnings, handled: logged.handled }).toEqual({
        status: 418,
        body: "chain",
        seen: [{ guard: "origin", status: 403, reason }],
        warnings: [originLine(reason)],
        handled: [],
      });
    });

    it(`logs ${name} once as ${reason} and answers 403 Forbidden when the published hook declines`, async () => {
      const seen: Refusal[] = [];
      const logged = loggedApp(createOriginGuard(["https://example.com"]), (_c, refusal) => void seen.push(refusal));
      const res = await logged.app.request("/test", init);
      expect({ status: res.status, body: await res.text(), seen, warnings: logged.warnings, handled: logged.handled }).toEqual({
        status: 403,
        body: "Forbidden",
        seen: [{ guard: "origin", status: 403, reason }],
        warnings: [originLine(reason)],
        handled: [],
      });
    });

    it(`logs ${name} once as ${reason} and answers 403 Forbidden with no hook published`, async () => {
      const logged = loggedApp(createOriginGuard(["https://example.com"]));
      const res = await logged.app.request("/test", init);
      expect({ status: res.status, body: await res.text(), warnings: logged.warnings, handled: logged.handled }).toEqual({
        status: 403,
        body: "Forbidden",
        warnings: [originLine(reason)],
        handled: [],
      });
    });
  }

  it("logs every refusal, a repeated one included", async () => {
    const logged = loggedApp(createOriginGuard(["https://example.com"]));
    await logged.app.request("/test", { method: "POST" });
    await logged.app.request("/test", { method: "POST" });
    expect(logged.warnings).toEqual([originLine("missing"), originLine("missing")]);
  });

  for (const { name, init } of ORIGIN_ADMITTED) {
    it(`neither logs nor asks the hook for ${name}`, async () => {
      const seen: Refusal[] = [];
      const logged = loggedApp(
        createOriginGuard(["https://example.com"]),
        (_c, refusal) => (seen.push(refusal), new Response("chain", { status: 418 })),
      );
      const res = await logged.app.request("/test", init);
      expect({ status: res.status, seen, warnings: logged.warnings, handled: logged.handled }).toEqual({
        status: 200,
        seen: [],
        warnings: [],
        handled: [init.method],
      });
    });
  }
});

describe("createOriginGuard's options", () => {
  it("takes no hook of its own, so one passed to it is never asked", async () => {
    const asked: Refusal[] = [];
    const own = { onRefuse: ((_c, refusal) => (asked.push(refusal), new Response("own", { status: 409 }))) satisfies RefuseHook };
    // @ts-expect-error — `createOriginGuard` takes no `onRefuse` option
    const { app } = loggedApp(createOriginGuard(["https://example.com"], own));
    const res = await app.request("/test", { method: "POST" });
    expect({ status: res.status, body: await res.text(), asked }).toEqual({ status: 403, body: "Forbidden", asked: [] });
  });
});

describe("verifyOrigin as a pure check", () => {
  it("logs nothing, whatever its verdict", () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) => spyOn(console, method).mockImplementation(() => {}));
    try {
      const verdicts = [
        verifyOrigin(new Request("https://example.com/test", { method: "POST", headers: { Origin: "https://example.com" } }), ALLOWED),
        verifyOrigin(new Request("https://example.com/test", { method: "POST", headers: { Origin: "https://evil.com" } }), ALLOWED),
        verifyOrigin(new Request("https://example.com/test", { method: "POST" }), ALLOWED),
      ];
      expect({ verdicts, written: spies.flatMap((spy) => spy.mock.calls) }).toEqual({
        verdicts: [{ ok: true }, { ok: false, error: "disallowed" }, { ok: false, error: "missing" }],
        written: [],
      });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
