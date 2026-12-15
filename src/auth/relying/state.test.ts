import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { getAppContext } from "../../context/types";
import { err } from "../../result/result";
import { mapHandler } from "../../testing/route";
import { readAuthSignin, startAuthSignin, writeAuthSignins } from "./state";

const COOKIE = "__Host-auth-signin";
const VERIFIER = "v".repeat(43);

function stateApp(): Forge {
  const app = new Forge();
  mapHandler(app, "GET", "/start", async (context) => {
    const c = getAppContext(context);
    return Response.json(await startAuthSignin(c, c.url.searchParams.get("next") ?? "/notes", "/"));
  });
  mapHandler(app, "GET", "/read", async (context) => {
    const c = getAppContext(context);
    return Response.json(await readAuthSignin(c, c.url.searchParams.get("state") ?? ""));
  });
  mapHandler(app, "GET", "/clear", async (context) => (await writeAuthSignins(getAppContext(context), []), new Response(null, { status: 204 })));
  return app;
}

async function started(app: Forge, query = "", cookie = ""): Promise<{ state: string; cookie: string; setCookie: string }> {
  const res = await app.request(`https://notes.example.test/start${query}`, { headers: { cookie } });
  const setCookie = res.headers.getSetCookie()[0] ?? "";
  return { state: ((await res.json()) as { state: string }).state, cookie: setCookie.split(";")[0] ?? "", setCookie };
}

async function startedMany(app: Forge, nexts: readonly string[]): Promise<{ states: string[]; cookie: string; setCookie: string }> {
  const states: string[] = [];
  let held = { cookie: "", setCookie: "" };
  for (const next of nexts) {
    const one = await started(app, `?next=${encodeURIComponent(next)}`, held.cookie);
    states.push(one.state);
    held = one;
  }
  return { states, ...held };
}

function read(app: Forge, state: string, cookie: string): Promise<unknown> {
  return app.request(`https://notes.example.test/read?state=${state}`, { headers: { cookie } }).then((res) => res.json());
}

function heldIn(cookie: string): { state: string; next: string }[] {
  return JSON.parse(atob(decodeURIComponent(cookie.slice(`${COOKIE}=`.length)))) as { state: string; next: string }[];
}

const planted = (value: unknown) => `${COOKIE}=${btoa(JSON.stringify(value))}`;

describe("the sign-in cookie", () => {
  it("reads back the state, verifier and next a sign-in started with, and no other sign-in beside it", async () => {
    const app = stateApp();
    const { state, cookie } = await started(app);
    const { data } = (await read(app, state, cookie)) as { data: { pending: { state: string; verifier: string; next: string }; rest: unknown[] } };

    expect({
      state: data.pending.state === state,
      verifier: /^[A-Za-z0-9_-]{43}$/.test(data.pending.verifier),
      next: data.pending.next,
      keys: Object.keys(data.pending).sort(),
      rest: data.rest,
    }).toEqual({ state: true, verifier: true, next: "/notes", keys: ["next", "state", "verifier"], rest: [] });
  });

  it("falls back to the settled path for a next too long for the cookie", async () => {
    const app = stateApp();
    const { state, cookie } = await started(app, `?next=${encodeURIComponent(`/?${"\\".repeat(2100)}`)}`);
    expect(await read(app, state, cookie)).toMatchObject({ ok: true, data: { pending: { next: "/" } } });
  });

  it("is a __Host- cookie, httpOnly, Secure, Lax and one hour long", async () => {
    const { setCookie } = await started(stateApp());
    expect([
      setCookie.split("=")[0],
      setCookie
        .split(";")
        .slice(1)
        .map((part) => part.trim().toLowerCase())
        .sort(),
    ]).toEqual([COOKIE, ["httponly", "max-age=3600", "path=/", "samesite=lax", "secure"]]);
  });

  it("answers state-mismatch for another state", async () => {
    const app = stateApp();
    const { cookie } = await started(app);
    expect(await read(app, "s-other", cookie)).toEqual(err("state-mismatch"));
  });

  it.each([
    ["no cookie", ""],
    ["a value that is not base64", `${COOKIE}=%%%`],
    ["a value that is not JSON", `${COOKIE}=${btoa("state")}`],
    ["a value missing its verifier", planted({ state: "s", next: "/" })],
    ["a next that is not a path", planted({ state: "s", verifier: VERIFIER, next: "https://evil.example" })],
    ["a lone sign-in outside a list", planted({ state: "s", verifier: VERIFIER, next: "/" })],
    ["an empty list", planted([])],
    ["a list holding one malformed sign-in", planted([{ state: "s", verifier: VERIFIER, next: "/" }, { state: "t" }])],
    ["a list longer than three", planted(["a", "b", "c", "d"].map((state) => ({ state, verifier: VERIFIER, next: "/" })))],
  ])("answers unknown-state for %s", async (_label, cookie) => {
    expect(await read(stateApp(), "s", cookie)).toEqual(err("unknown-state"));
  });

  it("clears with an empty value that expires at once", async () => {
    const res = await stateApp().request("https://notes.example.test/clear");
    expect(res.headers.getSetCookie()).toEqual([`${COOKIE}=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure`]);
  });
});

describe("the sign-in cookie holding several pending sign-ins", () => {
  it("holds each sign-in started in this browser, newest first", async () => {
    const { states, cookie } = await startedMany(stateApp(), ["/a", "/b", "/c"]);
    expect(heldIn(cookie).map((entry) => [entry.state, entry.next])).toEqual([
      [states[2], "/c"],
      [states[1], "/b"],
      [states[0], "/a"],
    ]);
  });

  it("matches any pending sign-in by its state, answering the others beside it in order", async () => {
    const app = stateApp();
    const { states, cookie } = await startedMany(app, ["/a", "/b", "/c"]);
    const { data } = (await read(app, states[1] ?? "", cookie)) as { data: { pending: { next: string }; rest: { state: string }[] } };

    expect([data.pending.next, data.rest.map((entry) => entry.state)]).toEqual(["/b", [states[2], states[0]]]);
  });

  it("drops the oldest past three", async () => {
    const app = stateApp();
    const { states, cookie } = await startedMany(app, ["/a", "/b", "/c", "/d"]);

    expect({ held: heldIn(cookie).map((entry) => entry.state), oldest: await read(app, states[0] ?? "", cookie) }).toEqual({
      held: [states[3], states[2], states[1]],
      oldest: err("state-mismatch"),
    });
  });

  it("rewrites the cookie with the sign-ins still pending", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/consume", async (context) => {
      const c = getAppContext(context);
      const matched = await readAuthSignin(c, c.url.searchParams.get("state") ?? "");
      if (matched.ok) await writeAuthSignins(c, matched.data.rest);
      return new Response(null, { status: 204 });
    });
    const { states, cookie } = await startedMany(stateApp(), ["/a", "/b"]);
    const res = await app.request(`https://notes.example.test/consume?state=${states[1] ?? ""}`, { headers: { cookie } });

    expect(heldIn(res.headers.getSetCookie()[0]?.split(";")[0] ?? "").map((entry) => entry.state)).toEqual([states[0]]);
  });

  it("drops the oldest sooner while the list would outgrow the cookie, keeping it under 4 KB", async () => {
    const app = stateApp();
    const long = `/${"x".repeat(2000)}`;
    const { states, setCookie, cookie } = await startedMany(app, ["/a", long, long]);

    expect({ bytes: new TextEncoder().encode(`Set-Cookie: ${setCookie}`).length < 4096, held: heldIn(cookie).map((entry) => entry.state) }).toEqual(
      { bytes: true, held: [states[2]] },
    );
  });

  it("stays under 4 KB with three sign-ins whose next is as long as a share of the budget allows", async () => {
    const { setCookie, cookie } = await startedMany(
      stateApp(),
      [0, 1, 2].map(() => `/${"x".repeat(780)}`),
    );
    expect([heldIn(cookie).length, new TextEncoder().encode(`Set-Cookie: ${setCookie}`).length < 4096]).toEqual([3, true]);
  });

  it("starts over from a malformed cookie, holding the new sign-in alone", async () => {
    const { cookie } = await started(stateApp(), "?next=%2Fa", `${COOKIE}=%%%`);
    expect(heldIn(cookie).map((entry) => entry.next)).toEqual(["/a"]);
  });
});
