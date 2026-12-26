import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";

import { createSession } from "@remix-run/session";

import { createConfig, createEnvRef } from "../config/config";
import { assessSecretValues, defineSecrets, listSecretBindingNames } from "../config/secrets";
import { setPendingHeader } from "../context/pending-headers";
import type { Refusal, RefuseHook } from "../context/types";
import { brandSessionMiddleware, sessionCtx } from "../session/session";
import { createFakeAssetsFetcher } from "../testing/fakes";
import { captureLogs } from "../testing/logs";
import { mapHandler } from "../testing/route";
import { ANNOUNCE_FAILURE_ATTR } from "../ui/contracts/announcer-contract";
import { v } from "../validation/validation";
import { createApp } from "./app";
import { applyAssets } from "./assets";
import type { Forge } from "./forge-app";
import { isUnderMaintenance, MAINTENANCE_SECRET } from "./maintenance";
import { applyMiddlewareChain } from "./middleware-chain";
import { refuseAsFragment, refuseAsProblem } from "./refusal";
import type { AssetsFetcher, MiddlewareChainOptions } from "./types";

type Env = { MAINTENANCE_MODE?: string; ASSETS?: AssetsFetcher; DB?: string };

const BODY = "Down for maintenance. Please try again later.";
const now = new Date("2027-01-31T17:00:00Z");
const ON: Env = { MAINTENANCE_MODE: "on" };
const UPGRADE = { upgrade: "websocket", connection: "Upgrade", origin: "http://localhost" };

type Answer = { status: number; body: string; retryAfter: string | null; cacheControl: string | null };

const closed: Answer = { status: 503, body: BODY, retryAfter: "600", cacheControl: "no-store" };

function build(options: Partial<MiddlewareChainOptions<Env>> = {}, routes: (app: Forge<Env>, ran: string[]) => void = () => {}) {
  const ran: string[] = [];
  const logs = captureLogs();
  const page = (name: string) => () => {
    ran.push(name);
    return new Response(name);
  };
  const app = createApp<Env>({
    middleware: (forge) =>
      applyMiddlewareChain<Env>(forge, {
        csrf: false,
        securityHeaders: {},
        logging: { channels: () => [logs.channel] },
        maintenance: { open: ["/", "/robots.txt"] },
        ...options,
      }),
    routes: (forge) => {
      mapHandler(forge, "GET", "/", page("landing"));
      mapHandler(forge, "POST", "/", page("landing-post"));
      mapHandler(forge, "GET", "/robots.txt", page("robots"));
      mapHandler(forge, "GET", "/account", page("account"));
      mapHandler(forge, "POST", "/account", page("account-post"));
      routes(forge, ran);
    },
  });
  const lines = () =>
    logs.records.map(({ level, message, data }) => ({
      level,
      message,
      ...(data?.["status"] === undefined ? {} : { status: data["status"] }),
      ...(data?.["thrown"] === undefined ? {} : { thrown: (data["thrown"] as { detail: string }).detail }),
    }));
  return { app, ran, lines };
}

async function answerOf(res: Response): Promise<Answer> {
  return { status: res.status, body: await res.text(), retryAfter: res.headers.get("retry-after"), cacheControl: res.headers.get("cache-control") };
}

const sessionRecording = (ran: string[]) =>
  brandSessionMiddleware((context, next) => {
    ran.push("session");
    sessionCtx.set(context, createSession("maintenance-test-session"));
    return next();
  }, undefined);

beforeEach(() => {
  setSystemTime(now);
});

afterEach(() => {
  setSystemTime();
});

describe("isUnderMaintenance", () => {
  const cases: { value: string | undefined; expected: boolean }[] = [
    { value: undefined, expected: false },
    { value: "", expected: false },
    { value: "on", expected: true },
    { value: "2027-01-31T18:00:00Z", expected: true },
    { value: "2020-01-01T00:00:00Z", expected: true },
    { value: "off", expected: true },
    { value: " ", expected: true },
  ];

  it.each(cases)("answers $expected for $value", ({ value, expected }) => {
    expect(isUnderMaintenance({ MAINTENANCE_MODE: value })).toBe(expected);
  });

  it("answers false for an env that holds no MAINTENANCE_MODE", () => {
    expect(isUnderMaintenance({})).toBe(false);
  });
});

describe("MAINTENANCE_SECRET", () => {
  const { definitions } = defineSecrets({ MAINTENANCE_MODE: MAINTENANCE_SECRET });

  it("declares a secret the app runs without", () => {
    expect(listSecretBindingNames(definitions)).toEqual({ required: [], optional: ["MAINTENANCE_MODE"], selectors: [] });
  });

  it.each([{ value: "on" }, { value: "onn" }, { value: "2020-01-01T00:00:00Z" }])(
    "accepts $value, so no value fails the app's config",
    ({ value }) => {
      expect(assessSecretValues(definitions, { MAINTENANCE_MODE: value })).toEqual(new Map([["MAINTENANCE_MODE", "ok"]]));
    },
  );
});

describe("the maintenance gate — which requests stay open", () => {
  const cases: { name: string; path: string; method?: string; headers?: Record<string, string>; expected: Answer }[] = [
    { name: "runs GET on an open path", path: "/", expected: { status: 200, body: "landing", retryAfter: null, cacheControl: null } },
    { name: "runs HEAD on an open path", path: "/", method: "HEAD", expected: { status: 200, body: "", retryAfter: null, cacheControl: null } },
    {
      name: "runs GET on a second open path",
      path: "/robots.txt",
      expected: { status: 200, body: "robots", retryAfter: null, cacheControl: null },
    },
    { name: "closes GET on any other route", path: "/account", expected: closed },
    { name: "closes HEAD on any other route, with no body", path: "/account", method: "HEAD", expected: { ...closed, body: "" } },
    { name: "closes a mutation on any other route", path: "/account", method: "POST", expected: closed },
    { name: "closes a mutation on an open path", path: "/", method: "POST", expected: closed },
    { name: "closes OPTIONS on an open path", path: "/", method: "OPTIONS", expected: closed },
    { name: "closes a WebSocket upgrade on an open path", path: "/", headers: UPGRADE, expected: closed },
    { name: "closes an upgrade offered among other protocols", path: "/", headers: { ...UPGRADE, upgrade: "h2c, WebSocket" }, expected: closed },
    { name: "closes a URL no route matches", path: "/nowhere", expected: closed },
  ];

  it.each(cases)("$name", async ({ path, method = "GET", headers = {}, expected }) => {
    const res = await build().app.request(path, { method, headers }, { ...ON });
    expect(await answerOf(res)).toEqual(expected);
  });

  it("opens a whole prefix and nothing beside it", async () => {
    const { app } = build({ maintenance: { open: ["/status/*"] } }, (forge) => {
      mapHandler(forge, "GET", "/status/live", () => new Response("live"));
      mapHandler(forge, "GET", "/statusboard", () => new Response("board"));
    });
    const open = await app.request("/status/live", {}, { ...ON });
    const beside = await app.request("/statusboard", {}, { ...ON });
    expect([await open.text(), await answerOf(beside)]).toEqual(["live", closed]);
  });
});

describe("the maintenance gate — when it is on", () => {
  const passes = { status: 200, body: "account", retryAfter: null, cacheControl: null };
  const cases: { name: string; env: Env; expected: Answer }[] = [
    { name: "is off when the secret is unset", env: {}, expected: passes },
    { name: "is off when the secret is empty", env: { MAINTENANCE_MODE: "" }, expected: passes },
    { name: "is on for `on`", env: ON, expected: closed },
    { name: "is on for a value it does not recognize", env: { MAINTENANCE_MODE: "off" }, expected: closed },
    {
      name: "sends the seconds left until a future instant",
      env: { MAINTENANCE_MODE: "2027-01-31T17:30:00Z" },
      expected: { ...closed, retryAfter: "1800" },
    },
    { name: "reads the instant's offset", env: { MAINTENANCE_MODE: "2027-01-31T19:30:00+02:00" }, expected: { ...closed, retryAfter: "1800" } },
    { name: "rounds a part second up", env: { MAINTENANCE_MODE: "2027-01-31T17:00:01.001Z" }, expected: { ...closed, retryAfter: "2" } },
    {
      name: "reads an instant the operator piped in with whitespace",
      env: { MAINTENANCE_MODE: " 2027-01-31T17:30:00Z\n" },
      expected: { ...closed, retryAfter: "1800" },
    },
    { name: "stays on past the instant, sending the default", env: { MAINTENANCE_MODE: "2027-01-31T16:00:00Z" }, expected: closed },
    { name: "stays on at the instant itself, sending the default", env: { MAINTENANCE_MODE: "2027-01-31T17:00:00Z" }, expected: closed },
    { name: "sends the default for a day off the calendar", env: { MAINTENANCE_MODE: "2027-02-30T00:00:00Z" }, expected: closed },
  ];

  it.each(cases)("$name", async ({ env, expected }) => {
    const res = await build().app.request("/account", {}, env);
    expect(await answerOf(res)).toEqual(expected);
  });

  it("sends retryAfterSeconds where the secret names no future instant, and the instant where it does", async () => {
    const { app } = build({ maintenance: { open: ["/"], retryAfterSeconds: 120 } });
    const on = await app.request("/account", {}, { ...ON });
    const until = await app.request("/account", {}, { MAINTENANCE_MODE: "2027-01-31T17:30:00Z" });
    expect([on.headers.get("retry-after"), until.headers.get("retry-after")]).toEqual(["120", "1800"]);
  });

  it("closes nothing in an app whose chain passes no maintenance", async () => {
    const app = createApp<Env>({
      middleware: (forge) => applyMiddlewareChain<Env>(forge, { csrf: false, securityHeaders: {} }),
      routes: (forge) => mapHandler(forge, "GET", "/account", () => new Response("account")),
    });
    expect(await answerOf(await app.request("/account", {}, { ...ON }))).toEqual({
      status: 200,
      body: "account",
      retryAfter: null,
      cacheControl: null,
    });
  });
});

describe("the maintenance gate — the applyAssets route", () => {
  const ownCatchAll = (app: Forge<Env>, ran: string[]) =>
    mapHandler(app, "ANY", "*", () => {
      ran.push("own");
      return new Response("own");
    });
  const env = (): Env => ({ ...ON, ASSETS: createFakeAssetsFetcher({ "/app.css": "a{}", "/static/app.css": "b{}" }) });
  const get = async (app: Forge<Env>, path: string, init: RequestInit = {}) => {
    const { status, body } = await answerOf(await app.request(path, init, env()));
    return { status, body };
  };
  const refused = { status: 503, body: BODY };

  it("serves a file, and answers the app's own 404 for a missing one", async () => {
    const { app } = build({}, (forge) => {
      forge.setNotFound(() => new Response("no such page", { status: 404 }));
      applyAssets(forge);
    });
    expect([await get(app, "/app.css"), await get(app, "/missing.css")]).toEqual([
      { status: 200, body: "a{}" },
      { status: 404, body: "no such page" },
    ]);
  });

  it("closes a mutation and a WebSocket upgrade that resolve to it", async () => {
    const { app } = build({}, (forge) => applyAssets(forge));
    expect([await get(app, "/app.css", { method: "POST" }), await get(app, "/app.css", { headers: UPGRADE })]).toEqual([refused, refused]);
  });

  it("opens only the prefix it is registered under", async () => {
    const { app } = build({}, (forge) => applyAssets(forge, "/static/*"));
    expect([await get(app, "/static/app.css"), await get(app, "/app.css")]).toEqual([{ status: 200, body: "b{}" }, refused]);
  });

  it("closes an app's own route inside the assets prefix", async () => {
    const { app, ran } = build({}, (forge, seen) => {
      applyAssets(forge, "/static/*");
      mapHandler(forge, "GET", "/static/report", () => {
        seen.push("report");
        return new Response("report");
      });
    });
    expect([await get(app, "/static/report"), ran]).toEqual([refused, []]);
  });

  it("closes an app's own `*` handler where applyAssets is not registered", async () => {
    const { app, ran } = build({}, ownCatchAll);
    expect([await get(app, "/app.css"), ran]).toEqual([refused, []]);
  });

  it("closes an app's own `*` handler where applyAssets is registered under a prefix", async () => {
    const { app, ran } = build({}, (forge, seen) => {
      ownCatchAll(forge, seen);
      applyAssets(forge, "/static/*");
    });
    expect([await get(app, "/app.css"), await get(app, "/static/app.css"), ran]).toEqual([refused, { status: 200, body: "b{}" }, []]);
  });

  it.each([{ first: "own" }, { first: "assets" }])(
    "never runs an app's own `*` handler beside applyAssets' own `*`, $first registered first",
    async ({ first }) => {
      const register = (app: Forge<Env>, seen: string[]) => {
        if (first === "own") ownCatchAll(app, seen);
        applyAssets(app);
        if (first === "assets") ownCatchAll(app, seen);
      };
      const { app, ran } = build({}, register);
      const whileOff = await app.request("/app.css", {}, { ASSETS: createFakeAssetsFetcher({ "/app.css": "a{}" }) });
      const winner = await whileOff.text();
      ran.length = 0;
      expect({ winner, answer: await get(app, "/app.css"), ran }).toEqual(
        first === "own" ? { winner: "own", answer: refused, ran: [] } : { winner: "a{}", answer: { status: 200, body: "a{}" }, ran: [] },
      );
    },
  );
});

describe("the maintenance gate — its place in the chain", () => {
  it("answers a closed route before bindings, session and globals, all of which an open one runs", async () => {
    const stages: string[] = [];
    const { app, ran } = build({
      bindings: v.pipe(
        v.looseObject({}),
        v.check(() => stages.push("bindings") > 0),
      ),
      session: sessionRecording(stages),
      globals: [
        (_context, next) => {
          stages.push("global");
          return next();
        },
      ],
    });
    const refused = await app.request("/account", {}, { ...ON });
    const whileClosed = [...stages];
    await app.request("/", {}, { ...ON });
    expect({ status: refused.status, whileClosed, whileOpen: stages, ran }).toEqual({
      status: 503,
      whileClosed: [],
      whileOpen: ["bindings", "session", "global"],
      ran: ["landing"],
    });
  });

  it("sends the security headers and request id an open page carries", async () => {
    const { app } = build();
    const names = (res: Response) => [...res.headers.keys()].filter((name) => name !== "content-type").sort();
    const open = await app.request("/", {}, { ...ON });
    const refused = await app.request("/account", {}, { ...ON });
    expect(names(refused)).toEqual([...names(open), "cache-control", "retry-after"].sort());
    expect({
      nosniff: refused.headers.get("x-content-type-options"),
      csp: refused.headers.has("content-security-policy"),
      requestId: refused.headers.has("x-request-id"),
    }).toEqual({ nosniff: "nosniff", csp: true, requestId: true });
  });
});

describe("the maintenance gate — who answers the refusal", () => {
  const refusal: Refusal = { guard: "maintenance", status: 503, retryAfter: 600 };

  function hook(by: string, seen: unknown[], answers: boolean): RefuseHook<Env> {
    return (_c, given) => {
      seen.push([by, given]);
      return answers ? new Response(by, { status: given.status, headers: { "cache-control": "public, max-age=60" } }) : undefined;
    };
  }

  it("asks its own onRefuse first, keeping no-store over the hook's Cache-Control", async () => {
    const seen: unknown[] = [];
    const { app } = build({ maintenance: { open: ["/"], onRefuse: hook("own", seen, true) }, onRefuse: hook("chain", seen, true) });
    expect([await answerOf(await app.request("/account", {}, { ...ON })), seen]).toEqual([{ ...closed, body: "own" }, [["own", refusal]]]);
  });

  it("falls to the chain's onRefuse when its own declines", async () => {
    const seen: unknown[] = [];
    const { app } = build({ maintenance: { open: ["/"], onRefuse: hook("own", seen, false) }, onRefuse: hook("chain", seen, true) });
    expect([await answerOf(await app.request("/account", {}, { ...ON })), seen]).toEqual([
      { ...closed, body: "chain" },
      [
        ["own", refusal],
        ["chain", refusal],
      ],
    ]);
  });

  it("answers a marked, retargeted fragment through refuseAsFragment", async () => {
    const onRefuse = refuseAsFragment<Env>({ target: "#main", render: () => ({ message: "Down for upgrades.", panel: "We're back soon" }) });
    const res = await build({ onRefuse }).app.request("/account", { headers: { "HX-Request": "true" } }, { ...ON });
    expect([res.headers.get("hx-retarget"), res.headers.get("forge-failure-fragment"), await answerOf(res)]).toEqual([
      "#main",
      "1",
      { ...closed, body: `<div ${ANNOUNCE_FAILURE_ATTR}="Down for upgrades.">We&#39;re back soon</div>` },
    ]);
  });

  it("answers problem+json through refuseAsProblem", async () => {
    const res = await build({ onRefuse: refuseAsProblem() }).app.request("/account", {}, { ...ON });
    expect([res.headers.get("content-type"), await answerOf(res)]).toEqual([
      "application/problem+json; charset=utf-8",
      { ...closed, body: '{"type":"about:blank","title":"Service Unavailable","status":503}' },
    ]);
  });
});

describe("the maintenance gate — an open page that fails", () => {
  const failed = (thrown: string) => [
    { level: "error", message: "Unhandled error", thrown },
    { level: "warn", message: "security.maintenance.refused", status: 503 },
    { level: "error", message: "request.completed", status: 503 },
  ];
  const broken = (app: Forge<Env>) =>
    mapHandler(app, "GET", "/robots.txt/broken", () => {
      throw new Error("no such table: posts");
    });
  const open = { maintenance: { open: ["/", "/robots.txt/*"] } };

  it("answers the maintenance 503 for one that throws, logging the original error once", async () => {
    const { app, lines } = build(open, broken);
    const res = await app.request("/robots.txt/broken", {}, { ...ON });
    expect([await answerOf(res), lines()]).toEqual([closed, failed("no such table: posts")]);
  });

  it("answers the maintenance 503 for one whose onError answers 200, asking onError once", async () => {
    const { app, lines } = build(open, broken);
    const asked: string[] = [];
    app.setOnError((error) => {
      asked.push(error.message);
      return new Response("all fine", { status: 200 });
    });
    const res = await app.request("/robots.txt/broken", {}, { ...ON });
    expect([await answerOf(res), asked, lines()]).toEqual([closed, ["no such table: posts"], failed("no such table: posts")]);
  });

  it("answers the maintenance 503 for one whose session throws, logging the original error once", async () => {
    const session = brandSessionMiddleware(() => {
      throw new Error("session store offline");
    }, undefined);
    const { app, ran, lines } = build({ session });
    const res = await app.request("/", {}, { ...ON });
    expect([await answerOf(res), ran, lines()]).toEqual([closed, [], failed("session store offline")]);
  });

  it("answers the maintenance 503 for one whose binding validation throws, logging the original error once", async () => {
    const { app, ran, lines } = build({ bindings: v.object({ DB: v.string() }) });
    const res = await app.request("/", {}, { ...ON });
    const logged = lines();
    const thrown = String(logged[0]?.thrown);
    expect([await answerOf(res), ran, logged, thrown.includes("DB")]).toEqual([closed, [], failed(thrown), true]);
  });

  it("answers the maintenance 503 for one that returns 500, logging it as open-failed and canceling its body", async () => {
    let canceled = 0;
    const { app, lines } = build(open, (forge) =>
      mapHandler(forge, "GET", "/robots.txt/five", () => new Response(new ReadableStream({ cancel: () => void (canceled += 1) }), { status: 500 })),
    );
    const res = await app.request("/robots.txt/five", {}, { ...ON });
    expect([await answerOf(res), canceled, lines()]).toEqual([
      closed,
      1,
      [
        { level: "error", message: "app.maintenance.open-failed", status: 500 },
        { level: "warn", message: "security.maintenance.refused", status: 503 },
        { level: "error", message: "request.completed", status: 503 },
      ],
    ]);
  });

  it("still answers when the abandoned body refuses to cancel", async () => {
    const { app } = build(open, (forge) =>
      mapHandler(
        forge,
        "GET",
        "/robots.txt/five",
        () => new Response(new ReadableStream({ cancel: () => Promise.reject(new Error("stuck")) }), { status: 500 }),
      ),
    );
    expect(await answerOf(await app.request("/robots.txt/five", {}, { ...ON }))).toEqual(closed);
  });

  it("replaces the Cache-Control the failed page had queued", async () => {
    const { app } = build(open, (forge) =>
      mapHandler(forge, "GET", "/robots.txt/broken", (c) => {
        setPendingHeader(c, "Cache-Control", "public, max-age=3600");
        throw new Error("late failure");
      }),
    );
    expect(await answerOf(await app.request("/robots.txt/broken", {}, { ...ON }))).toEqual(closed);
  });

  it("leaves the same failure to the app's own error answer while the switch is off", async () => {
    const { app, lines } = build(open, broken);
    app.setOnError(() => new Response("boundary", { status: 500 }));
    const res = await app.request("/robots.txt/broken");
    expect([res.status, await res.text(), lines()]).toEqual([
      500,
      "boundary",
      [
        { level: "error", message: "Unhandled error", thrown: "no such table: posts" },
        { level: "error", message: "request.completed", status: 500 },
      ],
    ]);
  });
});

describe("the maintenance gate — a failure ahead of it", () => {
  const broken = (onError?: () => Response) => {
    const logs = captureLogs();
    const app = createApp<Env>({
      config: createConfig({ db: createEnvRef("DB") }, v.object({ db: v.string() })),
      logger: logs.logger,
      ...(onError ? { onError } : {}),
      middleware: (forge) => applyMiddlewareChain<Env>(forge, { csrf: false, securityHeaders: {}, maintenance: { open: ["/"] } }),
      routes: (forge) => mapHandler(forge, "GET", "/", () => new Response("landing")),
    });
    return { app, logs };
  };

  it.each(["/", "/account"])("answers the maintenance 503 on %s where the app config does not resolve, logging the error once", async (path) => {
    const { app, logs } = broken();
    const res = await app.request(path, {}, ON);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await answerOf(res)).toEqual(closed);
    expect(logs.records.map(({ level, message }) => ({ level, message }))).toEqual([{ level: "error", message: "Unhandled error" }]);
  });

  it("answers HEAD with the same status and no body", async () => {
    const res = await broken().app.request("/", { method: "HEAD" }, ON);
    expect(await answerOf(res)).toEqual({ ...closed, body: "" });
  });

  it.each([200, 500, 502, 503])("replaces an onError page answering %i, its CDN cache headers included", async (status) => {
    const page = () => new Response("app error", { status, headers: { "cdn-cache-control": "max-age=60" } });
    const res = await broken(page).app.request("/", {}, ON);
    expect(res.headers.get("cdn-cache-control")).toBeNull();
    expect(await answerOf(res)).toEqual(closed);
  });

  it("answers the default 503 where the maintenance onRefuse throws", async () => {
    const { app } = build({
      maintenance: {
        open: ["/"],
        onRefuse: () => {
          throw new Error("page broke");
        },
      },
    });
    expect(await answerOf(await app.request("/account", {}, ON))).toEqual(closed);
  });

  it("drops the CDN cache headers of an onRefuse page", async () => {
    const onRefuse = () => new Response("ours", { status: 503, headers: { "cdn-cache-control": "max-age=60", "surrogate-control": "max-age=60" } });
    const res = await build({ maintenance: { open: ["/"], onRefuse } }).app.request("/account", {}, ON);
    expect(res.headers.get("cdn-cache-control")).toBeNull();
    expect(res.headers.get("surrogate-control")).toBeNull();
    expect(await answerOf(res)).toEqual({ ...closed, body: "ours" });
  });

  it("leaves the 500 alone while the switch is off", async () => {
    const res = await broken().app.request("/", {}, {});
    expect(res.status).toBe(500);
    expect(res.headers.get("retry-after")).toBeNull();
  });

  it("answers the maintenance 503 where a before[] middleware throws", async () => {
    const { app } = build({
      before: [
        () => {
          throw new Error("tracing broke");
        },
      ],
    });
    expect(await answerOf(await app.request("/", {}, ON))).toEqual(closed);
  });
});

describe("the maintenance gate — log levels", () => {
  it("logs a closed route's request.completed at warn, and no error", async () => {
    const { app, lines } = build();
    await app.request("/account", {}, { ...ON });
    expect(lines()).toEqual([
      { level: "warn", message: "security.maintenance.refused", status: 503 },
      { level: "warn", message: "request.completed", status: 503 },
    ]);
  });

  it.each([{ env: ON }, { env: {} }])("passes an open page's own 503 through and logs it at error, env $env", async ({ env }) => {
    const { app, lines } = build({ maintenance: { open: ["/ready"] } }, (forge) =>
      mapHandler(forge, "GET", "/ready", () => new Response("not ready", { status: 503 })),
    );
    const res = await app.request("/ready", {}, { ...env });
    expect([await res.text(), lines()]).toEqual(["not ready", [{ level: "error", message: "request.completed", status: 503 }]]);
  });

  it("logs another guard's 503 at error", async () => {
    const { app, lines } = build({
      rateLimits: { LIMIT: { limit: 5, period: 60 } },
      contributions: [{ bindings: [{ name: "LIMIT", methods: ["limit"], label: "a rate limit", optional: true }] }],
      guards: [{ paths: ["/account"], rateLimit: { binding: "LIMIT", key: () => "k" } }],
    } as Partial<MiddlewareChainOptions<Env>>);
    await app.request("/account");
    expect(lines()).toEqual([
      { level: "error", message: "security.rate-limit.refused", status: 503 },
      { level: "error", message: "request.completed", status: 503 },
    ]);
  });
});

describe("applyMiddlewareChain — a maintenance option it refuses at registration", () => {
  const register = (maintenance: MiddlewareChainOptions<Env>["maintenance"]) => () =>
    build({ maintenance } as Partial<MiddlewareChainOptions<Env>>);
  const catchAll =
    "applyMiddlewareChain: maintenance.open holds a catch-all, which would leave every page open — list only the paths that stay open; the applyAssets route is open already.";

  it("refuses an empty open list", () => {
    expect(register({ open: [] })).toThrow(
      new Error(
        "applyMiddlewareChain: maintenance.open lists no paths, so the landing page would close too — list the paths that stay open, or drop maintenance.",
      ),
    );
  });

  it.each([{ open: ["*"] }, { open: ["/*"] }, { open: ["/", "*"] }])("refuses the catch-all in $open", ({ open }) => {
    expect(register({ open })).toThrow(new Error(catchAll));
  });

  it.each([{ seconds: 0 }, { seconds: -1 }, { seconds: 1.5 }, { seconds: Number.NaN }, { seconds: Number.POSITIVE_INFINITY }])(
    "refuses a retryAfterSeconds of $seconds",
    ({ seconds }) => {
      expect(register({ open: ["/"], retryAfterSeconds: seconds })).toThrow(
        new Error(`applyMiddlewareChain: maintenance.retryAfterSeconds is ${seconds} — pass a positive whole number of seconds.`),
      );
    },
  );
});
