import { describe, expect, it } from "bun:test";

import { createRecordingMailTransport } from "./dev/recording";
import { sendMailToEach } from "./each";
import { MailDeliveryError } from "./errors";
import type { MailMessage } from "./types";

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

  it("rejects when the caller aborts", async () => {
    await expect(sendMailToEach(createRecordingMailTransport(), MESSAGE, { signal: AbortSignal.abort() })).rejects.toThrow();
  });
});
