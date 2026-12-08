import { describe, expect, it } from "bun:test";

import { createLogger } from "../../logging/logger";
import type { LogRecord } from "../../logging/types";
import { err, ok } from "../../result/result";
import { AuthStoreError } from "../errors";
import { lateLandingLogger } from "../factors/factors.fixture";
import type { AuthMessage, AuthNotifier, AuthSecurityNotice } from "../types";
import { createSecurityNotices } from "./security-notices";

const NOTICE: AuthSecurityNotice = { type: "factor-added", factorKind: "passkey", at: 9_000 };

function capturingLogger() {
  const records: { level: string; message: string; data: Record<string, unknown> | undefined }[] = [];
  const logger = createLogger("auth/flows", {
    channels: [{ write: (record: LogRecord) => void records.push({ level: record.level, message: record.message, data: record.data }) }],
  });
  return { logger, records };
}

function scene(send: AuthNotifier["send"]) {
  const deferred: Promise<unknown>[] = [];
  const captured = capturingLogger();
  const notices = createSecurityNotices({ notifier: { send }, defer: (work) => void deferred.push(work), logger: captured.logger });
  return { notices, deferred, records: captured.records };
}

describe("createSecurityNotices", () => {
  it("hands the notifier one security-event message to the address given, with a live abort signal", async () => {
    const sent: { message: AuthMessage; aborted: boolean }[] = [];
    const built = scene(async (message, signal) => (sent.push({ message, aborted: signal.aborted }), ok()));
    built.notices.send("ada@example.com", NOTICE);
    await Promise.all(built.deferred);
    expect(sent).toEqual([{ message: { to: "ada@example.com", kind: "security-event", notice: NOTICE }, aborted: false }]);
  });

  it("defers the delivery and returns before it runs, so a slow notifier holds no response", () => {
    let called = false;
    const built = scene(async () => ((called = true), ok()));
    built.notices.send("ada@example.com", NOTICE);
    expect({ deferred: built.deferred.length, called }).toEqual({ deferred: 1, called: false });
  });

  it("logs a notifier that refuses, rejects or throws as `auth.security-notice.failed`, never naming the address and never throwing", async () => {
    // Each failure echoes the recipient, as a provider's message routinely does, so the record proves it is dropped.
    const refusal = new AuthStoreError("unavailable", "notifier.send", { cause: new Error("550 <ada@example.com>: mailbox unavailable") });
    const outage = new Error("SMTP relay refused ada@example.com");
    const senders: AuthNotifier["send"][] = [
      async () => err(refusal),
      () => Promise.reject(outage),
      () => {
        throw outage;
      },
    ];
    const records = [];
    for (const send of senders) {
      const built = scene(send);
      expect(() => built.notices.send("ada@example.com", NOTICE)).not.toThrow();
      await Promise.all(built.deferred);
      records.push(...built.records);
    }
    expect({ records, addressed: JSON.stringify(records).includes("ada@example.com") }).toEqual({
      records: [
        { level: "error", message: "auth.security-notice.failed", data: { type: "factor-added", thrown: { type: "AuthStoreError" } } },
        { level: "error", message: "auth.security-notice.failed", data: { type: "factor-added", thrown: { type: "Error" } } },
        { level: "error", message: "auth.security-notice.failed", data: { type: "factor-added", thrown: { type: "Error" } } },
      ],
      addressed: false,
    });
  });

  it("logs nothing when the notice is delivered", async () => {
    const built = scene(async () => ok());
    built.notices.send("ada@example.com", NOTICE);
    await Promise.all(built.deferred);
    expect(built.records).toEqual([]);
  });

  it("settles the deferred delivery only once its failure's log write has landed on an asynchronous channel", async () => {
    const late = lateLandingLogger();
    const deferred: Promise<unknown>[] = [];
    const notices = createSecurityNotices({
      notifier: { send: () => Promise.reject(new Error("relay down")) },
      defer: (work) => void deferred.push(work),
      logger: late.logger,
    });
    notices.send("ada@example.com", NOTICE);
    await Promise.all(deferred);
    expect(late.landed).toEqual(["auth.security-notice.failed"]);
  });
});
