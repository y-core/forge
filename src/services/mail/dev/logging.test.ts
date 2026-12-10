import { describe, expect, it } from "bun:test";

import { captureLogs, lateLandingLogger } from "../../../testing/logs";
import type { MailMessage } from "../types";
import { createLoggingMailTransport, createLoggingMailTransportWith, measureMailBytes } from "./logging";

const MESSAGE: MailMessage = {
  to: ["alice@example.com"],
  cc: [{ email: "carol@example.com", name: "Carol" }],
  subject: "Your sign-in code",
  text: "Code 123456",
  attachments: [{ filename: "a.pdf", type: "application/pdf", content: new Uint8Array(4) }],
};

describe("createLoggingMailTransport", () => {
  it("writes the recipients, subject and text when armed, since the record is the delivery", async () => {
    const logs = captureLogs();
    const result = await createLoggingMailTransportWith({ logger: logs.logger }, () => true).send(MESSAGE);

    expect(result).toEqual({ ok: true, data: { provider: "dev", messageId: null } });
    expect(logs.records).toHaveLength(1);
    expect(logs.records[0]!.message).toBe("mail.deliver");
    expect(logs.records[0]!.data).toEqual({
      to: ["alice@example.com"],
      cc: ["carol@example.com"],
      subject: "Your sign-in code",
      text: "Code 123456",
      attachments: ["a.pdf"],
    });
  });

  it("writes only the recipient count and size when unarmed", async () => {
    const logs = captureLogs();
    await createLoggingMailTransportWith({ logger: logs.logger }, () => false).send(MESSAGE);

    expect(logs.records[0]!.data).toEqual({ recipients: 2, bytes: 15 });
    const text = JSON.stringify(logs.records);
    for (const revealing of ["alice@", "carol@", "sign-in", "123456", "a.pdf"]) expect(text).not.toContain(revealing);
  });

  it("is unarmed in a test run, which defines no `__FORGE_DEV__`", async () => {
    const logs = captureLogs();
    await createLoggingMailTransport({ logger: logs.logger }).send(MESSAGE);
    expect(logs.records[0]!.data).toEqual({ recipients: 2, bytes: 15 });
  });

  it("refuses an invalid message as a real transport does, logging no content", async () => {
    const logs = captureLogs();
    const result = await createLoggingMailTransportWith({ logger: logs.logger }, () => true).send({ ...MESSAGE, subject: "a\nb" });
    expect(result.ok ? null : [result.error.failure, result.error.code]).toEqual(["invalid", "subject"]);
    expect(logs.records.map((record) => record.data)).toEqual([{ provider: "dev", failure: "invalid", status: null, code: "subject" }]);
  });

  it("rejects when the caller aborts", async () => {
    const transport = createLoggingMailTransportWith({ logger: captureLogs().logger }, () => true);
    await expect(transport.send(MESSAGE, { signal: AbortSignal.abort() })).rejects.toThrow();
  });

  it.each([
    ["a delivered message", MESSAGE, "mail.deliver"],
    ["an invalid message", { ...MESSAGE, subject: "a\nb" }, "mail.send.failed"],
  ] as const)("settles on %s only after an asynchronous channel has written its record", async (_, message, landed) => {
    const late = lateLandingLogger();
    await createLoggingMailTransportWith({ logger: late.logger }, () => true).send(message);
    late.landed.push("settled");
    expect(late.landed).toEqual([landed, "settled"]);
  });
});

describe("measureMailBytes", () => {
  it("counts UTF-8 text and html bytes and attachment bytes", () => {
    expect(measureMailBytes({ to: [], subject: "", text: "é", html: "ab", attachments: [] })).toBe(4);
  });
});
