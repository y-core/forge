import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { getAppContext } from "../../context/types";
import { mapHandler } from "../../testing/route";
import { forgetAuthReturn, readAuthReturnCookie, rememberAuthReturn } from "./return";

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
