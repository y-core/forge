import { describe, expect, it, spyOn } from "bun:test";

import type { Middleware } from "@remix-run/fetch-router";
import { createController } from "@remix-run/fetch-router";
import { createRoutes, get, Route } from "@remix-run/fetch-router/routes";
import { createMultiMatcher, MatcherResourceError } from "@remix-run/route-pattern/match";
import type { MatcherResourceErrorDetails } from "@remix-run/route-pattern/match";

import { registerConfig } from "../config/registry";
import { setPendingHeader } from "../context/pending-headers";
import { matchedRoutePattern } from "../context/route-pattern";
import type { AppContext } from "../context/types";
import { createLogger } from "../logging/logger";
import { createRequestLogger, requestLog } from "../logging/request-logger";
import { serializeError } from "../logging/serialize-error";
import type { LogChannel, LogRecord, Logger } from "../logging/types";
import { isPartial, readHxRequest } from "../render/htmx/htmx-headers";
import { isHxRequest } from "../render/htmx/hx-request";
import { createCors } from "../security/cors";
import { createSecurityHeaders } from "../security/headers";
import { createRateLimiter, deriveRouteKeySuffix } from "../security/rate-limit";
import { cfHeadersTrustedCtx } from "../security/request-id";
import type { RateLimit } from "../security/types";
import { collectExecutionContext, createFakeExecutionContext } from "../testing/context";
import { captureLogs } from "../testing/logs";
import { mapHandler } from "../testing/route";
import { Forge } from "./forge-app";
import { createHandlerFactory } from "./handler-factory";

const { definePage } = createHandlerFactory();

const ctx = (): ExecutionContext => collectExecutionContext().executionCtx;

function capturingLogger(records: Partial<LogRecord>[]): Logger {
  const logger: Logger = {
    debug: (message, data) => records.push({ level: "debug", message, ...(data ? { data } : {}) }),
    info: (message, data) => records.push({ level: "info", message, ...(data ? { data } : {}) }),
    warn: (message, data) => records.push({ level: "warn", message, ...(data ? { data } : {}) }),
    error: (message, data) => records.push({ level: "error", message, ...(data ? { data } : {}) }),
    flush: async () => {},
    child: () => logger,
  };
  return logger;
}

const untilAborted = (signal: AbortSignal): Promise<Response> =>
  new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

const probe = (label: string, order: string[]): Middleware => {
  return (_context, next) => {
    order.push(label);
    return next();
  };
};

const renderErrorPage = (detail: string): string => `<!DOCTYPE html><html><body><h1>500 Internal Server Error</h1><p>${detail}</p></body></html>`;

describe("Forge — constructor", () => {
  it("routes unhandled errors to the logger it was constructed with", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });

    await app.request("/boom");
    expect(records.length).toBe(1);
    const record = records[0]!;
    expect(record.level).toBe("error");
    expect(record.message).toBe("Unhandled error");
    expect((record.data as { thrown: { detail: string } }).thrown.detail).toBe("handler exploded");
  });

  it("leaves the logger silent for a request that succeeds", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    mapHandler(app, "GET", "/ok", () => new Response("ok"));

    expect((await app.request("/ok")).status).toBe(200);
    expect(records).toEqual([]);
  });

  it("resolves config to undefined when no config store was registered", async () => {
    const app = new Forge();
    let config: unknown = "unset";
    mapHandler(app, "GET", "/", (c) => {
      config = (c as AppContext).config;
      return new Response("ok");
    });

    await app.request("/");
    expect(config).toBeUndefined();
  });
});

describe("Forge.use", () => {
  it("throws on an empty path list rather than registering handlers that run on no request", () => {
    const app = new Forge();
    expect(() => app.use([], (_context, next) => next())).toThrow(
      'Forge.use: the path list is empty, so these handlers would run on no request — pass "*" for every path, or the paths they guard.',
    );
  });

  it("runs several handlers from one call in the order given", async () => {
    const order: string[] = [];
    const app = new Forge();
    app.use("*", probe("first", order), probe("second", order));
    mapHandler(app, "GET", "/", () => {
      order.push("handler");
      return new Response("ok");
    });

    await app.request("/");
    expect(order).toEqual(["first", "second", "handler"]);
  });

  it("runs guards from separate calls in registration order", async () => {
    const order: string[] = [];
    const app = new Forge();
    app.use("*", probe("outer", order));
    app.use("/inner", probe("inner", order));
    mapHandler(app, "GET", "/inner", () => {
      order.push("handler");
      return new Response("ok");
    });

    await app.request("/inner");
    expect(order).toEqual(["outer", "inner", "handler"]);
  });

  it("answers 500 when a middleware neither calls next nor returns a Response, and never reaches the handler", async () => {
    const reached: string[] = [];
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    app.use("*", async () => undefined as unknown as Response);
    mapHandler(app, "GET", "/", () => {
      reached.push("handler");
      return new Response("ok");
    });

    const res = await app.request("/");
    expect({
      status: res.status,
      body: await res.text(),
      reached,
      thrown: records.map((record) => [record.message, (record.data?.thrown as { detail?: string } | undefined)?.detail]),
    }).toEqual({
      status: 500,
      body: renderErrorPage("An unexpected error occurred."),
      reached: [],
      thrown: [["Unhandled error", "Middleware must return a Response or call next()"]],
    });
  });

  it("runs a catch-all guard on every path", async () => {
    const hits: string[] = [];
    const app = new Forge();
    app.use("*", (c, next) => {
      hits.push(c.url.pathname);
      return next();
    });
    mapHandler(app, "GET", "/", () => new Response("a"));
    mapHandler(app, "GET", "/deep/path", () => new Response("b"));

    await app.request("/");
    await app.request("/deep/path");
    expect(hits).toEqual(["/", "/deep/path"]);
  });

  it("runs a `/*` handler on every path, as `*` does, alone and in a list", async () => {
    for (const path of ["/*", ["/elsewhere", "/*"]]) {
      const hits: string[] = [];
      const app = new Forge();
      app.use(path, (context, next) => {
        hits.push(context.url.pathname);
        return next();
      });

      for (const target of ["/", "/a", "/a/b"]) await app.request(target);

      expect(hits).toEqual(["/", "/a", "/a/b"]);
    }
  });

  it("refuses a suffix wildcard with no slash rather than silently narrowing it", () => {
    const app = new Forge();
    expect(() =>
      app.use("/admin*", (_c, next) => {
        return next();
      }),
    ).toThrow(/not a supported guard pattern/);
  });

  it("refuses a wildcard that is neither the catch-all nor a trailing slash-star", () => {
    const app = new Forge();
    const pass: Middleware = (_c, next) => next();
    expect(() => app.use("/a*b", pass)).toThrow(/not a supported guard pattern/);
    expect(() => app.use("*/x", pass)).toThrow(/not a supported guard pattern/);
    expect(() => app.use(["/ok/*", "/bad*"], pass)).toThrow(/"\/bad\*"/);
  });

  it("checks every path before the catch-all short-circuits the matcher, so a typo beside `*` is still refused", () => {
    const app = new Forge();
    const pass: Middleware = (_c, next) => next();
    expect(() => app.use(["*", "/bad*"], pass)).toThrow(/"\/bad\*"/);
  });

  it("still takes the catch-all itself, alone or beside a valid prefix", async () => {
    const hits: string[] = [];
    const app = new Forge();
    const probeHit: Middleware = (c, next) => {
      hits.push(c.url.pathname);
      return next();
    };
    app.use("*", probeHit);
    app.use(["*", "/ok/*"], probeHit);
    mapHandler(app, "GET", "/anywhere", () => new Response("ok"));

    await app.request("/anywhere");
    expect(hits).toEqual(["/anywhere", "/anywhere"]);
  });

  it("matches an exact path and nothing below it", async () => {
    const hits: string[] = [];
    const app = new Forge();
    app.use("/api/users", (c, next) => {
      hits.push(c.url.pathname);
      return next();
    });
    mapHandler(app, "GET", "/api/users", () => new Response("a"));
    mapHandler(app, "GET", "/api/users/1", () => new Response("b"));

    await app.request("/api/users");
    await app.request("/api/users/1");
    expect(hits).toEqual(["/api/users"]);
  });

  it("matches each registration once per request, however many handlers it holds", async () => {
    const order: string[] = [];
    const app = new Forge();
    app.use("/a/*", probe("a1", order), probe("a2", order), probe("a3", order));
    app.use(["/b", "/a/x"], probe("b1", order), probe("b2", order));
    mapHandler(app, "GET", "/a/x", () => new Response("ok"));
    mapHandler(app, "GET", "/c", () => new Response("ok"));

    // The router dispatches through `matchAll`, so every `match` call is a guard's.
    const match = spyOn(Object.getPrototypeOf(createMultiMatcher()) as { match: (url: URL | string) => unknown }, "match");
    const matchedPaths = () => match.mock.calls.map(([url]) => new URL(url).pathname);
    try {
      await app.request("/a/x");
      expect(matchedPaths()).toEqual(["/a/x", "/a/x"]);
      expect(order).toEqual(["a1", "a2", "a3", "b1", "b2"]);

      await app.request("/c");
      expect(matchedPaths()).toEqual(["/a/x", "/a/x", "/c", "/c"]);
      expect(order).toHaveLength(5);
    } finally {
      match.mockRestore();
    }
  });

  it("refuses a registration after the first request instead of dropping it", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", () => new Response("ok"));
    await app.request("/");

    const pass: Middleware = (_c, next) => next();
    expect(() => app.use("*", pass)).toThrow(/^Forge\.use: called after the app served its first request/);
  });

  it("lets a guard short-circuit the handler with its own response", async () => {
    const app = new Forge();
    app.use("*", () => new Response("blocked", { status: 403 }));
    mapHandler(app, "GET", "/", () => new Response("never reached"));

    const res = await app.request("/");
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("blocked");
  });
});

describe("Forge.map", () => {
  it("takes a route mapped after the first request", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", () => new Response("first"));
    await app.request("/");

    mapHandler(app, "GET", "/late", () => new Response("late"));
    const res = await app.request("/late");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("late");
  });

  it("puts a route mapped after the first request behind the guards already registered", async () => {
    const app = new Forge();
    app.use("/admin/*", () => new Response("blocked", { status: 403 }));
    mapHandler(app, "GET", "/", () => new Response("first"));
    await app.request("/");

    mapHandler(app, "GET", "/admin/late", () => new Response("late"));
    const res = await app.request("/admin/late");
    expect([res.status, await res.text()]).toEqual([403, "blocked"]);
  });

  it('guards only the root for a use() path of "/", leaving every other path unguarded', async () => {
    const app = new Forge();
    app.use("/", () => new Response("blocked", { status: 403 }));
    mapHandler(app, "GET", "/", () => new Response("root"));
    mapHandler(app, "GET", "/page", () => new Response("page"));
    mapHandler(app, "GET", "/page/child", () => new Response("child"));

    const statuses = await Promise.all(["/", "/?q=1", "/page", "/page/child"].map(async (path) => (await app.request(path)).status));
    expect(statuses).toEqual([403, 403, 200, 200]);
  });
});

describe("Forge.fetch", () => {
  it("passes env and executionCtx through to the handler", async () => {
    const app = new Forge<{ API_KEY: string }>();
    const executionCtx = createFakeExecutionContext();
    let seenEnv: unknown;
    let seenCtx: unknown;
    mapHandler(app, "GET", "/", (c) => {
      seenEnv = (c as AppContext<{ API_KEY: string }>).env;
      seenCtx = (c as AppContext).executionCtx;
      return new Response("ok");
    });

    await app.fetch(new Request("http://test/"), { API_KEY: "k" }, executionCtx);
    expect(seenEnv).toEqual({ API_KEY: "k" });
    expect(seenCtx).toBe(executionCtx);
  });

  it("refuses a caller that omits the execution context, naming the three-argument entry", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", () => new Response("ok"));

    // The two-argument call is a compile error; `as never` reproduces the JS caller it still reaches.
    const call = app.fetch(new Request("http://test/"), {}, undefined as never);
    await expect(call).rejects.toThrow(/`executionCtx` is required/);
    await expect(call).rejects.toThrow(/app\.fetch\(req, env, ctx\)/);
  });

  it("hands deferred work to the caller's execution context rather than dropping it", async () => {
    const app = new Forge();
    const collected = collectExecutionContext();
    let deferred = false;
    mapHandler(app, "GET", "/", (c) => {
      (c as AppContext).executionCtx.waitUntil(
        Promise.resolve().then(() => {
          deferred = true;
        }),
      );
      return new Response("ok");
    });

    const res = await app.fetch(new Request("http://test/"), {}, collected.executionCtx);
    expect(res.status).toBe(200);
    await collected.drain();
    expect(deferred).toBe(true);
  });

  it("renders the baseline 500 page with its hardening headers for a throwing handler", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("db offline");
    });

    const res = await app.fetch(new Request("http://test/boom"), {}, ctx());
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(renderErrorPage("An unexpected error occurred."));
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("catches a rejected promise from a handler as well as a synchronous throw", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/boom", async () => {
      await Promise.resolve();
      throw new Error("async failure");
    });

    const res = await app.fetch(new Request("http://test/boom"), {}, ctx());
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(renderErrorPage("An unexpected error occurred."));
  });

  it("builds the router once and reuses it across requests", async () => {
    const order: string[] = [];
    const app = new Forge();
    app.use("*", probe("guard", order));
    mapHandler(app, "GET", "/", () => new Response("ok"));

    await app.fetch(new Request("http://test/"), {}, ctx());
    await app.fetch(new Request("http://test/"), {}, ctx());
    expect(order).toEqual(["guard", "guard"]);
  });
});

describe("Forge — client aborts", () => {
  it("answers a throw on an aborted request with a bodyless 499 and no log record", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    mapHandler(app, "GET", "/slow", () => {
      throw new Error("handler exploded");
    });

    const res = await app.fetch(new Request("http://test/slow", { signal: AbortSignal.abort() }), {}, ctx());
    expect(res.status).toBe(499);
    expect(res.body).toBe(null);
    expect(records).toEqual([]);
  });

  it("never calls the onError override for an aborted request, and writes no record", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    let called = false;
    app.setOnError(() => {
      called = true;
      return new Response("handled", { status: 503 });
    });
    mapHandler(app, "GET", "/slow", () => {
      throw new Error("handler exploded");
    });

    const res = await app.fetch(new Request("http://test/slow", { signal: AbortSignal.abort() }), {}, ctx());
    expect({ status: res.status, body: res.body, called, records }).toStrictEqual({ status: 499, body: null, called: false, records: [] });
  });

  it("treats an out-of-chain throw on an aborted request as cancellation too", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    // Config resolution runs before routing, so its throw never reaches the router's boundary.
    registerConfig(app, {
      get: () => {
        throw new Error("config exploded");
      },
    });
    mapHandler(app, "GET", "/", () => new Response("ok"));

    const res = await app.fetch(new Request("http://test/", { signal: AbortSignal.abort() }), {}, ctx());
    expect(res.status).toBe(499);
    expect(res.body).toBe(null);
    expect(records).toEqual([]);
  });

  it("still reports a throw on a request that was never aborted", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });

    const res = await app.fetch(new Request("http://test/boom", { signal: new AbortController().signal }), {}, ctx());
    expect(res.status).toBe(500);
    expect(records.length).toBe(1);
    expect(records[0]!.level).toBe("error");
  });
});

describe("Forge.setOnError", () => {
  it("hands the override the error and a context carrying env", async () => {
    const app = new Forge<{ STAGE: string }>();
    let message = "";
    let stage = "";
    app.setOnError((err, c) => {
      message = err.message;
      stage = c.env.STAGE;
      return new Response("handled", { status: 503 });
    });
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("upstream down");
    });

    const res = await app.request("/boom", {}, { STAGE: "test" });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("handled");
    expect(message).toBe("upstream down");
    expect(stage).toBe("test");
  });

  it("normalizes a thrown non-Error into an Error before the override sees it", async () => {
    const app = new Forge();
    let seen: unknown;
    app.setOnError((err) => {
      seen = err;
      return new Response("handled", { status: 500 });
    });
    mapHandler(app, "GET", "/boom", () => {
      throw "a bare string";
    });

    await app.request("/boom");
    expect(seen).toBeInstanceOf(Error);
    expect((seen as Error).message).toBe("a bare string");
  });
});

describe("Forge — a forge-built answer inside a chain that queued its own policy", () => {
  const APP_CSP = "default-src 'self'; style-src 'self'";

  function queuingApp(): Forge {
    const app = new Forge();
    app.use("*", (context, next) => {
      setPendingHeader(context, "content-security-policy", APP_CSP);
      return next();
    });
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("db offline");
    });
    return app;
  }

  function hardening(res: Response): (string | null)[] {
    return [res.headers.get("content-security-policy"), res.headers.get("x-content-type-options"), res.headers.get("referrer-policy")];
  }

  it("serves an onError page that sets no CSP under the queued policy alone, the baseline's other names filled in", async () => {
    const app = queuingApp();
    app.setOnError(() => new Response("<p>down</p>", { status: 500, headers: { "content-type": "text/html" } }));

    const res = await app.request("/boom");
    expect({ status: res.status, hardening: hardening(res) }).toEqual({ status: 500, hardening: [APP_CSP, "nosniff", "no-referrer"] });
  });

  it("serves the fallback 500 page under the queued policy alone", async () => {
    const res = await queuingApp().request("/boom");
    expect({ status: res.status, hardening: hardening(res) }).toEqual({ status: 500, hardening: [APP_CSP, "nosniff", "no-referrer"] });
  });

  it("serves the default 404 under the queued policy alone", async () => {
    const res = await queuingApp().request("/missing");
    expect({ status: res.status, hardening: hardening(res) }).toEqual({ status: 404, hardening: [APP_CSP, "nosniff", "no-referrer"] });
  });

  it("still stacks a CSP the onError page set itself after the queued policy", async () => {
    const app = queuingApp();
    app.setOnError(() => new Response("down", { status: 500, headers: { "content-security-policy": "img-src 'none'" } }));

    const res = await app.request("/boom");
    expect(res.headers.get("content-security-policy")).toBe(`${APP_CSP}, img-src 'none'`);
  });
});

describe("Forge — the Unhandled error record beside an onError override", () => {
  it.each([503, 404, 200])("serves an override's %i Response as given beside exactly one Unhandled error record", async (status) => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    const thrown = new Error("upstream down");
    app.setOnError(() => new Response("override page", { status }));
    mapHandler(app, "GET", "/boom", () => {
      throw thrown;
    });

    const res = await app.request("/boom");
    expect({ status: res.status, body: await res.text(), records }).toStrictEqual({
      status,
      body: "override page",
      records: [{ level: "error", message: "Unhandled error", data: { thrown: serializeError(thrown) } }],
    });
  });

  it("records the error before the override runs", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    let seenByOverride: string[] = [];
    app.setOnError(() => {
      seenByOverride = records.map((r) => r.message ?? "");
      return new Response("override page", { status: 503 });
    });
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("upstream down");
    });

    await app.request("/boom");
    expect(seenByOverride).toStrictEqual(["Unhandled error"]);
  });

  it("records Unhandled error, then the override's own failure naming both errors, and serves the fallback 500 when the override throws", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    const thrown = new Error("handler exploded");
    const overrideThrown = new Error("override exploded");
    app.setOnError(() => {
      throw overrideThrown;
    });
    mapHandler(app, "GET", "/boom", () => {
      throw thrown;
    });

    const res = await app.request("/boom");
    expect({ status: res.status, body: await res.text(), records }).toStrictEqual({
      status: 500,
      body: renderErrorPage("An unexpected error occurred."),
      records: [
        { level: "error", message: "Unhandled error", data: { thrown: serializeError(thrown) } },
        { level: "error", message: "onError override threw", data: { thrown: serializeError(overrideThrown), original: serializeError(thrown) } },
      ],
    });
  });
});

describe("Forge — the error detail its fallback 500 discloses", () => {
  it("hides the message by default, in a build not armed for development", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("connection refused");
    });

    const res = await app.request("/boom");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(renderErrorPage("An unexpected error occurred."));
  });
});

describe("Forge.request", () => {
  it("resolves a bare path against localhost", async () => {
    const app = new Forge();
    let url = "";
    mapHandler(app, "GET", "/here", (c) => {
      url = c.url.href;
      return new Response("ok");
    });

    await app.request("/here?q=1");
    expect(url).toBe("http://localhost/here?q=1");
  });

  it("keeps an absolute URL as given, so an origin-sensitive guard can be exercised", async () => {
    const app = new Forge();
    let url = "";
    mapHandler(app, "GET", "/here", (c) => {
      url = c.url.href;
      return new Response("ok");
    });

    await app.request("https://example.com/here");
    expect(url).toBe("https://example.com/here");
  });

  it("carries the method, headers and body of the init it is given", async () => {
    const app = new Forge();
    let seen = "";
    mapHandler(app, "POST", "/submit", async (c) => {
      seen = `${c.request.method} ${c.request.headers.get("x-test")} ${await c.request.text()}`;
      return new Response("ok");
    });

    await app.request("/submit", { method: "POST", headers: { "x-test": "yes" }, body: "name=Ada" });
    expect(seen).toBe("POST yes name=Ada");
  });

  it("defaults env to an empty object", async () => {
    const app = new Forge();
    let seenEnv: unknown;
    mapHandler(app, "GET", "/", (c) => {
      seenEnv = (c as AppContext).env;
      return new Response("ok");
    });

    await app.request("/");
    expect(seenEnv).toEqual({});
  });

  it("awaits work a handler deferred with waitUntil before it returns", async () => {
    const app = new Forge();
    const done: string[] = [];
    mapHandler(app, "GET", "/", (c) => {
      (c as AppContext).executionCtx.waitUntil(
        (async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          done.push("deferred");
        })(),
      );
      return new Response("ok");
    });

    await app.request("/");
    expect(done).toEqual(["deferred"]);
  });
});

describe("Forge — the app logger's error-path flush", () => {
  function asyncChannel(records: LogRecord[]): LogChannel {
    return {
      write: async (record) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        records.push(record);
      },
    };
  }

  function appOverAsyncChannel(records: LogRecord[]): Forge {
    return new Forge(createLogger("app", { channels: [asyncChannel(records)] }));
  }

  it("defers a flush covering its own unhandled-error record", async () => {
    const records: LogRecord[] = [];
    const app = appOverAsyncChannel(records);
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });
    const collected = collectExecutionContext();

    const res = await app.fetch(new Request("http://test/boom"), {}, collected.executionCtx);
    await collected.drain();

    expect(res.status).toBe(500);
    expect(records.map((r) => r.message)).toStrictEqual(["Unhandled error"]);
    expect((records[0]!.data as { thrown: { detail: string } }).thrown.detail).toBe("handler exploded");
  });

  it("covers the onError-override record on the same flush", async () => {
    const records: LogRecord[] = [];
    const app = appOverAsyncChannel(records);
    app.setOnError(() => {
      throw new Error("override exploded");
    });
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });
    const collected = collectExecutionContext();

    const res = await app.fetch(new Request("http://test/boom"), {}, collected.executionCtx);
    await collected.drain();

    expect(res.status).toBe(500);
    expect(records.map((r) => r.message)).toStrictEqual(["Unhandled error", "onError override threw"]);
  });

  it("defers a flush covering the Unhandled error record when the override's Response is served", async () => {
    const records: LogRecord[] = [];
    const app = appOverAsyncChannel(records);
    app.setOnError(() => new Response("override page", { status: 503 }));
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });
    const collected = collectExecutionContext();

    const res = await app.fetch(new Request("http://test/boom"), {}, collected.executionCtx);
    const deferred = collected.pending.length;
    await collected.drain();

    expect({ status: res.status, deferred, messages: records.map((r) => r.message) }).toStrictEqual({
      status: 503,
      deferred: 1,
      messages: ["Unhandled error"],
    });
  });

  it("covers the out-of-chain throw, where the app logger holds the only record", async () => {
    const records: LogRecord[] = [];
    const app = appOverAsyncChannel(records);
    registerConfig(app, {
      get: () => {
        throw new Error("config exploded");
      },
    });
    mapHandler(app, "GET", "/", () => new Response("ok"));
    const collected = collectExecutionContext();

    const res = await app.fetch(new Request("http://test/"), {}, collected.executionCtx);
    await collected.drain();

    expect(res.status).toBe(500);
    expect(records.map((r) => r.message)).toStrictEqual(["Unhandled error"]);
  });
});

describe("Forge — an abort mid-request", () => {
  it("answers 499 with no record when the client disconnects while a handler is still running", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    const controller = new AbortController();
    mapHandler(app, "GET", "/slow", (c) => untilAborted(c.request.signal));

    const pending = app.fetch(new Request("http://test/slow", { signal: controller.signal }), {}, ctx());
    controller.abort();
    const res = await pending;

    expect(res.status).toBe(499);
    expect(res.body).toBe(null);
    expect(records).toEqual([]);
  });

  it("waits for a handler that ignores the abort, then answers 499 with no record and drops its response", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    const controller = new AbortController();
    const work = Promise.withResolvers<Response>();
    mapHandler(app, "GET", "/slow", () => work.promise);

    let settled = false;
    const pending = app.fetch(new Request("http://test/slow", { signal: controller.signal }), {}, ctx()).finally(() => {
      settled = true;
    });
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(settled).toBe(false);

    work.resolve(new Response("late"));
    const res = await pending;
    expect({ status: res.status, body: res.body, records }).toEqual({ status: 499, body: null, records: [] });
  });
});

describe("Forge — a 405 the app answers itself on a path no route matches", () => {
  it.each(["advertise", "notFound"] as const)("is served as given, asked for once, under the %s method-mismatch mode", async (mode) => {
    let asked = 0;
    const app = new Forge();
    app.setMethodMismatch(mode);
    app.setNotFound(() => {
      asked += 1;
      return new Response("read-only host", { status: 405, headers: { allow: "GET" } });
    });
    mapHandler(app, "GET", "/page", () => new Response("page"));

    const res = await app.request("/missing", { method: "POST" });

    expect({ status: res.status, allow: res.headers.get("allow"), body: await res.text(), asked }).toEqual({
      status: 405,
      allow: "GET",
      body: "read-only host",
      asked: 1,
    });
  });
});

describe("Forge — the matcher resource budget", () => {
  // Over forge's 4096-byte ceiling, under route-pattern's own 64 KiB default.
  const oversized = `/${"a".repeat(5000)}`;

  function refusal(attempt: () => void): MatcherResourceErrorDetails | null {
    try {
      attempt();
      return null;
    } catch (error) {
      if (error instanceof MatcherResourceError) return error.details;
      throw error;
    }
  }

  it("refuses an oversized route pattern at registration", () => {
    const app = new Forge();
    expect(refusal(() => mapHandler(app, "GET", oversized, () => new Response("ok")))).toMatchObject({ limit: "maxPatternSize", maximum: 4096 });
  });

  it("refuses an oversized single guard path at registration", () => {
    const app = new Forge();
    expect(refusal(() => app.use(oversized, (_c, next) => next()))).toMatchObject({ limit: "maxPatternSize", maximum: 4096 });
  });

  it("refuses an oversized path among several guard paths at registration", () => {
    const app = new Forge();
    expect(refusal(() => app.use(["/ok", oversized], (_c, next) => next()))).toMatchObject({ limit: "maxPatternSize", maximum: 4096 });
  });

  it("throws mid-match on a URL that costs more than the match-work budget", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/things/:id", () => new Response("ok"));
    let details: MatcherResourceErrorDetails | null = null;
    app.setOnError((error) => {
      if (error instanceof MatcherResourceError) details = error.details;
      return new Response("handled", { status: 503 });
    });

    await app.request(`/${"b".repeat(250_000)}`);
    expect(details).toMatchObject({ limit: "maxMatchWork", maximum: 200_000 });
  });

  it("answers the exhausted budget with the error boundary's 500 rather than a crash", async () => {
    const app = new Forge(capturingLogger([]));
    mapHandler(app, "GET", "/things/:id", () => new Response("ok"));
    expect((await app.request(`/${"b".repeat(250_000)}`)).status).toBe(500);
  });

  it("leaves a 32 KiB URL matched against 500 routes inside the budget", async () => {
    const app = new Forge();
    for (let route = 0; route < 500; route++) mapHandler(app, "GET", `/route-${route}/:id`, () => new Response("ok"));
    let refused: unknown;
    app.setOnError((error) => {
      refused = error;
      return new Response("handled", { status: 503 });
    });

    const res = await app.request(`/route-0/${"c".repeat(32 * 1024)}`);
    expect({ status: res.status, refused }).toEqual({ status: 200, refused: undefined });
  });
});

describe("Forge — a cookie-setting response is never shared-cacheable", () => {
  const writeCookie: Middleware = async (context, next) => {
    const res = await next();
    setPendingHeader(context, "set-cookie", "sid=abc; HttpOnly", { append: true });
    return res;
  };

  const publicPageApp = (withCookie: boolean): Forge => {
    const app = new Forge();
    if (withCookie) app.use("*", writeCookie);
    mapHandler(app, "GET", "/", definePage(get("/"), { cache: { scope: "public", maxAge: 60 }, view: () => new Response("ok") }));
    return app;
  };

  it("rewrites an explicit public page to private when its session writes a cookie", async () => {
    const res = await publicPageApp(true).request("/");
    expect(res.headers.getSetCookie()).toEqual(["sid=abc; HttpOnly"]);
    expect(res.headers.get("cache-control")).toBe("private, max-age=60");
  });

  it("leaves the same public page public when no cookie is written", async () => {
    const res = await publicPageApp(false).request("/");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("rewrites a handler's own public Cache-Control beside its own Set-Cookie", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", () => new Response("ok", { headers: { "cache-control": "public, max-age=300", "set-cookie": "a=1" } }));
    const res = await app.request("/");
    expect(res.headers.get("cache-control")).toBe("private, max-age=300");
  });

  // `s-maxage` alone makes a response storable by a shared cache (RFC 9111 §5.2.2.10), so it is as
  // shared-cacheable as `public` and is dropped with it.
  for (const { name, cacheControl, setCookie, expected } of [
    { name: "an s-maxage beside a Set-Cookie", cacheControl: "max-age=60, s-maxage=600", setCookie: "a=1", expected: "private, max-age=60" },
    { name: "an s-maxage alone beside a Set-Cookie", cacheControl: "s-maxage=600", setCookie: "a=1", expected: "private" },
    {
      name: "public and s-maxage together beside a Set-Cookie",
      cacheControl: "public, max-age=60, s-maxage=600",
      setCookie: "a=1",
      expected: "private, max-age=60",
    },
    {
      name: "an s-maxage with no Set-Cookie, left as it is",
      cacheControl: "max-age=60, s-maxage=600",
      setCookie: undefined,
      expected: "max-age=60, s-maxage=600",
    },
    {
      name: "a private directive beside a Set-Cookie, left as it is",
      cacheControl: "private, max-age=60",
      setCookie: "a=1",
      expected: "private, max-age=60",
    },
    { name: "a bare max-age beside a Set-Cookie", cacheControl: "max-age=60", setCookie: "a=1", expected: "private, max-age=60" },
    {
      name: "a max-age after another directive beside a Set-Cookie",
      cacheControl: "must-revalidate, max-age=60",
      setCookie: "a=1",
      expected: "private, max-age=60, must-revalidate",
    },
    {
      name: "a no-store beside a Set-Cookie, left as it is",
      cacheControl: "no-store, max-age=0",
      setCookie: "a=1",
      expected: "no-store, max-age=0",
    },
    { name: "a bare max-age with no Set-Cookie, left as it is", cacheControl: "max-age=60", setCookie: undefined, expected: "max-age=60" },
  ]) {
    it(`answers ${name}`, async () => {
      const app = new Forge();
      const headers: Record<string, string> = { "cache-control": cacheControl, ...(setCookie === undefined ? {} : { "set-cookie": setCookie }) };
      mapHandler(app, "GET", "/", () => new Response("ok", { headers }));
      const res = await app.request("/");
      expect({ cacheControl: res.headers.get("cache-control"), setCookie: res.headers.getSetCookie() }).toEqual({
        cacheControl: expected,
        setCookie: setCookie === undefined ? [] : [setCookie],
      });
    });
  }

  it("answers an Expires with no Cache-Control beside a Set-Cookie as private", async () => {
    const app = new Forge();
    const headers = { expires: "Wed, 21 Oct 2099 07:28:00 GMT", "set-cookie": "a=1" };
    mapHandler(app, "GET", "/", () => new Response("ok", { headers }));
    expect((await app.request("/")).headers.get("cache-control")).toBe("private");
  });

  it.each(["no-store", "max-age=600"])("answers private in place of a lone CDN-Cache-Control: %s beside a Set-Cookie", async (value) => {
    const app = new Forge();
    mapHandler(app, "GET", "/", () => new Response("ok", { headers: { "cdn-cache-control": value, "set-cookie": "a=1" } }));
    const { headers } = await app.request("/");
    expect([headers.get("cdn-cache-control"), headers.get("cache-control")]).toEqual([null, "private"]);
  });

  it.each(["cdn-cache-control", "cloudflare-cdn-cache-control", "surrogate-control"])(
    "drops %s beside a Set-Cookie, whatever Cache-Control says, and keeps it without one",
    async (name) => {
      const app = new Forge();
      const headers = { [name]: "max-age=600", "cache-control": "private, max-age=60" };
      mapHandler(app, "GET", "/cookie", () => new Response("ok", { headers: { ...headers, "set-cookie": "a=1" } }));
      mapHandler(app, "GET", "/plain", () => new Response("ok", { headers }));
      const [cookie, plain] = [await app.request("/cookie"), await app.request("/plain")];
      expect([cookie.headers.get(name), cookie.headers.get("cache-control"), plain.headers.get(name)]).toEqual([
        null,
        "private, max-age=60",
        "max-age=600",
      ]);
    },
  );
});

describe("Forge — the matched route pattern", () => {
  it("stamps the full source of a route declared under a base", async () => {
    const app = new Forge();
    const routes = createRoutes("/n", { show: new Route("GET", "/:nb") });
    app.map(routes, createController(routes, { actions: { show: (c) => new Response(matchedRoutePattern.getOptional(c) ?? "unstamped") } }));

    const res = await app.fetch(new Request("http://test/n/abc"), {}, ctx());

    expect(await res.text()).toBe("/n/:nb");
  });

  it("stamps each action's own pattern when a controller's middleware is shared by every action", async () => {
    const app = new Forge();
    const routes = createRoutes({ show: new Route("GET", "/n/:nb"), edit: new Route("GET", "/n/:nb/edit") });
    const shared: Middleware = (_c, next) => next();
    const echoPattern = (c: Parameters<typeof matchedRoutePattern.getOptional>[0]) =>
      new Response(matchedRoutePattern.getOptional(c) ?? "unstamped");
    app.map(routes, createController(routes, { middleware: [shared], actions: { show: echoPattern, edit: echoPattern } }));

    const show = await app.fetch(new Request("http://test/n/abc"), {}, ctx());
    const edit = await app.fetch(new Request("http://test/n/abc/edit"), {}, ctx());

    expect([await show.text(), await edit.text()]).toStrictEqual(["/n/:nb", "/n/:nb/edit"]);
  });

  it("still answers 499 when the client disconnects while a stamped route's handler runs", async () => {
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    const controller = new AbortController();
    let stamped: string | undefined;
    let entered!: () => void;
    const handlerEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    mapHandler(app, "GET", "/n/:nb", (c) => {
      stamped = matchedRoutePattern.getOptional(c);
      entered();
      return untilAborted(c.request.signal);
    });

    const pending = app.fetch(new Request("http://test/n/abc", { signal: controller.signal }), {}, ctx());
    await handlerEntered;
    controller.abort();
    const res = await pending;

    expect(stamped).toBe("/n/:nb");
    expect(res.status).toBe(499);
    expect(res.body).toBe(null);
    expect(records).toEqual([]);
  });

  it("leaves the route's response as the handler built it", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/n/:nb", () => new Response("made", { status: 201, headers: { "x-probe": "kept" } }));

    const res = await app.fetch(new Request("http://test/n/abc"), {}, ctx());

    expect(res.status).toBe(201);
    expect(res.headers.get("x-probe")).toBe("kept");
    expect(await res.text()).toBe("made");
  });
});

describe("Forge — the matched route pattern, resolved before app.use middleware", () => {
  function recordingGuard(seen: (string | undefined)[]): Middleware {
    return (c, next) => {
      seen.push(matchedRoutePattern.getOptional(c));
      return next();
    };
  }

  it("is readable in an app.use middleware before it calls next()", async () => {
    const seen: (string | undefined)[] = [];
    const app = new Forge();
    app.use("*", recordingGuard(seen));
    mapHandler(app, "GET", "/n/:nb", () => new Response("ok"));

    const res = await app.request("/n/abc");

    expect({ status: res.status, seen }).toStrictEqual({ status: 200, seen: ["/n/:nb"] });
  });

  const dispatchCases: { name: string; routes: ["GET" | "POST" | "ANY", string][]; method: string; path: string; expected: string }[] = [
    {
      name: "a literal route over a param route registered before it",
      routes: [
        ["GET", "/n/:nb"],
        ["GET", "/n/new"],
      ],
      method: "GET",
      path: "/n/new",
      expected: "/n/new",
    },
    {
      name: "an ANY route on POST when the more specific match is a GET route",
      routes: [
        ["GET", "/n/new"],
        ["ANY", "/n/:nb"],
      ],
      method: "POST",
      path: "/n/new",
      expected: "/n/:nb",
    },
    {
      name: "HEAD resolving to the GET route when the more specific match is a POST route",
      routes: [
        ["POST", "/n/new"],
        ["GET", "/n/:nb"],
      ],
      method: "HEAD",
      path: "/n/new",
      expected: "/n/:nb",
    },
  ];

  for (const { name, routes, method, path, expected } of dispatchCases) {
    it(`names the route dispatch then runs: ${name}`, async () => {
      const seen: (string | undefined)[] = [];
      const dispatched: string[] = [];
      const app = new Forge();
      app.use("*", recordingGuard(seen));
      for (const [routeMethod, pattern] of routes) {
        mapHandler(app, routeMethod, pattern, () => {
          dispatched.push(`${routeMethod} ${pattern}`);
          return new Response("ok");
        });
      }

      const res = await app.request(path, { method });

      const route = routes.find(([, pattern]) => pattern === expected)!;
      expect({ status: res.status, seen, dispatched }).toStrictEqual({ status: 200, seen: [expected], dispatched: [`${route[0]} ${route[1]}`] });
    });
  }

  it("leaves the pattern unset on a 404", async () => {
    const seen: (string | undefined)[] = [];
    const app = new Forge();
    app.use("*", recordingGuard(seen));
    mapHandler(app, "GET", "/n/:nb", () => new Response("ok"));

    const res = await app.request("/elsewhere");

    expect({ status: res.status, seen }).toStrictEqual({ status: 404, seen: [undefined] });
  });

  it("leaves the pattern unset on an advertised 405, though the path matches another method's route", async () => {
    const seen: (string | undefined)[] = [];
    const app = new Forge();
    app.setMethodMismatch("advertise");
    app.use("*", recordingGuard(seen));
    mapHandler(app, "GET", "/n/:nb", () => new Response("ok"));

    const res = await app.request("/n/abc", { method: "DELETE" });

    expect({ status: res.status, seen }).toStrictEqual({ status: 405, seen: [undefined] });
  });

  it("resolves a route mapped after the first fetch on the next request", async () => {
    const seen: (string | undefined)[] = [];
    const app = new Forge();
    app.use("*", recordingGuard(seen));
    mapHandler(app, "GET", "/early", () => new Response("early"));
    const first = await app.request("/early");
    mapHandler(app, "GET", "/late/:id", () => new Response("late"));

    const second = await app.request("/late/1");

    expect({ statuses: [first.status, second.status], body: await second.text(), seen }).toStrictEqual({
      statuses: [200, 200],
      body: "late",
      seen: ["/early", "/late/:id"],
    });
  });

  it("answers an exhausted match budget with 500, the pattern unset for guards and the rate-limit key", async () => {
    const records: LogRecord[] = [];
    const channel: LogChannel = { write: (r) => void records.push(r) };
    const seen: (string | undefined)[] = [];
    const keys: string[] = [];
    const app = new Forge<{ LIMITER: RateLimit }>(capturingLogger([]));
    app.use("*", createRequestLogger({ channels: () => [channel] }));
    app.use("*", (context, next) => (cfHeadersTrustedCtx.set(context, true), next()));
    app.use("*", createRateLimiter<{ LIMITER: RateLimit }>({ binding: "LIMITER", keySuffix: deriveRouteKeySuffix }));
    app.use("*", recordingGuard(seen));
    mapHandler(app, "GET", "/things/:id", () => new Response("ok"));
    const counter: RateLimit = {
      limit: async ({ key }) => {
        keys.push(key);
        return { success: true };
      },
    };

    const res = await app.request(`/${"b".repeat(250_000)}`, { headers: { "CF-Connecting-IP": "198.51.100.4" } }, { LIMITER: counter });

    expect({ status: res.status, seen, keys, log: records.map((r) => ({ message: r.message, status: r.data?.status })) }).toStrictEqual({
      status: 500,
      seen: [undefined],
      keys: ["198.51.100.4:<unmatched>"],
      log: [
        { message: "Unhandled error", status: undefined },
        { message: "request.completed", status: 500 },
      ],
    });
  });
});

describe("Forge — a context.url rewritten after route resolution", () => {
  function spyMatchAll() {
    return spyOn(Object.getPrototypeOf(createMultiMatcher()) as { matchAll: () => unknown }, "matchAll");
  }

  function rewriting(rewrite: (c: Parameters<Middleware>[0]) => void): Middleware {
    return (c, next) => {
      rewrite(c);
      return next();
    };
  }

  function adminApp(rewrite: (c: Parameters<Middleware>[0]) => void) {
    const ran: string[] = [];
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    app.setMethodMismatch("advertise");
    app.use("*", rewriting(rewrite));
    app.use("/admin/*", probe("admin guard", ran));
    mapHandler(app, "GET", "/admin/x", () => (ran.push("GET /admin/x"), new Response("admin")));
    mapHandler(app, "GET", "/x", () => (ran.push("GET /x"), new Response("public")));
    mapHandler(app, "POST", "/post-only", () => (ran.push("POST /post-only"), new Response("post")));
    mapHandler(app, "GET", "/s", () => (ran.push("GET /s"), new Response("plain")));
    mapHandler(app, "GET", "/s?mode=b", () => (ran.push("GET /s?mode=b"), new Response("mode b")));
    return { app, ran, records };
  }

  async function refusal(path: string, rewrite: (c: Parameters<Middleware>[0]) => void) {
    const { app, ran, records } = adminApp(rewrite);
    const res = await app.request(path);
    const logged = records.map((r) => ({ message: r.message, detail: (r.data?.["thrown"] as { detail?: string } | undefined)?.detail }));
    return { status: res.status, ran, logged };
  }

  const refusalMessage =
    "Forge: context.url changed after route resolution — it is read-only once forge has the request. Rewrite the URL in the Worker's fetch export and pass app.fetch a rebuilt Request.";

  const refused = { status: 500, ran: [], logged: [{ message: "Unhandled error", detail: refusalMessage }] };

  async function serve(setup: (app: Forge, ran: string[]) => void, path: string, init?: RequestInit) {
    const ran: string[] = [];
    const records: Partial<LogRecord>[] = [];
    const app = new Forge(capturingLogger(records));
    setup(app, ran);
    const res = await app.request(path, init);
    const logged = records.map((r) => ({ message: r.message, detail: (r.data?.["thrown"] as { detail?: string } | undefined)?.detail }));
    return { status: res.status, body: await res.text(), ran, logged, records };
  }

  const toX = rewriting((c) => void (c.url.pathname = "/x"));
  const reassignToX = rewriting((c) => void (c.url = new URL("/x", c.url)));

  function adminAndPublic(app: Forge, ran: string[]): void {
    mapHandler(app, "GET", "/admin/x", () => (ran.push("GET /admin/x"), new Response("admin")));
    mapHandler(app, "GET", "/x", () => (ran.push("GET /x"), new Response("public")));
  }

  const refusedAnswer = (ran: string[] = []) => ({
    status: 500,
    body: renderErrorPage("An unexpected error occurred."),
    ran,
    logged: [{ message: "Unhandled error", detail: refusalMessage }],
  });

  const outcome = ({ records: _records, ...rest }: Awaited<ReturnType<typeof serve>>) => rest;

  it("refuses a prefix strip made in place, running neither the guard nor a handler", async () => {
    expect(await refusal("/admin/x", (c) => void (c.url.pathname = "/x"))).toStrictEqual(refused);
  });

  it("refuses a prefix strip made by reassigning context.url, running neither the guard nor a handler", async () => {
    expect(await refusal("/admin/x", (c) => void (c.url = new URL("/x", c.url)))).toStrictEqual(refused);
  });

  it("refuses a rewrite onto a path no route serves, rather than answering 404", async () => {
    expect(await refusal("/x", (c) => void (c.url.pathname = "/missing"))).toStrictEqual(refused);
  });

  it("refuses a rewrite onto another method's path, rather than advertising its methods", async () => {
    expect(await refusal("/x", (c) => void (c.url.pathname = "/post-only"))).toStrictEqual(refused);
  });

  it("refuses a query-only rewrite", async () => {
    expect(await refusal("/s", (c) => void (c.url.search = "?mode=b"))).toStrictEqual(refused);
  });

  it("refuses a fragment-only rewrite", async () => {
    expect(await refusal("/s", (c) => void (c.url.hash = "#frag"))).toStrictEqual(refused);
  });

  it("refuses a reassignment to an equal URL", async () => {
    expect(await refusal("/x", (c) => void (c.url = new URL(c.url.href)))).toStrictEqual(refused);
  });

  it("matches an unrewritten URL once across resolution and dispatch", async () => {
    const { app, ran } = adminApp(() => {});
    await app.request("/admin/x");
    ran.length = 0;

    const matchAll = spyMatchAll();
    try {
      const res = await app.request("/admin/x");
      expect({ status: res.status, body: await res.text(), ran, matchAll: matchAll.mock.calls.length }).toStrictEqual({
        status: 200,
        body: "admin",
        ran: ["admin guard", "GET /admin/x"],
        matchAll: 1,
      });
    } finally {
      matchAll.mockRestore();
    }
  });

  it.each([
    { where: "an /admin/*-scoped middleware, in place", setup: (app: Forge) => app.use("/admin/*", toX), ran: [] },
    { where: "an /admin/*-scoped middleware, by reassignment", setup: (app: Forge) => app.use("/admin/*", reassignToX), ran: [] },
    {
      where: "a guard group's chain, in place",
      setup: (app: Forge, ran: string[]) => app.use(["/admin/*", "/ops/*"], probe("group guard", ran), toX),
      ran: ["group guard"],
    },
    {
      where: "a guard group's chain, by reassignment",
      setup: (app: Forge, ran: string[]) => app.use(["/admin/*", "/ops/*"], probe("group guard", ran), reassignToX),
      ran: ["group guard"],
    },
  ])("refuses a prefix strip made in $where before any handler runs", async ({ setup, ran }) => {
    const answer = await serve((app, r) => (setup(app, r), adminAndPublic(app, r)), "/admin/x");
    expect(outcome(answer)).toStrictEqual(refusedAnswer([...ran]));
  });

  it.each([
    { how: "in place", rewrite: toX },
    { how: "by reassignment", rewrite: reassignToX },
  ])("refuses a prefix strip made $how in a route's own middleware before its handler runs", async ({ rewrite }) => {
    const answer = await serve((app, ran) => {
      mapHandler(app, "GET", "/admin/x", {
        middleware: [probe("route middleware", ran), rewrite, probe("later route middleware", ran)],
        handler: () => (ran.push("GET /admin/x"), new Response("admin")),
      });
      mapHandler(app, "GET", "/x", () => (ran.push("GET /x"), new Response("public")));
    }, "/admin/x");
    expect(outcome(answer)).toStrictEqual(refusedAnswer(["route middleware"]));
  });

  it.each([
    { how: "in place", rewrite: toX },
    { how: "by reassignment", rewrite: reassignToX },
  ])("refuses a prefix strip made $how in the last middleware of a route before its handler runs", async ({ rewrite }) => {
    const answer = await serve((app, ran) => {
      mapHandler(app, "GET", "/admin/x", { middleware: [rewrite], handler: () => (ran.push("GET /admin/x"), new Response("admin")) });
      mapHandler(app, "GET", "/x", () => (ran.push("GET /x"), new Response("public")));
    }, "/admin/x");
    expect(outcome(answer)).toStrictEqual(refusedAnswer());
  });

  it.each([
    { how: "in place", rewrite: toX },
    { how: "by reassignment", rewrite: reassignToX },
  ])("refuses a prefix strip made $how before a guard on every path runs", async ({ rewrite }) => {
    const answer = await serve((app, ran) => {
      app.use("*", rewrite);
      app.use("*", probe("every-path guard", ran));
      adminAndPublic(app, ran);
    }, "/admin/x");
    expect(outcome(answer)).toStrictEqual(refusedAnswer());
  });

  it("refuses a rewrite restored in place before the skipped guard or the handler runs", async () => {
    const answer = await serve((app, ran) => {
      app.use("*", toX);
      app.use("/admin/*", probe("admin guard", ran));
      app.use(
        "*",
        rewriting((c) => void (c.url.pathname = "/admin/x")),
      );
      adminAndPublic(app, ran);
    }, "/admin/x");
    expect(outcome(answer)).toStrictEqual(refusedAnswer());
  });

  it("refuses a rewrite restored by reassigning the original URL object before the skipped guard or the handler runs", async () => {
    const originals = new WeakMap<object, URL>();
    const answer = await serve((app, ran) => {
      app.use(
        "*",
        rewriting((c) => {
          originals.set(c, c.url);
          c.url = new URL("/x", c.url);
        }),
      );
      app.use("/admin/*", probe("admin guard", ran));
      app.use(
        "*",
        rewriting((c) => void (c.url = originals.get(c) ?? c.url)),
      );
      adminAndPublic(app, ran);
    }, "/admin/x");
    expect(outcome(answer)).toStrictEqual(refusedAnswer());
  });

  it("refuses a rewritten HEAD request with a bodiless 500", async () => {
    const answer = await serve((app, ran) => (app.use("*", toX), adminAndPublic(app, ran)), "/admin/x", { method: "HEAD" });
    expect(outcome(answer)).toStrictEqual({ ...refusedAnswer(), body: "" });
  });

  const REWRITTEN = "http://localhost/orders/rewritten-secret?token=rewritten-secret";
  const leakedBy = (records: Partial<LogRecord>[]) => JSON.stringify(records).match(/secret/g);

  it.each([
    { how: "in place", rewrite: (c: Parameters<Middleware>[0]) => void (c.url.href = REWRITTEN) },
    { how: "by reassignment", rewrite: (c: Parameters<Middleware>[0]) => void (c.url = new URL(REWRITTEN)) },
  ])("names neither path nor query in a refusal made $how", async ({ rewrite }) => {
    const answer = await serve((app) => app.use("*", rewriting(rewrite)), "/orders/original-secret?token=original-secret");
    expect({ ...outcome(answer), leaked: leakedBy(answer.records) }).toStrictEqual({ ...refusedAnswer(), leaked: null });
  });

  it("names neither path when the URL changes between the check and the match", async () => {
    const answer = await serve((app, ran) => {
      mapHandler(app, "GET", "/orders/:id", (c) => {
        ran.push("GET /orders/:id");
        const original = c.url.href;
        let reads = 0;
        Object.defineProperty(c.url, "href", { get: () => (reads++ === 0 ? original : REWRITTEN) });
        return new Response("handler's own 405", { status: 405 });
      });
    }, "/orders/original-secret");
    expect({ ...outcome(answer), leaked: leakedBy(answer.records) }).toStrictEqual({ ...refusedAnswer(["GET /orders/:id"]), leaked: null });
  });

  it.each(["advertise", "notFound"] as const)(
    "answers 500 when a handler rewrites context.url in place and returns a 405, under the %s method-mismatch mode",
    async (mode) => {
      const answer = await serve((app, ran) => {
        app.setMethodMismatch(mode);
        mapHandler(app, "GET", "/x", (c) => {
          ran.push("GET /x");
          c.url.pathname = "/post-only";
          return new Response("handler's own 405", { status: 405 });
        });
        mapHandler(app, "POST", "/post-only", () => (ran.push("POST /post-only"), new Response("post")));
      }, "/x");
      expect(outcome(answer)).toStrictEqual(refusedAnswer(["GET /x"]));
    },
  );

  it.each(["advertise", "notFound"] as const)(
    "answers 500 when a handler reassigns context.url and returns a 405, under the %s method-mismatch mode",
    async (mode) => {
      const answer = await serve((app, ran) => {
        app.setMethodMismatch(mode);
        mapHandler(app, "GET", "/x", (c) => {
          ran.push("GET /x");
          c.url = new URL("/post-only", c.url);
          return new Response("handler's own 405", { status: 405 });
        });
        mapHandler(app, "POST", "/post-only", () => (ran.push("POST /post-only"), new Response("post")));
      }, "/x");
      expect(outcome(answer)).toStrictEqual(refusedAnswer(["GET /x"]));
    },
  );

  describe("a middleware that only reads context.url", () => {
    const reader =
      (ran: string[]): Middleware =>
      (c, next) => {
        ran.push(`read ${c.url.href} q=${c.url.searchParams.get("q")}`);
        return next();
      };

    function readingApp(mode: "advertise" | "notFound") {
      return (app: Forge, ran: string[]) => {
        app.setMethodMismatch(mode);
        app.use("*", reader(ran));
        adminAndPublic(app, ran);
      };
    }

    it.each([
      {
        name: "serves a GET",
        mode: "advertise" as const,
        path: "/x?q=1",
        init: undefined,
        expected: { status: 200, body: "public", ran: ["read http://localhost/x?q=1 q=1", "GET /x"] },
      },
      {
        name: "serves a HEAD without a body",
        mode: "advertise" as const,
        path: "/x?q=1",
        init: { method: "HEAD" },
        expected: { status: 200, body: "", ran: ["read http://localhost/x?q=1 q=1", "GET /x"] },
      },
      {
        name: "advertises a method mismatch as 405",
        mode: "advertise" as const,
        path: "/x?q=1",
        init: { method: "POST" },
        expected: { status: 405, body: "Method Not Allowed", ran: ["read http://localhost/x?q=1 q=1"] },
      },
      {
        name: "hides a method mismatch behind 404",
        mode: "notFound" as const,
        path: "/x?q=1",
        init: { method: "POST" },
        expected: { status: 404, body: "Not Found", ran: ["read http://localhost/x?q=1 q=1"] },
      },
      {
        name: "answers an unmatched path with 404",
        mode: "advertise" as const,
        path: "/missing?q=1",
        init: undefined,
        expected: { status: 404, body: "Not Found", ran: ["read http://localhost/missing?q=1 q=1"] },
      },
    ])("$name", async ({ mode, path, init, expected }) => {
      const answer = await serve(readingApp(mode), path, init);
      expect(outcome(answer)).toStrictEqual({ ...expected, logged: [] });
    });

    it("advertises GET and HEAD on the 405 it answers", async () => {
      const app = new Forge();
      readingApp("advertise")(app, []);
      expect((await app.request("/x", { method: "POST" })).headers.get("allow")).toBe("GET, HEAD");
    });
  });

  describe("a URL over the match-work budget", () => {
    const overBudget = `/${"b".repeat(250_000)}`;

    async function budgetRefusal(middleware: Middleware) {
      const ran: string[] = [];
      let seen: unknown;
      const app = new Forge(capturingLogger([]));
      app.use("*", middleware);
      mapHandler(app, "GET", "/things/:id", () => (ran.push("GET /things/:id"), new Response("thing")));
      mapHandler(app, "GET", "/x", () => (ran.push("GET /x"), new Response("public")));
      app.setOnError((error) => {
        seen = error;
        return new Response("handled", { status: 503 });
      });
      const res = await app.request(overBudget);
      return { status: res.status, ran, seen };
    }

    it("still reaches onError as the matcher's own refusal when a middleware only reads the URL", async () => {
      const { seen, ...rest } = await budgetRefusal(reading());
      expect({ ...rest, limit: seen instanceof MatcherResourceError ? seen.details.limit : seen }).toStrictEqual({
        status: 503,
        ran: [],
        limit: "maxMatchWork",
      });
    });

    it("refuses a rewrite onto a matchable path rather than serving it", async () => {
      const { seen, ...rest } = await budgetRefusal(toX);
      expect({ ...rest, message: seen instanceof Error && !(seen instanceof MatcherResourceError) ? seen.message : seen }).toStrictEqual({
        status: 503,
        ran: [],
        message: refusalMessage,
      });
    });

    function reading(): Middleware {
      return (c, next) => (void c.url.pathname, next());
    }
  });

  it("keeps each concurrent request's resolution to itself, and a refused one leaves none behind", async () => {
    const ran: string[] = [];
    const app = new Forge(capturingLogger([]));
    let entered = 0;
    let release!: () => void;
    const bothEntered = new Promise<void>((resolve) => (release = resolve));
    app.use("*", async (c, next) => {
      if (++entered === 2) release();
      await bothEntered;
      if (c.request.headers.has("x-rewrite")) c.url.pathname = "/x";
      return next();
    });
    adminAndPublic(app, ran);

    const [plain, rewritten] = await Promise.all([app.request("/admin/x"), app.request("/admin/x", { headers: { "x-rewrite": "1" } })]);
    const after = await app.request("/admin/x");
    expect({
      plain: [plain.status, await plain.text()],
      rewritten: rewritten.status,
      after: [after.status, await after.text()],
      ran,
    }).toStrictEqual({ plain: [200, "admin"], rewritten: 500, after: [200, "admin"], ran: ["GET /admin/x", "GET /admin/x"] });
  });
});

describe("Forge — a Vary the pending headers extend", () => {
  it("keeps createCors()'s Origin beside the htmx headers isPartial read, for the fragment and the page", async () => {
    const app = new Forge();
    app.use("/x", createCors({ origins: ["https://a.example"] }));
    mapHandler(app, "GET", "/x", (c) => new Response(isPartial(c) ? "frag" : "page"));

    const fragment = await app.request("/x", { headers: { Origin: "https://a.example", "HX-Request": "true", "HX-Request-Type": "partial" } });
    const page = await app.request("/x", { headers: { Origin: "https://a.example" } });
    expect([
      { body: await fragment.text(), vary: fragment.headers.get("vary") },
      { body: await page.text(), vary: page.headers.get("vary") },
    ]).toEqual([
      { body: "frag", vary: "Origin, HX-Request, HX-Request-Type" },
      { body: "page", vary: "Origin, HX-Request, HX-Request-Type" },
    ]);
  });

  it("keeps createCors()'s Origin and names each htmx header once when every accessor is asked", async () => {
    const app = new Forge();
    app.use("/x", createCors({ origins: ["https://a.example"] }));
    mapHandler(app, "GET", "/x", (c) => Response.json([isHxRequest(c), isPartial(c), readHxRequest(c)]));

    const res = await app.request("/x", { headers: { Origin: "https://a.example", "HX-Request": "true" } });
    expect(res.headers.get("vary")).toBe("Origin, HX-Request, HX-Request-Type, HX-Boosted, HX-Source, HX-Target, HX-Current-URL");
  });

  it("names a header the response varies on in lower case once beside the queued one", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => new Response(isHxRequest(c) ? "frag" : "page", { headers: { vary: "hx-request" } }));

    const res = await app.request("/", { headers: { "HX-Request": "true" } });
    expect(res.headers.get("vary")).toBe("hx-request");
  });

  it("names a header the response already varies on once", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => new Response(isPartial(c) ? "frag" : "page", { headers: { vary: "HX-Request" } }));

    const res = await app.request("/", { headers: { "HX-Request": "true", "HX-Request-Type": "partial" } });
    expect(res.headers.get("vary")).toBe("HX-Request, HX-Request-Type");
  });

  it("collapses to * when the response already varies on everything", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => new Response(isHxRequest(c) ? "frag" : "page", { headers: { vary: "*" } }));

    const res = await app.request("/", { headers: { "HX-Request": "true" } });
    expect(res.headers.get("vary")).toBe("*");
  });

  it("leaves a response's own Vary byte-identical when no Vary is queued", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => {
      setPendingHeader(c, "x-probe", "1");
      return new Response("page", { headers: { vary: "Origin" } });
    });

    const res = await app.request("/");
    expect({ probe: res.headers.get("x-probe"), vary: res.headers.get("vary") }).toEqual({ probe: "1", vary: "Origin" });
  });
});

describe("Forge — an onError answer it cannot use", () => {
  const shared = (body: BodyInit | null = "app error", init: ResponseInit = { status: 503 }) => new Response(body, init);

  async function twoFailures(onError: () => Response, secured: boolean) {
    const { logger, records } = captureLogs();
    const app = new Forge(logger);
    let calls = 0;
    app.setOnError(() => {
      calls += 1;
      return onError();
    });
    if (secured) app.use("*", createSecurityHeaders());
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });
    const first = await app.fetch(new Request("http://test/boom"), {}, ctx());
    const second = await app.fetch(new Request("http://test/boom"), {}, ctx());
    const answers = [first, second].map(async (res) => ({
      status: res.status,
      own: (await res.text()) === "app error",
      csp: res.headers.has("content-security-policy"),
    }));
    return { answers: await Promise.all(answers), calls, records: records.map((record) => record.message) };
  }

  const own = { status: 503, own: true, csp: true };
  const fallback = { status: 500, own: false, csp: true };
  const refused = ["Unhandled error", "onError override answered no usable Response"];

  for (const secured of [false, true]) {
    describe(secured ? "with createSecurityHeaders" : "with no middleware", () => {
      it("answers its own 500 page for a Response onError has already returned", async () => {
        const once = shared();
        expect(await twoFailures(() => once, secured)).toEqual({ answers: [own, fallback], calls: 2, records: ["Unhandled error", ...refused] });
      });

      it("answers its own 500 page for a second Response over a stream already sent", async () => {
        const { body } = shared();
        expect(await twoFailures(() => shared(body), secured)).toEqual({
          answers: [own, fallback],
          calls: 2,
          records: ["Unhandled error", ...refused],
        });
      });

      it.each([
        ["Response.error()", () => Response.error()],
        ["undefined", () => undefined as unknown as Response],
        ["a value that is no Response", () => "app error" as unknown as Response],
      ])("answers its own 500 page for %s", async (_name, onError) => {
        expect(await twoFailures(onError, secured)).toEqual({ answers: [fallback, fallback], calls: 2, records: [...refused, ...refused] });
      });

      it("keeps answering one bodyless Response returned on every call", async () => {
        const once = shared(null);
        const bodyless = { status: 503, own: false, csp: true };
        expect(await twoFailures(() => once, secured)).toEqual({
          answers: [bodyless, bodyless],
          calls: 2,
          records: ["Unhandled error", "Unhandled error"],
        });
      });
    });
  }

  it("answers its own 500 page for a Response whose body was read", async () => {
    const answers = await twoFailures(() => {
      const read = shared();
      void read.text();
      return read;
    }, false);
    expect(answers.answers).toEqual([fallback, fallback]);
  });
});

describe("Forge — a supplied logger that throws", () => {
  const broken = (part: Partial<Logger>): Logger => ({ ...capturingLogger([]), ...part });
  const fails = (): never => {
    throw new Error("sink down");
  };

  it.each([
    ["error() throws", () => broken({ error: fails }), ["app logger threw", "Unhandled error"]],
    ["flush() rejects", () => broken({ flush: () => Promise.reject(new Error("sink down")) }), ["app logger threw"]],
    ["flush() throws", () => broken({ flush: fails }), ["app logger threw"]],
  ] as const)("still answers the 500 page when its %s, recording on the console", async (_name, logger, messages) => {
    const lines: string[] = [];
    const printed = spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    const app = new Forge(logger());
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });
    const { executionCtx, drain } = collectExecutionContext();
    const res = await app.fetch(new Request("http://test/boom"), {}, executionCtx);
    await drain();
    printed.mockRestore();
    expect([res.status, lines.map((line) => (JSON.parse(line) as LogRecord).message)]).toEqual([500, [...messages]]);
  });

  it("still answers the 500 page when a request logger's child() throws", async () => {
    const printed = spyOn(console, "log").mockImplementation(() => {});
    const app = new Forge();
    app.use("*", (context, next) => {
      requestLog.set(context, broken({ child: fails }));
      return next();
    });
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });
    const res = await app.fetch(new Request("http://test/boom"), {}, ctx());
    printed.mockRestore();
    expect(res.status).toBe(500);
  });
});

describe("Forge — HEAD over an error outside the router", () => {
  it("answers the error page's status and headers with no body", async () => {
    const app = new Forge(capturingLogger([]));
    registerConfig(app, {
      get: () => {
        throw new Error("config exploded");
      },
    });
    const [head, got] = [await app.request("/", { method: "HEAD" }), await app.request("/")];
    expect({ status: head.status, body: head.body, headers: [...head.headers] }).toEqual({ status: 500, body: null, headers: [...got.headers] });
    expect(await got.text()).toBe(renderErrorPage("An unexpected error occurred."));
  });
});

describe("Forge — HEAD over a body that fails to cancel", () => {
  it.each([
    [
      "throws",
      () => {
        throw new Error("cancel failed");
      },
    ],
    ["rejects", () => Promise.reject(new Error("cancel failed"))],
  ])("answers the GET's status and headers when the stream's cancel %s", async (_name, cancel) => {
    const { logger, records } = captureLogs();
    const app = new Forge(logger);
    mapHandler(app, "GET", "/feed", () => new Response(new ReadableStream({ cancel }), { status: 203, headers: { "x-feed": "1" } }));
    const res = await app.fetch(new Request("http://test/feed", { method: "HEAD" }), {}, ctx());
    expect([res.status, res.headers.get("x-feed"), res.body, records]).toEqual([203, "1", null, []]);
  });

  it("answers the GET's status and headers when the body is already locked", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/feed", () => {
      const res = new Response("feed", { status: 203 });
      res.body?.getReader();
      return res;
    });
    expect((await app.fetch(new Request("http://test/feed", { method: "HEAD" }), {}, ctx())).status).toBe(203);
  });
});
