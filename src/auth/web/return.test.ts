import { describe, expect, it } from "bun:test";

import { createSession } from "@remix-run/session";

import { Forge } from "../../app/forge-app";
import { setPendingHeader } from "../../context/pending-headers";
import { getAppContext } from "../../context/types";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { err, ok } from "../../result/result";
import { mapHandler } from "../../testing/route";
import { AuthStoreError } from "../errors";
import type { AuthSessionStore } from "../types";
import { AUTH_SESSION_TOKEN_KEY } from "./identity";
import { forgetAuthReturn, readAuthReturnCookie, rememberAuthReturn, signOutAuthHost } from "./return";

const CLIENT_ID = "01920000-0000-7000-8000-000000000001";

const cookieOf = (value: string) => `__Host-auth-return=${btoa(value)}`;

function app(): Forge {
  const forge = new Forge();
  mapHandler(forge, "GET", "/read", (context) => Response.json({ held: readAuthReturnCookie(getAppContext(context)) }));
  mapHandler(forge, "GET", "/remember", async (context) => {
    await rememberAuthReturn(getAppContext(context), CLIENT_ID);
    return new Response(null, { status: 204 });
  });
  mapHandler(forge, "GET", "/forget", async (context) => {
    await forgetAuthReturn(getAppContext(context));
    return new Response(null, { status: 204 });
  });
  return forge;
}

async function held(cookie?: string): Promise<unknown> {
  const res = await app().request("/read", cookie === undefined ? {} : { headers: { cookie } });
  return ((await res.json()) as { held: unknown }).held;
}

describe("rememberAuthReturn", () => {
  it("sets __Host-auth-return to the client id, host-only, Secure, HttpOnly, SameSite=Lax, for a session's lifetime", async () => {
    const [set] = (await app().request("/remember")).headers.getSetCookie();
    const [pair, ...attributes] = (set ?? "").split("; ");
    expect({ pair, attributes: attributes.map((attribute) => attribute.toLowerCase()).sort() }).toEqual({
      pair: cookieOf(CLIENT_ID),
      attributes: ["httponly", "max-age=604800", "path=/", "samesite=lax", "secure"],
    });
  });

  it("is read back as the client id it holds", async () => {
    const [set = ""] = (await app().request("/remember")).headers.getSetCookie();
    expect(await held(set.split(";")[0])).toBe(CLIENT_ID);
  });
});

describe("readAuthReturnCookie", () => {
  it.each([
    { label: "no cookie", cookie: undefined },
    { label: "an empty cookie", cookie: "__Host-auth-return=" },
    { label: "a value that is no UUID", cookie: cookieOf("notes") },
    { label: "a javascript: URL", cookie: cookieOf("javascript:alert(1)") },
    { label: "a UUID with a trailing character", cookie: cookieOf(`${CLIENT_ID}x`) },
    { label: "a value that is not base64", cookie: "__Host-auth-return=%%%" },
  ])("answers null for $label", async ({ cookie }) => {
    expect(await held(cookie)).toBeNull();
  });
});

describe("forgetAuthReturn", () => {
  it("expires __Host-auth-return at once, on the same path and prefix it was set with", async () => {
    const [set = ""] = (await app().request("/forget")).headers.getSetCookie();
    const [pair, ...attributes] = set.split("; ");
    expect({ pair, attributes: attributes.map((attribute) => attribute.toLowerCase()) }).toEqual({
      pair: "__Host-auth-return=",
      attributes: expect.arrayContaining(["max-age=0", "path=/", "secure"]),
    });
  });
});

describe("the pending cookies beside __Host-auth-return", () => {
  for (const [name, queue] of [
    ["rememberAuthReturn", (c) => rememberAuthReturn(c, CLIENT_ID)],
    ["forgetAuthReturn", forgetAuthReturn],
  ] as const satisfies readonly (readonly [string, (c: Parameters<typeof forgetAuthReturn>[0]) => Promise<void>])[]) {
    it(`${name} keeps a cookie already queued on the answer`, async () => {
      const forge = new Forge();
      mapHandler(forge, "GET", "/both", async (context) => {
        const c = getAppContext(context);
        setPendingHeader(c, "set-cookie", "earlier=1", { append: true });
        await queue(c);
        return new Response(null, { status: 204 });
      });
      const set = (await forge.request("/both")).headers.getSetCookie();
      expect(set.map((cookie) => cookie.split("=")[0])).toEqual(["earlier", "__Host-auth-return"]);
    });
  }
});

describe("signOutAuthHost", () => {
  async function signOut(remove: AuthSessionStore["remove"]) {
    const forge = new Forge();
    mapHandler(forge, "POST", "/signout", async (context) => {
      const session = createSession<Record<string, unknown>>("sid-1", [{ [AUTH_SESSION_TOKEN_KEY]: base64urlEncode(new Uint8Array(32)) }, {}]);
      const cleared = await signOutAuthHost(getAppContext(context), session, { remove });
      return Response.json({ code: cleared.ok ? null : cleared.error.code });
    });
    const res = await forge.request("/signout", { method: "POST" });
    return { answer: await res.json(), set: res.headers.getSetCookie().map((cookie) => cookie.split(";")[0]) };
  }

  it("removes __Host-auth-return once the session is gone, and keeps it while the store refuses", async () => {
    expect({
      signedOut: await signOut(async () => ok(true)),
      refused: await signOut(async () => err(new AuthStoreError("unavailable", "sessions.remove"))),
    }).toEqual({ signedOut: { answer: { code: null }, set: ["__Host-auth-return="] }, refused: { answer: { code: "unavailable" }, set: [] } });
  });
});
