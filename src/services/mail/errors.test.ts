import { describe, expect, it } from "bun:test";

import { MailBatchError, MailDeliveryError } from "./errors";

describe("MailDeliveryError", () => {
  it("carries a fixed message per failure and nulls the details it was not given", () => {
    const error = new MailDeliveryError("unavailable", "mailchannels", { status: 429, retryAfterMs: 1000 });
    expect({ ...error, name: error.name, message: error.message }).toEqual({
      name: "MailDeliveryError",
      message: "mail delivery failed: the provider is unavailable for now",
      failure: "unavailable",
      provider: "mailchannels",
      status: 429,
      code: null,
      retryAfterMs: 1000,
    });
    expect(error).toBeInstanceOf(Error);
  });

  it("gives every failure class its own message", () => {
    const messages = (["invalid", "rejected", "unavailable", "unknown"] as const).map((failure) => new MailDeliveryError(failure, "dev").message);
    expect(new Set(messages).size).toBe(4);
  });
});

describe("MailBatchError", () => {
  it("counts the failures against the copies attempted", () => {
    const error = new MailBatchError([{ index: 2, error: new MailDeliveryError("rejected", "dev") }], 5);
    expect([error.name, error.message, error.attempted]).toEqual(["MailBatchError", "mail delivery failed for 1 of 5 recipients", 5]);
  });
});
