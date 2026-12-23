import { describe, expect, it, spyOn } from "bun:test";

import { captureLogs, lateLandingLogger } from "../../testing/logs";
import { classifyCloudflareError, createCloudflareEmailMessage, createCloudflareEmailTransport } from "./cloudflare";
import type { CloudflareEmailMessage, MailMessage, SendEmailBinding } from "./types";

const quietLogger = captureLogs().logger;
const MESSAGE: MailMessage = { to: ["alice@example.com"], subject: "Your code 123456", text: "secret body text" };

function codedError(code: string, message = "refused alice@example.com"): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function createBinding(answer: (message: CloudflareEmailMessage) => Promise<{ messageId: string }>): {
  binding: SendEmailBinding;
  calls: CloudflareEmailMessage[];
} {
  const calls: CloudflareEmailMessage[] = [];
  return {
    calls,
    binding: {
      send: async (message) => {
        calls.push(message);
        return answer(message);
      },
    },
  };
}

const never = (): Promise<{ messageId: string }> => new Promise(() => {});

type HeldSend = PromiseWithResolvers<{ messageId: string }>;

function captureWaitUntil(): { waitUntil: (promise: Promise<unknown>) => void; promises: Promise<unknown>[]; state: () => string } {
  const promises: Promise<unknown>[] = [];
  let state = "none";
  return {
    promises,
    state: () => state,
    waitUntil: (promise) => {
      promises.push(promise);
      state = "pending";
      promise.then(
        () => (state = "resolved"),
        () => (state = "rejected"),
      );
    },
  };
}

describe("createCloudflareEmailTransport", () => {
  it("sends the exact binding message and answers its message id", async () => {
    const { binding, calls } = createBinding(async () => ({ messageId: "m-1" }));
    const transport = createCloudflareEmailTransport(binding, { from: { email: "app@example.com", name: "App" } }, { logger: quietLogger });
    const pdf = new Uint8Array([1, 2, 3]);
    const logo = new Uint8Array([255]).buffer;
    const result = await transport.send({
      to: [
        { email: "alice@example.com", name: "Alice" },
        { email: "bob@example.com", name: "" },
      ],
      cc: ["carol@example.com"],
      bcc: ["dan@example.com"],
      replyTo: "reply@example.com",
      subject: "Subject",
      text: "Plain",
      html: "<p>Html</p>",
      headers: { "X-Tag": "t" },
      attachments: [
        { filename: "a.pdf", type: "application/pdf", content: pdf },
        { filename: "logo.png", type: "image/png", content: logo, contentId: "logo" },
      ],
    });

    expect(result).toEqual({ ok: true, data: { provider: "cloudflare", messageId: "m-1" } });
    expect(calls).toEqual([
      {
        from: { email: "app@example.com", name: "App" },
        to: [{ email: "alice@example.com", name: "Alice" }, "bob@example.com"],
        cc: ["carol@example.com"],
        bcc: ["dan@example.com"],
        replyTo: "reply@example.com",
        subject: "Subject",
        text: "Plain",
        html: "<p>Html</p>",
        headers: { "X-Tag": "t" },
        attachments: [
          { content: pdf, filename: "a.pdf", type: "application/pdf", disposition: "attachment" },
          { content: new Uint8Array([255]), filename: "logo.png", type: "image/png", disposition: "inline", contentId: "logo" },
        ],
      },
    ]);
    expect(calls[0]?.attachments?.[0]?.content).toBe(pdf);
  });

  it("omits the fields a message leaves out and sends a message's own sender", () => {
    expect(createCloudflareEmailMessage({ ...MESSAGE, from: "other@example.com" })).toEqual({
      from: "other@example.com",
      to: ["alice@example.com"],
      subject: "Your code 123456",
      text: "secret body text",
    });
  });

  it("refuses an invalid message without calling the binding", async () => {
    const { binding, calls } = createBinding(async () => ({ messageId: "m" }));
    const result = await createCloudflareEmailTransport(binding, { from: "app@example.com" }, { logger: quietLogger }).send({
      ...MESSAGE,
      subject: "a\r\nBcc: x@evil.test",
    });
    expect(calls).toHaveLength(0);
    expect(result.ok ? null : [result.error.failure, result.error.code]).toEqual(["invalid", "subject"]);
  });

  it.each([
    ["E_VALIDATION_ERROR", "rejected"],
    ["E_FIELD_MISSING", "rejected"],
    ["E_TOO_MANY_RECIPIENTS", "rejected"],
    ["E_TOO_MANY_ATTACHMENTS", "rejected"],
    ["E_SENDER_NOT_VERIFIED", "rejected"],
    ["E_SENDER_DOMAIN_NOT_AVAILABLE", "rejected"],
    ["E_SENDER_DOMAIN_NOT_CONFIGURED", "rejected"],
    ["E_RECIPIENT_NOT_ALLOWED", "rejected"],
    ["E_RECIPIENT_PLAN_RESTRICTED", "rejected"],
    ["E_RECIPIENT_SUPPRESSED", "rejected"],
    ["E_ACCOUNT_SUSPENDED", "rejected"],
    ["E_CONTENT_TOO_LARGE", "rejected"],
    ["E_HEADER_NOT_ALLOWED", "rejected"],
    ["E_HEADER_USE_API_FIELD", "rejected"],
    ["E_HEADER_VALUE_INVALID", "rejected"],
    ["E_HEADER_VALUE_TOO_LONG", "rejected"],
    ["E_HEADER_NAME_INVALID", "rejected"],
    ["E_HEADERS_TOO_LARGE", "rejected"],
    ["E_HEADERS_TOO_MANY", "rejected"],
    ["E_RATE_LIMIT_EXCEEDED", "unavailable"],
    ["E_DAILY_LIMIT_EXCEEDED", "unavailable"],
    ["E_EMAIL_SENDING_NOT_READY", "unavailable"],
    ["E_INTERNAL_SERVER_ERROR", "unknown"],
    ["E_DELIVERY_FAILED", "unknown"],
    ["E_SOMETHING_NEW", "unknown"],
  ] as const)("maps %s to %s, recording the code", async (code, failure) => {
    const { binding } = createBinding(async () => {
      throw codedError(code);
    });
    const result = await createCloudflareEmailTransport(binding, { from: "app@example.com" }, { logger: quietLogger }).send(MESSAGE);
    expect(result.ok ? null : [result.error.failure, result.error.code, result.error.status]).toEqual([failure, code, null]);
  });

  it("maps a TypeError without a code to invalid, and a code that is not an E_ constant to unknown with none recorded", () => {
    expect(classifyCloudflareError(new TypeError("bad argument"))).toEqual({ failure: "invalid", code: "malformed" });
    expect(classifyCloudflareError(codedError("alice@example.com"))).toEqual({ failure: "unknown", code: null });
    expect(classifyCloudflareError(new Error("plain"))).toEqual({ failure: "unknown", code: null });
    expect(classifyCloudflareError("thrown string")).toEqual({ failure: "unknown", code: null });
  });

  it("answers unknown with code `timeout` when its own deadline passes first", async () => {
    const { binding } = createBinding(never);
    const result = await createCloudflareEmailTransport(binding, { from: "app@example.com" }, { logger: quietLogger, timeoutMs: 5 }).send(MESSAGE);
    expect(result.ok ? null : [result.error.failure, result.error.code]).toEqual(["unknown", "timeout"]);
  });

  it("leaves no listener on its deadline once the send settles", async () => {
    const { signal } = new AbortController();
    const held = new Set<unknown>();
    signal.addEventListener = (_type: string, listener: unknown) => void held.add(listener);
    signal.removeEventListener = (_type: string, listener: unknown) => void held.delete(listener);
    const added = spyOn(held, "add");
    const deadline = spyOn(AbortSignal, "timeout").mockReturnValue(signal);
    try {
      const { binding } = createBinding(async () => ({ messageId: "m-1" }));
      await createCloudflareEmailTransport(binding, { from: "app@example.com" }, { logger: quietLogger }).send(MESSAGE);
    } finally {
      deadline.mockRestore();
    }
    expect([added.mock.calls.length, held.size]).toEqual([1, 0]);
  });

  it("rejects when the caller aborts, mid-flight or before sending", async () => {
    const { binding, calls } = createBinding(never);
    const transport = createCloudflareEmailTransport(binding, { from: "app@example.com" }, { logger: quietLogger });
    const controller = new AbortController();
    const pending = transport.send(MESSAGE, { signal: controller.signal });
    controller.abort(new Error("caller gave up"));
    await expect(pending).rejects.toThrow("caller gave up");
    await expect(transport.send(MESSAGE, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["delivers", (held: HeldSend) => held.resolve({ messageId: "late" })],
    ["rejects", (held: HeldSend) => held.reject(codedError("E_DELIVERY_FAILED"))],
  ] as const)("hands waitUntil the send still pending at its deadline, which resolves once the send later %s", async (_, finish) => {
    const held = Promise.withResolvers<{ messageId: string }>();
    const { binding, calls } = createBinding(() => held.promise);
    const handed = captureWaitUntil();
    const transport = createCloudflareEmailTransport(
      binding,
      { from: "app@example.com" },
      { logger: quietLogger, timeoutMs: 1, waitUntil: handed.waitUntil },
    );
    const result = await transport.send(MESSAGE);

    expect(result.ok ? null : [result.error.failure, result.error.code]).toEqual(["unknown", "timeout"]);
    expect([calls.length, handed.promises.length, handed.state()]).toEqual([1, 1, "pending"]);
    finish(held);
    expect(await Promise.allSettled(handed.promises)).toEqual([{ status: "fulfilled", value: expect.anything() }]);
  });

  it("hands waitUntil the send still pending when the caller aborts, and rejects with the caller's reason", async () => {
    const held = Promise.withResolvers<{ messageId: string }>();
    const { binding } = createBinding(() => held.promise);
    const handed = captureWaitUntil();
    const transport = createCloudflareEmailTransport(binding, { from: "app@example.com" }, { logger: quietLogger, waitUntil: handed.waitUntil });
    const controller = new AbortController();
    const reason = new Error("caller gave up");
    const pending = transport.send(MESSAGE, { signal: controller.signal });
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    expect([handed.promises.length, handed.state()]).toEqual([1, "pending"]);
    held.resolve({ messageId: "late" });
    expect(await Promise.allSettled(handed.promises)).toEqual([{ status: "fulfilled", value: expect.anything() }]);
  });

  it.each([
    ["the send delivers before the deadline", async () => ({ messageId: "m" }), undefined],
    [
      "the send rejects before the deadline",
      async () => {
        throw codedError("E_RATE_LIMIT_EXCEEDED");
      },
      undefined,
    ],
    ["the caller aborted before sending", never, AbortSignal.abort()],
  ] as const)("does not call waitUntil when %s", async (_, answer, signal) => {
    const { binding } = createBinding(answer);
    const handed = captureWaitUntil();
    const transport = createCloudflareEmailTransport(binding, { from: "app@example.com" }, { logger: quietLogger, waitUntil: handed.waitUntil });
    await transport.send(MESSAGE, signal === undefined ? undefined : { signal }).catch(() => null);
    expect(handed.promises).toHaveLength(0);
  });

  it("logs no address, subject, body or provider text for any outcome", async () => {
    const logs = captureLogs();
    const answers: (() => Promise<{ messageId: string }>)[] = [
      async () => ({ messageId: "m" }),
      async () => {
        throw codedError("E_RECIPIENT_NOT_ALLOWED", "alice@example.com is not allowed: secret body text");
      },
      async () => {
        throw codedError("E_RATE_LIMIT_EXCEEDED");
      },
      async () => {
        throw codedError("E_DELIVERY_FAILED", "smtp said no to alice@example.com");
      },
      async () => {
        throw new TypeError("Your code 123456 is malformed");
      },
    ];
    for (const answer of answers) {
      const { binding } = createBinding(answer);
      await createCloudflareEmailTransport(binding, { from: "app@example.com" }, { logger: logs.logger }).send(MESSAGE);
    }

    const text = JSON.stringify(logs.records);
    for (const secret of ["alice@example.com", "app@example.com", "Your code", "123456", "secret body", "smtp said"]) {
      expect(text).not.toContain(secret);
    }
    expect(logs.records.map((record) => record.data)).toEqual([
      { provider: "cloudflare", failure: "rejected", status: null, code: "E_RECIPIENT_NOT_ALLOWED", thrown: "Error" },
      { provider: "cloudflare", failure: "unavailable", status: null, code: "E_RATE_LIMIT_EXCEEDED", thrown: "Error" },
      { provider: "cloudflare", failure: "unknown", status: null, code: "E_DELIVERY_FAILED", thrown: "Error" },
      { provider: "cloudflare", failure: "invalid", status: null, code: "malformed", thrown: "TypeError" },
    ]);
  });

  it("settles on a failure only after an asynchronous channel has written `mail.send.failed`", async () => {
    const late = lateLandingLogger();
    const { binding } = createBinding(async () => {
      throw codedError("E_DELIVERY_FAILED");
    });
    const result = await createCloudflareEmailTransport(binding, { from: "app@example.com" }, { logger: late.logger }).send(MESSAGE);
    late.landed.push("settled");
    expect(result.ok).toBe(false);
    expect(late.landed).toEqual(["mail.send.failed", "settled"]);
  });
});
