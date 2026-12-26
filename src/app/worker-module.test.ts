import { describe, expect, it } from "bun:test";

import { collectExecutionContext } from "../testing/context";
import { captureLogs } from "../testing/logs";
import { mapHandler } from "../testing/route";
import { createApp } from "./app";
import { Forge } from "./forge-app";
import { createWorkerModule } from "./worker-module";

interface Env {
  MAINTENANCE_MODE?: string;
  ORIGIN?: string;
}

const GOOD: Env = { ORIGIN: "https://app.example.com" };
const BASELINE = { "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "referrer-policy": "no-referrer" };

function buildApp(env: Env): Forge<Env> {
  if (env.ORIGIN === undefined) throw new Error("ORIGIN is missing");
  const app = new Forge<Env>(captureLogs().logger);
  mapHandler(app, "GET", "/", () => new Response("home"));
  mapHandler(app, "GET", "/throws", () => {
    throw new Error("handler failed");
  });
  return app;
}

const requestTo = (path: string, init?: RequestInit) => new Request(`http://localhost${path}`, init);
const executionCtx = () => collectExecutionContext().executionCtx;

describe("createWorkerModule — a build that throws", () => {
  it.each([
    { sent: "a GET", init: {}, hasBody: true },
    { sent: "a form POST", init: { method: "POST", body: new URLSearchParams({ name: "Alice" }) }, hasBody: true },
    { sent: "a HEAD", init: { method: "HEAD" }, hasBody: false },
  ])("answers $sent the hardened 500", async ({ init, hasBody }) => {
    const { logger } = captureLogs();
    const res = await createWorkerModule(buildApp, { logger }).fetch(requestTo("/", init), {}, executionCtx());
    expect(res.status).toBe(500);
    expect(Object.fromEntries(Object.keys(BASELINE).map((name) => [name, res.headers.get(name)]))).toEqual(BASELINE);
    expect((await res.text()) !== "").toBe(hasBody);
  });

  it("logs the cause once and keeps it out of the body", async () => {
    const { logger, records } = captureLogs();
    const res = await createWorkerModule(buildApp, { logger }).fetch(requestTo("/"), {}, executionCtx());
    expect(await res.text()).not.toContain("ORIGIN is missing");
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ level: "error", message: "Unhandled error", data: { thrown: { detail: "ORIGIN is missing" } } });
  });

  it("hands a logger function the request's own env", async () => {
    const { logger } = captureLogs();
    const seen: Env[] = [];
    const env: Env = {};
    const worker = createWorkerModule(buildApp, { logger: (given) => (seen.push(given), logger) });
    await worker.fetch(requestTo("/"), env, executionCtx());
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(env);
  });

  it("builds again on the next request", async () => {
    const worker = createWorkerModule(buildApp, { logger: captureLogs().logger });
    const broken = await worker.fetch(requestTo("/"), {}, executionCtx());
    const repaired = await worker.fetch(requestTo("/"), GOOD, executionCtx());
    expect([broken.status, repaired.status]).toEqual([500, 200]);
  });

  it("answers 500 to a thrown value that is no Error", async () => {
    const { logger, records } = captureLogs();
    const worker = createWorkerModule<Env>(
      () => {
        throw "no config";
      },
      { logger },
    );
    expect((await worker.fetch(requestTo("/"), GOOD, executionCtx())).status).toBe(500);
    expect(records[0]).toMatchObject({ data: { thrown: { detail: "no config" } } });
  });
});

describe("createWorkerModule — a build that throws under maintenance", () => {
  it("answers the maintenance 503 with Retry-After, and still logs the cause", async () => {
    const { logger, records } = captureLogs();
    const res = await createWorkerModule(buildApp, { logger }).fetch(requestTo("/"), { MAINTENANCE_MODE: "on" }, executionCtx());
    expect([res.status, res.headers.get("retry-after"), res.headers.get("cache-control")]).toEqual([503, "600", "no-store"]);
    expect(await res.text()).toBe("Down for maintenance. Please try again later.");
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ level: "error", message: "Unhandled error", data: { thrown: { detail: "ORIGIN is missing" } } });
  });

  it("counts Retry-After down to the instant the switch names", async () => {
    const env: Env = { MAINTENANCE_MODE: new Date(Date.now() + 90_000).toISOString() };
    const res = await createWorkerModule(buildApp, { logger: captureLogs().logger }).fetch(requestTo("/"), env, executionCtx());
    const seconds = Number(res.headers.get("retry-after"));
    expect([res.status, seconds > 60 && seconds <= 90]).toEqual([503, true]);
  });
});

describe("createWorkerModule — a build that succeeds", () => {
  function countingWorker() {
    const built: Env[] = [];
    const worker = createWorkerModule((env: Env) => {
      built.push(env);
      return buildApp(env);
    });
    return { worker, built };
  }

  it("builds once for two requests", async () => {
    const { worker, built } = countingWorker();
    const first = await worker.fetch(requestTo("/"), GOOD, executionCtx());
    const second = await worker.fetch(requestTo("/"), GOOD, executionCtx());
    expect([await first.text(), await second.text()]).toEqual(["home", "home"]);
    expect(built).toHaveLength(1);
  });

  it("does not build again after a handler throws", async () => {
    const { worker, built } = countingWorker();
    const failed = await worker.fetch(requestTo("/throws"), GOOD, executionCtx());
    const next = await worker.fetch(requestTo("/"), GOOD, executionCtx());
    expect([failed.status, next.status]).toEqual([500, 200]);
    expect(built).toHaveLength(1);
  });

  it("infers the bindings from a build that returns createApp's app", async () => {
    const worker = createWorkerModule((env: Env) => createApp<Env>({ notFound: () => new Response(env.ORIGIN) }));
    expect(await (await worker.fetch(requestTo("/"), GOOD, executionCtx())).text()).toBe("https://app.example.com");
  });

  it("refuses an async build in the type", () => {
    // @ts-expect-error -- one request cannot await a promise another request started
    expect(createWorkerModule(async (env: Env) => buildApp(env))).toHaveProperty("fetch");
  });
});
