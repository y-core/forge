import { describe, expect, it } from "bun:test";

import { utf8Decode, utf8Encode } from "../crypto/primitives/bytes";
import { lostFormRequest } from "../form/lost-body.fixture";
import { readRequestBody } from "./request-body";

const URL_UNDER_TEST = "http://localhost/api";
const TOO_LARGE = { ok: false, error: { reason: "too-large", status: 413 } } as const;

function streamed(chunks: readonly string[], headers: Record<string, string> = {}) {
  const source = { pulled: 0, canceled: false };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[source.pulled];
        if (chunk === undefined) return controller.close();
        source.pulled += 1;
        controller.enqueue(utf8Encode(chunk));
      },
      cancel() {
        source.canceled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const request = new Request(URL_UNDER_TEST, { method: "POST", headers, body, duplex: "half" } as RequestInit);
  return { request, source };
}

async function textOf(request: Request, maxBytes: number): Promise<string> {
  const read = await readRequestBody(request, { maxBytes });
  if (!read.ok) throw new Error(`refused as ${read.error.reason}`);
  return utf8Decode(read.data);
}

describe("readRequestBody — the cap", () => {
  it("refuses a body declared over the cap without reading it", async () => {
    const { request, source } = streamed(["hello"], { "content-length": "5" });
    expect(await readRequestBody(request, { maxBytes: 4 })).toEqual(TOO_LARGE);
    expect({ bodyUsed: request.bodyUsed, pulled: source.pulled }).toEqual({ bodyUsed: false, pulled: 0 });
  });

  it.each([
    { declared: "no Content-Length", headers: {} },
    { declared: "a Content-Length that understates it", headers: { "content-length": "2" } },
  ])("refuses a body streamed over the cap under $declared, canceling the rest", async ({ headers }) => {
    const { request, source } = streamed(["abc", "def", "ghi", "jkl"], headers);
    expect(await readRequestBody(request, { maxBytes: 4 })).toEqual(TOO_LARGE);
    expect(source).toEqual({ pulled: 2, canceled: true });
  });

  it("returns a body exactly at the cap and refuses one a byte over it", async () => {
    expect(await textOf(streamed(["abc", "de"]).request, 5)).toBe("abcde");
    expect(await readRequestBody(streamed(["abc", "def"]).request, { maxBytes: 5 })).toEqual(TOO_LARGE);
  });

  it("meters the stream when Content-Length is not a number", async () => {
    const headers = { "content-length": "many" };
    expect(await textOf(streamed(["abc"], headers).request, 3)).toBe("abc");
    expect(await readRequestBody(streamed(["abcd"], headers).request, { maxBytes: 3 })).toEqual(TOO_LARGE);
  });

  it("refuses an over-cap clone without waiting for the other branch", async () => {
    const { request } = streamed(["abc", "def"]);
    expect(await readRequestBody(request.clone(), { maxBytes: 4 })).toEqual(TOO_LARGE);
  });
});

describe("readRequestBody — the bytes", () => {
  it("joins the chunks in order", async () => {
    expect(await textOf(streamed(["one ", "two ", "three"]).request, 100)).toBe("one two three");
  });

  it("joins more chunks than one call takes arguments", async () => {
    const chunks = 300_000;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === chunks) return controller.close();
        sent += 1;
        controller.enqueue(new Uint8Array(1));
      },
    });
    const request = new Request(URL_UNDER_TEST, { method: "POST", body, duplex: "half" } as RequestInit);
    const read = await readRequestBody(request, { maxBytes: chunks });
    expect(read.ok && read.data.byteLength).toBe(chunks);
  });

  it("answers empty bytes for a request with no body", async () => {
    expect(await readRequestBody(new Request(URL_UNDER_TEST), { maxBytes: 1 })).toEqual({ ok: true, data: new Uint8Array(0) });
  });
});

describe("readRequestBody — a body that stops arriving", () => {
  it.each([{ abortsSignal: true }, { abortsSignal: false }])(
    "answers lost with the cause, abortsSignal $abortsSignal",
    async ({ abortsSignal }) => {
      const read = await readRequestBody(lostFormRequest(URL_UNDER_TEST, abortsSignal), { maxBytes: 100 });
      expect(read).toMatchObject({ ok: false, error: { reason: "lost", status: 499, cause: { message: "connection lost" } } });
    },
  );
});

describe("readRequestBody — a call it refuses", () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, 1.5, 0, -1])("throws synchronously on a maxBytes of %p", (maxBytes) => {
    const request = new Request(URL_UNDER_TEST, { method: "POST", body: "x" });
    expect(() => readRequestBody(request, { maxBytes })).toThrow(`readRequestBody: maxBytes is ${maxBytes}, `);
    expect(request.bodyUsed).toBe(false);
  });

  it("throws synchronously on a body already read", async () => {
    const request = new Request(URL_UNDER_TEST, { method: "POST", body: "x" });
    await request.text();
    expect(() => readRequestBody(request, { maxBytes: 10 })).toThrow("readRequestBody: the body was already read");
  });

  it("throws synchronously on a body another reader holds", () => {
    const request = new Request(URL_UNDER_TEST, { method: "POST", body: "x" });
    request.body?.getReader();
    expect(request.bodyUsed).toBe(false);
    expect(() => readRequestBody(request, { maxBytes: 10 })).toThrow("readRequestBody: the body was already read, or a reader holds it");
  });
});
