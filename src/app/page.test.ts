import { afterEach, describe, expect, it, mock } from "bun:test";

import { get, post, put, Route } from "@remix-run/fetch-router/routes";

import { requireFreshStepUp } from "../auth/web/guards";
import { importKeyRing } from "../crypto/keyring/ring";
import { CSRF_FIELD_DEFAULT } from "../form/constants";
import { createCsrfToken, createCsrfMintStage } from "../form/csrf";
import { escapeHtml } from "../html/escape";
import { requestLog } from "../logging/request-logger";
import { isPartial } from "../render/htmx/htmx-headers";
import { isHxRequest } from "../render/htmx/hx-request";
import { createRateLimiter } from "../security/rate-limit";
import type { RateLimit } from "../security/types";
import { createFakeExecutionContext } from "../testing/context";
import { createFakeRateLimit } from "../testing/fakes";
import { captureLogs } from "../testing/logs";
import { mapHandler } from "../testing/route";
import type { CapturedLogs, TestAction } from "../testing/types";
import { v } from "../validation/validation";
import { Forge } from "./forge-app";
import { createHandlerFactory } from "./handler-factory";
import { buildGuardChain } from "./middleware-chain";
import type { BotRejection } from "./types";

const { definePage, defineAction } = createHandlerFactory();
const pageRoute = get("/test");
const actionRoute = post("/action");
const anyPageRoute = new Route("ANY", "/test");

function capturedForge(capture?: CapturedLogs): Forge {
  const app = new Forge(capture?.logger);
  if (capture) {
    app.use("*", (context, next) => {
      requestLog.set(context, capture.logger);
      return next();
    });
  }
  return app;
}

function makeApp(handler: TestAction<"/test">, capture?: CapturedLogs) {
  const app = capturedForge(capture);
  mapHandler(app, "GET", "/test", handler);
  return app;
}

const FORM_HEADERS = { "content-type": "application/x-www-form-urlencoded" };

type Requestable = { request(path: string, init: RequestInit): Promise<Response> };

function submit(app: Requestable, body: string, path = "/test"): Promise<Response> {
  return app.request(path, { method: "POST", headers: FORM_HEADERS, body });
}

const TURNSTILE_OPTIONS = { secretKey: () => "test-secret", action: "test" };

const NameSchema = v.strictObject({ name: v.pipe(v.string(), v.minLength(1, "Name required.")) });

function refusal(...fields: readonly string[]): string {
  const items = fields.map((field) => `<li>${field}</li>`).join("");
  return `<div class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-announce-failure="Please correct the following fields."><p>Please correct the following fields.</p><ul class="mt-2 list-disc ps-5">${items}</ul></div>`;
}

const APP_BOUNDARY_500 = "<!DOCTYPE html><html><body><h1>500 Internal Server Error</h1><p>An unexpected error occurred.</p></body></html>";

const ACTION_500_FRAGMENT =
  '<div class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-announce-failure="Something went wrong. Please try again."><p>Something went wrong. Please try again.</p></div>';

describe("definePage", () => {
  it("renders the view with loader data", async () => {
    const app = makeApp(
      definePage(pageRoute, {
        loader: () => ({ message: "hello" }),
        view: (_c, _config, state) => new Response((state.data as { message: string }).message),
      }),
    );

    const res = await app.request("/test");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello");
  });

  it("sets cache-control: no-store when cache is 'no-store'", async () => {
    const app = makeApp(definePage(pageRoute, { cache: "no-store", view: () => new Response("ok") }));

    const res = await app.request("/test");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("defaults an unscoped cache directive to private, not public", async () => {
    const app = makeApp(definePage(pageRoute, { cache: { maxAge: 3600 }, view: () => new Response("ok") }));

    const res = await app.request("/test");
    expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
  });

  it("announces a fractional maxAge in whole seconds, the only form a cache reads", async () => {
    const app = makeApp(definePage(pageRoute, { cache: { maxAge: 90.5 }, view: () => new Response("ok") }));
    expect((await app.request("/test")).headers.get("cache-control")).toBe("private, max-age=90");
  });

  it("sets a public cache header when the page asks for edge caching explicitly", async () => {
    const app = makeApp(definePage(pageRoute, { cache: { maxAge: 3600, scope: "public" }, view: () => new Response("ok") }));

    const res = await app.request("/test");
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
  });

  it("sets private cache header when scope is private", async () => {
    const app = makeApp(definePage(pageRoute, { cache: { maxAge: 60, scope: "private" }, view: () => new Response("ok") }));

    const res = await app.request("/test");
    expect(res.headers.get("cache-control")).toBe("private, max-age=60");
  });

  it("leaves a response that states its own cache-control alone", async () => {
    const app = makeApp(
      definePage(pageRoute, {
        cache: { maxAge: 300 },
        loader: () => new Response("refused", { status: 403, headers: { "cache-control": "no-store" } }),
        view: () => new Response("ok"),
      }),
    );

    const res = await app.request("/test");
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    [200, "private, max-age=300", "HX-Request, HX-Request-Type"],
    [302, null, null],
    [403, null, null],
    [404, null, null],
  ])("applies the page cache to a 2xx that states none, so a loader's %i carries %p", async (status, cacheControl, vary) => {
    const app = makeApp(
      definePage(pageRoute, { cache: { maxAge: 300 }, loader: () => new Response("x", { status }), view: () => new Response("ok") }),
    );
    const res = await app.request("/test");
    expect([res.status, res.headers.get("cache-control"), res.headers.get("vary")]).toEqual([status, cacheControl, vary]);
  });

  it.each(["HX-Redirect", "HX-Refresh", "HX-Location"])("gives an htmx 204 carrying %s no maxAge", async (name) => {
    const loader = () => new Response(null, { status: 204, headers: { [name]: "/auth/signin" } });
    const app = makeApp(definePage(pageRoute, { cache: { maxAge: 300 }, loader, view: () => new Response("ok") }));
    expect((await app.request("/test")).headers.get("cache-control")).toBeNull();
  });

  it.each([200, 302, 403])("applies no-store to a %i, which it keeps out of every cache", async (status) => {
    const app = makeApp(definePage(pageRoute, { cache: "no-store", loader: () => new Response("x", { status }), view: () => new Response("ok") }));
    expect((await app.request("/test")).headers.get("cache-control")).toBe("no-store");
  });

  it.each([200, 302, 403])("lets a cache-control in `headers` win on a %i", async (status) => {
    const headers = { "cache-control": "public, max-age=10" };
    const loader = () => new Response("x", { status });
    const app = makeApp(definePage(pageRoute, { cache: { maxAge: 300 }, headers, loader, view: () => new Response("ok") }));
    expect((await app.request("/test")).headers.get("cache-control")).toBe("public, max-age=10");
  });

  it("lets `headers` override a response's own cache-control", async () => {
    const app = makeApp(
      definePage(pageRoute, {
        cache: { maxAge: 300 },
        headers: { "cache-control": "private, max-age=10" },
        loader: () => new Response("refused", { status: 403, headers: { "cache-control": "no-store" } }),
        view: () => new Response("ok"),
      }),
    );

    const res = await app.request("/test");
    expect(res.headers.get("cache-control")).toBe("private, max-age=10");
  });

  for (const { name, own, expected } of [
    { name: "a response stating no Vary", own: {}, expected: "HX-Request, HX-Request-Type" },
    {
      name: "a response's own Vary, merged rather than replaced",
      own: { vary: "Accept-Encoding" },
      expected: "Accept-Encoding, HX-Request, HX-Request-Type",
    },
    {
      name: "a response that already names one of them, without repeating it",
      own: { vary: "HX-Request" },
      expected: "HX-Request, HX-Request-Type",
    },
    { name: "a response that varies on everything, left as it is", own: { vary: "*" }, expected: "*" },
  ]) {
    it(`keys a cached page on the htmx request headers that choose page or fragment for ${name}`, async () => {
      const app = makeApp(definePage(pageRoute, { cache: { maxAge: 300 }, view: () => new Response("ok", { headers: own }) }));

      const res = await app.request("/test");
      expect({ cacheControl: res.headers.get("cache-control"), vary: res.headers.get("vary") }).toEqual({
        cacheControl: "private, max-age=300",
        vary: expected,
      });
    });
  }

  it("adds no Vary to an uncached page that reads no htmx header", async () => {
    const app = makeApp(definePage(pageRoute, { view: () => new Response("ok") }));

    const res = await app.request("/test");
    expect({ cacheControl: res.headers.get("cache-control"), vary: res.headers.get("vary") }).toEqual({ cacheControl: null, vary: null });
  });

  it("varies an uncached page whose view asks isPartial, for the fragment and the page", async () => {
    const app = makeApp(definePage(pageRoute, { view: (c) => new Response(isPartial(c) ? "frag" : "page") }));

    const fragment = await app.request("/test", { headers: { "HX-Request": "true", "HX-Request-Type": "partial" } });
    const page = await app.request("/test");
    const answer = async (res: Response) => ({
      body: await res.text(),
      cacheControl: res.headers.get("cache-control"),
      vary: res.headers.get("vary"),
    });
    expect([await answer(fragment), await answer(page)]).toEqual([
      { body: "frag", cacheControl: null, vary: "HX-Request, HX-Request-Type" },
      { body: "page", cacheControl: null, vary: "HX-Request, HX-Request-Type" },
    ]);
  });

  it("names each htmx header once on a cached page whose view asks isPartial", async () => {
    const app = makeApp(definePage(pageRoute, { cache: { maxAge: 300 }, view: (c) => new Response(isPartial(c) ? "frag" : "page") }));

    const res = await app.request("/test", { headers: { "HX-Request": "true", "HX-Request-Type": "partial" } });
    expect({ cacheControl: res.headers.get("cache-control"), vary: res.headers.get("vary") }).toEqual({
      cacheControl: "private, max-age=300",
      vary: "HX-Request, HX-Request-Type",
    });
  });

  it("adds no blanket htmx Vary to a response that states its own cache-control", async () => {
    const app = makeApp(
      definePage(pageRoute, {
        cache: { maxAge: 300 },
        loader: () => new Response("refused", { status: 403, headers: { "cache-control": "no-store" } }),
        view: () => new Response("ok"),
      }),
    );

    const res = await app.request("/test");
    expect({ status: res.status, cacheControl: res.headers.get("cache-control"), vary: res.headers.get("vary") }).toEqual({
      status: 403,
      cacheControl: "no-store",
      vary: null,
    });
  });

  it("varies a response that states its own cache-control on the htmx header its loader read", async () => {
    const app = makeApp(
      definePage(pageRoute, {
        cache: { maxAge: 300 },
        loader: (c) => new Response(isHxRequest(c) ? "refused fragment" : "refused", { status: 403, headers: { "cache-control": "no-store" } }),
        view: () => new Response("ok"),
      }),
    );

    const res = await app.request("/test", { headers: { "HX-Request": "true" } });
    expect({ status: res.status, body: await res.text(), cacheControl: res.headers.get("cache-control"), vary: res.headers.get("vary") }).toEqual({
      status: 403,
      body: "refused fragment",
      cacheControl: "no-store",
      vary: "HX-Request",
    });
  });

  it("refuses a pipeline option stated without a schema", () => {
    expect(() => definePage(pageRoute, { turnstile: TURNSTILE_OPTIONS, view: () => new Response("ok") } as never)).toThrow(
      "definePage: `turnstile` requires `schema` — a submission-pipeline option without a schema is ignored.",
    );
    expect(() => definePage(pageRoute, { turnstile: TURNSTILE_OPTIONS, maxBytes: 1024, view: () => new Response("ok") } as never)).toThrow(
      "definePage: `turnstile`, `maxBytes` require `schema` — submission-pipeline options without a schema are ignored.",
    );
  });

  it("refuses a rate limit stated without a schema, naming it", () => {
    expect(() => definePage(pageRoute, { rateLimit: { binding: "LIMITER", key: () => "k" }, view: () => new Response("ok") } as never)).toThrow(
      "definePage: `rateLimit` requires `schema` — a submission-pipeline option without a schema is ignored.",
    );
  });

  it("refuses a pipeline option stated without a schema at the type level", () => {
    // @ts-expect-error -- `turnstile` is only assignable on the arm that also states `schema`
    expect(() => definePage(pageRoute, { turnstile: TURNSTILE_OPTIONS, view: () => new Response("ok") })).toThrow();
  });

  it("sets custom headers", async () => {
    const app = makeApp(definePage(pageRoute, { headers: { "x-custom": "value" }, view: () => new Response("ok") }));

    const res = await app.request("/test");
    expect(res.headers.get("x-custom")).toBe("value");
  });

  it("calls onError when the view throws", async () => {
    const app = makeApp(
      definePage(pageRoute, {
        view: () => {
          throw new Error("render failed");
        },
        onError: () => new Response("page error", { status: 500 }),
      }),
    );

    const res = await app.request("/test");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("page error");
  });

  it("calls onError when the loader throws", async () => {
    const app = makeApp(
      definePage(pageRoute, {
        loader: () => {
          throw new Error("loader failed");
        },
        view: () => new Response("unreachable"),
        onError: () => new Response("loader error", { status: 500 }),
      }),
    );

    const res = await app.request("/test");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("loader error");
  });

  it("invokes action on a POST and hands its result to the view as actionData", async () => {
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        action: () => ({ saved: true }),
        view: (_c, _config, state) => Response.json({ actionData: state.actionData, method: state.method }),
      }),
    );

    const res = await app.request("/test", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ actionData: { saved: true }, method: "POST" });
  });

  it("runs action before loader so the view sees post-mutation data", async () => {
    const order: string[] = [];
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        action: () => {
          order.push("action");
          return "done";
        },
        loader: () => {
          order.push("loader");
          return { count: 1 };
        },
        view: () => {
          order.push("view");
          return new Response("ok");
        },
      }),
    );

    await app.request("/test", { method: "POST" });
    expect(order).toEqual(["action", "loader", "view"]);
  });

  it("short-circuits rendering when action returns a Response, still applying headers", async () => {
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        cache: "no-store",
        action: () => new Response(null, { status: 303, headers: { location: "/done" } }),
        view: () => new Response("unreachable"),
      }),
    );

    const res = await app.request("/test", { method: "POST" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/done");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("skips action on a GET and renders with actionData undefined", async () => {
    let called = false;
    const app = makeApp(
      definePage(pageRoute, {
        action: () => {
          called = true;
          return "should not run";
        },
        view: (_c, _config, state) => Response.json({ actionData: state.actionData ?? null, method: state.method }),
      }),
    );

    const res = await app.request("/test");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ actionData: null, method: "GET" });
    expect(called).toBe(false);
  });

  it("answers OPTIONS and TRACE with a 405 naming the methods it serves, running neither the action nor the loader", async () => {
    const action = mock(() => "should not run");
    const loader = mock(() => ({ message: "should not run" }));
    const app = new Forge();
    mapHandler(app, "ANY", "/test", definePage(anyPageRoute, { action, loader, view: () => new Response("rendered") }));

    for (const method of ["OPTIONS", "TRACE"]) {
      const res = await app.request("/test", { method });
      expect({ method, status: res.status, allow: res.headers.get("allow") }).toEqual({
        method,
        status: 405,
        allow: "GET, HEAD, POST, PUT, PATCH, DELETE",
      });
    }
    expect(action).not.toHaveBeenCalled();
    expect(loader).not.toHaveBeenCalled();
  });

  it("answers its 405 exactly as the app answers a method mismatch, ignoring the page's own cache and headers", async () => {
    const app = new Forge();
    mapHandler(
      app,
      "ANY",
      "/test",
      definePage(anyPageRoute, { cache: { maxAge: 60, scope: "public" }, headers: { "x-page": "yes" }, view: () => new Response("rendered") }),
    );

    const res = await app.request("/test", { method: "OPTIONS" });
    expect(Object.fromEntries(res.headers)).toEqual({
      allow: "GET, HEAD, POST, PUT, PATCH, DELETE",
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
      "referrer-policy": "no-referrer",
    });
    expect(await res.text()).toBe("Method Not Allowed");
  });

  it("names only the route's own method in Allow when the page was defined for one", async () => {
    const allowOn = async (page: TestAction<"/test">) => {
      const app = new Forge();
      mapHandler(app, "ANY", "/test", page);
      return (await app.request("/test", { method: "OPTIONS" })).headers.get("allow");
    };
    const view = () => new Response("rendered");

    expect(await allowOn(definePage(pageRoute, { view }))).toBe("GET, HEAD");
    expect(await allowOn(definePage(put("/test"), { view }))).toBe("PUT");
  });

  it("sends a throwing action through the same boundary as a throwing view", async () => {
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/boundary",
      definePage(pageRoute, {
        action: () => {
          throw new Error("action failed");
        },
        view: () => new Response("unreachable"),
      }),
    );

    const res = await app.request("/boundary", { method: "POST" });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(APP_BOUNDARY_500);
  });

  it("calls onError when the action throws", async () => {
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        action: () => {
          throw new Error("action failed");
        },
        view: () => new Response("unreachable"),
        onError: () => new Response("action error", { status: 500 }),
      }),
    );

    const res = await app.request("/test", { method: "POST" });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("action error");
  });

  it("runs controller middleware before the loader and view", async () => {
    const order: string[] = [];
    const app = new Forge();
    mapHandler(app, "GET", "/test", {
      middleware: [
        async (_c, next) => {
          order.push("mw");
          return next();
        },
      ],
      handler: definePage(pageRoute, {
        loader: () => {
          order.push("loader");
          return { ok: true };
        },
        view: () => {
          order.push("view");
          return new Response("ok");
        },
      }),
    });

    await app.request("/test");
    expect(order).toEqual(["mw", "loader", "view"]);
  });
});

describe("definePage — the schema pipeline", () => {
  it("renders exactly this refusal, which is the literal every other case here is asserted against", () => {
    expect(refusal("name")).toBe(
      '<div class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-announce-failure="Please correct the following fields."><p>Please correct the following fields.</p><ul class="mt-2 list-disc ps-5"><li>name</li></ul></div>',
    );
  });

  it("refuses an invalid body with the 422 fragment and reaches neither the action, the loader nor the view", async () => {
    const calls: string[] = [];
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        schema: NameSchema,
        action: () => {
          calls.push("action");
          return { saved: true };
        },
        loader: () => {
          calls.push("loader");
          return { count: 1 };
        },
        view: () => {
          calls.push("view");
          return new Response("rendered");
        },
      }),
    );

    const res = await submit(app, "name=");
    expect(res.status).toBe(422);
    expect(await res.text()).toBe(refusal("name"));
    expect(calls).toEqual([]);
  });

  it("hands the parsed body to the action as its third argument, then runs the loader and the view", async () => {
    const Schema = v.strictObject({ name: v.string(), phone: v.optional(v.string()) });
    const calls: string[] = [];
    let firstArgIsTheContext = false;
    let received: unknown;
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        schema: Schema,
        action: (c, _config, data) => {
          calls.push("action");
          firstArgIsTheContext = c.request.method === "POST";
          received = data;
          return { saved: data.name };
        },
        loader: () => {
          calls.push("loader");
          return { count: 1 };
        },
        view: (_c, _config, state) => {
          calls.push("view");
          return Response.json({ actionData: state.actionData, data: state.data, method: state.method });
        },
      }),
    );

    const res = await submit(app, "name=Jane");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ actionData: { saved: "Jane" }, data: { count: 1 }, method: "POST" });
    expect(calls).toEqual(["action", "loader", "view"]);
    expect(firstArgIsTheContext).toBe(true);
    expect(received).toEqual({ name: "Jane" });
    expect("phone" in (received as object)).toBe(false);
  });

  it("leaves a schema-less page exactly as it was — no third argument, and the body still unread", async () => {
    let thirdArg: unknown = "never assigned";
    let bodyUsedAtEntry: boolean | undefined;
    let readByAction: string | null = null;
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        action: async (c, _config, data) => {
          thirdArg = data;
          bodyUsedAtEntry = c.request.bodyUsed;
          const form = await c.request.formData();
          readByAction = String(form.get("name"));
          return { echoed: readByAction };
        },
        view: (_c, _config, state) => Response.json({ actionData: state.actionData }),
      }),
    );

    const res = await submit(app, "name=Jane");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ actionData: { echoed: "Jane" } });
    expect(thirdArg).toBeUndefined();
    expect(bodyUsedAtEntry).toBe(false);
    expect(readByAction).toBe("Jane");
  });

  it("keeps a schema-less page's action reachable with a body a schema would have refused", async () => {
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, { action: () => "ran", view: (_c, _config, state) => new Response(String(state.actionData)) }),
    );

    const res = await submit(app, "name=&nobody_asked=1");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ran");
  });

  it("never runs the pipeline on a GET, so a bodiless request still renders", async () => {
    const calls: string[] = [];
    const app = makeApp(
      definePage(pageRoute, {
        schema: NameSchema,
        action: () => {
          calls.push("action");
          return "should not run";
        },
        view: (_c, _config, state) => new Response(`rendered:${state.method}:${String(state.actionData)}`),
      }),
    );

    const res = await app.request("/test");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("rendered:GET:undefined");
    expect(calls).toEqual([]);
  });

  it("refuses at registration, naming the page, a schema with Turnstile and maxBytes but no action", () => {
    const view = () => new Response("rendered");
    expect(() => definePage(pageRoute, { schema: NameSchema, view })).toThrow("definePage(/test): `schema` requires `action`");
    expect(() => definePage(pageRoute, { schema: NameSchema, turnstile: TURNSTILE_OPTIONS, maxBytes: 16, view })).toThrow(
      "definePage(/test): `schema` requires `action`",
    );
  });
});

describe("definePage — a refusal carries the page's own headers", () => {
  const CACHE = "no-store" as const;
  const HEADERS = { "x-page": "value" };

  function headeredApp(calls: string[]) {
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        cache: CACHE,
        headers: HEADERS,
        schema: NameSchema,
        action: () => {
          calls.push("action");
          return "ran";
        },
        view: () => new Response("rendered"),
      }),
    );
    return app;
  }

  it("carries them on the 422 a refused schema produces", async () => {
    const calls: string[] = [];
    const res = await submit(headeredApp(calls), "name=");

    expect(res.status).toBe(422);
    expect(await res.text()).toBe(refusal("name"));
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-page")).toBe("value");
    expect(calls).toEqual([]);
  });

  it("carries them on the 413 an oversized body produces", async () => {
    const calls: string[] = [];
    // 100 KB default cap; this body is ~200 KB.
    const res = await submit(headeredApp(calls), `name=${"x".repeat(200_000)}`);

    expect(res.status).toBe(413);
    expect(await res.text()).toBe(
      '<div class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-announce-failure="The submitted form is too large. Please reduce its size and try again."><p>The submitted form is too large. Please reduce its size and try again.</p></div>',
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-page")).toBe("value");
    expect(calls).toEqual([]);
  });

  it("carries them on the 400 an unparseable body produces", async () => {
    const calls: string[] = [];
    const res = await headeredApp(calls).request("/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Jane" }),
    });

    expect(res.status).toBe(400);
    expect(await res.text()).toBe(
      '<div class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-announce-failure="Unable to process the form data. Please try again."><p>Unable to process the form data. Please try again.</p></div>',
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-page")).toBe("value");
    expect(calls).toEqual([]);
  });

  it("renders the view normally when the body passes, with the same headers", async () => {
    const calls: string[] = [];
    const res = await submit(headeredApp(calls), "name=Jane");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("rendered");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual(["action"]);
  });
});

describe("definePage — the submission sequence's options are the page's own", () => {
  const MessageSchema = v.strictObject({ message: v.pipe(v.string(), v.minLength(1, "Tell us what you'd like & we'll reply.")) });

  function renderForm(errors: readonly string[]): Response {
    const items = errors.map((message) => `<li>${escapeHtml(message)}</li>`).join("");
    return new Response(`<main><h1>Contact</h1><form method="post"><ul>${items}</ul></form></main>`, {
      status: errors.length === 0 ? 200 : 422,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  it("re-renders the page's own view with its field errors instead of the default fragment", async () => {
    const calls: string[] = [];
    let methodAtRefusal: string | undefined;
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        schema: MessageSchema,
        onValidationError: (issues, c) => {
          methodAtRefusal = c.request.method;
          return renderForm(issues.map((issue) => issue.message));
        },
        action: () => {
          calls.push("action");
          return "saved";
        },
        view: () => {
          calls.push("view");
          return renderForm([]);
        },
      }),
    );

    const res = await submit(app, "message=");
    expect(res.status).toBe(422);
    expect(await res.text()).toBe(
      '<main><h1>Contact</h1><form method="post"><ul><li>Tell us what you&#39;d like &amp; we&#39;ll reply.</li></ul></form></main>',
    );
    expect(calls).toEqual([]);
    expect(methodAtRefusal).toBe("POST");
  });

  it("hands the page's onBotDetected the rejection instead of rendering the refusal", async () => {
    const calls: string[] = [];
    let rejection: BotRejection | undefined;
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        schema: NameSchema,
        turnstile: TURNSTILE_OPTIONS,
        onBotDetected: (received) => {
          rejection = received;
          return new Response("go away", { status: 403 });
        },
        action: (_c, _config, data) => {
          calls.push("action");
          return Object.keys(data).join(",");
        },
        view: (_c, _config, state) => new Response(String(state.actionData)),
      }),
    );

    const res = await submit(app, "name=Jane");
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("go away");
    expect(rejection).toEqual({ guard: "turnstile", reason: "missing-token" });
    expect(calls).toEqual([]);
  });

  it("accepts a body over the default cap when the page raises maxBytes", async () => {
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        maxBytes: 300 * 1024,
        schema: NameSchema,
        action: (_c, _config, data) => String(data.name.length),
        view: (_c, _config, state) => new Response(String(state.actionData)),
      }),
    );

    // ~200 KB, twice the default cap: a 200 here is only reachable through the page's own limit.
    const res = await submit(app, `name=${"x".repeat(200_000)}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("200000");
  });

  it("refuses a body over a cap the page lowered, well under the default", async () => {
    const calls: string[] = [];
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        maxBytes: 1024,
        schema: NameSchema,
        action: () => {
          calls.push("action");
          return "ran";
        },
        view: () => new Response("rendered"),
      }),
    );

    // ~2 KB — under the default cap and over this page's, so the 413 can only come from the page's own.
    const res = await submit(app, `name=${"x".repeat(2000)}`);
    expect(res.status).toBe(413);
    expect(await res.text()).toBe(
      '<div class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-announce-failure="The submitted form is too large. Please reduce its size and try again."><p>The submitted form is too large. Please reduce its size and try again.</p></div>',
    );
    expect(calls).toEqual([]);
  });
});

describe("definePage — the CSRF field the guard consumed", () => {
  const SECRET = "9c55dd3f0812c671dc6d905ab7941deebb36feefbbfe4ba28bd37ae08287a9cf";
  const KeysSchema = v.strictObject({ name: v.string() });

  function keysPage() {
    return definePage(pageRoute, {
      schema: KeysSchema,
      action: (_c, _config, data) => Object.keys(data).join(","),
      view: (_c, _config, state) => new Response(String(state.actionData)),
    });
  }

  it("drops the token field on the page path, so a v.strictObject that never declares it passes", async () => {
    const ring = await importKeyRing([SECRET]);
    const app = new Forge();
    app.use("/guarded", createCsrfMintStage({ ring: () => ring, subject: false }));
    mapHandler(app, "POST", "/guarded", keysPage());
    const token = await createCsrfToken(ring, "/guarded");

    const res = await submit(app, `${CSRF_FIELD_DEFAULT}=${token}&name=Jane`, "/guarded");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("name");
  });

  it("refuses _csrf as the undeclared field it is when no CSRF middleware ran", async () => {
    const app = new Forge();
    mapHandler(app, "POST", "/unguarded", keysPage());

    const res = await submit(app, `name=Jane&${CSRF_FIELD_DEFAULT}=whatever`, "/unguarded");
    expect(res.status).toBe(422);
    expect(await res.text()).toBe(refusal(CSRF_FIELD_DEFAULT));
  });
});

describe("definePage — a Turnstile token is held to the page's own action", () => {
  let savedFetch: typeof globalThis.fetch | undefined;

  afterEach(() => {
    if (savedFetch) {
      globalThis.fetch = savedFetch;
      savedFetch = undefined;
    }
  });

  function siteverifyAnswers(answer: Record<string, unknown>): void {
    savedFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify(answer))) as unknown as typeof globalThis.fetch;
  }

  function contactPage(calls: string[], rejections: BotRejection[]) {
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        schema: NameSchema,
        turnstile: { secretKey: () => "test-secret", action: "contact" },
        onBotDetected: (received) => {
          rejections.push(received);
          return new Response("bot refused", { status: 403 });
        },
        action: (_c, _config, data) => {
          calls.push("action");
          return data.name;
        },
        view: (_c, _config, state) => new Response(`saved ${String(state.actionData)}`),
      }),
    );
    return app;
  }

  it("admits a token solved on the page's own widget", async () => {
    siteverifyAnswers({ success: true, hostname: "localhost", action: "contact" });
    const calls: string[] = [];
    const rejections: BotRejection[] = [];

    const res = await submit(contactPage(calls, rejections), "name=Jane&cf-turnstile-response=solved");

    expect({ status: res.status, body: await res.text(), calls, rejections }).toEqual({
      status: 200,
      body: "saved Jane",
      calls: ["action"],
      rejections: [],
    });
  });

  it("refuses a token solved on another form's widget as action-mismatch, before the action runs", async () => {
    siteverifyAnswers({ success: true, hostname: "localhost", action: "newsletter" });
    const calls: string[] = [];
    const rejections: BotRejection[] = [];

    const res = await submit(contactPage(calls, rejections), "name=Jane&cf-turnstile-response=solved");

    expect({ status: res.status, body: await res.text(), calls, rejections }).toEqual({
      status: 403,
      body: "bot refused",
      calls: [],
      rejections: [{ guard: "turnstile", reason: "action-mismatch" }],
    });
  });

  it("refuses to build a guarded page that states no action, naming the route", () => {
    expect(() =>
      definePage(pageRoute, {
        schema: NameSchema,
        // @ts-expect-error -- `action` is required whenever `turnstile` is set
        turnstile: { secretKey: () => "test-secret" },
        action: () => ({}),
        view: () => new Response("unreachable"),
      }),
    ).toThrow(
      'definePage(/test): `turnstile.action` must be 1 to 32 letters, digits, "-" or "_" — the value the form\'s widget renders as data-action; none was given.',
    );
  });

  it("refuses to build a guarded page whose action Turnstile would not accept, naming the route", () => {
    expect(() =>
      definePage(pageRoute, {
        schema: NameSchema,
        turnstile: { action: "contact.v2" },
        action: () => ({}),
        view: () => new Response("unreachable"),
      }),
    ).toThrow(
      'definePage(/test): `turnstile.action` must be 1 to 32 letters, digits, "-" or "_" — the value the form\'s widget renders as data-action; got "contact.v2".',
    );
  });

  it("builds a guarded page whose action is a single character", () => {
    expect(() =>
      definePage(pageRoute, { schema: NameSchema, turnstile: { action: "c" }, action: () => ({}), view: () => new Response("ok") }),
    ).not.toThrow();
  });
});

describe("definePage — a safe method behind the mutation guards", () => {
  const SECRET = "9c55dd3f0812c671dc6d905ab7941deebb36feefbbfe4ba28bd37ae08287a9cf";

  it("answers OPTIONS with a valid CSRF token 405 behind createOriginProtection and requireFreshStepUp, and never runs the action", async () => {
    const ring = await importKeyRing([SECRET]);
    const action = mock(() => "mutated");
    const app = new Forge();
    app.use(
      "/guarded",
      createCsrfMintStage({ ring: () => ring, subject: false }),
      ...buildGuardChain({ paths: ["/guarded"], origin: { allowedOrigins: ["http://localhost"] } }),
    );
    mapHandler(app, "ANY", "/guarded", {
      middleware: [requireFreshStepUp({ stepUpPath: "/auth/verify" })],
      handler: definePage(new Route("ANY", "/guarded"), { action, view: () => new Response("rendered") }),
    });
    const token = await createCsrfToken(ring, "/guarded");

    const res = await app.request("/guarded", { method: "OPTIONS", headers: { "X-CSRF-Token": token } });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD, POST, PUT, PATCH, DELETE");
    expect(action).not.toHaveBeenCalled();
  });
});

describe("definePage — a throwing schema", () => {
  const ThrowingCheck = v.strictObject({
    name: v.pipe(
      v.string(),
      v.check<string>(() => {
        throw new Error("check exploded");
      }),
    ),
  });

  function throwingPage(calls: string[], onError?: () => Response, capture?: CapturedLogs) {
    const app = capturedForge(capture);
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        schema: ThrowingCheck,
        action: () => {
          calls.push("action");
          return "ran";
        },
        view: () => {
          calls.push("view");
          return new Response("rendered");
        },
        ...(onError ? { onError } : {}),
      }),
    );
    return app;
  }

  it("rethrows to the app boundary rather than answering defineAction's 500 fragment", async () => {
    const calls: string[] = [];
    const res = await submit(throwingPage(calls), "name=Jane");

    expect(res.status).toBe(500);
    expect(await res.text()).toBe(APP_BOUNDARY_500);
    expect(calls).toEqual([]);
  });

  it("hands the schema's own error to def.onError when one is supplied", async () => {
    let captured: Error | undefined;
    const calls: string[] = [];
    const app = new Forge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(pageRoute, {
        schema: ThrowingCheck,
        action: () => {
          calls.push("action");
          return "ran";
        },
        view: () => new Response("rendered"),
        onError: (error) => {
          captured = error;
          return new Response("page error", { status: 500 });
        },
      }),
    );

    const res = await submit(app, "name=Jane");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("page error");
    expect(captured?.message).toBe("check exploded");
    expect(calls).toEqual([]);
  });

  it("leaves the record to the boundary and never logs it as an action's", async () => {
    const calls: string[] = [];
    const capture = captureLogs();
    await submit(throwingPage(calls, undefined, capture), "name=Jane");

    const messages = capture.records.map((record) => record.message);
    expect(messages).toContain("Unhandled error");
    expect(messages).not.toContain("Page handler threw");
    expect(messages).not.toContain("Action threw");
  });

  it("answers one and the same throwing schema differently on each builder, on purpose", async () => {
    const pageApp = new Forge();
    mapHandler(
      pageApp,
      "POST",
      "/page",
      definePage(pageRoute, { schema: ThrowingCheck, action: () => "ran", view: () => new Response("rendered") }),
    );
    const actionApp = new Forge();
    mapHandler(actionApp, "POST", "/action", defineAction(actionRoute, { schema: ThrowingCheck, handle: () => new Response("handled") }));

    const page = await submit(pageApp, "name=Jane", "/page");
    const action = await submit(actionApp, "name=Jane", "/action");

    expect(page.status).toBe(500);
    expect(action.status).toBe(500);
    expect(await page.text()).toBe(APP_BOUNDARY_500);
    expect(await action.text()).toBe(ACTION_500_FRAGMENT);
  });
});

describe("definePage — the query schema", () => {
  const PageQuery = v.strictObject({ page: v.pipe(v.string(), v.digits(), v.transform(Number)) });

  it("hands the loader the parsed query, typed as the schema's output", async () => {
    const seen: number[] = [];
    const app = makeApp(
      definePage(pageRoute, {
        query: PageQuery,
        loader: (_c, _config, query) => {
          const page: number = query.page;
          seen.push(page);
          return { page };
        },
        view: (_c, _config, state) => new Response(String(state.data.page + 1)),
      }),
    );

    const res = await app.request("/test?page=2");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("3");
    expect(seen).toEqual([2]);
  });

  it("answers 400 naming the field, under the page's headers, and runs neither loader nor view", async () => {
    const loader = mock(() => ({}));
    const view = mock(() => new Response("view"));
    const app = makeApp(definePage(pageRoute, { query: PageQuery, cache: "no-store", headers: { "x-page": "1" }, loader, view }));

    const res = await app.request("/test?page=two");
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-page")).toBe("1");
    expect(await res.text()).toBe(refusal("page"));
    expect(loader).not.toHaveBeenCalled();
    expect(view).not.toHaveBeenCalled();
  });

  it("renders onQueryError's refusal in place of the default, handed the issues", async () => {
    const app = makeApp(
      definePage(pageRoute, {
        query: PageQuery,
        onQueryError: (issues) => new Response(`refused ${issues.length}`, { status: 400 }),
        view: () => new Response("view"),
      }),
    );

    const res = await app.request("/test?page=2&extra=1");
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("refused 1");
  });

  it("refuses a bad query before the action runs on a submission", async () => {
    const action = mock(() => ({}));
    const app = capturedForge();
    mapHandler(app, "POST", "/test", definePage(post("/test"), { query: PageQuery, action, view: () => new Response("view") }));

    const res = await submit(app, "", "/test?page=two");
    expect(res.status).toBe(400);
    expect(action).not.toHaveBeenCalled();
  });

  it("infers the query's output type with no type arguments, and still accepts a two-argument loader", () => {
    definePage(pageRoute, {
      query: PageQuery,
      loader: (_c, _config, query) => {
        // @ts-expect-error -- `page` is the transform's number, not the raw string
        const raw: string = query.page;
        return { raw };
      },
      view: () => new Response("ok"),
    });
    definePage(pageRoute, { query: PageQuery, loader: (_c, config) => ({ config }), view: () => new Response("ok") });
    definePage(pageRoute, {
      loader: (_c, _config, query) => {
        // @ts-expect-error -- with no `query` schema the third argument is `unknown`
        return { page: query.page };
      },
      view: () => new Response("ok"),
    });
  });

  it("hands a page with no query schema an undefined third argument and leaves the query string unparsed", async () => {
    const loader = mock((..._args: unknown[]) => ({}));
    const app = makeApp(definePage(pageRoute, { loader, view: () => new Response("view") }));

    const res = await app.request("/test?page=two&__proto__=x");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("view");
    expect(loader.mock.calls.map((args) => ({ arity: args.length, query: args[2] }))).toEqual([{ arity: 3, query: undefined }]);
  });

  describe("reads the query string with convertFormToObject's semantics", () => {
    const TagsQuery = v.strictObject({ tag: v.array(v.string()) });

    const cases = [
      { search: "?tag=a&tag=b", expected: { status: 200, body: '["a","b"]' } },
      { search: "?tag=a&tag=b&tag=c", expected: { status: 200, body: '["a","b","c"]' } },
      { search: "?tag=a", expected: { status: 400, body: refusal("tag") } },
    ];

    for (const { search, expected } of cases) {
      it(`answers ${search} with ${expected.status}`, async () => {
        const app = makeApp(
          definePage(pageRoute, {
            query: TagsQuery,
            loader: (_c, _config, query) => query.tag,
            view: (_c, _config, state) => new Response(JSON.stringify(state.data)),
          }),
        );

        const res = await app.request(`/test${search}`);
        expect({ status: res.status, body: await res.text() }).toEqual(expected);
      });
    }
  });

  it("passes an absent optional parameter as absent, and an absent defaulted one as its transformed default", async () => {
    const seen: unknown[] = [];
    const app = makeApp(
      definePage(pageRoute, {
        query: v.strictObject({ q: v.optional(v.string()), page: v.pipe(v.optional(v.string(), "1"), v.digits(), v.transform(Number)) }),
        loader: (_c, _config, query) => {
          seen.push(query);
          return {};
        },
        view: () => new Response("view"),
      }),
    );

    const res = await app.request("/test");
    expect(res.status).toBe(200);
    expect(seen).toEqual([{ page: 1 }]);
    expect(Object.hasOwn(seen[0] as object, "q")).toBe(false);
  });

  it("refuses with one item when several parameters fail", async () => {
    const TwoDigits = v.strictObject({ a: v.pipe(v.string(), v.digits()), b: v.pipe(v.string(), v.digits()) });
    const app = makeApp(definePage(pageRoute, { query: TwoDigits, view: () => new Response("view") }));

    const res = await app.request("/test?a=x&b=y");
    expect(res.status).toBe(400);
    expect(await res.text()).toBe(refusal("a"));
  });

  describe("a throwing query transform", () => {
    const ThrowingQuery = v.strictObject({
      page: v.pipe(
        v.string(),
        v.transform(() => {
          throw new Error("transform exploded");
        }),
      ),
    });

    it("reaches the app boundary as a 500, not a 400, and never runs the loader", async () => {
      const loader = mock(() => ({}));
      const app = makeApp(definePage(pageRoute, { query: ThrowingQuery, loader, view: () => new Response("view") }));

      const res = await app.request("/test?page=1");
      expect(res.status).toBe(500);
      expect(await res.text()).toBe(APP_BOUNDARY_500);
      expect(loader).not.toHaveBeenCalled();
    });

    it("hands the transform's own error to def.onError", async () => {
      let captured: Error | undefined;
      const onQueryError = mock(() => new Response("refused", { status: 400 }));
      const app = makeApp(
        definePage(pageRoute, {
          query: ThrowingQuery,
          onQueryError,
          view: () => new Response("view"),
          onError: (error) => {
            captured = error;
            return new Response("page error", { status: 503 });
          },
        }),
      );

      const res = await app.request("/test?page=1");
      expect(res.status).toBe(503);
      expect(await res.text()).toBe("page error");
      expect(captured?.message).toBe("transform exploded");
      expect(onQueryError).not.toHaveBeenCalled();
    });
  });

  it("answers a submission's bad query with the query refusal, reading no body and running neither action nor loader", async () => {
    const action = mock(() => ({}));
    const loader = mock(() => ({}));
    const app = capturedForge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(post("/test"), { query: PageQuery, schema: NameSchema, action, loader, view: () => new Response("view") }),
    );

    const res = await submit(app, "name=", "/test?page=two");
    expect(res.status).toBe(400);
    expect(await res.text()).toBe(refusal("page"));
    expect(action).not.toHaveBeenCalled();
    expect(loader).not.toHaveBeenCalled();
  });

  it("hands the action a good query's page and the loader its parsed query on a submission", async () => {
    const calls: unknown[] = [];
    const app = capturedForge();
    mapHandler(
      app,
      "POST",
      "/test",
      definePage(post("/test"), {
        query: PageQuery,
        action: () => {
          calls.push("action");
          return "done";
        },
        loader: (_c, _config, query) => {
          calls.push(query);
          return {};
        },
        view: () => new Response("view"),
      }),
    );

    const res = await submit(app, "", "/test?page=7");
    expect(res.status).toBe(200);
    expect(calls).toEqual(["action", { page: 7 }]);
  });

  it("answers HEAD with a bad query as the bodiless 400 its GET would be, without running the loader", async () => {
    const loader = mock(() => ({}));
    const app = makeApp(definePage(pageRoute, { query: PageQuery, headers: { "x-page": "1" }, loader, view: () => new Response("view") }));

    const res = await app.request("/test?page=two", { method: "HEAD" });
    expect(res.status).toBe(400);
    expect(res.headers.get("x-page")).toBe("1");
    expect(await res.text()).toBe("");
    expect(loader).not.toHaveBeenCalled();
  });

  it("answers OPTIONS with a bad query as 405, never consulting the query schema", async () => {
    const onQueryError = mock(() => new Response("refused", { status: 400 }));
    const app = new Forge();
    mapHandler(app, "ANY", "/test", definePage(anyPageRoute, { query: PageQuery, onQueryError, view: () => new Response("view") }));

    const res = await app.request("/test?page=two", { method: "OPTIONS" });
    expect(res.status).toBe(405);
    expect(await res.text()).toBe("Method Not Allowed");
    expect(onQueryError).not.toHaveBeenCalled();
  });

  it("keeps onQueryError's own status and applies the page's headers to it, but not its maxAge", async () => {
    let search: string | undefined;
    const app = makeApp(
      definePage(pageRoute, {
        query: PageQuery,
        cache: { maxAge: 30 },
        headers: { "x-page": "1" },
        onQueryError: async (_issues, c) => {
          search = c.url.search;
          return new Response("not here", { status: 404 });
        },
        view: () => new Response("view"),
      }),
    );

    const res = await app.request("/test?page=two");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("not here");
    expect(res.headers.get("cache-control")).toBeNull();
    expect(res.headers.get("x-page")).toBe("1");
    expect(search).toBe("?page=two");
  });

  it("hands onQueryError the issue for the field that failed", async () => {
    const seen: unknown[] = [];
    const app = makeApp(
      definePage(pageRoute, {
        query: PageQuery,
        onQueryError: (issues) => {
          seen.push(issues.map((issue) => ({ type: issue.type, input: issue.input, key: issue.path?.[0]?.key })));
          return new Response("refused", { status: 400 });
        },
        view: () => new Response("view"),
      }),
    );

    await app.request("/test?page=two");
    expect(seen).toEqual([[{ type: "digits", input: "two", key: "page" }]]);
  });
});

describe("definePage — error reporting", () => {
  it("leaves the record to the boundary when no onError is supplied", async () => {
    const capture = captureLogs();
    const app = makeApp(
      definePage(pageRoute, {
        view: () => {
          throw new Error("view exploded");
        },
      }),
      capture,
    );

    await app.request("/test");
    expect(capture.records.map((r) => r.message)).toEqual(["Unhandled error"]);
  });

  it("logs exactly once, at warn, to the context's request logger as the page, when onError recovers", async () => {
    const capture = captureLogs();
    const app = makeApp(
      definePage(pageRoute, {
        view: () => {
          throw new Error("view exploded");
        },
        onError: () => new Response("page error", { status: 500 }),
      }),
      capture,
    );

    await app.request("/test");
    expect(capture.records.length).toBe(1);
    const record = capture.records[0]!;
    expect(record.data?.source).toBe("page");
    expect(record.level).toBe("warn");
    expect(record.message).toBe("Page handler threw");
    const error = record.data?.thrown as { type: string; detail: string; stack?: string };
    expect(error.type).toBe("Error");
    expect(error.detail).toBe("view exploded");
    expect(typeof error.stack).toBe("string");
  });

  it("attributes a throwing onError to the hook and lets the boundary render the original", async () => {
    const capture = captureLogs();
    const app = makeApp(
      definePage(pageRoute, {
        view: () => {
          throw new Error("view exploded");
        },
        onError: () => {
          throw new Error("hook exploded");
        },
      }),
      capture,
    );

    const res = await app.request("/test");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(APP_BOUNDARY_500);

    expect(capture.records.map((r) => r.message)).toEqual(["definePage onError threw", "Unhandled error"]);
    const attribution = capture.records[0]!;
    expect(attribution.level).toBe("error");
    expect(attribution.data).toMatchObject({ thrown: { detail: "hook exploded" }, original: { detail: "view exploded" } });
  });
});

describe("definePage — a client that disconnects", () => {
  it("renders no onError page and logs nothing, leaving the boundary its 499", async () => {
    const capture = captureLogs();
    const app = makeApp(
      definePage(pageRoute, {
        view: () => {
          throw new Error("view exploded");
        },
        onError: () => new Response("page error", { status: 500 }),
      }),
      capture,
    );

    const res = await app.fetch(new Request("http://localhost/test", { signal: AbortSignal.abort() }), {}, createFakeExecutionContext());

    expect(res.status).toBe(499);
    expect(capture.records).toEqual([]);
  });

  it("calls no onError and logs nothing when the client leaves while the view runs", async () => {
    const capture = captureLogs();
    const client = new AbortController();
    const seen: string[] = [];
    const app = makeApp(
      definePage(pageRoute, {
        view: () => {
          seen.push("view");
          client.abort();
          throw new Error("view exploded");
        },
        onError: () => {
          seen.push("onError");
          return new Response("page error", { status: 500 });
        },
      }),
      capture,
    );

    const res = await app.fetch(new Request("http://localhost/test", { signal: client.signal }), {}, createFakeExecutionContext());
    // The boundary answers on the abort itself, so the view can still be settling here.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect({ status: res.status, seen, records: capture.records }).toEqual({ status: 499, seen: ["view"], records: [] });
  });
});

describe("definePage — route rate limits", () => {
  type LimitedEnv = { LIMITER?: RateLimit };

  function limitedPage(calls: string[]) {
    const app = new Forge<LimitedEnv>();
    mapHandler(
      app,
      "ANY",
      "/test",
      definePage(anyPageRoute, {
        headers: { "x-page": "value" },
        schema: NameSchema,
        rateLimit: { binding: "LIMITER", key: (c) => `notes:${c.url.pathname}` },
        action: (_c, _config, data) => {
          calls.push(`action:${data.name}`);
          return "saved";
        },
        view: () => new Response("rendered"),
      }),
    );
    return app;
  }

  it("spends the limit on a mutation, answering the over-limit one 429 with the page's headers and without the action", async () => {
    const limiter = createFakeRateLimit({ limit: 1, period: 60, now: () => 0 });
    const calls: string[] = [];
    const app = limitedPage(calls);
    const env: LimitedEnv = { LIMITER: limiter };
    const init = { method: "POST", headers: FORM_HEADERS, body: "name=Jane" };

    const admitted = await app.request("/test", init, env);
    const refused = await app.request("/test", { ...init }, env);

    expect({
      admitted: [admitted.status, await admitted.text()],
      refused: [refused.status, await refused.text(), refused.headers.get("x-page")],
      spent: limiter.keys,
      calls,
    }).toEqual({
      admitted: [200, "rendered"],
      refused: [429, "Too many requests. Please try again later.", "value"],
      spent: ["notes:/test", "notes:/test"],
      calls: ["action:Jane"],
    });
  });

  it("renders a GET without spending the limit", async () => {
    const limiter = createFakeRateLimit({ limit: 1, period: 60, now: () => 0 });
    const app = limitedPage([]);

    const res = await app.request("/test", {}, { LIMITER: limiter });

    expect({ status: res.status, body: await res.text(), spent: limiter.keys }).toEqual({ status: 200, body: "rendered", spent: [] });
  });

  it("limits a GET page through createRateLimiter in the route's own middleware", async () => {
    const limiter = createFakeRateLimit({ limit: 1, period: 60, now: () => 0 });
    const app = new Forge<LimitedEnv>();
    mapHandler(app, "GET", "/test", {
      middleware: [createRateLimiter<LimitedEnv>({ binding: "LIMITER", key: () => "reader" })],
      handler: definePage(pageRoute, { view: () => new Response("rendered") }),
    });
    const env: LimitedEnv = { LIMITER: limiter };

    const admitted = await app.request("/test", {}, env);
    const refused = await app.request("/test", {}, env);

    expect({ admitted: [admitted.status, await admitted.text()], refused: [refused.status, await refused.text()], spent: limiter.keys }).toEqual({
      admitted: [200, "rendered"],
      refused: [429, "Too many requests. Please try again later."],
      spent: ["reader", "reader"],
    });
  });
});
