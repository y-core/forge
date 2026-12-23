import { describe, expect, it, spyOn } from "bun:test";

import { settleWithin } from "./settle";

describe("settleWithin()", () => {
  it("resolves to the value of a promise that settles before the deadline", async () => {
    expect(await settleWithin(Promise.resolve("ok"), 50)).toBe("ok");
  });

  it("resolves to undefined once the deadline passes on a promise that never settles", async () => {
    expect(await settleWithin(new Promise<string>(() => {}), 10)).toBeUndefined();
  });

  it.each([
    ["resolves", () => Promise.resolve("ok")],
    ["rejects", () => Promise.reject(new Error("gone"))],
  ])("leaves no timer behind once the promise %s", async (_label, pending) => {
    const setReal = globalThis.setTimeout;
    let fired = false;
    const timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms: number) =>
      setReal(() => {
        fired = true;
        run();
      }, ms)) as never);
    try {
      await settleWithin<string>(pending(), 5).catch(() => {});
    } finally {
      timers.mockRestore();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(fired).toBe(false);
  });

  it("passes a rejection through", async () => {
    await expect(settleWithin(Promise.reject(new Error("gone")), 50)).rejects.toThrow("gone");
  });
});
