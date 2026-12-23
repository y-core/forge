import { describe, expect, it } from "bun:test";

import { captureLogs, lateLandingLogger } from "../../testing/logs";
import { createMailChannelsPayload, createMailChannelsTransport, MAILCHANNELS_API_URL, parseRetryAfter } from "./mailchannels";
import type { MailFetch, MailMessage } from "./types";

const quietLogger = captureLogs().logger;
const CONFIG = { apiKey: "mc-key", from: "sender@example.com", senderName: "Sender" };
const MESSAGE: MailMessage = { to: ["alice@example.com"], subject: "Your code 123456", text: "secret body text" };

interface Call {
  url: string;
  init: RequestInit;
}

function createFetch(answer: (call: Call) => Response | Promise<Response>): { fetch: MailFetch; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      const call = { url, init };
      calls.push(call);
      return answer(call);
    },
  };
}

function createUnreadableBody(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull() {
      throw new Error("the response body was read: alice@example.com");
    },
  });
}

class LocationTrap extends Headers {
  constructor() {
    super({ location: "https://elsewhere.example.test/" });
  }

  override get(name: string): string | null {
    if (name.toLowerCase() === "location") throw new Error("the redirect's Location was read");
    return super.get(name);
  }
}

function createRedirect(status: number): Response {
  const res = new Response(status === 304 ? null : createUnreadableBody(), { status });
  Object.defineProperty(res, "headers", { value: new LocationTrap() });
  return res;
}

describe("createMailChannelsTransport", () => {
  it("posts the exact payload: text, html, cc, bcc, reply_to, headers and attachments", async () => {
    const { fetch, calls } = createFetch(() => new Response(null, { status: 202 }));
    const transport = createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger });
    const result = await transport.send({
      to: [{ email: "alice@example.com", name: "Alice" }],
      cc: ["carol@example.com"],
      bcc: ["bob@example.com"],
      replyTo: { email: "reply@example.com", name: "Reply" },
      subject: "Subject",
      text: "Plain",
      html: "<p>Html</p>",
      headers: { "X-Tag": "t" },
      attachments: [
        { filename: "a.pdf", type: "application/pdf", content: new Uint8Array([1, 2, 3]) },
        { filename: "logo.png", type: "image/png", content: new Uint8Array([255]).buffer, contentId: "logo" },
      ],
    });

    expect(result).toEqual({ ok: true, data: { provider: "mailchannels", messageId: null } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(MAILCHANNELS_API_URL);
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.redirect).toBe("manual");
    expect(calls[0]!.init.headers).toEqual({ "content-type": "application/json", "x-api-key": "mc-key" });
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      personalizations: [
        { to: [{ email: "alice@example.com", name: "Alice" }], cc: [{ email: "carol@example.com" }], bcc: [{ email: "bob@example.com" }] },
      ],
      from: { email: "sender@example.com", name: "Sender" },
      reply_to: { email: "reply@example.com", name: "Reply" },
      subject: "Subject",
      content: [
        { type: "text/plain", value: "Plain" },
        { type: "text/html", value: "<p>Html</p>" },
      ],
      headers: { "X-Tag": "t" },
      attachments: [
        { content: "AQID", filename: "a.pdf", type: "application/pdf" },
        { content: "/w==", filename: "logo.png", type: "image/png", content_id: "logo" },
      ],
    });
  });

  it("sends a message's own sender over the configured one, and a configured apiUrl", async () => {
    const { fetch, calls } = createFetch(() => new Response(null, { status: 200 }));
    await createMailChannelsTransport({ ...CONFIG, apiUrl: "https://mail.example.test/send" }, { fetch, logger: quietLogger }).send({
      ...MESSAGE,
      from: "other@example.com",
    });
    expect(calls[0]!.url).toBe("https://mail.example.test/send");
    expect(JSON.parse(calls[0]!.init.body as string).from).toEqual({ email: "other@example.com" });
  });

  it("omits the sender name when the config has none", () => {
    expect(createMailChannelsPayload({ ...MESSAGE, from: "s@example.com" }).from).toEqual({ email: "s@example.com" });
  });

  it("refuses an invalid message without calling fetch", async () => {
    const { fetch, calls } = createFetch(() => new Response(null, { status: 202 }));
    const transport = createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger });
    const injected = await transport.send({ ...MESSAGE, subject: "Hi\r\nBcc: x@evil.test" });
    const tooMany = await transport.send({ ...MESSAGE, to: Array.from({ length: 51 }, (_, i) => `r${i}@example.com`) });

    expect(calls).toHaveLength(0);
    expect(injected.ok ? null : [injected.error.failure, injected.error.code]).toEqual(["invalid", "subject"]);
    expect(tooMany.ok ? null : [tooMany.error.failure, tooMany.error.code]).toEqual(["invalid", "too-many-recipients"]);
  });

  it.each([
    [400, "rejected"],
    [401, "rejected"],
    [403, "rejected"],
    [413, "rejected"],
    [500, "unknown"],
    [502, "unknown"],
    [503, "unknown"],
  ] as const)("maps HTTP %i to %s", async (status, failure) => {
    const { fetch } = createFetch(() => new Response(null, { status }));
    const result = await createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger }).send(MESSAGE);
    expect(result.ok ? null : { failure: result.error.failure, status: result.error.status }).toEqual({ failure, status });
  });

  it("maps 429 to unavailable, reading Retry-After", async () => {
    const { fetch } = createFetch(() => new Response(null, { status: 429, headers: { "retry-after": "30" } }));
    const result = await createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger }).send(MESSAGE);
    expect(result.ok ? null : [result.error.failure, result.error.retryAfterMs]).toEqual(["unavailable", 30_000]);
  });

  it.each([
    ["a 301", () => createRedirect(301), 301],
    ["a 302", () => createRedirect(302), 302],
    ["a 303", () => createRedirect(303), 303],
    ["a 307", () => createRedirect(307), 307],
    ["a 308", () => createRedirect(308), 308],
    ["an opaqueredirect", () => ({ type: "opaqueredirect", status: 0, ok: false, body: null, headers: new LocationTrap() }) as Response, 0],
  ] as const)("refuses %s as unknown without following it or reading its Location or body", async (_, answer, status) => {
    const logs = captureLogs();
    const { fetch, calls } = createFetch(answer);
    const result = await createMailChannelsTransport(CONFIG, { fetch, logger: logs.logger }).send(MESSAGE);

    expect(calls.map((call) => call.url)).toEqual([MAILCHANNELS_API_URL]);
    expect(result.ok ? null : { failure: result.error.failure, status: result.error.status }).toEqual({ failure: "unknown", status });
    expect(logs.records.map((record) => [record.message, record.data])).toEqual([
      ["mail.send.failed", { provider: "mailchannels", failure: "unknown", status, code: null }],
    ]);
  });

  it.each([300, 304] as const)("maps HTTP %i, neither an acceptance nor a rejection, to unknown", async (status) => {
    const { fetch, calls } = createFetch(() => createRedirect(status));
    const result = await createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger }).send(MESSAGE);
    expect([calls.length, result.ok ? null : { failure: result.error.failure, status: result.error.status }]).toEqual([
      1,
      { failure: "unknown", status },
    ]);
  });

  it("maps a network failure to unknown", async () => {
    const { fetch } = createFetch(() => {
      throw new TypeError("network down for alice@example.com");
    });
    const result = await createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger }).send(MESSAGE);
    expect(result.ok ? null : [result.error.failure, result.error.code]).toEqual(["unknown", null]);
  });

  it("maps its own deadline to unknown with code `timeout`", async () => {
    const { fetch } = createFetch(
      ({ init }) =>
        new Promise<Response>((_, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
        }),
    );
    const result = await createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger, timeoutMs: 5 }).send(MESSAGE);
    expect(result.ok ? null : [result.error.failure, result.error.code]).toEqual(["unknown", "timeout"]);
  });

  it("rejects when the caller aborts, mid-flight or before sending", async () => {
    const { fetch } = createFetch(
      ({ init }) =>
        new Promise<Response>((_, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
        }),
    );
    const transport = createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger });
    const controller = new AbortController();
    const pending = transport.send(MESSAGE, { signal: controller.signal });
    controller.abort(new Error("caller gave up"));
    await expect(pending).rejects.toThrow("caller gave up");
    await expect(transport.send(MESSAGE, { signal: AbortSignal.abort() })).rejects.toThrow();
  });

  it("never reads the response body, on success or failure", async () => {
    for (const status of [202, 400, 429, 500]) {
      const { fetch } = createFetch(() => new Response(createUnreadableBody(), { status }));
      const result = await createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger }).send(MESSAGE);
      expect(result.ok).toBe(status === 202);
    }
  });

  it("cancels the response body it never reads, on success or failure", async () => {
    const canceled: number[] = [];
    for (const status of [202, 400, 429, 500]) {
      const { fetch } = createFetch(() => new Response(new ReadableStream({ cancel: () => void canceled.push(status) }), { status }));
      await createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger }).send(MESSAGE);
    }
    expect(canceled).toEqual([202, 400, 429, 500]);
  });

  it("gives an error a fixed message that holds no provider text", async () => {
    const { fetch } = createFetch(() => new Response("refused alice@example.com", { status: 400 }));
    const result = await createMailChannelsTransport(CONFIG, { fetch, logger: quietLogger }).send(MESSAGE);
    expect(result.ok ? null : result.error.message).toBe("mail delivery failed: the provider rejected the message");
  });

  it("logs no address, subject, body, key or URL for any outcome", async () => {
    const answers: (() => Response)[] = [
      () => new Response(null, { status: 202 }),
      () => new Response("echo alice@example.com secret body text", { status: 400 }),
      () => new Response(null, { status: 429, headers: { "retry-after": "1" } }),
      () => new Response(null, { status: 503 }),
      () => {
        throw new TypeError("fetch failed for alice@example.com at https://api.mailchannels.net");
      },
    ];
    const logs = captureLogs();
    for (const answer of answers) {
      const { fetch } = createFetch(answer);
      await createMailChannelsTransport(CONFIG, { fetch, logger: logs.logger }).send(MESSAGE);
    }
    await createMailChannelsTransport(CONFIG, { logger: logs.logger }).send({ ...MESSAGE, subject: "" });

    expect(logs.records.map((record) => record.message)).toEqual(Array(5).fill("mail.send.failed"));
    const text = JSON.stringify(logs.records);
    for (const secret of ["alice@example.com", "sender@example.com", "Your code", "123456", "secret body", "mc-key", "mailchannels.net"]) {
      expect(text).not.toContain(secret);
    }
    expect(logs.records.map((record) => record.data)).toEqual([
      { provider: "mailchannels", failure: "rejected", status: 400, code: null },
      { provider: "mailchannels", failure: "unavailable", status: 429, code: null },
      { provider: "mailchannels", failure: "unknown", status: 503, code: null },
      { provider: "mailchannels", failure: "unknown", status: null, code: null, thrown: "TypeError" },
      { provider: "mailchannels", failure: "invalid", status: null, code: "no-subject" },
    ]);
  });

  it("settles on a failure only after an asynchronous channel has written `mail.send.failed`", async () => {
    const late = lateLandingLogger();
    const { fetch } = createFetch(() => new Response(null, { status: 503 }));
    const result = await createMailChannelsTransport(CONFIG, { fetch, logger: late.logger }).send(MESSAGE);
    late.landed.push("settled");
    expect(result.ok).toBe(false);
    expect(late.landed).toEqual(["mail.send.failed", "settled"]);
  });
});

describe("parseRetryAfter", () => {
  it("reads delta-seconds and an HTTP date, and answers null otherwise", () => {
    const now = Date.parse("2026-12-10T00:00:00Z");
    expect(parseRetryAfter("120", now)).toBe(120_000);
    expect(parseRetryAfter("Thu, 10 Dec 2026 00:00:30 GMT", now)).toBe(30_000);
    expect(parseRetryAfter("Wed, 09 Dec 2026 00:00:00 GMT", now)).toBe(0);
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter("soon", now)).toBeNull();
  });
});
