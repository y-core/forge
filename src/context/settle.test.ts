import { describe, expect, it } from "bun:test";

import { settleWithin } from "./settle";

describe("settleWithin()", () => {
  it("resolves to the value of a promise that settles before the deadline", async () => {
    expect(await settleWithin(Promise.resolve("ok"), 50)).toBe("ok");
  });

  it("resolves to undefined once the deadline passes on a promise that never settles", async () => {
    expect(await settleWithin(new Promise<string>(() => {}), 10)).toBeUndefined();
  });

  it("passes a rejection through", async () => {
    await expect(settleWithin(Promise.reject(new Error("gone")), 50)).rejects.toThrow("gone");
  });
});
