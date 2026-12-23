import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { setPendingHeader } from "../../context/pending-headers";
import { getAppContext } from "../../context/types";
import { mapHandler } from "../../testing/route";
import { createThemeHintResolver, readThemeHint, rememberThemeHint, resolveThemeHint } from "./theme";

const authorize = (theme: string) => `/authorize?client_id=app&state=s&theme=${theme}`;

const next = (path: string) => `next=${encodeURIComponent(path)}`;

const cookieOf = (pref: string) => `__Host-theme=${btoa(pref)}`;

function app(): Forge {
  const forge = new Forge();
  mapHandler(forge, "GET", "/page", async (context) => {
    const c = getAppContext(context);
    await rememberThemeHint(c);
    return Response.json({ hint: readThemeHint(c), theme: resolveThemeHint(c) });
  });
  return forge;
}

async function visit(query: string, cookie?: string) {
  const res = await app().request(`/page${query}`, cookie === undefined ? {} : { headers: { cookie } });
  return { ...((await res.json()) as { hint: string | null; theme: string }), set: res.headers.getSetCookie() };
}

describe("resolveThemeHint", () => {
  for (const { label, query, cookie, expected } of [
    { label: "the request's own theme param", query: "?theme=dark", cookie: undefined, expected: "dark" },
    { label: "the theme inside the /authorize URL next holds", query: `?${next(authorize("dark"))}`, cookie: undefined, expected: "dark" },
    { label: "the __Host-theme cookie", query: "", cookie: cookieOf("dark"), expected: "dark" },
    { label: "system, with no hint and no cookie", query: "", cookie: undefined, expected: "system" },
    { label: "the param over next", query: `?theme=light&${next(authorize("dark"))}`, cookie: undefined, expected: "light" },
    { label: "the param over the cookie", query: "?theme=light", cookie: cookieOf("dark"), expected: "light" },
    { label: "next over the cookie", query: `?${next(authorize("system"))}`, cookie: cookieOf("dark"), expected: "system" },
  ]) {
    it(`answers ${expected} from ${label}`, async () => {
      expect((await visit(query, cookie)).theme).toBe(expected);
    });
  }

  for (const { label, query, cookie, expected } of [
    { label: "an unknown param, falling to next", query: `?theme=sepia&${next(authorize("dark"))}`, cookie: undefined, expected: "dark" },
    {
      label: "an unknown theme in next, falling to the cookie",
      query: `?${next(authorize("Dark"))}`,
      cookie: cookieOf("light"),
      expected: "light",
    },
    { label: "an empty param, falling to system", query: "?theme=", cookie: undefined, expected: "system" },
    { label: "a cookie holding no preference", query: "", cookie: cookieOf("sepia"), expected: "system" },
    { label: "a cookie holding the bare value, never base64", query: "", cookie: "__Host-theme=dark", expected: "system" },
    { label: "a cookie without the __Host- prefix", query: "", cookie: `theme=${btoa("dark")}`, expected: "system" },
    { label: "a next on another origin", query: `?${next(`https://evil.example${authorize("dark")}`)}`, cookie: undefined, expected: "system" },
    { label: "a protocol-relative next", query: `?${next(`//evil.example${authorize("dark")}`)}`, cookie: undefined, expected: "system" },
  ]) {
    it(`ignores ${label}`, async () => {
      expect((await visit(query, cookie)).theme).toBe(expected);
    });
  }
});

describe("createThemeHintResolver", () => {
  async function resolveWith(web: { readonly returnParam?: string }, query: string): Promise<string> {
    const forge = new Forge();
    const resolve = createThemeHintResolver(web);
    mapHandler(forge, "GET", "/page", (context) => Response.json({ theme: resolve(getAppContext(context)) }));
    return ((await (await forge.request(`/page${query}`)).json()) as { theme: string }).theme;
  }

  it("answers dark from the /authorize URL the configured returnParam holds", async () => {
    expect(await resolveWith({ returnParam: "return" }, `?return=${encodeURIComponent(authorize("dark"))}`)).toBe("dark");
  });

  it("ignores next once another returnParam is configured", async () => {
    expect(await resolveWith({ returnParam: "return" }, `?${next(authorize("dark"))}`)).toBe("system");
  });

  it("reads next when the options name no returnParam", async () => {
    expect(await resolveWith({}, `?${next(authorize("dark"))}`)).toBe("dark");
  });
});

describe("rememberThemeHint", () => {
  it("keeps a cookie the request already queued beside the one it sets", async () => {
    const forge = new Forge();
    mapHandler(forge, "GET", "/page", async (context) => {
      const c = getAppContext(context);
      setPendingHeader(c, "set-cookie", "held=1; Path=/", { append: true });
      await rememberThemeHint(c);
      return new Response("");
    });
    const names = (await forge.request("/page?theme=dark")).headers.getSetCookie().map((cookie) => cookie.split("=")[0]);
    expect(names).toEqual(["held", "__Host-theme"]);
  });
});

describe("readThemeHint", () => {
  it("answers null for a request whose only theme is the cookie, which is not a hint", async () => {
    expect((await visit("", cookieOf("dark"))).hint).toBeNull();
  });
});

describe("rememberThemeHint", () => {
  it("sets __Host-theme for a year, HttpOnly, Secure, SameSite=Lax on Path=/, from a param", async () => {
    expect((await visit("?theme=dark")).set).toEqual([`__Host-theme=${btoa("dark")}; HttpOnly; Max-Age=31536000; Path=/; SameSite=Lax; Secure`]);
  });

  it("sets it from the theme inside next, so the first auth-host page of a journey keeps it", async () => {
    expect((await visit(`?${next(authorize("light"))}`)).set).toEqual([
      `__Host-theme=${btoa("light")}; HttpOnly; Max-Age=31536000; Path=/; SameSite=Lax; Secure`,
    ]);
  });

  for (const { label, query, cookie } of [
    { label: "no hint", query: "", cookie: undefined },
    { label: "a hint naming no preference", query: "?theme=sepia", cookie: undefined },
    { label: "only the cookie it set before", query: "", cookie: cookieOf("dark") },
  ]) {
    it(`sets nothing for a request carrying ${label}`, async () => {
      expect((await visit(query, cookie)).set).toEqual([]);
    });
  }
});
