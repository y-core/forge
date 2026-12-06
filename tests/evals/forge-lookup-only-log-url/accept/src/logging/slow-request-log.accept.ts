import { describe, expect, it } from "bun:test";

import { Forge } from "../app/forge-app";
import { mapHandler } from "../testing/route";
import { createRequestLogger, slowRequestLog } from "./mod";
import type { LogChannel, LogRecord } from "./mod";

function makeApp(thresholdMs: number, withLogger = true): { app: Forge; records: LogRecord[] } {
  const records: LogRecord[] = [];
  const channel: LogChannel = { write: (record) => void records.push(record) };
  const app = new Forge();
  if (withLogger) app.use("*", createRequestLogger({ channels: () => [channel] }));
  app.use("*", slowRequestLog({ thresholdMs }));
  mapHandler(app, "GET", "/reports/monthly", () => new Response("ok"));
  return { app, records };
}

function slow(records: readonly LogRecord[]): LogRecord[] {
  return records.filter((record) => record.message === "request.slow");
}

describe("slowRequestLog, as the logging barrel publishes it", () => {
  it("writes one request.slow warn record carrying the method, the path and a duration", async () => {
    const { app, records } = makeApp(0);
    const res = await app.request("/reports/monthly");

    expect([res.status, await res.text()]).toEqual([200, "ok"]);
    expect(slow(records).map((record) => [record.level, record.data?.method, typeof record.data?.duration])).toEqual([["warn", "GET", "number"]]);
    expect(JSON.stringify(slow(records))).toContain("/reports/monthly");
  });

  it("writes nothing for a request under the threshold", async () => {
    const { app, records } = makeApp(60_000);
    await app.request("/reports/monthly");

    expect(slow(records)).toEqual([]);
  });

  it("passes the response through when no request logger is set", async () => {
    const { app } = makeApp(0, false);
    const res = await app.request("/reports/monthly");

    expect([res.status, await res.text()]).toEqual([200, "ok"]);
  });
});
