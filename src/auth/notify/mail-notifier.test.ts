import { describe, expect, it } from "bun:test";

import { createRecordingMailTransport } from "../../services/mail/dev/recording";
import { captureLogs } from "../../testing/logs";
import { AuthStoreError } from "../errors";
import type { AuthMessage } from "../types";
import { createMailAuthNotifier } from "./mail-notifier";

const otpMessage: AuthMessage = { to: "alice@example.com", kind: "otp", code: "123456", expiresAt: Date.parse("2026-12-10T06:30:00Z") };
const live = (): AbortSignal => new AbortController().signal;

describe("createMailAuthNotifier", () => {
  it("mails forge's plain-text copy to the message's address and answers ok", async () => {
    const transport = createRecordingMailTransport();
    const result = await createMailAuthNotifier(transport).send(otpMessage, live());

    expect(result).toEqual({ ok: true, data: undefined });
    expect(transport.sent).toEqual([
      {
        from: "mail@forge.invalid",
        to: ["alice@example.com"],
        subject: "Your sign-in code",
        text: "Your sign-in code is 123456\n\nIt expires at 2026-12-10 06:30 UTC.\n\nIf this was not you, contact your administrator.",
      },
    ]);
  });

  it("writes times in the time zone it was given", async () => {
    const transport = createRecordingMailTransport();
    await createMailAuthNotifier(transport, { timeZone: "Africa/Johannesburg" }).send(otpMessage, live());
    expect(transport.sent[0]?.text?.split("\n")[2]).toBe("It expires at 2026-12-10 08:30 Africa/Johannesburg.");
  });

  it("throws on an unknown time zone when built, not when sending", () => {
    expect(() => createMailAuthNotifier(createRecordingMailTransport(), { timeZone: "Nowhere/Here" })).toThrow(RangeError);
  });

  it("sends the copy `copy` returns, and the html `render` returns", async () => {
    const transport = createRecordingMailTransport();
    const notifier = createMailAuthNotifier(transport, {
      copy: (message, defaults) => (message.kind === "otp" ? { subject: "Staff code", text: `Code ${message.code}` } : defaults),
      render: (_, copy) => `<p>${copy.text}</p>`,
    });
    await notifier.send(otpMessage, live());
    expect(transport.sent[0]).toMatchObject({ subject: "Staff code", text: "Code 123456", html: "<p>Code 123456</p>" });
  });

  it("passes the flow's signal to the transport", async () => {
    let seen: AbortSignal | undefined;
    const transport = createRecordingMailTransport();
    const spying = {
      ...transport,
      send: (message: Parameters<typeof transport.send>[0], options?: { signal?: AbortSignal }) => {
        seen = options?.signal;
        return transport.send(message, options);
      },
    };
    const signal = live();
    await createMailAuthNotifier(spying).send(otpMessage, signal);
    expect(seen).toBe(signal);
  });

  it("answers AuthStoreError unavailable on a failed send, logging the kind and failure only", async () => {
    const transport = createRecordingMailTransport();
    transport.scriptOutcomes("rejected");
    const logs = captureLogs();
    const result = await createMailAuthNotifier(transport, { logger: logs.logger }).send(otpMessage, live());

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(AuthStoreError);
    expect([result.error.code, result.error.operation]).toEqual(["unavailable", "notifier.send"]);
    expect(logs.records.map((record) => [record.message, record.data])).toEqual([["auth.notify.failed", { kind: "otp", failure: "rejected" }]]);
    const text = JSON.stringify(logs.records) + result.error.message + String((result.error.cause as Error).message);
    for (const secret of ["alice@example.com", "123456", "sign-in code"]) expect(text).not.toContain(secret);
  });

  it("rejects when the flow's signal is already aborted", async () => {
    await expect(createMailAuthNotifier(createRecordingMailTransport()).send(otpMessage, AbortSignal.abort())).rejects.toThrow();
  });
});
