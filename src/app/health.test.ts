import { afterEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";

import type { AppContext } from "../context/types";
import { createSharedSecretCheck } from "../security/shared-secret";
import { mapHandler } from "../testing/route";
import { Forge } from "./forge-app";
import { createHealthChecks, createHealthCheck, serveLiveness } from "./health";
import type { HealthCheckOptions, HealthChecks } from "./types";

function makeApp(checks: Parameters<typeof createHealthCheck>[0], options?: Partial<HealthCheckOptions>) {
  const app = new Forge();
  mapHandler(app, "GET", "/health", createHealthCheck(checks, { access: "allow-unauthenticated", ...options }));
  return app;
}

describe("createHealthCheck", () => {
  it("returns ok:true and 200 when all checks pass", async () => {
    const app = makeApp({ db: () => true, cache: () => true });
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; checks: Record<string, boolean> };
    expect(body.ok).toBe(true);
    expect(body.checks.db).toBe(true);
    expect(body.checks.cache).toBe(true);
  });

  it("returns ok:false and 503 when any check fails", async () => {
    const app = makeApp({ db: () => true, cache: () => false });
    const res = await app.request("/health");
    expect(res.status).toBe(503);
    const body = (await res.json()) as { ok: boolean; checks: Record<string, boolean> };
    expect(body.ok).toBe(false);
    expect(body.checks.cache).toBe(false);
  });

  it("marks a check as false when it throws", async () => {
    const app = makeApp({
      db: () => {
        throw new Error("conn refused");
      },
    });
    const res = await app.request("/health");
    expect(res.status).toBe(503);
    const body = (await res.json()) as { ok: boolean; checks: Record<string, boolean> };
    expect(body.checks.db).toBe(false);
  });

  it("supports async checks", async () => {
    const app = makeApp({ async: async () => true });
    const res = await app.request("/health");
    expect(res.status).toBe(200);
  });

  it("sets cache-control: no-store", async () => {
    const app = makeApp({});
    const res = await app.request("/health");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("returns ok:true when checks object is empty", async () => {
    const app = makeApp({});
    const res = await app.request("/health");
    const body = (await res.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  it("passes context to check functions", async () => {
    type Env = { MY_VAR?: string };
    const app = new Forge<Env>();
    mapHandler(
      app,
      "GET",
      "/health",
      createHealthCheck<Env>({ myVar: (c: AppContext<Env>) => !!(c.env as Env).MY_VAR }, { access: "allow-unauthenticated" }),
    );
    const res = await app.request("/health", {}, { MY_VAR: "present" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; checks: Record<string, boolean> };
    expect(body.checks.myVar).toBe(true);
  });

  it("reports a check still pending at the deadline as false, leaving the others their own result", async () => {
    const app = makeApp({ hung: () => new Promise<boolean>(() => {}), up: () => true, down: () => false }, { timeoutMs: 5 });
    const res = await app.request("/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, checks: { hung: false, up: true, down: false } });
  });

  it("still passes an immediately answering check under a deadline of zero", async () => {
    const app = makeApp({ up: () => true, later: async () => true }, { timeoutMs: 0 });
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, checks: { up: true, later: true } });
  });

  it("gives a check at least a millisecond under a deadline of zero or less", async () => {
    for (const timeoutMs of [0, -5]) {
      const app = makeApp({ up: () => true }, { timeoutMs });
      const timers = spyOn(globalThis, "setTimeout");
      try {
        await app.request("/health");
        expect(timers.mock.calls.map(([, delay]) => delay)).toEqual([1]);
      } finally {
        timers.mockRestore();
      }
    }
  });

  it("waits well past a few milliseconds for a slow check when no deadline is given", async () => {
    const app = makeApp({ slow: () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 25)) });
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, checks: { slow: true } });
  });
});

describe("createHealthChecks", () => {
  it("reports every contribution's checks in array order", async () => {
    const health = createHealthChecks([{ db: () => true }, { cache: () => true, queue: () => true }]);
    const app = new Forge();
    mapHandler(app, "GET", "/health", health.handler({ access: "allow-unauthenticated" }));
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(Object.keys(((await res.json()) as { checks: Record<string, boolean> }).checks)).toEqual(["db", "cache", "queue"]);
    expect(Object.keys(createHealthChecks([{ cache: () => true }, { db: () => true }]).checks())).toEqual(["cache", "db"]);
  });

  describe("a check name two contributions share", () => {
    it("throws, naming the check", () => {
      expect(() => createHealthChecks([{ db: () => true }, { cache: () => true, db: () => false }])).toThrow(
        'createHealthChecks: the check "db" is already contributed.',
      );
    });

    it("names the first clashing check when a contribution repeats several", () => {
      expect(() =>
        createHealthChecks([
          { db: () => true, cache: () => true },
          { queue: () => true, cache: () => true, db: () => true },
        ]),
      ).toThrow('createHealthChecks: the check "cache" is already contributed.');
    });

    it("is not raised by distinct names", () => {
      expect(Object.keys(createHealthChecks([{ db: () => true }, { cache: () => true }]).checks())).toEqual(["db", "cache"]);
    });
  });
});

describe("createHealthChecks — the route it answers", () => {
  async function answer(health: HealthChecks, options?: Partial<HealthCheckOptions>) {
    const app = new Forge();
    mapHandler(app, "GET", "/health", health.handler({ access: "allow-unauthenticated", ...options }));
    const res = await app.request("/health");
    return { status: res.status, cacheControl: res.headers.get("cache-control"), body: (await res.json()) as unknown };
  }

  it("answers 200 with no checks when nothing is contributed", async () => {
    expect(await answer(createHealthChecks([]))).toEqual({ status: 200, cacheControl: "no-store", body: { ok: true, checks: {} } });
  });

  it("answers 503 when one contributed check fails, reporting the others' own results", async () => {
    const health = createHealthChecks([{ db: () => true }, { cache: () => false }]);
    expect(await answer(health)).toEqual({ status: 503, cacheControl: "no-store", body: { ok: false, checks: { db: true, cache: false } } });
  });

  it("reports a contributed check still pending at the handler's deadline as false", async () => {
    const health = createHealthChecks([{ hung: () => new Promise<boolean>(() => {}), up: () => true }]);
    expect(await answer(health, { timeoutMs: 10 })).toEqual({
      status: 503,
      cacheControl: "no-store",
      body: { ok: false, checks: { hung: false, up: true } },
    });
  });

  it("reports a contributed check that throws as false", async () => {
    const health = createHealthChecks([
      {
        db: () => {
          throw new Error("conn refused");
        },
      },
    ]);
    expect(await answer(health)).toEqual({ status: 503, cacheControl: "no-store", body: { ok: false, checks: { db: false } } });
  });

  it("hands each check this request's context", async () => {
    type Env = { MY_VAR?: string };
    const health = createHealthChecks<Env>([{ myVar: (c) => c.env.MY_VAR === "present" }]);
    const app = new Forge<Env>();
    mapHandler(app, "GET", "/health", health.handler({ access: "allow-unauthenticated" }));
    expect((await app.request("/health", {}, { MY_VAR: "present" })).status).toBe(200);
    expect((await app.request("/health", {}, {})).status).toBe(503);
  });
});

describe("createHealthChecks — what it holds", () => {
  it("returns a frozen result whose checks are frozen and the same on every read", async () => {
    const db = () => true;
    const health = createHealthChecks([{ db }]);
    expect(Object.isFrozen(health)).toBe(true);
    expect(Object.isFrozen(health.checks())).toBe(true);
    expect(health.checks()).toBe(health.checks());
    expect(() => {
      (health.checks() as Record<string, () => boolean>)["injected"] = () => false;
    }).toThrow(TypeError);

    expect(Object.keys(health.checks())).toEqual(["db"]);
    expect(health.checks()["db"]).toBe(db);
    const app = new Forge();
    mapHandler(app, "GET", "/health", health.handler({ access: "allow-unauthenticated" }));
    expect(await (await app.request("/health")).json()).toEqual({ ok: true, checks: { db: true } });
  });

  it("keeps its checks when a caller later changes a record it passed", () => {
    const passed: Record<string, () => boolean> = { db: () => true };
    const health = createHealthChecks([passed]);
    passed["late"] = () => false;
    expect(Object.keys(health.checks())).toEqual(["db"]);
  });

  it("accepts an empty contribution and adds nothing", () => {
    expect(createHealthChecks([{}]).checks()).toEqual({});
  });

  it("accepts a readonly record of checks, the shape a binding's mount hands out", () => {
    const mounted: Readonly<Record<string, (c: AppContext) => boolean | Promise<boolean>>> = Object.freeze({
      DB: () => true,
      "DB:schema": async () => true,
    });
    expect(Object.keys(createHealthChecks([mounted]).checks())).toEqual(["DB", "DB:schema"]);
  });
});

function counted(verdict: () => boolean = () => true) {
  let runs = 0;
  return {
    check: () => {
      runs += 1;
      return verdict();
    },
    runs: () => runs,
  };
}

type ProbeEnv = { FLAG?: string; HEALTH_SECRET?: string };

const SECRET = "0123456789abcdef0123456789abcdef";
const HOLD_MS = 30_000;
const ACCESS_REQUIRED =
  'createHealthCheck: options.access is required — pass an access check, such as createSharedSecretCheck from @y-core/forge/security, or "allow-unauthenticated".';

describe("serveLiveness", () => {
  it("answers 200 with { ok: true }, no-store and a JSON content type", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/live", serveLiveness);
    const res = await app.request("/live");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ ok: true });
  });

  it("runs no check, and still answers 200 while the deep check would fail", async () => {
    const db = counted(() => false);
    const app = new Forge();
    mapHandler(app, "GET", "/live", serveLiveness);
    mapHandler(app, "GET", "/deep", createHealthCheck({ db: db.check }, { access: "allow-unauthenticated" }));
    for (let i = 0; i < 3; i += 1) expect((await app.request("/live")).status).toBe(200);
    expect(db.runs()).toBe(0);
    expect((await app.request("/deep")).status).toBe(503);
    expect((await app.request("/live")).status).toBe(200);
  });

  it("answers the same bytes whatever the request carries", async () => {
    const app = new Forge<ProbeEnv>();
    mapHandler(app, "GET", "/live", serveLiveness);
    const plain = await app.request("/live", {}, {});
    const dressed = await app.request("/live?verbose=1", { headers: { "x-health-secret": SECRET, cookie: "a=b" } }, { FLAG: "on" });
    expect([dressed.status, await dressed.text()]).toEqual([plain.status, await plain.text()]);
  });
});

describe("createHealthCheck — access", () => {
  it("refuses a request its access refuses with 403 before any check runs", async () => {
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: db.check }, { access: () => false }));
    const res = await app.request("/health");
    expect([res.status, res.headers.get("cache-control"), await res.text(), db.runs()]).toEqual([403, "no-store", "Forbidden", 0]);
  });

  it("refuses a request an async access resolves false for, running nothing", async () => {
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: db.check }, { access: async () => false }));
    const res = await app.request("/health");
    expect([res.status, await res.text(), db.runs()]).toEqual([403, "Forbidden", 0]);
  });

  it("runs the checks for a request its access admits", async () => {
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: db.check }, { access: async () => true }));
    const res = await app.request("/health");
    expect([res.status, await res.json(), db.runs()]).toEqual([200, { ok: true, checks: { db: true } }, 1]);
  });

  it("runs the checks with no predicate under allow-unauthenticated", async () => {
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: db.check }, { access: "allow-unauthenticated" }));
    expect([(await app.request("/health")).status, db.runs()]).toEqual([200, 1]);
  });

  it("hands access the request's context, its headers and its env", async () => {
    const app = new Forge<ProbeEnv>();
    const access = (c: AppContext<ProbeEnv>) => c.request.headers.get("x-probe") === "yes" && c.env.FLAG === "on";
    mapHandler(app, "GET", "/health", createHealthCheck<ProbeEnv>({ up: () => true }, { access }));
    const answer = async (probe: string, env: ProbeEnv) => {
      const res = await app.request("/health", { headers: { "x-probe": probe } }, env);
      return [res.status, await res.text()];
    };
    expect([await answer("yes", { FLAG: "on" }), await answer("no", { FLAG: "on" }), await answer("yes", { FLAG: "off" })]).toEqual([
      [200, '{"ok":true,"checks":{"up":true}}'],
      [403, "Forbidden"],
      [403, "Forbidden"],
    ]);
  });

  it("fails the request through the app's error handler when access throws, running nothing", async () => {
    const db = counted();
    const app = new Forge();
    const access = () => {
      throw new Error("access broke");
    };
    mapHandler(app, "GET", "/health", createHealthCheck({ db: db.check }, { access }));
    const written = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect([(await app.request("/health")).status, db.runs()]).toEqual([500, 0]);
    } finally {
      written.mockRestore();
    }
  });

  it("never answers a refused request from a held result", async () => {
    const db = counted();
    const app = new Forge<ProbeEnv>();
    const access = (c: AppContext<ProbeEnv>) => c.request.headers.get("x-probe") === "yes";
    mapHandler(app, "GET", "/health", createHealthCheck<ProbeEnv>({ db: db.check }, { access }));
    const env: ProbeEnv = {};
    expect((await app.request("/health", { headers: { "x-probe": "yes" } }, env)).status).toBe(200);
    const refused = await app.request("/health", {}, env);
    expect([refused.status, await refused.text(), db.runs()]).toEqual([403, "Forbidden", 1]);
  });

  it("cannot be built without access", () => {
    // @ts-expect-error access is required
    expect(() => createHealthCheck({ db: () => true }, {})).toThrow(ACCESS_REQUIRED);
    expect(() => createHealthCheck({}, undefined as never)).toThrow(ACCESS_REQUIRED);
    expect(() => createHealthCheck({}, { access: "yes" } as never)).toThrow(ACCESS_REQUIRED);
    expect(() => createHealthChecks([]).handler({} as never)).toThrow(ACCESS_REQUIRED);
  });
});

describe("createHealthCheck — the 30-second hold", () => {
  afterEach(() => setSystemTime());

  it("shares one run between concurrent requests under one env", async () => {
    let release: (ok: boolean) => void = () => {};
    const gate = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    let runs = 0;
    const app = new Forge();
    const slow = () => {
      runs += 1;
      return gate;
    };
    mapHandler(app, "GET", "/health", createHealthCheck({ slow }, { access: "allow-unauthenticated" }));
    const env = {};
    const pending = Promise.all([app.request("/health", {}, env), app.request("/health", {}, env)]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runs).toBe(1);
    release(true);
    const bodies = await Promise.all((await pending).map((res) => res.json()));
    expect([runs, bodies[0], bodies[1]]).toEqual([1, { ok: true, checks: { slow: true } }, { ok: true, checks: { slow: true } }]);
  });

  it("runs the checks once inside the window and again once it has passed", async () => {
    const start = Date.UTC(2026, 0, 1);
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: db.check }, { access: "allow-unauthenticated" }));
    const env = {};
    setSystemTime(new Date(start));
    await app.request("/health", {}, env);
    setSystemTime(new Date(start + HOLD_MS - 1));
    await app.request("/health", {}, env);
    expect(db.runs()).toBe(1);
    setSystemTime(new Date(start + HOLD_MS));
    await app.request("/health", {}, env);
    expect(db.runs()).toBe(2);
  });

  it("holds a failing result as long as a passing one", async () => {
    const start = Date.UTC(2026, 0, 1);
    let healthy = false;
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: () => healthy }, { access: "allow-unauthenticated" }));
    const env = {};
    setSystemTime(new Date(start));
    expect((await app.request("/health", {}, env)).status).toBe(503);
    healthy = true;
    expect((await app.request("/health", {}, env)).status).toBe(503);
    setSystemTime(new Date(start + HOLD_MS));
    expect((await app.request("/health", {}, env)).status).toBe(200);
  });

  it("holds a result per env", async () => {
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: db.check }, { access: "allow-unauthenticated" }));
    await app.request("/health", {}, {});
    await app.request("/health", {}, {});
    expect(db.runs()).toBe(2);
  });

  it("holds a result per handler, even over one shared check", async () => {
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/a", createHealthCheck({ db: db.check }, { access: "allow-unauthenticated" }));
    mapHandler(app, "GET", "/b", createHealthCheck({ db: db.check }, { access: "allow-unauthenticated" }));
    const env = {};
    for (const path of ["/a", "/b", "/a", "/b"]) await app.request(path, {}, env);
    expect(db.runs()).toBe(2);
  });

  it("builds a fresh response for each held answer", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: () => true }, { access: "allow-unauthenticated" }));
    const env = {};
    for (let i = 0; i < 2; i += 1) {
      const res = await app.request("/health", {}, env);
      expect([res.headers.get("cache-control"), await res.json()]).toEqual(["no-store", { ok: true, checks: { db: true } }]);
    }
  });

  it("holds nothing when the request carries no env object, running the checks each time", async () => {
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: db.check }, { access: "allow-unauthenticated" }));
    const statuses = [(await app.request("/health", {}, null as never)).status, (await app.request("/health", {}, null as never)).status];
    expect([statuses, db.runs()]).toEqual([[200, 200], 2]);
  });

  it("runs the checks again when the held run rejects, as workerd may once the request that started it is gone", async () => {
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: db.check }, { access: "allow-unauthenticated" }));
    const env = {};
    const refused = spyOn(Promise, "allSettled").mockImplementation(() => {
      refused.mockRestore();
      return Promise.reject(new Error("cross-request promise"));
    });
    expect((await app.request("/health", {}, env)).status).toBe(500);
    const res = await app.request("/health", {}, env);
    expect([res.status, await res.json()]).toEqual([200, { ok: true, checks: { db: true } }]);
  });

  it("runs the checks again past its own deadline when the held run never settles", async () => {
    let calls = 0;
    const db = () => {
      calls += 1;
      return calls === 1 ? new Promise<boolean>(() => {}) : true;
    };
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db }, { access: "allow-unauthenticated", timeoutMs: 20 }));
    const env = {};
    const canceled = spyOn(globalThis, "setTimeout").mockImplementation((() => {
      canceled.mockRestore();
      return 0;
    }) as never);
    void app.request("/health", {}, env);
    await Promise.resolve();
    const res = await app.request("/health", {}, env);
    expect([res.status, await res.json(), calls]).toEqual([200, { ok: true, checks: { db: true } }, 2]);
  });

  it("starts one further run for every request waiting on a held run that never settles, and holds its result from then", async () => {
    let calls = 0;
    const db = () => {
      calls += 1;
      return calls === 1 ? new Promise<boolean>(() => {}) : true;
    };
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db }, { access: "allow-unauthenticated", timeoutMs: 20 }));
    const env = {};
    const canceled = spyOn(globalThis, "setTimeout").mockImplementation((() => {
      canceled.mockRestore();
      return 0;
    }) as never);
    void app.request("/health", {}, env);
    await Promise.resolve();
    const answers = await Promise.all(Array.from({ length: 20 }, () => app.request("/health", {}, env)));
    expect([answers.map((res) => res.status), calls]).toEqual([Array.from({ length: 20 }, () => 200), 2]);
  });

  it("starts one further run for every request waiting on a held run that rejects", async () => {
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthCheck({ db: db.check }, { access: "allow-unauthenticated" }));
    const env = {};
    const refused = spyOn(Promise, "allSettled").mockImplementation(() => {
      refused.mockRestore();
      return Promise.reject(new Error("cross-request promise"));
    });
    const starter = app.request("/health", {}, env);
    const answers = await Promise.all([starter, ...Array.from({ length: 20 }, () => app.request("/health", {}, env))]);
    expect([answers.map((res) => res.status), db.runs()]).toEqual([[500, ...Array.from({ length: 20 }, () => 200)], 2]);
  });

  it("holds createHealthChecks' handler result as createHealthCheck does", async () => {
    const db = counted();
    const app = new Forge();
    mapHandler(app, "GET", "/health", createHealthChecks([{ db: db.check }]).handler({ access: "allow-unauthenticated" }));
    const env = {};
    await app.request("/health", {}, env);
    await app.request("/health", {}, env);
    expect(db.runs()).toBe(1);
  });
});

describe("createHealthCheck — behind createSharedSecretCheck", () => {
  it("runs the checks only for a request carrying the secret", async () => {
    const db = counted();
    const app = new Forge<ProbeEnv>();
    const access = createSharedSecretCheck<ProbeEnv>("x-health-secret", (env) => env.HEALTH_SECRET ?? "");
    mapHandler(app, "GET", "/health", createHealthCheck<ProbeEnv>({ db: db.check }, { access }));
    const env: ProbeEnv = { HEALTH_SECRET: SECRET };
    const answer = async (headers: HeadersInit) => {
      const res = await app.request("/health", { headers }, env);
      return [res.status, await res.text(), db.runs()];
    };
    expect(await answer({})).toEqual([403, "Forbidden", 0]);
    expect(await answer({ "x-health-secret": SECRET })).toEqual([200, '{"ok":true,"checks":{"db":true}}', 1]);
    expect(await answer({ "x-health-secret": `${SECRET}x` })).toEqual([403, "Forbidden", 1]);
  });
});
