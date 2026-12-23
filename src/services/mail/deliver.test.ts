import { describe, expect, it } from "bun:test";

import { captureLogs, lateLandingLogger } from "../../testing/logs";
import { MAIL_TIMEOUT_MS, createMailDeadline, reportMailFailure } from "./deliver";

describe("createMailDeadline", () => {
  it("defaults to a ten-second deadline", () => {
    expect(MAIL_TIMEOUT_MS).toBe(10_000);
  });

  it("answers the deadline alone without a caller signal", () => {
    const { deadline, signal } = createMailDeadline(1000, undefined);
    expect(signal).toBe(deadline);
  });

  it("aborts the merged signal when the caller aborts, leaving the deadline unaborted", () => {
    const controller = new AbortController();
    const { deadline, signal } = createMailDeadline(60_000, controller.signal);
    controller.abort();
    expect([signal.aborted, deadline.aborted]).toEqual([true, false]);
  });

  it("aborts the merged signal at the deadline when the caller's never aborts", async () => {
    const caller = new AbortController();
    const { signal } = createMailDeadline(5, caller.signal);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect([signal.aborted, caller.signal.aborted]).toEqual([true, false]);
  });

  it("takes a negative timeout as one millisecond rather than throwing", async () => {
    const { deadline } = createMailDeadline(-1, undefined);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(deadline.aborted).toBe(true);
  });

  it("clamps a zero deadline to one millisecond", async () => {
    const { deadline } = createMailDeadline(0, undefined);
    expect(deadline.aborted).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(deadline.aborted).toBe(true);
  });
});

describe("reportMailFailure", () => {
  it("logs one record naming the thrown error's name only, and answers the error", async () => {
    const logs = captureLogs();
    const result = await reportMailFailure(logs.logger, "mailchannels", "unknown", { status: null }, new TypeError("to alice@example.com"));

    expect(result.ok ? null : result.error.failure).toBe("unknown");
    expect(logs.records.map((record) => [record.level, record.message, record.data])).toEqual([
      ["error", "mail.send.failed", { provider: "mailchannels", failure: "unknown", status: null, code: null, thrown: "TypeError" }],
    ]);
  });

  it("names a thrown non-error by its type", async () => {
    const logs = captureLogs();
    await reportMailFailure(logs.logger, "dev", "unknown", {}, "a string");
    expect(logs.records[0]?.data?.thrown).toBe("string");
  });

  it("answers only after an asynchronous channel has written the record", async () => {
    const late = lateLandingLogger();
    await reportMailFailure(late.logger, "mailchannels", "unknown", { status: 503 });
    late.landed.push("answered");
    expect(late.landed).toEqual(["mail.send.failed", "answered"]);
  });
});
