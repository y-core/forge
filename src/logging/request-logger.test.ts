import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { Forge } from "../app/forge-app";
import { RequestContext } from "../context/types";
import type { KVNamespace } from "../storage/kv/types";
import { collectExecutionContext, createFakeExecutionContext, createTestContext } from "../testing/context";
import { mapHandler } from "../testing/route";
import { createConsoleChannel, withLevels } from "./channels";
import { createKvLogChannel } from "./kv-channel";
import { createLogger } from "./logger";
import { defineLogRedaction } from "./redact";
import { loggerFor, plannedRefusalCtx, requestLog, createRequestLogger } from "./request-logger";
import type { LogChannel, LogRecord, RequestLoggerOptions } from "./types";

function makeCapture(): { records: LogRecord[]; channel: LogChannel } {
  const records: LogRecord[] = [];
  return {
    records,
    channel: {
      write: (r) => {
        records.push(r);
      },
    },
  };
}

function makeAsyncCapture(delaysMs: number[] = [1, 30]): { records: LogRecord[]; channel: LogChannel } {
  const records: LogRecord[] = [];
  let writes = 0;
  return {
    records,
    channel: {
      write: (r) => {
        const delay = delaysMs[Math.min(writes++, delaysMs.length - 1)] ?? 1;
        return new Promise<void>((resolve) => {
          setTimeout(() => {
            records.push(r);
            resolve();
          }, delay);
        });
      },
    },
  };
}

function makeApp(channel: LogChannel, extraBindings?: Record<string, unknown>) {
  const app = new Forge();
  app.use("*", createRequestLogger(extraBindings ? { channels: () => [channel], bindings: () => extraBindings } : { channels: () => [channel] }));
  mapHandler(app, "GET", "/test", (c) => {
    const log = requestLog.get(c);
    log.info("handler ran");
    return new Response("ok");
  });
  return app;
}

describe("createRequestLogger", () => {
  it("sets logger on the context", async () => {
    const { channel } = makeCapture();
    const app = makeApp(channel);
    const res = await app.request("/test");
    expect(res.status).toBe(200);
  });

  it("emitted records carry the custom bindings", async () => {
    const { records, channel } = makeCapture();
    const app = makeApp(channel, { requestId: "test-req-1" });

    await app.request("/test");

    expect(records).toHaveLength(2);
    expect(records[0]!.data?.requestId).toBe("test-req-1");
    expect(records[0]!.message).toBe("handler ran");
    expect(records[1]!.data?.requestId).toBe("test-req-1");
  });

  it("emitted records have the correct level and message", async () => {
    const { records, channel } = makeCapture();
    const app = makeApp(channel);

    await app.request("/test");

    expect(records[0]!.level).toBe("info");
    expect(records[0]!.message).toBe("handler ran");
  });

  it("uses 'request' as the default prefix", async () => {
    const { records, channel } = makeCapture();
    const app = makeApp(channel);

    await app.request("/test");

    expect(records[0]!.prefix).toBe("request");
  });

  it("uses the custom prefix when provided", async () => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ prefix: "worker", channels: () => [channel] }));
    mapHandler(app, "GET", "/test", (c) => {
      requestLog.get(c).info("msg");
      return new Response("ok");
    });

    await app.request("/test");

    expect(records[0]!.prefix).toBe("worker");
  });

  it("flush is invoked — waitUntil receives the flush promise", async () => {
    const { executionCtx: mockCtx, pending: flushed, drain } = collectExecutionContext();

    const { channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel] }));
    mapHandler(app, "GET", "/test", (c) => {
      requestLog.get(c).info("msg");
      return new Response("ok");
    });

    await app.fetch(new Request("http://localhost/test"), {}, mockCtx);

    expect(flushed.length).toBeGreaterThan(0);
    await drain();
  });

  it("async channel writes are included in the flush", async () => {
    const order: string[] = [];
    const asyncChannel: LogChannel = {
      write: (_r) =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            order.push("async-done");
            resolve();
          }, 5);
        }),
    };

    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [asyncChannel] }));
    mapHandler(app, "GET", "/test", (c) => {
      requestLog.get(c).info("trigger");
      return new Response("ok");
    });

    await app.request("/test");
    order.push("after-request");

    expect(order).toStrictEqual(["async-done", "async-done", "after-request"]);
  });
});

describe("createRequestLogger — per-request summary record", () => {
  function makeStatusApp(channel: LogChannel, status: number) {
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel] }));
    mapHandler(app, "GET", "/thing", () => new Response("body", { status }));
    return app;
  }

  it("emits one summary record with method, path, routePattern, status, and duration", async () => {
    const { records, channel } = makeCapture();
    const app = makeStatusApp(channel, 200);

    await app.request("/thing");

    expect(records).toHaveLength(1);
    const summary = records[0]!;
    expect(summary.message).toBe("request.completed");
    expect(Object.keys(summary.data ?? {})).toStrictEqual(["method", "path", "routePattern", "status", "duration"]);
    expect(summary.data?.method).toBe("GET");
    expect(summary.data?.path).toBe("/thing");
    expect(summary.data?.status).toBe(200);
    expect(typeof summary.data?.duration).toBe("number");
  });

  it("keeps a query-string secret out of both the message and the recorded path", async () => {
    const { records, channel } = makeCapture();
    const app = makeStatusApp(channel, 200);

    await app.request("/thing?token=secret&x=1");

    expect(records[0]!.message).toBe("request.completed");
    expect(records[0]!.data?.path).toBe("/thing");
    expect(JSON.stringify(records[0])).not.toContain("secret");
  });

  it("logs 2xx responses at info level", async () => {
    const { records, channel } = makeCapture();
    await makeStatusApp(channel, 200).request("/thing");
    expect(records[0]!.level).toBe("info");
  });

  it.each([
    [399, "info"],
    [400, "warn"],
    [404, "warn"],
    [499, "warn"],
    [500, "error"],
    [503, "error"],
  ] as const)("logs a %d response at %s level", async (status, level) => {
    const { records, channel } = makeCapture();
    await makeStatusApp(channel, status).request("/thing");
    expect(records.map((record) => ({ level: record.level, status: record.data?.status }))).toEqual([{ level, status }]);
  });

  it.each([
    { status: 503, planned: true, level: "warn" },
    { status: 503, planned: false, level: "error" },
    { status: 500, planned: false, level: "error" },
  ] as const)("logs a $status at $level where the refusal's planned mark is $planned", async ({ status, planned, level }) => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel] }));
    mapHandler(app, "GET", "/thing", (c) => {
      if (planned) plannedRefusalCtx.set(c, true);
      return new Response("body", { status });
    });
    await app.request("/thing");
    expect(records.map((record) => ({ level: record.level, message: record.message, status: record.data?.status }))).toEqual([
      { level, message: "request.completed", status },
    ]);
  });

  it("keeps a throw after the planned mark at error", async () => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel] }), (c) => {
      plannedRefusalCtx.set(c, true);
      throw new Error("maintenance page bug");
    });
    mapHandler(app, "GET", "/thing", () => new Response("unreached"));
    await app.request("/thing");
    expect(records.map(({ level, message }) => ({ level, message }))).toEqual([
      { level: "error", message: "request.failed" },
      { level: "error", message: "Unhandled error" },
    ]);
  });

  it("a 200 summary carries no error field", async () => {
    const { records, channel } = makeCapture();
    const app = makeStatusApp(channel, 200);

    await app.request("/thing");

    expect(records).toHaveLength(1);
    expect(records[0]!.level).toBe("info");
    expect(Object.keys(records[0]!.data ?? {}).sort()).toStrictEqual(["duration", "method", "path", "routePattern", "status"]);
  });

  it("a throwing handler yields the boundary's serialized-error record and an error-level 500 summary", async () => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel] }));
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });

    const res = await app.request("/boom");

    expect(res.status).toBe(500);
    expect(records).toHaveLength(2);

    const detail = records[0]!;
    expect(detail.level).toBe("error");
    expect(detail.message).toBe("Unhandled error");
    const error = detail.data?.thrown as { type: string; detail: string; stack?: string };
    expect(error.type).toBe("Error");
    expect(error.detail).toBe("handler exploded");
    expect(typeof error.stack).toBe("string");

    const summary = records[1]!;
    expect(summary.level).toBe("error");
    expect(summary.message).toBe("request.completed");
    expect(summary.data?.status).toBe(500);
  });

  it("the boundary's error record inherits the request bindings, keeping the 500 correlated", async () => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel], bindings: () => ({ requestId: "req-boom-1" }) }));
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });

    await app.request("/boom");

    expect(records.map((r) => r.data?.requestId)).toStrictEqual(["req-boom-1", "req-boom-1"]);
  });

  it("a throw escaping next() emits this middleware's error record, then rethrows for the boundary", async () => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel] }));
    app.use("*", () => {
      throw new Error("middleware exploded");
    });
    mapHandler(app, "GET", "/boom", () => new Response("unreached"));

    await app.request("/boom").catch(() => undefined);

    expect(records.map((r) => r.message)).toStrictEqual(["request.failed", "Unhandled error"]);
    const rec = records[0]!;
    expect(rec.level).toBe("error");
    expect(Object.keys(rec.data ?? {})).toStrictEqual(["method", "path", "routePattern", "duration", "thrown"]);
    const error = rec.data?.thrown as { type: string; detail: string; stack?: string };
    expect(error.type).toBe("Error");
    expect(error.detail).toBe("middleware exploded");
    expect(typeof error.stack).toBe("string");
  });

  it("emits no record when the throw is a client abort", async () => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel] }));
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });

    const res = await app.fetch(new Request("http://localhost/boom", { signal: AbortSignal.abort() }), {}, createFakeExecutionContext());

    expect(res.status).toBe(499);
    expect(records).toStrictEqual([]);
  });

  it("emits no record and rethrows when the client leaves while the request is still running", async () => {
    const { records, channel } = makeCapture();
    const client = new AbortController();
    const context = createTestContext(new Request("http://localhost/boom", { signal: client.signal }));
    const handled = createRequestLogger({ channels: () => [channel] })(context, async () => {
      client.abort();
      throw new Error("handler exploded");
    });

    await expect(handled).rejects.toThrow("handler exploded");
    expect(records).toStrictEqual([]);
  });
});

describe("createRequestLogger — flush windows under an asynchronous channel", () => {
  function makeGuardThrowApp(channel: LogChannel) {
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel], bindings: () => ({ requestId: "req-async-1" }) }));
    app.use("*", () => {
      throw new Error("middleware exploded");
    });
    mapHandler(app, "GET", "/boom", () => new Response("unreached"));
    return app;
  }

  it("a guard throw persists both records, not just the one inside createRequestLogger's window", async () => {
    const { records, channel } = makeAsyncCapture();

    const res = await makeGuardThrowApp(channel).request("/boom");

    expect(res.status).toBe(500);
    expect(records.map((r) => r.message)).toStrictEqual(["request.failed", "Unhandled error"]);
  });

  it("keeps the two records correlated by requestId across the separate flush windows", async () => {
    const { records, channel } = makeAsyncCapture();

    await makeGuardThrowApp(channel).request("/boom");

    expect(records.map((r) => r.data?.requestId)).toStrictEqual(["req-async-1", "req-async-1"]);
  });

  it("the handler-throw path still persists both records", async () => {
    const { records, channel } = makeAsyncCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel] }));
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });

    const res = await app.request("/boom");

    expect(res.status).toBe(500);
    expect(records.map((r) => r.message)).toStrictEqual(["Unhandled error", "request.completed"]);
  });
});

describe("createRequestLogger — a failing channel never changes the request outcome", () => {
  const failingChannel: LogChannel = { write: () => Promise.reject(new Error("channel down")) };

  let reports: string[] = [];
  let originalError: typeof console.error;

  beforeEach(() => {
    reports = [];
    originalError = console.error;
    console.error = (...args: unknown[]) => reports.push(args.map(String).join(" "));
  });

  afterEach(() => {
    console.error = originalError;
  });

  function makeFailingChannelApp() {
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [failingChannel] }));
    mapHandler(app, "GET", "/test", (c) => {
      requestLog.get(c).info("handler ran");
      return new Response("ok");
    });
    return app;
  }

  it("returns the response unchanged when the flush is handed to waitUntil", async () => {
    const { executionCtx: mockCtx, pending: flushed, drain } = collectExecutionContext();

    const res = await makeFailingChannelApp().fetch(new Request("http://localhost/test"), {}, mockCtx);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(flushed.length).toBeGreaterThan(0);
    await expect(drain()).resolves.toBeUndefined();
  });

  it("returns the response unchanged on the no-executionCtx fallback branch", async () => {
    const res = await makeFailingChannelApp().request("/test");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(reports).toHaveLength(2);
    expect(JSON.parse(reports[0]!).message).toBe("log channel write failed");
  });

  it("a throw escaping next() reaches the boundary unmasked by the flush failure", async () => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel, failingChannel] }));
    app.use("*", () => {
      throw new Error("middleware exploded");
    });
    mapHandler(app, "GET", "/boom", () => new Response("unreached"));

    const res = await app.request("/boom");

    expect(res.status).toBe(500);
    const detail = records.find((r) => r.message === "Unhandled error");
    expect((detail?.data?.thrown as { detail: string } | undefined)?.detail).toBe("middleware exploded");
  });
});

describe("createRequestLogger — persisted error detail", () => {
  it("the 500 error record keeps its stack live but not in KV under the persistStack default", async () => {
    const persisted: string[] = [];
    const kv = {
      put: (_key: string, value: string) => {
        persisted.push(value);
        return Promise.resolve();
      },
      list: () => Promise.resolve({ keys: [], list_complete: true }),
    } as unknown as KVNamespace;

    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel, createKvLogChannel(kv, { purgeProbability: 0 })] }));
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("handler exploded");
    });

    await app.request("/boom");

    const live = records[0]!.data?.thrown as { type: string; detail: string; stack?: string };
    expect(typeof live.stack).toBe("string");

    const stored = persisted.map((raw) => JSON.parse(raw) as { message: string; data?: { thrown?: Record<string, unknown> } });
    const storedDetail = stored.find((r) => r.message === "Unhandled error");
    expect(storedDetail).toBeDefined();
    expect(storedDetail?.data?.thrown).toStrictEqual({ type: "Error", detail: "handler exploded" });
  });
});

describe("createRequestLogger — minLevel", () => {
  it("a static minLevel drops records below it, including the info summary", async () => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel], minLevel: "warn" }));
    mapHandler(app, "GET", "/test", (c) => {
      const log = requestLog.get(c);
      log.info("dropped");
      log.warn("kept");
      return new Response("ok");
    });

    await app.request("/test");

    expect(records).toHaveLength(1);
    expect(records[0]!.message).toBe("kept");
  });

  it("a minLevel resolver is called per request and applies its result", async () => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel], minLevel: (c) => (c.request.headers.get("x-quiet") ? "error" : undefined) }));
    mapHandler(app, "GET", "/test", (c) => {
      requestLog.get(c).info("handler ran");
      return new Response("ok");
    });

    await app.request("/test", { headers: { "x-quiet": "1" } });
    expect(records).toHaveLength(0);

    await app.request("/test");
    expect(records).toHaveLength(2);
  });
});

describe("createRequestLogger — per-channel level allowlists", () => {
  it("a channels factory wrapping in withLevels([]) suppresses every record, response and flush intact", async () => {
    const { records, channel } = makeCapture();
    const { executionCtx: mockCtx, pending: flushed, drain } = collectExecutionContext();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [withLevels(channel, [])] }));
    mapHandler(app, "GET", "/test", (c) => {
      requestLog.get(c).info("handler ran");
      return new Response("ok");
    });

    const res = await app.fetch(new Request("http://localhost/test"), {}, mockCtx);

    expect(res.status).toBe(200);
    expect(records).toHaveLength(0);
    expect(flushed.length).toBeGreaterThan(0);
    await drain();
  });

  it("a withLevels(['warn','error']) channel drops a 200 summary and keeps 404 and 500 — the e2e posture", async () => {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [withLevels(channel, ["warn", "error"])] }));
    mapHandler(app, "GET", "/ok", () => new Response("ok"));
    mapHandler(app, "GET", "/missing", () => new Response("nope", { status: 404 }));
    mapHandler(app, "GET", "/boom", () => new Response("bang", { status: 500 }));

    await app.request("/ok");
    expect(records).toHaveLength(0);

    await app.request("/missing");
    await app.request("/boom");

    expect(records.map((r) => [r.level, r.data?.status])).toStrictEqual([
      ["warn", 404],
      ["error", 500],
    ]);
  });
});

describe("createRequestLogger — onChannelError", () => {
  let capturedErrors: string[] = [];
  let originalError: typeof console.error;

  beforeEach(() => {
    capturedErrors = [];
    originalError = console.error;
    console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(" "));
  });

  afterEach(() => {
    console.error = originalError;
  });

  function failingChannel(error: unknown): LogChannel {
    return { write: () => Promise.reject(error) };
  }

  function makeFailingApp(error: unknown, onChannelError?: (e: unknown) => void) {
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [failingChannel(error)], ...(onChannelError !== undefined ? { onChannelError } : {}) }));
    mapHandler(app, "GET", "/test", (c) => {
      requestLog.get(c).info("handler ran");
      return new Response("ok");
    });
    return app;
  }

  it("threads the option through to the per-request logger", async () => {
    const errors: unknown[] = [];
    const boom = new Error("kv down");
    const app = makeFailingApp(boom, (e) => {
      errors.push(e);
    });

    const res = await app.request("/test");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(errors).toStrictEqual([boom, boom]);
    expect(capturedErrors).toStrictEqual([]);
  });

  it("a throwing hook does not become a request failure", async () => {
    let calls = 0;
    const app = makeFailingApp(new Error("kv down"), () => {
      calls += 1;
      throw new Error("the reporter is broken too");
    });

    const res = await app.request("/test");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(calls).toBe(2);
    expect(capturedErrors).toStrictEqual([]);
  });

  it("falls back to the default console.error report when the option is omitted", async () => {
    const boom = new Error("kv down");
    const app = makeFailingApp(boom);

    const res = await app.request("/test");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(capturedErrors).toHaveLength(2);
    const report = JSON.parse(capturedErrors[0]!);
    expect(Object.keys(report)).toStrictEqual(["thrown", "level", "prefix", "message", "timestamp"]);
    expect(report.message).toBe("log channel write failed");
    expect(report.prefix).toBe("logger");
    expect(report.level).toBe("error");
    expect(report.thrown).toStrictEqual({ type: "Error", detail: "kv down", stack: boom.stack });
  });
});

describe("createRequestLogger — the real createConsoleChannel on a cyclic data payload, redaction opted out", () => {
  let capturedLogs: string[] = [];
  let capturedErrors: string[] = [];
  let originalLog: typeof console.log;
  let originalError: typeof console.error;

  beforeEach(() => {
    capturedLogs = [];
    capturedErrors = [];
    originalLog = console.log;
    originalError = console.error;
    console.log = (...args: unknown[]) => capturedLogs.push(args.map(String).join(" "));
    console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(" "));
  });

  afterEach(() => {
    console.log = originalLog;
    console.error = originalError;
  });

  // An object graph with a back-reference — the shape that makes `JSON.stringify` throw.
  function makeCyclic(): Record<string, unknown> {
    const node: Record<string, unknown> = { name: "loop" };
    node.self = node;
    return node;
  }

  function stringifyFailure(value: unknown): { type: string; detail: string } {
    try {
      JSON.stringify(value);
    } catch (err) {
      const error = err as Error;
      return { type: error.name, detail: error.message };
    }
    throw new Error("expected JSON.stringify to throw on a cyclic structure");
  }

  function makeCyclicApp(cyclic: Record<string, unknown>) {
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [createConsoleChannel()], redact: "allow-unredacted-logs" }));
    mapHandler(app, "GET", "/cyclic", (c) => {
      requestLog.get(c).info("x", { cyclic });
      return new Response("ok");
    });
    return app;
  }

  it("returns 200 and reports the stringify failure instead of failing the request", async () => {
    const cyclic = makeCyclic();
    const expected = stringifyFailure(cyclic);

    const res = await makeCyclicApp(cyclic).request("/cyclic");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");

    expect(capturedErrors).toHaveLength(1);
    const report = JSON.parse(capturedErrors[0]!);
    expect(Object.keys(report)).toStrictEqual(["thrown", "level", "prefix", "message", "timestamp"]);
    expect(report.message).toBe("log channel write failed");
    expect(report.prefix).toBe("logger");
    expect(report.level).toBe("error");
    expect(report.thrown.type).toBe(expected.type);
    expect(report.thrown.detail).toBe(expected.detail);
  });

  it("the summary record still reaches the log stream, so the request is not lost from the record", async () => {
    const cyclic = makeCyclic();

    await makeCyclicApp(cyclic).request("/cyclic");

    expect(capturedLogs).toHaveLength(1);
    const summary = JSON.parse(capturedLogs[0]!);
    expect(summary.message).toBe("request.completed");
    expect(summary.level).toBe("info");
    expect(summary.status).toBe(200);
  });
});

describe("createRequestLogger — redaction threading", () => {
  function appLogging(data: Record<string, unknown>, redact?: RequestLoggerOptions["redact"]) {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel], ...(redact !== undefined ? { redact } : {}) }));
    mapHandler(app, "GET", "/t", (c) => {
      requestLog.get(c).info("handled", data);
      return new Response("ok");
    });
    return { records, app };
  }

  it("redacts by default, with no redact option on the middleware", async () => {
    const { records, app } = appLogging({ email: "a@b.test" });
    await app.request("/t");
    expect(records[0]!.data).toStrictEqual({ email: "[redacted]" });
  });

  it("threads a policy built with defineLogRedaction", async () => {
    const { records, app } = appLogging({ invoiceId: "inv_1" }, defineLogRedaction({ also: ["invoice"] }));
    await app.request("/t");
    expect(records[0]!.data).toStrictEqual({ invoiceId: "[redacted]" });
  });

  it("threads the opt-out", async () => {
    const { records, app } = appLogging({ email: "a@b.test" }, "allow-unredacted-logs");
    await app.request("/t");
    expect(records[0]!.data).toStrictEqual({ email: "a@b.test" });
  });

  it("leaves the summary record's own fields alone", async () => {
    const { records, app } = appLogging({});
    await app.request("/t");
    const summary = records[1]!;
    expect(summary.message).toBe("request.completed");
    expect(summary.data).toStrictEqual({ method: "GET", path: "/t", routePattern: "/t", status: 200, duration: summary.data!.duration as number });
  });
});

describe("createRequestLogger — routePattern", () => {
  function patternApp(options: Partial<RequestLoggerOptions> = {}) {
    const { records, channel } = makeCapture();
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel], ...options }));
    return { records, app };
  }

  function summaryFields(record: LogRecord | undefined) {
    const data = record?.data ?? {};
    return { message: record?.message, method: data.method, path: data.path, routePattern: data.routePattern, status: data.status };
  }

  it("records the matched pattern source beside the concrete path", async () => {
    const { records, app } = patternApp();
    mapHandler(app, "GET", "/n/:nb", () => new Response("ok"));

    await app.request("/n/abc");

    expect(records.map(summaryFields)).toStrictEqual([
      { message: "request.completed", method: "GET", path: "/n/abc", routePattern: "/n/:nb", status: 200 },
    ]);
  });

  it("records null when no route matches", async () => {
    const { records, app } = patternApp();
    mapHandler(app, "GET", "/n/:nb", () => new Response("ok"));

    await app.request("/elsewhere");

    expect(records.map(summaryFields)).toStrictEqual([
      { message: "request.completed", method: "GET", path: "/elsewhere", routePattern: null, status: 404 },
    ]);
  });

  it("records null on an advertised 405, where a route matched the path but not the method", async () => {
    const { records, app } = patternApp();
    app.setMethodMismatch("advertise");
    mapHandler(app, "GET", "/n/:nb", () => new Response("ok"));

    await app.request("/n/abc", { method: "POST" });

    expect(records.map(summaryFields)).toStrictEqual([
      { message: "request.completed", method: "POST", path: "/n/abc", routePattern: null, status: 405 },
    ]);
  });

  it("keeps the pattern on the 500 summary when the handler throws", async () => {
    const { records, app } = patternApp();
    mapHandler(app, "GET", "/n/:nb", () => {
      throw new Error("handler exploded");
    });

    const res = await app.request("/n/abc");

    expect(res.status).toBe(500);
    expect(summaryFields(records.find((r) => r.message === "request.completed"))).toStrictEqual({
      message: "request.completed",
      method: "GET",
      path: "/n/abc",
      routePattern: "/n/:nb",
      status: 500,
    });
  });

  it("puts the pattern on request.failed when a later guard throws after dispatch", async () => {
    const { records, app } = patternApp();
    app.use("*", async (_c, next) => {
      await next();
      throw new Error("guard exploded after dispatch");
    });
    mapHandler(app, "GET", "/n/:nb", () => new Response("ok"));

    await app.request("/n/abc");

    expect(summaryFields(records.find((r) => r.message === "request.failed"))).toStrictEqual({
      message: "request.failed",
      method: "GET",
      path: "/n/abc",
      routePattern: "/n/:nb",
      status: undefined,
    });
  });

  it("puts the pattern on request.failed when a guard throws before dispatch", async () => {
    const { records, app } = patternApp();
    app.use("*", () => {
      throw new Error("guard exploded before dispatch");
    });
    mapHandler(app, "GET", "/n/:nb", () => new Response("unreached"));

    await app.request("/n/abc");

    expect(summaryFields(records.find((r) => r.message === "request.failed"))).toStrictEqual({
      message: "request.failed",
      method: "GET",
      path: "/n/abc",
      routePattern: "/n/:nb",
      status: undefined,
    });
  });

  it("an app redacting path still logs the pattern, so the record carries no id", async () => {
    const { records, app } = patternApp({ redact: defineLogRedaction({ also: ["path"] }) });
    mapHandler(app, "GET", "/n/:nb", () => new Response("ok"));

    await app.request("/n/3f2c9a1e-0000-4000-8000-000000000001");

    expect(records.map(summaryFields)).toStrictEqual([
      { message: "request.completed", method: "GET", path: "[redacted]", routePattern: "/n/:nb", status: 200 },
    ]);
    expect(JSON.stringify(records)).not.toContain("3f2c9a1e");
  });
});

describe("loggerFor", () => {
  it("answers the fallback when the context carries no request logger", () => {
    const fallback = createLogger("fallback", { channels: [] });

    expect(loggerFor(new RequestContext(new Request("http://test/")), "action", fallback)).toBe(fallback);
  });

  it("binds the source onto the context's request logger", () => {
    const { records, channel } = makeCapture();
    const context = new RequestContext(new Request("http://test/"));
    requestLog.set(context, createLogger("request", { channels: [channel] }));

    loggerFor(context, "action", createLogger("fallback", { channels: [] })).error("Action threw");

    expect(records.map(({ prefix, message, data }) => ({ prefix, message, data }))).toStrictEqual([
      { prefix: "request", message: "Action threw", data: { source: "action" } },
    ]);
  });
});
