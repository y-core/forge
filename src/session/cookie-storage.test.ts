import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { createSession } from "@remix-run/session";

import { createCookieSessionStorage } from "./cookie-storage";

let warn: ReturnType<typeof spyOn>;

beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
});

describe("createCookieSessionStorage", () => {
  it("saves a regenerateId(true) session without logging the old session id", async () => {
    const storage = createCookieSessionStorage();
    const session = createSession();
    session.set("n", 1);
    session.regenerateId(true);

    const saved = await storage.save(session);

    expect(warn).not.toHaveBeenCalled();
    expect((await storage.read(saved))?.get("n")).toBe(1);
  });

  it("round-trips the data and id through the cookie value", async () => {
    const storage = createCookieSessionStorage();
    const session = createSession();
    session.set("theme", "dark");

    const restored = await storage.read(await storage.save(session));

    expect([restored?.id, restored?.get("theme")]).toEqual([session.id, "dark"]);
  });
});
