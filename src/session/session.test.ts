import { afterEach, describe, expect, it, setSystemTime } from "bun:test";

import type { SessionStorage } from "@remix-run/session";
import { createSession, createSessionId, Session } from "@remix-run/session";
import { createCookieSessionStorage } from "@remix-run/session/cookie-storage";
import { createMemorySessionStorage } from "@remix-run/session/memory-storage";

import { Forge } from "../app/forge-app";
import { setPendingHeader } from "../context/pending-headers";
import { importKeyRing } from "../crypto/keyring/ring";
import type { KeyRing } from "../crypto/keyring/types";
import { createUnsignedCookie } from "../http/cookie";
import { createFakeKV } from "../testing/fakes";
import { mapHandler } from "../testing/route";
import { createSignedCookie } from "./cookie";
import { createKVSessionStorage } from "./kv-storage";
import { sessionCtx, createSessionMiddleware } from "./session";
import type { SessionCookieOptions } from "./types";

const OLD_SECRET = "56de72b91e7ef9ddfa35d03da27fcba831405e6603fd1cb91a89e3701fc873e9";
const NEW_SECRET = "8bf29d8115cf591b9b98e0eff04939dae0f016313a9ba576a2a0827a23016229";

const oldRing = await importKeyRing([OLD_SECRET]);
const newRing = await importKeyRing([NEW_SECRET]);
const rotatingRing = await importKeyRing([NEW_SECRET, OLD_SECRET]);

const sessionCookie = createSignedCookie("__session", { path: "/", ring: oldRing, lifetime: 600 });

describe("createSessionMiddleware with cookie storage", () => {
  it("creates a new session for requests with no session cookie", async () => {
    const storage = createCookieSessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", (c) => {
      const session = sessionCtx.get(c);
      return new Response(session.id ? "has-id" : "no-id");
    });

    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("has-id");
  });

  it("sets Set-Cookie when session is dirty", async () => {
    const storage = createCookieSessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "POST", "/login", (c) => {
      const session = sessionCtx.get(c);
      session.set("userId", "42");
      return new Response("ok");
    });

    const res = await app.request("/login", { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).not.toBeNull();
  });

  it("appends the session cookie without overwriting existing Set-Cookie headers", async () => {
    const storage = createCookieSessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "POST", "/login", (c) => {
      const session = sessionCtx.get(c);
      session.set("userId", "42");
      setPendingHeader(c, "set-cookie", "flash=1; Path=/", { append: true });
      return new Response("ok");
    });

    const res = await app.request("/login", { method: "POST" });
    const cookies = res.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    expect(cookies.some((c) => c.includes("__session="))).toBe(true);
    expect(cookies.some((c) => c.includes("flash=1"))).toBe(true);
  });

  it("does not set Set-Cookie when session is untouched", async () => {
    const storage = createCookieSessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", () => new Response("ok"));

    const res = await app.request("/");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("emits exactly one Set-Cookie when a session is mutated", async () => {
    const storage = createCookieSessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "POST", "/login", (c) => {
      sessionCtx.get(c).set("userId", "42");
      return new Response("ok");
    });

    const res = await app.request("/login", { method: "POST" });
    expect(res.headers.getSetCookie()).toHaveLength(1);
  });
});

describe("createSessionMiddleware cookie hardening", () => {
  it("pins HttpOnly and Secure on the session cookie it emits", async () => {
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), sessionCookie));
    mapHandler(app, "POST", "/login", (c) => {
      sessionCtx.get(c).set("userId", "42");
      return new Response("ok");
    });

    const header = (await app.request("/login", { method: "POST" })).headers.get("set-cookie") ?? "";
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
  });

  it("refuses an unsigned cookie at the type level", () => {
    const unsigned = createUnsignedCookie("__session", { path: "/" });
    // @ts-expect-error -- an UnsignedCookie has no `rotating`, so it cannot be a session cookie
    expect(() => createSessionMiddleware(createCookieSessionStorage(), unsigned)).not.toThrow();
  });
});

describe("createSessionMiddleware destroy", () => {
  it("emits a Set-Cookie when a seeded session is destroyed", async () => {
    const storage = createMemorySessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "POST", "/set", (c) => {
      sessionCtx.get(c).set("userId", "42");
      return new Response("ok");
    });
    mapHandler(app, "POST", "/logout", (c) => {
      sessionCtx.get(c).destroy();
      return new Response("ok");
    });

    const setRes = await app.request("/set", { method: "POST" });
    const setCookie = setRes.headers.get("set-cookie")!;
    const sessionId = setCookie.match(/__session=([^;]+)/)?.[1] ?? "";

    const res = await app.request("/logout", { method: "POST", headers: { cookie: `__session=${sessionId}` } });
    expect(res.headers.get("set-cookie")).not.toBeNull();
  });
});

describe("createSessionMiddleware with memory storage", () => {
  it("persists session data across requests", async () => {
    const storage = createMemorySessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "POST", "/set", (c) => {
      const session = sessionCtx.get(c);
      session.set("role", "admin");
      return new Response("ok");
    });
    mapHandler(app, "GET", "/get", (c) => {
      const session = sessionCtx.get(c);
      return new Response(String(session.get("role") ?? "none"));
    });

    const setRes = await app.request("/set", { method: "POST" });
    const setCookieHeader = setRes.headers.get("set-cookie");
    expect(setCookieHeader).not.toBeNull();

    const match = setCookieHeader!.match(/__session=([^;]+)/);
    const sessionId = match?.[1] ?? "";

    const getRes = await app.request("/get", { headers: { cookie: `__session=${sessionId}` } });
    expect(await getRes.text()).toBe("admin");
  });

  it("supports flash values consumed on next read", async () => {
    const storage = createMemorySessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "POST", "/flash", (c) => {
      const session = sessionCtx.get(c);
      session.flash("notice", "Saved!");
      return new Response("ok");
    });
    mapHandler(app, "GET", "/read", (c) => {
      const session = sessionCtx.get(c);
      return new Response(String(session.get("notice") ?? "empty"));
    });

    const flashRes = await app.request("/flash", { method: "POST" });
    const cookieHeader = flashRes.headers.get("set-cookie")!;
    const match = cookieHeader.match(/__session=([^;]+)/);
    const sessionId = match?.[1] ?? "";

    const readRes = await app.request("/read", { headers: { cookie: `__session=${sessionId}` } });
    expect(await readRes.text()).toBe("Saved!");
  });
});

describe("createSessionMiddleware id observation", () => {
  it("emits a Set-Cookie when a handler reads only session.id", async () => {
    const storage = createMemorySessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", (c) => new Response(sessionCtx.get(c).id));

    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).not.toBeNull();
  });

  it("round-trips the observed id identically on the next request", async () => {
    const storage = createMemorySessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", (c) => new Response(sessionCtx.get(c).id));

    const first = await app.request("/");
    const firstId = await first.text();
    const cookieValue = first.headers.get("set-cookie")!.match(/__session=([^;]+)/)?.[1] ?? "";

    const second = await app.request("/", { headers: { cookie: `__session=${cookieValue}` } });
    expect(await second.text()).toBe(firstId);
  });

  it("emits nothing on the next request, where the cookie already reproduces the id", async () => {
    const storage = createMemorySessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", (c) => new Response(sessionCtx.get(c).id));

    const first = await app.request("/");
    const cookieValue = first.headers.get("set-cookie")!.match(/__session=([^;]+)/)?.[1] ?? "";

    const second = await app.request("/", { headers: { cookie: `__session=${cookieValue}` } });
    expect(second.headers.get("set-cookie")).toBeNull();
  });

  it("round-trips the observed id identically with cookie storage", async () => {
    const storage = createCookieSessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", (c) => new Response(sessionCtx.get(c).id));

    const first = await app.request("/");
    const firstId = await first.text();
    const cookieValue = first.headers.get("set-cookie")!.match(/__session=([^;]+)/)?.[1] ?? "";

    const second = await app.request("/", { headers: { cookie: `__session=${cookieValue}` } });
    expect(await second.text()).toBe(firstId);
  });

  it("emits nothing on the next request with cookie storage", async () => {
    const storage = createCookieSessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", (c) => new Response(sessionCtx.get(c).id));

    const first = await app.request("/");
    const cookieValue = first.headers.get("set-cookie")!.match(/__session=([^;]+)/)?.[1] ?? "";

    const second = await app.request("/", { headers: { cookie: `__session=${cookieValue}` } });
    expect(second.headers.get("set-cookie")).toBeNull();
  });

  it("still emits a Set-Cookie with cookie storage when the session also changed", async () => {
    const storage = createCookieSessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", (c) => new Response(sessionCtx.get(c).id));
    mapHandler(app, "POST", "/set", (c) => {
      const session = sessionCtx.get(c);
      session.set("role", "admin");
      return new Response(session.id);
    });

    const first = await app.request("/");
    const cookieValue = first.headers.get("set-cookie")!.match(/__session=([^;]+)/)?.[1] ?? "";

    const second = await app.request("/set", { method: "POST", headers: { cookie: `__session=${cookieValue}` } });
    expect(second.headers.get("set-cookie")).not.toBeNull();
  });

  it("still clears the cookie when a cookie-storage session is destroyed", async () => {
    const storage = createCookieSessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", (c) => new Response(sessionCtx.get(c).id));
    mapHandler(app, "POST", "/logout", (c) => {
      sessionCtx.get(c).destroy();
      return new Response("bye");
    });

    const first = await app.request("/");
    const cookieValue = first.headers.get("set-cookie")!.match(/__session=([^;]+)/)?.[1] ?? "";

    const out = await app.request("/logout", { method: "POST", headers: { cookie: `__session=${cookieValue}` } });
    expect(out.headers.get("set-cookie")).toBe("__session=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure");
  });

  it("clears with Max-Age=0 even where the cookie was built with a lifetime", async () => {
    const yearly = createSignedCookie("__session", { path: "/", ring: oldRing, maxAge: 31_536_000 });
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), yearly));
    mapHandler(app, "GET", "/", (c) => new Response(sessionCtx.get(c).id));
    mapHandler(app, "POST", "/logout", (c) => {
      sessionCtx.get(c).destroy();
      return new Response("bye");
    });

    const first = await app.request("/");
    const cookieValue = first.headers.get("set-cookie")!.match(/__session=([^;]+)/)?.[1] ?? "";

    const out = await app.request("/logout", { method: "POST", headers: { cookie: `__session=${cookieValue}` } });
    expect(out.headers.get("set-cookie")).toBe("__session=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure");
  });

  it("emits nothing when a handler reads the session but never its id", async () => {
    const storage = createMemorySessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", (c) => new Response(String(sessionCtx.get(c).get("role") ?? "none")));

    const res = await app.request("/");
    expect(await res.text()).toBe("none");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("keeps set/get/flash/destroy working through the wrapper", async () => {
    const storage = createMemorySessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "POST", "/set", (c) => {
      const session = sessionCtx.get(c);
      session.set("role", "admin");
      session.flash("notice", "Saved!");
      return new Response(session.id);
    });
    mapHandler(app, "GET", "/read", (c) => {
      const session = sessionCtx.get(c);
      return new Response(`${String(session.get("role"))}:${String(session.get("notice"))}`);
    });
    mapHandler(app, "POST", "/logout", (c) => {
      sessionCtx.get(c).destroy();
      return new Response("bye");
    });

    const setRes = await app.request("/set", { method: "POST" });
    const cookieValue = setRes.headers.get("set-cookie")!.match(/__session=([^;]+)/)?.[1] ?? "";
    expect(await setRes.text()).not.toBe("");

    const readRes = await app.request("/read", { headers: { cookie: `__session=${cookieValue}` } });
    expect(await readRes.text()).toBe("admin:Saved!");

    const logoutRes = await app.request("/logout", { method: "POST", headers: { cookie: `__session=${cookieValue}` } });
    expect(logoutRes.headers.get("set-cookie")).not.toBeNull();
  });

  it("still satisfies instanceof Session", async () => {
    const storage = createMemorySessionStorage();
    const app = new Forge();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "GET", "/", (c) => new Response(String(sessionCtx.get(c) instanceof Session)));

    expect(await (await app.request("/")).text()).toBe("true");
  });
});

function carry(res: Response): string {
  return (
    res.headers
      .getSetCookie()
      .find((c) => c.startsWith("__session="))
      ?.split(";")[0] ?? ""
  );
}

function rotationApp(ring: KeyRing, storage: SessionStorage, options?: SessionCookieOptions, maxAge?: number) {
  const cookie = createSignedCookie("__session", { path: "/", ring, ...(maxAge === undefined ? { lifetime: 3600 } : { maxAge }) });
  const app = new Forge();
  app.use("*", createSessionMiddleware(storage, cookie, options));
  mapHandler(app, "GET", "/id", (c) => new Response(sessionCtx.get(c).id));
  mapHandler(app, "GET", "/quiet", () => new Response("ok"));
  mapHandler(app, "POST", "/set", (c) => {
    sessionCtx.get(c).set("role", "admin");
    return new Response("ok");
  });
  mapHandler(app, "GET", "/read", (c) => new Response(String(sessionCtx.get(c).get("role") ?? "none")));
  return { app, cookie };
}

describe("createSessionMiddleware key rotation", () => {
  it("re-issues a cookie signed under a retired key under the active key, preserving the payload", async () => {
    const seed = rotationApp(oldRing, createCookieSessionStorage());
    const seeded = await seed.app.request("/set", { method: "POST" });
    const sent = carry(seeded);

    const serve = rotationApp(rotatingRing, createCookieSessionStorage());
    expect(sent.split(".").at(-2)).toBe(oldRing.activeKeyId);
    expect((await serve.cookie.read(sent))?.current).toBe(false);
    const res = await serve.app.request("/id", { headers: { cookie: sent } });
    const issued = carry(res);

    expect(issued.split(".").at(-2)).toBe(rotatingRing.activeKeyId);
    expect(await serve.cookie.read(issued)).toEqual({ value: await seed.cookie.parse(sent), current: true });
  });

  it("emits nothing when the cookie is already signed under the active key", async () => {
    const seed = rotationApp(rotatingRing, createCookieSessionStorage());
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const serve = rotationApp(rotatingRing, createCookieSessionStorage());
    const res = await serve.app.request("/id", { headers: { cookie: sent } });
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("emits nothing for a current signature even where the cookie carries a lifetime", async () => {
    const seed = rotationApp(rotatingRing, createCookieSessionStorage(), undefined, 600);
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const serve = rotationApp(rotatingRing, createCookieSessionStorage(), undefined, 600);
    const res = await serve.app.request("/id", { headers: { cookie: sent } });
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("stops re-issuing once a rotation has completed under a lifetime", async () => {
    const seed = rotationApp(oldRing, createCookieSessionStorage(), undefined, 600);
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const serve = rotationApp(rotatingRing, createCookieSessionStorage(), undefined, 600);
    const rotated = carry(await serve.app.request("/quiet", { headers: { cookie: sent } }));
    expect(rotated).not.toBe(sent);

    const settled = await serve.app.request("/quiet", { headers: { cookie: rotated } });
    expect(settled.headers.get("set-cookie")).toBeNull();
  });

  it("completes rotation for KV storage on a request that touches nothing", async () => {
    const kv = createFakeKV();
    const seed = rotationApp(oldRing, createKVSessionStorage(kv));
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const serve = rotationApp(rotatingRing, createKVSessionStorage(kv));
    const res = await serve.app.request("/quiet", { headers: { cookie: sent } });
    const issued = carry(res);

    expect(issued).not.toBe("");
    expect(issued).not.toBe(sent);
    expect(await serve.cookie.parse(issued)).toBe(await seed.cookie.parse(sent));
  });

  it("completes rotation for cookie storage on a request that touches nothing", async () => {
    const seed = rotationApp(oldRing, createCookieSessionStorage());
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const serve = rotationApp(rotatingRing, createCookieSessionStorage());
    const issued = carry(await serve.app.request("/quiet", { headers: { cookie: sent } }));

    expect(issued).not.toBe("");
    expect(issued).not.toBe(sent);
    expect(await serve.cookie.parse(issued)).toBe(await seed.cookie.parse(sent));
  });

  it("lets the retired key be dropped on the following request", async () => {
    const seed = rotationApp(oldRing, createCookieSessionStorage());
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const during = rotationApp(rotatingRing, createCookieSessionStorage());
    const rotated = carry(await during.app.request("/quiet", { headers: { cookie: sent } }));

    const after = rotationApp(newRing, createCookieSessionStorage());
    const res = await after.app.request("/read", { headers: { cookie: rotated } });
    expect(await res.text()).toBe("admin");
  });

  it("does not re-sign a cookie signed under a key no longer on the ring", async () => {
    const seed = rotationApp(oldRing, createCookieSessionStorage());
    const seeded = await seed.app.request("/id", { method: "GET" });
    const seededId = await seeded.text();
    const sent = carry(seeded);

    const serve = rotationApp(newRing, createCookieSessionStorage());
    const res = await serve.app.request("/id", { headers: { cookie: sent } });
    expect(await res.text()).not.toBe(seededId);
  });

  it("does not re-sign a tampered value", async () => {
    const seed = rotationApp(oldRing, createCookieSessionStorage());
    const seeded = await seed.app.request("/id");
    const seededId = await seeded.text();
    const sent = carry(seeded);
    const tampered = `${sent.slice(0, 12)}${sent[12] === "A" ? "B" : "A"}${sent.slice(13)}`;

    const serve = rotationApp(rotatingRing, createCookieSessionStorage());
    const res = await serve.app.request("/id", { headers: { cookie: tampered } });
    expect(await res.text()).not.toBe(seededId);
  });

  it("gives a KV session a fresh id when its cookie fails signature parsing", async () => {
    const kv = createFakeKV();
    const seed = rotationApp(oldRing, createKVSessionStorage(kv));
    const seeded = await seed.app.request("/id");
    const seededId = await seeded.text();
    const sent = carry(seeded);
    const tampered = `${sent.slice(0, 12)}${sent[12] === "A" ? "B" : "A"}${sent.slice(13)}`;

    expect(await seed.cookie.parse(tampered)).toBeNull();
    const res = await seed.app.request("/id", { headers: { cookie: tampered } });
    expect(await res.text()).not.toBe(seededId);
  });

  it("leaves a retired signature alone when rotating is not set", async () => {
    const seed = rotationApp(oldRing, createCookieSessionStorage());
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const serve = rotationApp(rotatingRing, createCookieSessionStorage(), { rotating: false });
    const res = await serve.app.request("/quiet", { headers: { cookie: sent } });
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("derives rotating from the cookie's own ring", async () => {
    expect(createSignedCookie("__session", { ring: oldRing, lifetime: 600 }).rotating).toBe(false);
    expect(createSignedCookie("__session", { ring: rotatingRing, lifetime: 600 }).rotating).toBe(true);
  });

  it("still emits on a genuine write when rotating is not set", async () => {
    const seed = rotationApp(oldRing, createCookieSessionStorage());
    const sent = carry(await seed.app.request("/id"));

    const serve = rotationApp(oldRing, createCookieSessionStorage(), { rotating: false });
    const res = await serve.app.request("/set", { method: "POST", headers: { cookie: sent } });
    expect(res.headers.getSetCookie().filter((c) => c.startsWith("__session="))).toHaveLength(1);
  });
});

describe("createSessionMiddleware reissue", () => {
  it("re-issues an unchanged session cookie when set", async () => {
    const storage = createCookieSessionStorage();
    const seed = rotationApp(oldRing, storage);
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const serve = rotationApp(oldRing, createCookieSessionStorage(), { reissue: true });
    const res = await serve.app.request("/quiet", { headers: { cookie: sent } });
    const cookies = res.headers.getSetCookie().filter((c) => c.startsWith("__session="));
    expect(cookies).toHaveLength(1);
  });

  it("emits nothing for a request carrying no session cookie", async () => {
    const serve = rotationApp(oldRing, createCookieSessionStorage(), { reissue: true });
    const res = await serve.app.request("/quiet");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("emits exactly one Set-Cookie when the session also changed", async () => {
    const seed = rotationApp(oldRing, createCookieSessionStorage());
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const serve = rotationApp(oldRing, createCookieSessionStorage(), { reissue: true });
    const res = await serve.app.request("/set", { method: "POST", headers: { cookie: sent } });
    expect(res.headers.getSetCookie().filter((c) => c.startsWith("__session="))).toHaveLength(1);
  });

  it("re-arms Max-Age on an unchanged session", async () => {
    const cookie = createSignedCookie("__session", { path: "/", ring: oldRing, maxAge: 600 });
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), cookie, { reissue: true }));
    mapHandler(app, "POST", "/set", (c) => {
      sessionCtx.get(c).set("role", "admin");
      return new Response("ok");
    });
    mapHandler(app, "GET", "/quiet", () => new Response("ok"));

    const sent = carry(await app.request("/set", { method: "POST" }));
    const res = await app.request("/quiet", { headers: { cookie: sent } });
    expect(res.headers.get("set-cookie")).toContain("Max-Age=600");
  });

  it("carries tightened attributes to a client holding a valid session", async () => {
    const loose = createSignedCookie("__session", { path: "/", ring: oldRing, sameSite: "Lax", lifetime: 600 });
    const seedApp = new Forge();
    seedApp.use("*", createSessionMiddleware(createCookieSessionStorage(), loose));
    mapHandler(seedApp, "POST", "/set", (c) => {
      sessionCtx.get(c).set("role", "admin");
      return new Response("ok");
    });
    const sent = carry(await seedApp.request("/set", { method: "POST" }));

    const tight = createSignedCookie("__session", { path: "/", ring: oldRing, sameSite: "Strict", lifetime: 600 });
    const serveApp = new Forge();
    serveApp.use("*", createSessionMiddleware(createCookieSessionStorage(), tight, { reissue: true }));
    mapHandler(serveApp, "GET", "/quiet", () => new Response("ok"));

    const header = (await serveApp.request("/quiet", { headers: { cookie: sent } })).headers.get("set-cookie") ?? "";
    expect(header).toContain("SameSite=Strict");
    expect(header).toContain("Secure");
  });
});

describe("createSessionMiddleware sliding window over KV", () => {
  const START_MS = 1_800_000_000_000;
  afterEach(() => {
    setSystemTime();
  });

  it("keeps a session written before each expiry alive past the first maxAge", async () => {
    const { app } = rotationApp(oldRing, createKVSessionStorage(createFakeKV(), { ttlSeconds: 1000 }), undefined, 1000);
    let cookie = "";
    const issued: boolean[] = [];
    for (const seconds of [0, 400, 800, 990]) {
      setSystemTime(new Date(START_MS + seconds * 1000));
      const res = await app.request("/set", { method: "POST", headers: { cookie } });
      issued.push(res.headers.getSetCookie().length === 1);
      cookie = carry(res) || cookie;
    }
    setSystemTime(new Date(START_MS + 1_100_000));
    const read = await app.request("/read", { headers: { cookie } });

    expect({ issued, role: await read.text() }).toEqual({ issued: [true, true, true, true], role: "admin" });
    expect(read.headers.get("set-cookie")).toBeNull();
  });

  it("re-issues the cookie on the request that consumes a flash value, and not on the next", async () => {
    const app = new Forge();
    app.use("*", createSessionMiddleware(createKVSessionStorage(createFakeKV()), sessionCookie));
    mapHandler(app, "POST", "/flash", (c) => {
      sessionCtx.get(c).flash("notice", "Saved!");
      return new Response("ok");
    });
    mapHandler(app, "GET", "/read", (c) => new Response(String(sessionCtx.get(c).get("notice") ?? "none")));

    const cookie = carry(await app.request("/flash", { method: "POST" }));
    const seen: unknown[] = [];
    for (let i = 0; i < 2; i++) {
      const res = await app.request("/read", { headers: { cookie } });
      seen.push([await res.text(), res.headers.getSetCookie().length]);
    }
    expect(seen).toEqual([
      ["Saved!", 1],
      ["none", 0],
    ]);
  });
});

describe("createSessionMiddleware suppression edges", () => {
  it("emits one Set-Cookie when a handler unsets an absent key, which the session saves as a change", async () => {
    const storage = createCookieSessionStorage();
    const seed = rotationApp(oldRing, storage);
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const cookie = createSignedCookie("__session", { path: "/", ring: oldRing, lifetime: 600 });
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), cookie));
    mapHandler(app, "GET", "/", (c) => {
      sessionCtx.get(c).unset("absent");
      return new Response("ok");
    });

    const res = await app.request("/", { headers: { cookie: sent } });
    expect(res.headers.getSetCookie()).toHaveLength(1);
  });

  it("emits nothing when the client sends an empty session cookie", async () => {
    for (const reissue of [false, true]) {
      const serve = rotationApp(oldRing, createCookieSessionStorage(), { reissue });
      const res = await serve.app.request("/quiet", { headers: { cookie: "__session=" } });
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });

  it("reads the first value on a duplicate cookie name", async () => {
    const seed = rotationApp(oldRing, createCookieSessionStorage());
    const sent = carry(await seed.app.request("/set", { method: "POST" }));

    const serve = rotationApp(oldRing, createCookieSessionStorage());
    const res = await serve.app.request("/read", { headers: { cookie: `${sent}; __session=junk` } });
    expect(await res.text()).toBe("admin");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("session primitives (facade re-exports)", () => {
  it("createSessionId returns unique non-empty string ids", () => {
    const a = createSessionId();
    const b = createSessionId();
    expect(typeof a).toBe("string");
    expect(a.length).toBeGreaterThan(0);
    expect(a).not.toBe(b);
  });

  it("createSession and new Session() expose an id and typed get/set", () => {
    const s = createSession();
    expect(typeof s.id).toBe("string");
    s.set("user", "jane");
    expect(s.get("user")).toBe("jane");

    const direct = new Session();
    expect(typeof direct.id).toBe("string");
    expect(direct.id).not.toBe(s.id);
  });
});

describe("createSessionMiddleware — the maxAge it carries", () => {
  it("carries its cookie's maxAge", async () => {
    const cookie = createSignedCookie("__session", { path: "/", ring: oldRing, maxAge: 600 });
    expect(createSessionMiddleware(createCookieSessionStorage(), cookie).maxAge).toBe(600);
  });

  it("carries undefined over a cookie built with no maxAge", () => {
    expect(createSessionMiddleware(createCookieSessionStorage(), sessionCookie).maxAge).toBeUndefined();
  });
});

describe("createSessionMiddleware single mount", () => {
  const DOUBLE_MOUNT =
    "createSessionMiddleware: a session is already set on this request — a second createSessionMiddleware or createAnonymousSession whose path also matches would replace it, so mount one per request.";
  const SWAPPED =
    "createSessionMiddleware: sessionCtx holds a different session from the one this middleware set, so neither is saved — change the session sessionCtx.get(c) returns rather than setting another.";

  function countingStorage() {
    const inner = createMemorySessionStorage();
    const counts = { read: 0, save: 0 };
    const storage: SessionStorage = {
      read: (cookie) => {
        counts.read++;
        return inner.read(cookie);
      },
      save: (session) => {
        counts.save++;
        return inner.save(session);
      },
    };
    return { storage, counts };
  }

  function appReportingErrors() {
    const app = new Forge();
    app.setOnError((err) => new Response(err.message, { status: 500 }));
    return app;
  }

  it("throws on entry for a second mount on one path, before any I/O", async () => {
    const second = countingStorage();
    const app = appReportingErrors();
    app.use("*", createSessionMiddleware(createMemorySessionStorage(), sessionCookie));
    app.use("*", createSessionMiddleware(second.storage, sessionCookie));
    mapHandler(app, "GET", "/", () => new Response("ok"));

    const res = await app.request("/");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(DOUBLE_MOUNT);
    expect(second.counts.read).toBe(0);
  });

  it("throws only on requests both overlapping mounts match", async () => {
    const app = appReportingErrors();
    app.use("*", createSessionMiddleware(createMemorySessionStorage(), sessionCookie));
    app.use("/admin/*", createSessionMiddleware(createMemorySessionStorage(), sessionCookie));
    mapHandler(app, "GET", "/", () => new Response("home"));
    mapHandler(app, "GET", "/admin/x", () => new Response("admin"));

    const admin = await app.request("/admin/x");
    expect(admin.status).toBe(500);
    expect(await admin.text()).toBe(DOUBLE_MOUNT);
    const home = await app.request("/");
    expect(home.status).toBe(200);
    expect(await home.text()).toBe("home");
  });

  it("refuses a session already set by earlier code", async () => {
    const app = appReportingErrors();
    app.use("*", async (context, next) => {
      sessionCtx.set(context, createSession());
      return next();
    });
    app.use("*", createSessionMiddleware(createMemorySessionStorage(), sessionCookie));
    mapHandler(app, "GET", "/", () => new Response("ok"));

    const res = await app.request("/");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(DOUBLE_MOUNT);
  });

  it("throws after the handler on a swapped session, saving nothing", async () => {
    const { storage, counts } = countingStorage();
    const app = appReportingErrors();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "POST", "/", (c) => {
      sessionCtx.get(c).set("userId", "42");
      sessionCtx.set(c, createSession());
      return new Response("ok");
    });

    const res = await app.request("/", { method: "POST" });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(SWAPPED);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(counts.save).toBe(0);
  });

  it("still refuses a swap when the handler then threw, saving nothing", async () => {
    const { storage, counts } = countingStorage();
    const app = appReportingErrors();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "POST", "/", (c) => {
      sessionCtx.get(c).set("userId", "42");
      sessionCtx.set(c, createSession());
      throw new Error("handler failed");
    });

    const res = await app.request("/", { method: "POST" });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(SWAPPED);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(counts.save).toBe(0);
  });

  it("lets a later middleware's throw through unmasked by the swap check, saving nothing", async () => {
    const { storage, counts } = countingStorage();
    const app = appReportingErrors();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    app.use("*", async (c) => {
      sessionCtx.get(c).set("userId", "42");
      sessionCtx.set(c, createSession());
      throw new Error("downstream failed");
    });
    mapHandler(app, "POST", "/", () => new Response("ok"));

    const res = await app.request("/", { method: "POST" });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("downstream failed");
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(counts.save).toBe(0);
  });

  it("does not treat re-setting the same session as a swap", async () => {
    const { storage, counts } = countingStorage();
    const app = appReportingErrors();
    app.use("*", createSessionMiddleware(storage, sessionCookie));
    mapHandler(app, "POST", "/", (c) => {
      const session = sessionCtx.get(c);
      session.set("userId", "42");
      sessionCtx.set(c, session);
      return new Response("ok");
    });

    const res = await app.request("/", { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toHaveLength(1);
    expect(counts.save).toBe(1);
  });
});
