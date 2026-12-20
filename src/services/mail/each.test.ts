import { describe, expect, it } from "bun:test";

import { createRecordingMailTransport } from "./dev/recording";
import { sendMailToEach } from "./each";
import { MailBatchError, MailDeliveryError } from "./errors";
import type { MailMessage, MailResult, MailTransport } from "./types";

const MESSAGE: MailMessage = { to: ["a@example.com", "b@example.com", "c@example.com"], subject: "S", text: "T" };

describe("sendMailToEach", () => {
  it("sends one copy per `to` address, each naming only its own recipient", async () => {
    const transport = createRecordingMailTransport();
    const result = await sendMailToEach(transport, MESSAGE);
    expect(result.ok ? result.data.length : null).toBe(3);
    expect(transport.sent.map((message) => message.to)).toEqual([["a@example.com"], ["b@example.com"], ["c@example.com"]]);
  });

  it("keeps sending after one recipient fails, and names the failure by index only", async () => {
    const transport = createRecordingMailTransport();
    transport.scriptOutcomes("sent", "rejected", "sent");
    const result = await sendMailToEach(transport, MESSAGE);

    expect(transport.sent.map((message) => message.to)).toEqual([["a@example.com"], ["c@example.com"]]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    if (!("failures" in result.error)) throw new Error("expected a batch error");
    expect(result.error.attempted).toBe(3);
    expect(result.error.failures.map(({ index, error }) => [index, error.failure])).toEqual([[1, "rejected"]]);
    expect(JSON.stringify(result.error) + result.error.message).not.toContain("b@example.com");
  });

  it.each([
    ["cc", { ...MESSAGE, cc: ["x@example.com"] }, "batch-copies"],
    ["bcc", { ...MESSAGE, bcc: ["x@example.com"] }, "batch-copies"],
    ["an empty `to`", { ...MESSAGE, to: [] }, "no-recipient"],
    ["an empty `to` with cc", { ...MESSAGE, to: [], cc: ["x@example.com"] }, "no-recipient"],
  ] as const)("refuses a message with %s as one invalid error, without sending", async (_, message, code) => {
    const transport = createRecordingMailTransport();
    const result = await sendMailToEach(transport, message);
    expect(transport.attempts).toHaveLength(0);
    expect(result.ok || !(result.error instanceof MailDeliveryError) ? null : [result.error.failure, result.error.code]).toEqual(["invalid", code]);
  });

  it("sends a message whose cc and bcc are empty", async () => {
    const transport = createRecordingMailTransport();
    const result = await sendMailToEach(transport, { ...MESSAGE, cc: [], bcc: [] });
    expect([result.ok, transport.sent.length]).toEqual([true, 3]);
  });

  it("rejects with the signal's reason, sending nothing, when the caller aborted before the first copy", async () => {
    const transport = createRecordingMailTransport();
    const reason = new Error("caller gave up");
    await expect(sendMailToEach(transport, MESSAGE, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(transport.attempts).toHaveLength(0);
  });

  it("answers every receipt when a signal is given and never aborts", async () => {
    const transport = createRecordingMailTransport();
    const result = await sendMailToEach(transport, MESSAGE, { signal: new AbortController().signal });
    expect(result).toEqual({
      ok: true,
      data: [
        { provider: "dev", messageId: "recorded-1" },
        { provider: "dev", messageId: "recorded-2" },
        { provider: "dev", messageId: "recorded-3" },
      ],
    });
  });

  it("carries the receipts of the copies sent when some copies fail", async () => {
    const transport = createRecordingMailTransport();
    transport.scriptOutcomes("sent", "rejected", "sent");
    const error = readBatchError(await sendMailToEach(transport, MESSAGE));
    expect([error.attempted, error.recipients, error.receipts]).toEqual([
      3,
      3,
      [
        { provider: "dev", messageId: "recorded-1" },
        { provider: "dev", messageId: "recorded-2" },
      ],
    ]);
  });

  it("stops on an abort between two copies, answering the first copy's receipt and never sending the next", async () => {
    const held = createHeldTransport();
    const controller = new AbortController();
    const pending = sendMailToEach(held.transport, MESSAGE, { signal: controller.signal });
    held.settle(0, { ok: true, data: { provider: "dev", messageId: "m-a" } });
    controller.abort(new Error("caller gave up"));
    const error = readBatchError(await pending);

    expect([error.failures, error.attempted, error.recipients, error.receipts]).toEqual([[], 1, 3, [{ provider: "dev", messageId: "m-a" }]]);
    expect(held.calls.map((message) => message.to)).toEqual([["a@example.com"]]);
  });

  it("lists a copy the abort cut short in flight as unknown with code `aborted`, keeping the receipts before it", async () => {
    const held = createHeldTransport();
    const controller = new AbortController();
    const pending = sendMailToEach(held.transport, MESSAGE, { signal: controller.signal });
    held.settle(0, { ok: true, data: { provider: "dev", messageId: "m-a" } });
    await held.reached(2);
    controller.abort(new Error("caller gave up"));
    const error = readBatchError(await pending);

    expect(error.failures.map(({ index, error: copy }) => [index, copy.failure, copy.provider, copy.code])).toEqual([
      [1, "unknown", "dev", "aborted"],
    ]);
    expect([error.attempted, error.recipients, error.receipts]).toEqual([2, 3, [{ provider: "dev", messageId: "m-a" }]]);
    expect(held.calls.map((message) => message.to)).toEqual([["a@example.com"], ["b@example.com"]]);
  });

  it.each([
    ["no signal", undefined],
    ["a signal that never aborts", new AbortController().signal],
  ])("rethrows a transport's own rejection with %s", async (_, signal) => {
    const thrown = new Error("transport broke");
    const transport: MailTransport = {
      provider: "dev",
      send: async () => {
        throw thrown;
      },
    };
    await expect(sendMailToEach(transport, MESSAGE, signal === undefined ? undefined : { signal })).rejects.toBe(thrown);
  });
});

function readBatchError(result: Awaited<ReturnType<typeof sendMailToEach>>): MailBatchError {
  if (result.ok || !(result.error instanceof MailBatchError)) throw new Error("expected a batch error");
  return result.error;
}

function createHeldTransport(): {
  transport: MailTransport;
  calls: MailMessage[];
  settle: (index: number, result: MailResult) => void;
  reached: (count: number) => Promise<void>;
} {
  const calls: MailMessage[] = [];
  const answers: ((result: MailResult) => void)[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  return {
    calls,
    settle: (index, result) => answers[index]?.(result),
    reached: (count) => (calls.length >= count ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ count, resolve }))),
    transport: {
      provider: "dev",
      async send(message, options) {
        options?.signal?.throwIfAborted();
        calls.push(message);
        const { promise, resolve, reject } = Promise.withResolvers<MailResult>();
        answers.push(resolve);
        options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
        for (const waiter of waiters.filter(({ count }) => calls.length >= count)) waiter.resolve();
        return promise;
      },
    },
  };
}
