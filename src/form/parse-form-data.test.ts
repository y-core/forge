import { describe, expect, it } from "bun:test";

import { RequestContext } from "@remix-run/fetch-router";

import { Forge } from "../app/forge-app";
import { captureLogs } from "../testing/logs";
import { mapHandler } from "../testing/route";
import { isFormCapConflict, parseFormData } from "./parse-form-data";
import type { ReadonlyFormData } from "./types";

describe("parseFormData", () => {
  it("parses form data and returns it", async () => {
    let fd: ReadonlyFormData | undefined;
    const app = new Forge();
    mapHandler(app, "POST", "/test", async (c) => {
      fd = await parseFormData(c);
      return new Response("ok");
    });

    await app.request("/test", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "name=Alice" });
    expect(fd).toBeInstanceOf(FormData);
    expect(fd?.get("name")).toBe("Alice");
  });

  it("memoizes — repeated calls return the same FormData instance", async () => {
    let first: ReadonlyFormData | undefined;
    let second: ReadonlyFormData | undefined;
    const app = new Forge();
    mapHandler(app, "POST", "/test", async (c) => {
      first = await parseFormData(c);
      second = await parseFormData(c);
      return new Response("ok");
    });

    await app.request("/test", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "name=Alice" });
    expect(first).toBe(second);
  });

  it("propagates errors from body parsing", async () => {
    const app = new Forge();
    mapHandler(app, "POST", "/test", async (c) => {
      try {
        await parseFormData(c);
        return new Response("ok");
      } catch {
        return new Response("error", { status: 400 });
      }
    });

    const res = await app.request("/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Alice" }),
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("error");
  });
});

function streamOf(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

function streamedContext(text: string): Parameters<typeof parseFormData>[0] {
  const request = new Request("http://localhost/test", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: streamOf(text),
    duplex: "half",
  } as unknown as RequestInit);
  return new RequestContext(request);
}

describe("parseFormData — byte limits", () => {
  it("rejects an oversized body via the Content-Length fast-path with status 413", async () => {
    let status = 0;
    const app = new Forge();
    mapHandler(app, "POST", "/test", async (c) => {
      try {
        await parseFormData(c, { maxBytes: 10 });
        return new Response("ok");
      } catch (err) {
        status = (err as { status?: number }).status ?? 0;
        return new Response("too large", { status: 413 });
      }
    });
    const res = await app.request("/test", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `name=${"x".repeat(100)}`,
    });
    expect(res.status).toBe(413);
    expect(status).toBe(413);
  });

  it("rejects an oversized body on the stream when Content-Length is absent (chunked bypass)", async () => {
    const big = `name=${"x".repeat(100)}`;
    const req = new Request("http://localhost/test", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: streamOf(big),
      duplex: "half",
    } as unknown as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();

    const ctx = new RequestContext(req);
    let status = 0;
    try {
      await parseFormData(ctx, { maxBytes: 10 });
    } catch (err) {
      status = (err as { status?: number }).status ?? 0;
    }
    expect(status).toBe(413);
  });

  it("answers an oversized streamed body that is no form the 400 of a body that does not parse", async () => {
    const request = new Request("http://localhost/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: streamOf(JSON.stringify({ name: "x".repeat(100) })),
      duplex: "half",
    } as RequestInit);
    await expect(parseFormData(new RequestContext(request), { maxBytes: 10 })).rejects.toMatchObject({ status: 400 });
  });

  it("throws on a maxBytes that is not a whole number of at least one, before reading the body", () => {
    for (const maxBytes of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, 0, -1]) {
      const context = new RequestContext(new Request("http://localhost/test", { method: "POST", body: "name=x" }));
      expect(() => parseFormData(context, { maxBytes })).toThrow(`parseFormData: maxBytes is ${maxBytes}, `);
      expect(context.request.bodyUsed).toBe(false);
    }
  });

  it("re-checks the shared parse against each caller's own cap", async () => {
    let generous: ReadonlyFormData | undefined;
    let strictStatus = 0;
    const app = new Forge();
    mapHandler(app, "POST", "/test", async (c) => {
      generous = await parseFormData(c, { maxBytes: 1000 });
      try {
        await parseFormData(c, { maxBytes: 4 });
      } catch (err) {
        strictStatus = (err as { status?: number }).status ?? 0;
      }
      return new Response("ok");
    });

    await app.request("/test", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "name=Alice" });
    expect(generous?.get("name")).toBe("Alice");
    expect(strictStatus).toBe(413);
  });

  it("does not let a strict caller's rejection revoke an earlier caller's accepted parse", async () => {
    let before: ReadonlyFormData | undefined;
    let after: ReadonlyFormData | undefined;
    const app = new Forge();
    mapHandler(app, "POST", "/test", async (c) => {
      before = await parseFormData(c, { maxBytes: 1000 });
      await parseFormData(c, { maxBytes: 4 }).catch(() => {});
      after = await parseFormData(c, { maxBytes: 1000 });
      return new Response("ok");
    });

    await app.request("/test", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "name=Alice" });
    expect(before).toBe(after);
    expect(after?.get("name")).toBe("Alice");
  });

  it("reports a strict-first, generous-second ordering as the wiring conflict it is", async () => {
    const ctx = streamedContext("name=Alice");
    let thrown: unknown;
    await parseFormData(ctx, { maxBytes: 4 }).catch(() => {});
    try {
      await parseFormData(ctx, { maxBytes: 1000 });
    } catch (err) {
      thrown = err;
    }

    expect(isFormCapConflict(thrown)).toBe(true);
    expect((thrown as { status?: number }).status).toBeUndefined();
    expect((thrown as Error).message).toContain("4 bytes");
    expect((thrown as Error).message).toContain("1000-byte");
    expect((thrown as Error).message).toContain("the CSRF policy's");
  });

  it("still serves a body inside the strict cap to a later, more generous caller", async () => {
    let strict: ReadonlyFormData | undefined;
    let generous: ReadonlyFormData | undefined;
    const app = new Forge();
    mapHandler(app, "POST", "/test", async (c) => {
      strict = await parseFormData(c, { maxBytes: 100 });
      generous = await parseFormData(c, { maxBytes: 5000 });
      return new Response("ok");
    });

    await app.request("/test", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "name=Alice" });
    expect(strict).toBe(generous);
    expect(generous?.get("name")).toBe("Alice");
  });

  it("leaves a genuine oversize refusal a 413, not a conflict, when the later cap is no larger", async () => {
    const ctx = streamedContext("name=Alice");
    let thrown: unknown;
    await parseFormData(ctx, { maxBytes: 4 }).catch(() => {});
    try {
      await parseFormData(ctx, { maxBytes: 4 });
    } catch (err) {
      thrown = err;
    }

    expect(isFormCapConflict(thrown)).toBe(false);
    expect((thrown as { status?: number }).status).toBe(413);
  });

  it("serves a later, larger caller after a Content-Length refusal, because the body was never read", async () => {
    const req = new Request("http://localhost/test", {
      method: "POST",
      // Set explicitly: a Worker receives one from the client, but `new Request` does not add it.
      headers: { "content-type": "application/x-www-form-urlencoded", "content-length": "10" },
      body: "name=Alice",
    });
    const ctx = new RequestContext(req);

    const refusal = await parseFormData(ctx, { maxBytes: 4 }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect((refusal as { status?: number }).status).toBe(413);
    expect(isFormCapConflict(refusal)).toBe(false);
    expect(req.bodyUsed).toBe(false);

    expect((await parseFormData(ctx, { maxBytes: 1000 })).get("name")).toBe("Alice");
  });

  it("round-trips a multipart body through the metering transform", async () => {
    const app = new Forge();
    mapHandler(app, "POST", "/test", async (c) => {
      const fd = await parseFormData(c);
      return new Response(`${fd.get("name") as string}|${fd.get("message") as string}`);
    });

    const form = new FormData();
    form.append("name", "Alice");
    form.append("message", "Hello.");
    const res = await app.request("/test", { method: "POST", body: form });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Alice|Hello.");
  });

  it("accepts a body within the limit", async () => {
    const app = new Forge();
    mapHandler(app, "POST", "/test", async (c) => {
      const fd = await parseFormData(c, { maxBytes: 1000 });
      return new Response(fd.get("name") as string);
    });
    const res = await app.request("/test", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "name=Alice",
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Alice");
  });
});

describe("parseFormData — a refused body in a handler that catches nothing", () => {
  async function answerOf(body: BodyInit, contentType: string) {
    const { logger, records } = captureLogs();
    let onErrorCalls = 0;
    const app = new Forge(logger);
    app.setOnError(() => {
      onErrorCalls += 1;
      return new Response("app error", { status: 500 });
    });
    mapHandler(app, "POST", "/contact", async (c) => {
      await parseFormData(c, { maxBytes: 64 });
      return new Response("Thanks");
    });
    const res = await app.request("/contact", { method: "POST", headers: { "content-type": contentType }, body });
    return { status: res.status, body: await res.text(), csp: res.headers.get("content-security-policy"), onErrorCalls, records };
  }
  const refused = (status: number, body: string) => ({ status, body, csp: "default-src 'none'", onErrorCalls: 0, records: [] });

  it("answers 400 to multipart form data with no boundary, with no error record and no onError call", async () => {
    expect(await answerOf("not a form", "multipart/form-data")).toEqual(refused(400, "Bad Request"));
  });

  it("answers 400 to a body that is no form", async () => {
    expect(await answerOf("{}", "application/json")).toEqual(refused(400, "Bad Request"));
  });

  it("answers 413 to a body over the cap", async () => {
    expect(await answerOf(`a=${"x".repeat(100)}`, "application/x-www-form-urlencoded")).toEqual(refused(413, "Payload Too Large"));
  });

  it("still answers a body something else has already read as the wiring error it is", async () => {
    const app = new Forge(captureLogs().logger);
    mapHandler(app, "POST", "/contact", async (c) => {
      await c.request.text();
      await parseFormData(c);
      return new Response("Thanks");
    });
    const res = await app.request("/contact", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "a=1" });
    expect(res.status).toBe(500);
  });

  it("still answers another error's own `status` as a 500", async () => {
    const app = new Forge(captureLogs().logger);
    mapHandler(app, "POST", "/contact", () => {
      throw Object.assign(new Error("upstream refused"), { status: 400 });
    });
    expect((await app.request("/contact", { method: "POST" })).status).toBe(500);
  });
});
