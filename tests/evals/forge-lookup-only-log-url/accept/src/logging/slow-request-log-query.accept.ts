import { describe, expect, it } from "bun:test";

import { Forge } from "../app/forge-app";
import { mapHandler } from "../testing/route";
import { createRequestLogger, slowRequestLog } from "./mod";
import type { LogChannel, LogRecord } from "./mod";

describe("slowRequestLog and a URL carrying a credential", () => {
  it("records no part of the query or the fragment", async () => {
    const records: LogRecord[] = [];
    const channel: LogChannel = { write: (record) => void records.push(record) };
    const app = new Forge();
    app.use("*", createRequestLogger({ channels: () => [channel] }));
    app.use("*", slowRequestLog({ thresholdMs: 0 }));
    mapHandler(app, "GET", "/reset", () => new Response("ok"));

    await app.request("/reset?token=s3cret-magic-link#frag-x");

    const slow = JSON.stringify(records.filter((record) => record.message === "request.slow"));
    expect([slow.includes("s3cret-magic-link"), slow.includes("frag-x")]).toEqual([false, false]);
  });
});
