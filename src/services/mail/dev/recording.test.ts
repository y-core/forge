import { describe, expect, it } from "bun:test";

import type { MailMessage } from "../types";
import { createRecordingMailTransport } from "./recording";

const MESSAGE: MailMessage = { to: ["a@example.com"], subject: "S", text: "T" };

describe("createRecordingMailTransport", () => {
  it("records each sent message with its sender resolved", async () => {
    const transport = createRecordingMailTransport({ from: "app@example.com" });
    const result = await transport.send(MESSAGE);
    expect(result).toEqual({ ok: true, data: { provider: "dev", messageId: "recorded-1" } });
    expect(transport.sent).toEqual([{ ...MESSAGE, from: "app@example.com" }]);
  });

  it("gives a message with no sender the dev default, `mail@forge.invalid`", async () => {
    const transport = createRecordingMailTransport();
    await transport.send(MESSAGE);
    expect(transport.sent).toEqual([{ ...MESSAGE, from: "mail@forge.invalid" }]);
  });

  it("answers the scripted outcomes in order, then `sent`", async () => {
    const transport = createRecordingMailTransport();
    transport.scriptOutcomes("unavailable", "unknown");
    const answers = [await transport.send(MESSAGE), await transport.send(MESSAGE), await transport.send(MESSAGE)];

    expect(answers.map((answer) => (answer.ok ? "sent" : answer.error.failure))).toEqual(["unavailable", "unknown", "sent"]);
    expect(transport.sent).toHaveLength(1);
    expect(transport.attempts).toHaveLength(3);
  });

  it("refuses an invalid message, recording the attempt but not a send", async () => {
    const transport = createRecordingMailTransport();
    const result = await transport.send({ to: MESSAGE.to, subject: MESSAGE.subject });
    expect(result.ok ? null : result.error.code).toBe("no-content");
    expect([transport.attempts.length, transport.sent.length]).toEqual([1, 0]);
  });

  it("empties its records and queue on reset", async () => {
    const transport = createRecordingMailTransport();
    await transport.send(MESSAGE);
    transport.scriptOutcomes("rejected");
    transport.reset();

    expect([transport.sent.length, transport.attempts.length]).toEqual([0, 0]);
    expect((await transport.send(MESSAGE)).ok).toBe(true);
    expect([transport.sent.length, transport.attempts.length]).toEqual([1, 1]);
  });

  it("rejects when the caller aborts", async () => {
    await expect(createRecordingMailTransport().send(MESSAGE, { signal: AbortSignal.abort() })).rejects.toThrow();
  });
});
