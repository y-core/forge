import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { getAppContext } from "../../context/types";
import { err } from "../../result/result";
import { mapHandler } from "../../testing/route";
import { clearAuthSignin, readAuthSignin, startAuthSignin } from "./state";

function stateApp(): Forge {
  const app = new Forge();
  mapHandler(app, "GET", "/start", async (context) => {
    const c = getAppContext(context);
    const mode = c.url.searchParams.get("mode") === "popup" ? "popup" : "page";
    return Response.json(await startAuthSignin(c, c.url.searchParams.get("next") ?? "/notes", "/", mode));
  });
  mapHandler(app, "GET", "/read", async (context) => {
    const c = getAppContext(context);
    return Response.json(await readAuthSignin(c, c.url.searchParams.get("state") ?? ""));
  });
  mapHandler(app, "GET", "/clear", async (context) => (await clearAuthSignin(getAppContext(context)), new Response(null, { status: 204 })));
  return app;
}

async function started(app: Forge, query = ""): Promise<{ state: string; cookie: string; setCookie: string }> {
  const res = await app.request(`https://notes.example.test/start${query}`);
  const setCookie = res.headers.getSetCookie()[0] ?? "";
  return { state: ((await res.json()) as { state: string }).state, cookie: setCookie.split(";")[0] ?? "", setCookie };
}

function read(app: Forge, state: string, cookie: string): Promise<unknown> {
  return app.request(`https://notes.example.test/read?state=${state}`, { headers: { cookie } }).then((res) => res.json());
}

describe("the sign-in cookie", () => {
  it("reads back the state, verifier, next and mode a sign-in started with", async () => {
    const app = stateApp();
    const { state, cookie } = await started(app);
    const { data: held } = (await read(app, state, cookie)) as { data: { state: string; verifier: string; next: string; mode: string } };

    expect({ state: held.state === state, verifier: /^[A-Za-z0-9_-]{43}$/.test(held.verifier), next: held.next, mode: held.mode }).toEqual({
      state: true,
      verifier: true,
      next: "/notes",
      mode: "page",
    });
  });

  it("reads back a popup sign-in as one", async () => {
    const app = stateApp();
    const { state, cookie } = await started(app, "?mode=popup");
    expect(((await read(app, state, cookie)) as { data: { mode: string } }).data.mode).toBe("popup");
  });

  it("keeps the popup mode when a next too long for the cookie falls back to the settled path", async () => {
    const app = stateApp();
    const { state, cookie } = await started(app, `?mode=popup&next=${encodeURIComponent(`/?${"\\".repeat(2100)}`)}`);
    expect(await read(app, state, cookie)).toMatchObject({ ok: true, data: { next: "/", mode: "popup" } });
  });

  it("is a __Host- cookie, httpOnly, Secure, Lax and fifteen minutes long", async () => {
    const { setCookie } = await started(stateApp());
    expect([
      setCookie.split("=")[0],
      setCookie
        .split(";")
        .slice(1)
        .map((part) => part.trim().toLowerCase())
        .sort(),
    ]).toEqual(["__Host-auth-signin", ["httponly", "max-age=900", "path=/", "samesite=lax", "secure"]]);
  });

  it("answers state-mismatch for another state", async () => {
    const app = stateApp();
    const { cookie } = await started(app);
    expect(await read(app, "s-other", cookie)).toEqual(err("state-mismatch"));
  });

  it.each([
    ["no cookie", ""],
    ["a value that is not base64", "__Host-auth-signin=%%%"],
    ["a value that is not JSON", `__Host-auth-signin=${btoa("state")}`],
    ["a value missing its verifier", `__Host-auth-signin=${btoa(JSON.stringify({ state: "s", next: "/" }))}`],
    [
      "a next that is not a path",
      `__Host-auth-signin=${btoa(JSON.stringify({ state: "s", verifier: "v".repeat(43), next: "https://evil.example", mode: "page" }))}`,
    ],
    ["a sign-in with no mode", `__Host-auth-signin=${btoa(JSON.stringify({ state: "s", verifier: "v".repeat(43), next: "/" }))}`],
    ["a mode it does not know", `__Host-auth-signin=${btoa(JSON.stringify({ state: "s", verifier: "v".repeat(43), next: "/", mode: "tab" }))}`],
  ])("answers unknown-state for %s", async (_label, cookie) => {
    expect(await read(stateApp(), "s", cookie)).toEqual(err("unknown-state"));
  });

  it("clears with an empty value that expires at once", async () => {
    const res = await stateApp().request("https://notes.example.test/clear");
    expect(res.headers.getSetCookie()).toEqual(["__Host-auth-signin=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure"]);
  });
});
