import { describe, expect, it } from "bun:test";

import { AuthStoreError, summarizeAuthFailure } from "./errors";

describe("AuthStoreError", () => {
  it("carries the code and operation, and names both in the message", () => {
    const error = new AuthStoreError("unavailable", "users.findByEmailKey");
    expect(error.code).toBe("unavailable");
    expect(error.operation).toBe("users.findByEmailKey");
    expect(error.message).toBe('auth store unavailable during "users.findByEmailKey"');
  });

  it("is an Error with its own name, so a catch-all still reports it usefully", () => {
    const error = new AuthStoreError("conflict", "users.insert");
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AuthStoreError);
    expect(error.name).toBe("AuthStoreError");
  });

  it("records the constraint a conflict violated", () => {
    const error = new AuthStoreError("conflict", "users.insert", { constraint: "auth_users.email_key" });
    expect(error.constraint).toBe("auth_users.email_key");
  });

  it("leaves the constraint undefined when none was named", () => {
    expect(new AuthStoreError("unavailable", "users.insert").constraint).toBeUndefined();
  });

  it("keeps the underlying platform error as its cause", () => {
    const cause = new Error("D1_ERROR: UNIQUE constraint failed");
    expect(new AuthStoreError("conflict", "users.insert", { cause }).cause).toBe(cause);
  });

  it("sets no cause when none was given, rather than an undefined one", () => {
    expect("cause" in new AuthStoreError("unavailable", "users.insert")).toBe(false);
  });
});

describe("summarizeAuthFailure", () => {
  const ADDRESS = "person@example.com";

  class ProviderError extends Error {}

  const unnamed = new Error(`550 mailbox ${ADDRESS} unavailable`);
  class Nameless extends Error {}
  Object.defineProperty(Nameless, "name", { value: "" });
  Object.defineProperty(unnamed, "constructor", { value: Nameless });

  const hostile = new Error(`550 mailbox ${ADDRESS} unavailable`);
  Object.defineProperty(hostile, "constructor", {
    get() {
      throw new Error(`constructor read for ${ADDRESS}`);
    },
  });

  for (const { name, failure, expected } of [
    { name: "a plain Error by its class", failure: new Error(`550 mailbox ${ADDRESS} unavailable`), expected: { type: "Error" } },
    {
      name: "a store error by its class",
      failure: new AuthStoreError("unavailable", "users.findByEmailKey", { cause: new Error(`no row for ${ADDRESS}`) }),
      expected: { type: "AuthStoreError" },
    },
    {
      name: "a consumer's own Error subclass by its class",
      failure: new ProviderError(`550 mailbox ${ADDRESS} unavailable`),
      expected: { type: "ProviderError" },
    },
    { name: "an Error whose class has no name as Error", failure: unnamed, expected: { type: "Error" } },
    { name: "an Error whose constructor cannot be read as Error, without throwing", failure: hostile, expected: { type: "Error" } },
    { name: "a thrown string by its typeof", failure: `550 mailbox ${ADDRESS} unavailable`, expected: { type: "string" } },
    {
      name: "a thrown object that is not an Error by its typeof",
      failure: { message: `550 mailbox ${ADDRESS} unavailable` },
      expected: { type: "object" },
    },
    { name: "a thrown undefined by its typeof", failure: undefined, expected: { type: "undefined" } },
  ]) {
    it(`reduces ${name}, carrying nothing of its message`, () => {
      expect(summarizeAuthFailure(failure)).toEqual(expected);
    });
  }
});
