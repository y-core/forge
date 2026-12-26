import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AppContext, Refusal, RefuseHook } from "../../context/types";
import { createHtmlResponse } from "../../http/response";
import { ok } from "../../result/result";
import { sessionCtx } from "../../session/session";
import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { createFakeAuthBackChannel } from "../../testing/back-channel";
import { nullLogger } from "../../testing/context";
import { openBunD1 } from "../../testing/d1/bun";
import type { TestD1 } from "../../testing/d1/bun";
import { captureLogs } from "../../testing/logs";
import { render } from "../../testing/render";
import { mapHandler } from "../../testing/route";
import type { NavState } from "../../ui/chrome/types";
import { AUTH_SESSION_MAX_MS } from "../config";
import { authCtx } from "../web/identity";
import { attrOf, textOf } from "../web/web.fixture";
import { createAuthRelying } from "./kit";
import {
  APP_ORIGIN,
  CLIENT_ID,
  copiedBrowser,
  createFakeIssuer,
  fixedClientSecret,
  ISSUER,
  mountRelyingKit,
  relyingBrowser,
  relyingKitOptions,
} from "./relying.fixture";
import type { RelyingEnv } from "./relying.fixture";
import { authGrantCtx } from "./services";
import type { AuthBackChannelBinding, AuthRelyingDeletionGap, AuthRelyingKit, AuthRelyingKitOptions, AuthUserDeletion } from "./types";

type Browser = ReturnType<typeof relyingBrowser>;

function locationOf(res: Response): URL {
  return new URL(res.headers.get("location") ?? "", APP_ORIGIN);
}

function formActionOf(res: Response): string | undefined {
  return /form-action [^;]*/.exec(res.headers.get("content-security-policy") ?? "")?.[0];
}

async function callbackFrom(browser: Browser, startPath: string, iss = ISSUER): Promise<Response> {
  const state = locationOf(await browser.get(startPath)).searchParams.get("state") ?? "";
  return browser.get(`/auth/callback?${new URLSearchParams({ code: "c0de", state, iss }).toString()}`);
}

function kitWith(overrides: Partial<AuthRelyingKitOptions<RelyingEnv>>) {
  return createAuthRelying<RelyingEnv>(relyingKitOptions(createFakeIssuer(), overrides));
}

describe("createAuthRelying — the issuer, stated once", () => {
  it("a kit given one issuer lists it in form-action and sends /authorize there", async () => {
    const { app, kit } = mountRelyingKit();
    const browser = relyingBrowser(app);
    const page = await browser.get("/page");
    const signin = await browser.get("/auth/signin");
    const target = locationOf(signin);

    expect({
      contributed: kit.contribution.formAction,
      page: formActionOf(page),
      signin: [signin.status, `${target.origin}${target.pathname}`],
    }).toEqual({ contributed: [ISSUER], page: `form-action 'self' ${ISSUER}`, signin: [302, `${ISSUER}/authorize`] });
  });
});

describe("createAuthRelying — contribution", () => {
  it("limits the four navigations, and holds the sign-out to the origin check and CSRF too", () => {
    const { contribution } = mountRelyingKit().kit;

    expect({
      paths: contribution.guards?.map((group) => group.paths),
      csrfCovers: contribution.guards?.map((group) => group.csrfCovers),
      origin: contribution.guards?.map((group) => group.origin),
      sessionMaxAgeAtLeastMs: contribution.sessionMaxAgeAtLeastMs,
    }).toEqual({
      paths: [["/auth/signin", "/auth/signup", "/auth/callback", "/auth/step-up"], ["/auth/signout"]],
      csrfCovers: [undefined, ["/auth/signout"]],
      origin: [undefined, { allowedOrigins: [APP_ORIGIN] }],
      sessionMaxAgeAtLeastMs: AUTH_SESSION_MAX_MS,
    });
  });

  it("answers a cross-origin sign-out with onRefuse's 403, revoking nothing", async () => {
    const onRefuse = (_c: AppContext<RelyingEnv>, refusal: { readonly guard: string; readonly status: number }) =>
      new Response(`refused: ${refusal.guard}`, { status: refusal.status });
    const { app, issuer } = mountRelyingKit({ overrides: { onRefuse } });
    const browser = relyingBrowser(app);
    await browser.signIn();
    const res = await browser.signOut("https://evil.example.test");

    expect({ status: res.status, body: await res.text(), revoked: issuer.calls.some((call) => call.method === "revoke") }).toEqual({
      status: 403,
      body: "refused: origin",
      revoked: false,
    });
  });

  it("serves the same-origin sign-out the refusal hook does not touch", async () => {
    const browser = relyingBrowser(mountRelyingKit({ overrides: { onRefuse: () => new Response("refused", { status: 403 }) } }).app);
    await browser.signIn();

    expect((await browser.signOut()).status).toBe(303);
  });
});

describe("createAuthRelying — register", () => {
  it("mounts the sign-in, sign-up, callback, step-up and sign-out routes", async () => {
    const browser = relyingBrowser(mountRelyingKit().app);
    const signin = await browser.get("/auth/signin");
    const signup = await browser.get("/auth/signup");
    const callback = await browser.signIn();
    const stepUp = await browser.get("/auth/step-up");
    const signout = await browser.signOut();

    expect([signin.status, signup.status, callback.status, stepUp.status, signout.status]).toEqual([302, 302, 303, 302, 303]);
  });

  it("builds one services instance, so a sign-out evicts the session the guards cached", async () => {
    const { app } = mountRelyingKit({ overrides: { cacheMs: 30_000 } });
    const browser = relyingBrowser(app);
    await browser.signIn();
    const cached = await browser.get("/notes");
    const copy = copiedBrowser(app, browser);
    await browser.signOut();
    const replayed = await copy.get("/notes");

    expect([cached.status, replayed.status, replayed.headers.get("location")]).toEqual([200, 302, "/auth/signin?next=%2Fnotes"]);
  });
});

describe("createAuthRelying — returnParam", () => {
  it.each(["/auth/signin", "/auth/signup", "/auth/step-up"])("lands %s's callback on the path it carried under returnParam", async (path) => {
    const { app } = mountRelyingKit({ overrides: { returnParam: "to" } });
    const landed = await callbackFrom(relyingBrowser(app), `${path}?to=%2Fdash`);

    expect([landed.status, landed.headers.get("location")]).toEqual([303, "/dash"]);
  });
});

describe("createAuthRelying — route options", () => {
  it("hands an unknown-state callback to onFailure, serving its body at status 400", async () => {
    const failures: unknown[] = [];
    const onFailure = (_c: AppContext<RelyingEnv>, failure: { readonly status: number; readonly reason: string }) => {
      failures.push(failure);
      return createHtmlResponse(`<p>${failure.reason}</p>`, 200);
    };
    const res = await relyingBrowser(mountRelyingKit({ overrides: { onFailure } }).app).get(
      `/auth/callback?${new URLSearchParams({ code: "c0de", state: "s-123", iss: ISSUER }).toString()}`,
    );

    expect({ failures, status: res.status, body: await res.text() }).toEqual({
      failures: [{ status: 400, reason: "unknown-state" }],
      status: 400,
      body: "<!DOCTYPE html><p>unknown-state</p>",
    });
  });

  it("asks for denials with returnDenials", async () => {
    const res = await relyingBrowser(mountRelyingKit({ overrides: { returnDenials: true } }).app).get("/auth/signin");

    expect(locationOf(res).searchParams.get("denial")).toBe("redirect");
  });

  it("builds the redirect_uri on publicOrigin, whatever origin the request reached", async () => {
    const res = await relyingBrowser(mountRelyingKit({ overrides: { publicOrigin: "https://public.example.test" } }).app, {
      origin: "https://notes.internal:8787",
    }).get("/auth/signin");

    expect(locationOf(res).searchParams.get("redirect_uri")).toBe("https://public.example.test/auth/callback");
  });

  it("sends the sign-in and the global sign-out to the issuerPaths the auth host mounted", async () => {
    const browser = relyingBrowser(
      mountRelyingKit({ overrides: { issuerPaths: { authorize: "/oauth/authorize", signout: "/oauth/logout" } } }).app,
    );
    const authorize = locationOf(await browser.get("/auth/signin"));
    await browser.signIn();
    const signout = locationOf(await browser.signOut());

    expect([`${authorize.origin}${authorize.pathname}`, `${signout.origin}${signout.pathname}`]).toEqual([
      `${ISSUER}/oauth/authorize`,
      `${ISSUER}/oauth/logout`,
    ]);
  });

  it.each([
    [60_000, "60"],
    [0, "0"],
  ])("asks the step-up for max_age in whole seconds under stepUpMaxAgeMs %p", async (stepUpMaxAgeMs, maxAge) => {
    const res = await relyingBrowser(mountRelyingKit({ overrides: { stepUpMaxAgeMs } }).app).get("/auth/step-up");

    expect(locationOf(res).searchParams.get("max_age")).toBe(maxAge);
  });
});

describe("createAuthRelying — timeoutMs and logger", () => {
  it("gives up on an auth host that never answers after timeoutMs, telling the logger which call it was", async () => {
    const logs = captureLogs();
    const issuer = createFakeIssuer();
    const { app } = mountRelyingKit({ issuer, overrides: { timeoutMs: 100, logger: () => logs.logger } });
    const signedIn = relyingBrowser(app);
    await signedIn.signIn();
    Object.assign(issuer.state.faults, { token: "hang", resolve: "hang" });
    const started = performance.now();
    const answers = await Promise.all([signedIn.get("/notes"), relyingBrowser(app).signIn()]);

    expect({
      statuses: answers.map((res) => res.status),
      withinASecond: performance.now() - started < 1_000,
      logged: logs.records.map((record) => [record.data?.["operation"], record.data?.["reason"]]).sort(),
    }).toEqual({
      statuses: [503, 503],
      withinASecond: true,
      logged: [
        ["resolve", "timeout"],
        ["token", "timeout"],
      ],
    });
  });
});

describe("createAuthRelying — settledPath and signedOutPath", () => {
  it("lands a sign-in that carried no next, and an app-only sign-out, on the two paths", async () => {
    const overrides = { settledPath: "/home", signedOutPath: "/bye", signOut: { global: false } };
    const browser = relyingBrowser(mountRelyingKit({ overrides }).app);
    const landed = [await browser.signIn(), await browser.signOut()];

    expect(landed.map((res) => [res.status, res.headers.get("location")])).toEqual([
      [303, "/home"],
      [303, "/bye"],
    ]);
  });
});

describe("createAuthRelying — sign-out", () => {
  it("signs out globally by default, sending the browser to the auth host's sign-out", async () => {
    const browser = relyingBrowser(mountRelyingKit().app);
    await browser.signIn();
    const res = await browser.signOut();
    const target = locationOf(res);

    expect([res.status, `${target.origin}${target.pathname}`, Object.fromEntries(target.searchParams)]).toEqual([
      303,
      `${ISSUER}/signout`,
      { client_id: CLIENT_ID, post_logout_redirect_uri: `${APP_ORIGIN}/` },
    ]);
  });

  it("lands on / under signOut.global false, revoking only this app's child over the back channel", async () => {
    const { app, issuer } = mountRelyingKit({ overrides: { signOut: { global: false } } });
    const browser = relyingBrowser(app);
    await browser.signIn();
    const before = issuer.calls.length;
    const res = await browser.signOut();

    expect([res.status, res.headers.get("location"), issuer.calls.slice(before).map((call) => call.method)]).toEqual([303, "/", ["revoke"]]);
  });

  it("revokes the parent over the back channel and answers on the page signed out from under signOut.global back-channel", async () => {
    const { app, issuer } = mountRelyingKit({ overrides: { signOut: { global: "back-channel" } } });
    const browser = relyingBrowser(app);
    await browser.signIn();
    const before = issuer.calls.length;
    const res = await browser.signOut(APP_ORIGIN, { referer: `${APP_ORIGIN}/notes` });
    const calls = issuer.calls.slice(before).map((call) => [call.method, call.method === "revoke" ? call.input.scope : undefined]);

    expect([res.status, res.headers.get("location"), calls]).toEqual([303, "/notes", [["revoke", "parent"]]]);
  });

  it.each([
    ["destroys the session, visitor data included, by default", {}, ""],
    ["keeps visitor data under keepVisitorData", { keepVisitorData: true as const }, "3 books"],
  ])("%s", async (_label, signOut, cart) => {
    const { app } = mountRelyingKit({ overrides: { signOut: { global: false, ...signOut } } });
    mapHandler(app, "GET", "/cart", (context) => {
      sessionCtx.get(context).set("cart", "3 books");
      return new Response("set");
    });
    mapHandler(app, "GET", "/cart/read", (context) => new Response(String(sessionCtx.get(context).get("cart") ?? "")));
    const browser = relyingBrowser(app);
    await browser.signIn();
    await browser.get("/cart");
    await browser.signOut();

    expect([await (await browser.get("/cart/read")).text(), (await browser.get("/notes")).status]).toEqual([cart, 302]);
  });
});

describe("createAuthRelying — accountUrl", () => {
  it.each([
    ["the issuer's /account by default", undefined, `${ISSUER}/account?client=${CLIENT_ID}`],
    ["the issuer's issuerPaths.account", "/me", `${ISSUER}/me?client=${CLIENT_ID}`],
    ["the issuer's issuerPaths.account, after the query it already carries", "/me?tab=1", `${ISSUER}/me?tab=1&client=${CLIENT_ID}`],
  ])("points at %s", (_label, account, expected) => {
    expect(kitWith(account === undefined ? {} : { issuerPaths: { account } }).accountUrl).toBe(expected);
  });

  it.each(["me", "//evil.example.test"])("throws at construction on an issuerPaths.account of %p", (account) => {
    expect(() => kitWith({ issuerPaths: { account } })).toThrow(
      new Error(`createAuthRelying: \`issuerPaths.account\` must be a same-origin path starting with "/" (got ${JSON.stringify(account)}).`),
    );
  });
});

describe("createAuthRelying — requireSignedIn", () => {
  it("sends an anonymous visitor to the sign-in, returning to the page they asked for", async () => {
    const res = await relyingBrowser(mountRelyingKit().app).get("/notes");

    expect([res.status, res.headers.get("location")]).toEqual([302, "/auth/signin?next=%2Fnotes"]);
  });

  it("agrees returnParam between the guard and the routes, so the sign-in lands back on the page", async () => {
    const browser = relyingBrowser(mountRelyingKit({ overrides: { returnParam: "to" } }).app);
    const refused = await browser.get("/notes");
    const landed = await callbackFrom(browser, refused.headers.get("location") ?? "");

    expect([refused.headers.get("location"), landed.status, landed.headers.get("location"), (await browser.get("/notes")).status]).toEqual([
      "/auth/signin?to=%2Fnotes",
      303,
      "/notes",
      200,
    ]);
  });

  it("answers an anonymous json request with 401 and no redirect", async () => {
    const { app, kit } = mountRelyingKit();
    mapHandler(app, "GET", "/api/notes", { middleware: [kit.requireSignedIn({ medium: "json" })], handler: () => Response.json({}) });
    const res = await relyingBrowser(app).get("/api/notes");

    expect({ status: res.status, location: res.headers.get("location"), body: await res.json() }).toEqual({
      status: 401,
      location: null,
      body: { error: "Not signed in." },
    });
  });

  it("admits a signed-in visitor, carrying the role the auth host granted", async () => {
    const browser = relyingBrowser(mountRelyingKit().app);
    await browser.signIn();
    const res = await browser.get("/notes");

    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 200,
      body: { userId: "01920000-0000-7000-8000-00000000000a", role: "member" },
    });
  });
});

describe("createAuthRelying — requireRole", () => {
  it.each([
    ["refuses a member with 403", "member", 403, "Forbidden"],
    ["admits an admin", "admin", 200, "admin"],
  ])("%s", async (_label, role, status, body) => {
    const browser = relyingBrowser(mountRelyingKit({ issuer: createFakeIssuer(role) }).app);
    await browser.signIn();
    const res = await browser.get("/admin");

    expect({ status: res.status, body: await res.text() }).toEqual({ status, body });
  });

  it("answers the 403 with the onRefuse it was given", async () => {
    const { app, kit } = mountRelyingKit();
    const signedIn = kit.requireSignedIn();
    const onRefuse = () => new Response("owners only", { status: 403 });
    mapHandler(app, "GET", "/owner", { middleware: [signedIn, kit.requireRole(["owner"], { onRefuse })], handler: () => new Response("owner") });
    const browser = relyingBrowser(app);
    await browser.signIn();
    const res = await browser.get("/owner");

    expect({ status: res.status, body: await res.text() }).toEqual({ status: 403, body: "owners only" });
  });

  it("throws on an empty role list", () => {
    expect(() => mountRelyingKit().kit.requireRole([])).toThrow(
      new Error("requireClientRole: `roles` is empty, so every request would be refused — name at least one role."),
    );
  });
});

describe("createAuthRelying — nav", () => {
  async function navOf(overrides: Partial<AuthRelyingKitOptions<RelyingEnv>> = {}, signedIn = true) {
    const { app, kit } = mountRelyingKit({ overrides });
    let state: NavState = { activeFilters: [], slots: {} };
    mapHandler(app, "GET", "/nav", {
      middleware: signedIn ? [kit.requireSignedIn()] : [],
      handler: async (context) => {
        state = await kit.nav(context);
        return new Response("ok");
      },
    });
    const browser = relyingBrowser(app);
    if (signedIn) await browser.signIn();
    await browser.get("/nav");
    return state;
  }

  async function slotOf(state: NavState, key: string): Promise<string> {
    const slot = state.slots[key];
    return render(typeof slot === "function" ? slot({ inMenu: false }) : (slot ?? null));
  }

  it("links the account slot to accountUrl and posts the sign-out slot to /auth/signout for a signed-in visitor", async () => {
    const state = await navOf();
    const account = await slotOf(state, "account");
    const signout = await slotOf(state, "signout");

    expect({
      account: [attrOf(account, 'data-ref="account"', "href"), textOf(account, "a", 'data-ref="account"')],
      signout: [attrOf(signout, 'data-slot="form"', "action"), attrOf(signout, 'data-slot="form"', "method")],
    }).toEqual({ account: [`${ISSUER}/account?client=${CLIENT_ID}`, "Account"], signout: ["/auth/signout", "post"] });
  });

  it("passes nav.signout's label through to the sign-out control", async () => {
    const signout = await slotOf(await navOf({ nav: { signout: { label: "Log out" } } }), "signout");

    expect(textOf(signout, "button", 'type="submit"')).toBe("Log out");
  });

  it("passes nav.account through, opening the account link in a new tab without an opener", async () => {
    const account = await slotOf(await navOf({ nav: { account: { newTab: true } } }), "account");

    expect([attrOf(account, 'data-ref="account"', "target"), attrOf(account, 'data-ref="account"', "rel")]).toEqual(["_blank", "noopener"]);
  });

  it("fills no slot for an anonymous visitor", async () => {
    expect((await navOf({}, false)).slots).toEqual({});
  });
});

describe("createAuthRelying — resolveSignedIn", () => {
  const ANONYMOUS: NavState = { activeFilters: ["anonymous"], slots: {} };
  const USER_ID = "01920000-0000-7000-8000-00000000000a";

  function mountHome(
    options: Parameters<typeof mountRelyingKit>[0] = {},
    guard: Parameters<AuthRelyingKit<RelyingEnv>["resolveSignedIn"]>[0] = {},
  ) {
    const mounted = mountRelyingKit(options);
    const seen: { state?: NavState; handled: number } = { handled: 0 };
    mapHandler(mounted.app, "GET", "/home", {
      middleware: [mounted.kit.resolveSignedIn(guard)],
      handler: async (context) => {
        seen.handled += 1;
        seen.state = await mounted.kit.nav(context);
        return new Response("home");
      },
    });
    return { ...mounted, seen };
  }

  function resolvesOf(issuer: ReturnType<typeof createFakeIssuer>): number {
    return issuer.calls.filter((call) => call.method === "resolve").length;
  }

  async function slotOf(state: NavState | undefined, key: string): Promise<string> {
    const slot = state?.slots[key];
    return render(typeof slot === "function" ? slot({ inMenu: false }) : (slot ?? null));
  }

  it("shows a signed-in viewer on a public page, and the anonymous state once a sign-out evicts the shared cache", async () => {
    const { app, seen } = mountHome({ overrides: { cacheMs: 30_000 } });
    const browser = relyingBrowser(app);
    await browser.signIn();
    await browser.get("/home");
    const signedIn = seen.state;
    const account = await slotOf(signedIn, "account");
    const signout = await slotOf(signedIn, "signout");
    const copy = copiedBrowser(app, browser);
    await browser.signOut();
    await copy.get("/home");

    expect({
      filters: signedIn?.activeFilters,
      account: attrOf(account, 'data-ref="account"', "href"),
      signout: [attrOf(signout, 'data-slot="form"', "action"), attrOf(signout, 'data-slot="form"', "method")],
      replayed: seen.state,
    }).toEqual({
      filters: ["signedIn"],
      account: `${ISSUER}/account?client=${CLIENT_ID}`,
      signout: ["/auth/signout", "post"],
      replayed: ANONYMOUS,
    });
  });

  it("serves an anonymous visitor the anonymous nav without asking the auth host", async () => {
    const { app, issuer, seen } = mountHome();
    const res = await relyingBrowser(app).get("/home");

    expect({ status: res.status, state: seen.state, resolves: resolvesOf(issuer) }).toEqual({ status: 200, state: ANONYMOUS, resolves: 0 });
  });

  it("adds the admin filter for an admin", async () => {
    const { app, seen } = mountHome({ issuer: createFakeIssuer("admin") });
    const browser = relyingBrowser(app);
    await browser.signIn();
    await browser.get("/home");

    expect(seen.state?.activeFilters).toEqual(["signedIn", "admin"]);
  });

  describe("before requireSignedIn", () => {
    function mountBoth() {
      const mounted = mountRelyingKit({ overrides: { cacheMs: 0 } });
      mapHandler(mounted.app, "GET", "/both", {
        middleware: [mounted.kit.resolveSignedIn(), mounted.kit.requireSignedIn()],
        handler: (context) => Response.json({ userId: authCtx.get(context).userId, role: authGrantCtx.get(context).role }),
      });
      return mounted;
    }

    it("resolves a signed-in visitor once, which requireSignedIn admits", async () => {
      const { app, issuer } = mountBoth();
      const browser = relyingBrowser(app);
      await browser.signIn();
      const before = resolvesOf(issuer);
      const res = await browser.get("/both");

      expect({ status: res.status, body: await res.json(), resolves: resolvesOf(issuer) - before }).toEqual({
        status: 200,
        body: { userId: USER_ID, role: "member" },
        resolves: 1,
      });
    });

    it("sends an anonymous visitor to the sign-in without a resolve", async () => {
      const { app, issuer } = mountBoth();
      const res = await relyingBrowser(app).get("/both");

      expect([res.status, res.headers.get("location"), resolvesOf(issuer)]).toEqual([302, "/auth/signin?next=%2Fboth", 0]);
    });
  });

  describe("with the auth host down", () => {
    it("answers a signed-in visitor 503 without running the page", async () => {
      const { app, issuer, seen } = mountHome();
      const browser = relyingBrowser(app);
      await browser.signIn();
      issuer.state.faults.resolve = "unavailable";
      const res = await browser.get("/home");

      expect([res.status, await res.text(), seen.handled]).toEqual([503, "Service Unavailable", 0]);
    });

    function recordingOutagePage() {
      const refusals: Refusal[] = [];
      const hook: RefuseHook<RelyingEnv> = (c, refusal) => {
        refusals.push(refusal);
        return createHtmlResponse(`<p>outage on ${c.url.pathname}</p>`, refusal.status);
      };
      return { refusals, hook };
    }

    async function signedInDuringOutage(app: Parameters<typeof relyingBrowser>[0], issuer: ReturnType<typeof createFakeIssuer>, path: string) {
      const browser = relyingBrowser(app);
      await browser.signIn();
      issuer.state.faults.resolve = "unavailable";
      return browser.get(path);
    }

    it("renders a signed-in visitor's outage through the `onRefuse` passed to it, without running the page", async () => {
      const { refusals, hook } = recordingOutagePage();
      const { app, issuer, seen } = mountHome({}, { onRefuse: hook });
      const res = await signedInDuringOutage(app, issuer, "/home");

      expect([res.status, await res.text(), refusals, seen.handled]).toEqual([
        503,
        "<!DOCTYPE html><p>outage on /home</p>",
        [{ guard: "auth", status: 503, reason: "unavailable" }],
        0,
      ]);
    });

    it("renders requireSignedIn's outage through the `onRefuse` passed to it, without running the page", async () => {
      const { refusals, hook } = recordingOutagePage();
      const { app, kit, issuer } = mountRelyingKit();
      let handled = 0;
      mapHandler(app, "GET", "/private", {
        middleware: [kit.requireSignedIn({ onRefuse: hook })],
        handler: () => ((handled += 1), new Response("private")),
      });
      const res = await signedInDuringOutage(app, issuer, "/private");

      expect([res.status, await res.text(), refusals, handled]).toEqual([
        503,
        "<!DOCTYPE html><p>outage on /private</p>",
        [{ guard: "auth", status: 503, reason: "unavailable" }],
        0,
      ]);
    });

    it("renders a hookless resolveSignedIn's outage through the chain's `onRefuse`", async () => {
      const { refusals, hook } = recordingOutagePage();
      const { app, issuer, seen } = mountHome({ onRefuse: hook });
      const res = await signedInDuringOutage(app, issuer, "/home");

      expect([res.status, await res.text(), refusals, seen.handled]).toEqual([
        503,
        "<!DOCTYPE html><p>outage on /home</p>",
        [{ guard: "auth", status: 503, reason: "unavailable" }],
        0,
      ]);
    });

    it("serves an anonymous visitor the anonymous nav", async () => {
      const { app, issuer, seen } = mountHome();
      issuer.state.faults.resolve = "unavailable";
      const res = await relyingBrowser(app).get("/home");

      expect([res.status, seen.state]).toEqual([200, ANONYMOUS]);
    });
  });

  it("admits no one, so requireRole behind it alone answers 500 without running the page", async () => {
    const { app, kit } = mountRelyingKit();
    let handled = 0;
    mapHandler(app, "GET", "/members", {
      middleware: [kit.resolveSignedIn(), kit.requireRole(["member"])],
      handler: () => {
        handled += 1;
        return new Response("members");
      },
    });
    const browser = relyingBrowser(app);
    await browser.signIn();
    const res = await browser.get("/members");

    expect([res.status, handled]).toEqual([500, 0]);
  });
});

describe("createAuthRelying — construction", () => {
  it.each([
    ["a non-https issuer", { issuer: "http://auth.example.test" }, /`issuer` must be the auth host's https origin/],
    ["a client slug in place of its UUID", { clientId: "notes" }, /`clientId` must be/],
    ["a cacheMs past its ceiling", { cacheMs: 30_001 }, /cacheMs is 30001, above/],
  ])("throws on %s", (_label, overrides, message) => {
    expect(() => kitWith(overrides)).toThrow(message);
  });
});

const AT = 1_765_000_000_000;
const ENV: RelyingEnv = {
  SESSION_SECRET: "c15f22e5e9af45d15e1068ac2186b479735f5c60e4fc302f8916ab67aaf6b2c6",
  CSRF_SECRET: "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d",
  LIMITER: { limit: async () => ({ success: true }) },
  AUTH_CLIENT_SECRET: fixedClientSecret,
};

let root: string;
let d1: TestD1;
let db: D1Client;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "forge-relying-kit-"));
  mkdirSync(join(root, "migrations"));
  writeFileSync(join(root, "migrations", "0001_auth_relying.sql"), readFileSync(new URL("./schema.sql", import.meta.url)));
  d1 = await openBunD1({ root, migrations: "migrations" });
  db = createD1Client(d1.binding, { logger: nullLogger });
});

afterAll(async () => {
  await d1.dispose();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => d1.reset());

function tombstones(count: number): AuthUserDeletion[] {
  return Array.from({ length: count }, (_, index) => ({ seq: index + 1, userId: `u${index + 1}`, deletedAt: AT + index }));
}

function feed(held: readonly AuthUserDeletion[], accounts: readonly string[] = []) {
  const fake = createFakeAuthBackChannel({ clientId: CLIENT_ID, clientSecret: fixedClientSecret, tombstones: held, accounts });
  const asked = () =>
    fake.calls.flatMap(({ method, input }) =>
      method === "deletions" ? [{ after: input.after, clientId: input.clientId, clientSecret: input.clientSecret }] : [],
    );
  const existsAsked = () => fake.calls.flatMap(({ method, input }) => (method === "userExists" ? [input] : []));
  return { binding: fake.binding, state: fake.state, asked, existsAsked, afters: () => asked().map((call) => call.after) };
}

function scheduledKit(
  binding: AuthBackChannelBinding,
  deletions: Partial<AuthRelyingKitOptions<RelyingEnv>["deletions"]> = {},
  overrides: Partial<AuthRelyingKitOptions<RelyingEnv>> = {},
) {
  const seen: { binding: unknown[]; secret: unknown[]; db: unknown[]; onDeletions: unknown[] } = {
    binding: [],
    secret: [],
    db: [],
    onDeletions: [],
  };
  const handed: string[][] = [];
  const kit = createAuthRelying<RelyingEnv>(
    relyingKitOptions(createFakeIssuer(), {
      binding: (env) => (seen.binding.push(env), binding),
      clientSecret: (env) => (seen.secret.push(env), String(env["AUTH_CLIENT_SECRET"])),
      deletions: {
        db: (env) => (seen.db.push(env), db),
        onDeletions: (listed, env) => void (seen.onDeletions.push(env), handed.push(listed.map((one) => one.userId))),
        now: () => AT,
        logger: () => nullLogger,
        ...deletions,
      },
      ...overrides,
    }),
  );
  return { kit, seen, handed };
}

async function cursorRow(): Promise<unknown[]> {
  return d1.rows("SELECT id, last_seq, updated_at FROM auth_deletion_cursor");
}

const GAP_REPORT = { status: "failed", cursor: 0, pages: 0, deletions: 0, failedAt: "gap", oldest: 5 };

describe("createAuthRelying — scheduled, caught up", () => {
  it("pulls the feed with the env's binding and secret, handing env to db and onDeletions", async () => {
    const { binding, asked } = feed(tombstones(3));
    const { kit, seen, handed } = scheduledKit(binding);
    const report = await kit.scheduled(ENV);

    expect({ report, asked: asked(), handed, seen, row: await cursorRow() }).toEqual({
      report: { status: "caught-up", cursor: 3, pages: 1, deletions: 3 },
      asked: [{ after: 0, clientId: CLIENT_ID, clientSecret: fixedClientSecret }],
      handed: [["u1", "u2", "u3"]],
      seen: { binding: [ENV], secret: [ENV], db: [ENV], onDeletions: [ENV] },
      row: [{ id: 1, last_seq: 3, updated_at: AT }],
    });
  });

  it("stops at deletions.maxPages and reports more", async () => {
    const { binding, afters } = feed(tombstones(101));
    const { kit } = scheduledKit(binding, { maxPages: 2 });

    expect([await kit.scheduled(ENV), afters()]).toEqual([{ status: "more", cursor: 100, pages: 2, deletions: 100 }, [0, 50]]);
  });
});

describe("createAuthRelying — scheduled against an auth host that does not answer", () => {
  it("gives up after timeoutMs on the feed and on each userExists, logging the feed's failure to deletions.logger", async () => {
    const logs = captureLogs();
    const silent = feed([]);
    silent.state.faults.deletions = "hang";
    const gapped = feed(tombstones(9).slice(4));
    gapped.state.faults.userExists = "hang";
    const reasons: unknown[] = [];
    const reconcileGap = async ({ userExists }: AuthRelyingDeletionGap<RelyingEnv>) => {
      const checked = await userExists("u1");
      reasons.push(checked.ok ? checked : checked.error.reason);
      return false;
    };
    const started = performance.now();
    const [report] = await Promise.all([
      scheduledKit(silent.binding, { logger: () => logs.logger }, { timeoutMs: 100 }).kit.scheduled(ENV),
      scheduledKit(gapped.binding, { reconcileGap }, { timeoutMs: 100 }).kit.scheduled(ENV),
    ]);

    expect({ report, reasons, withinASecond: performance.now() - started < 1_000, logged: logs.records.map((record) => record.message) }).toEqual({
      report: { status: "failed", cursor: 0, pages: 0, deletions: 0, failedAt: "feed" },
      reasons: ["timeout"],
      withinASecond: true,
      logged: ["auth relying back channel failure", "auth relying deletion sync failed"],
    });
  });

  it("asks reconcileGap nothing when the pull failed anywhere but at a gap", async () => {
    const { binding, state } = feed(tombstones(3));
    state.faults.deletions = "unavailable";
    let asked = 0;
    const { kit } = scheduledKit(binding, { reconcileGap: async () => (asked++, true) });

    expect([(await kit.scheduled(ENV)).failedAt, asked, await cursorRow()]).toEqual(["feed", 0, []]);
  });
});

describe("createAuthRelying — scheduled on a gap", () => {
  const gapFeed = () => feed(tombstones(9).slice(4), ["kept"]);

  it("reports the gap without reconcileGap, leaving the cursor and asking about no user", async () => {
    const { binding, existsAsked } = gapFeed();
    const { kit, handed } = scheduledKit(binding);

    expect({ report: await kit.scheduled(ENV), row: await cursorRow(), existsAsked: existsAsked(), handed }).toEqual({
      report: GAP_REPORT,
      row: [],
      existsAsked: [],
      handed: [],
    });
  });

  it.each([
    ["false", false],
    // An untyped caller's truthy answer that is not `true`.
    ["a truthy value other than true", "yes" as unknown as boolean],
  ])("reports the gap and leaves the cursor when reconcileGap resolves %s", async (_label, answer) => {
    const { binding, afters } = gapFeed();
    const { kit } = scheduledKit(binding, { reconcileGap: async () => answer });

    expect({ report: await kit.scheduled(ENV), row: await cursorRow(), afters: afters() }).toEqual({ report: GAP_REPORT, row: [], afters: [0] });
  });

  it("rejects with reconcileGap's throw, leaving the cursor", async () => {
    const { binding } = gapFeed();
    const { kit } = scheduledKit(binding, { reconcileGap: async () => Promise.reject(new Error("reconcile failed")) });

    await expect(kit.scheduled(ENV)).rejects.toThrow(new Error("reconcile failed"));
    expect(await cursorRow()).toEqual([]);
  });

  it("moves the cursor to oldest - 1 and pulls again once reconcileGap resolves true, handing it env and oldest", async () => {
    const { binding, afters } = gapFeed();
    const gaps: Pick<AuthRelyingDeletionGap<RelyingEnv>, "env" | "oldest">[] = [];
    const { kit, handed } = scheduledKit(binding, { reconcileGap: async ({ env, oldest }) => (gaps.push({ env, oldest }), true) });

    expect({ report: await kit.scheduled(ENV), afters: afters(), handed, gaps, row: await cursorRow() }).toEqual({
      report: { status: "caught-up", cursor: 9, pages: 1, deletions: 5 },
      afters: [0, 4],
      handed: [["u5", "u6", "u7", "u8", "u9"]],
      gaps: [{ env: ENV, oldest: 5 }],
      row: [{ id: 1, last_seq: 9, updated_at: AT }],
    });
  });

  it("moves the cursor back and hands the kept tombstones over again once a restored host's feed is reconciled", async () => {
    await d1.binding.prepare("INSERT INTO auth_deletion_cursor (id, last_seq, updated_at, last_deleted_at) VALUES (1, 9, 1, 9)").run();
    const { binding, afters } = feed(tombstones(3));
    const gaps: number[] = [];
    const { kit, handed } = scheduledKit(binding, { reconcileGap: async ({ oldest }) => (gaps.push(oldest), true) });
    expect({ report: await kit.scheduled(ENV), afters: afters(), handed, gaps, row: await cursorRow() }).toEqual({
      report: { status: "caught-up", cursor: 3, pages: 1, deletions: 3 },
      afters: [9, 0],
      handed: [["u1", "u2", "u3"]],
      gaps: [1],
      row: [{ id: 1, last_seq: 3, updated_at: AT }],
    });
  });

  it("moves the cursor back to 0 once a restored host's empty feed is reconciled", async () => {
    await d1.binding.prepare("INSERT INTO auth_deletion_cursor (id, last_seq, updated_at, last_deleted_at) VALUES (1, 9, 1, 9)").run();
    const gaps: number[] = [];
    const { kit } = scheduledKit(feed([]).binding, { reconcileGap: async ({ oldest }) => (gaps.push(oldest), true) });
    expect({ report: await kit.scheduled(ENV), gaps, row: await cursorRow() }).toEqual({
      report: { status: "caught-up", cursor: 0, pages: 1, deletions: 0 },
      gaps: [0],
      row: [{ id: 1, last_seq: 0, updated_at: AT }],
    });
  });

  it("asks userExists with the kit's credentials: false only when the host says gone, a failure for an outage", async () => {
    const { binding, state, existsAsked } = gapFeed();
    const thrownFor: string[][] = [];
    const answers: unknown[] = [];
    const { kit } = scheduledKit(
      {
        ...binding,
        userExists: (input) =>
          input.userId === "down"
            ? (thrownFor.push([input.userId, input.clientId, input.clientSecret]), Promise.reject(new Error("binding unavailable")))
            : binding.userExists(input),
      },
      {
        reconcileGap: async ({ userExists }) => {
          for (const userId of ["kept", "gone", "down", "refused"]) {
            if (userId === "refused") state.faults.userExists = "unavailable";
            const checked = await userExists(userId);
            answers.push(checked.ok ? checked : checked.error.reason);
          }
          return false;
        },
      },
    );
    await kit.scheduled(ENV);

    expect({ answers, thrownFor, existsAsked: existsAsked().map((call) => [call.userId, call.clientId, call.clientSecret]) }).toEqual({
      answers: [ok(true), ok(false), "unreachable", "refused"],
      thrownFor: [["down", CLIENT_ID, fixedClientSecret]],
      existsAsked: ["kept", "gone", "refused"].map((userId) => [userId, CLIENT_ID, fixedClientSecret]),
    });
  });

  it("reports the gap, pulls no more and logs the failed mark once when the cursor cannot be moved", async () => {
    const { binding, afters } = gapFeed();
    const broken: D1Client = { ...db, execute: async () => ({ ok: false, error: { kind: "unavailable" }, meta: {} }) as never };
    const logs = captureLogs();
    const { kit, handed } = scheduledKit(binding, { db: () => broken, reconcileGap: async () => true, logger: () => logs.logger });
    const report = await kit.scheduled(ENV);

    expect({
      report,
      afters: afters(),
      handed,
      row: await cursorRow(),
      marks: logs.records.filter((record) => record.message === "auth relying deletion gap mark failed"),
    }).toEqual({
      report: GAP_REPORT,
      afters: [0],
      handed: [],
      row: [],
      marks: [expect.objectContaining({ level: "error", data: { code: "unavailable", operation: "relying.markAuthDeletionGapReconciled" } })],
    });
  });
});

describe("createAuthRelying — option types", () => {
  it("refuses a kit without deletions, a binding read off the request context, and a global sign-out that is neither a boolean nor back-channel", () => {
    const issuer = createFakeIssuer();
    const { deletions: _deletions, ...withoutDeletions } = relyingKitOptions(issuer);
    const builds = [
      // @ts-expect-error — the kit runs the deletion cron, so it needs the deletion options
      () => createAuthRelying<RelyingEnv>(withoutDeletions),
      // @ts-expect-error — the binding is read off the Worker's env, which the cron has and no request context
      () => createAuthRelying<RelyingEnv>(relyingKitOptions(issuer, { binding: (c: AppContext<RelyingEnv>) => c.env.LIMITER as never })),
      // @ts-expect-error — `global` is a boolean or "back-channel"
      () => createAuthRelying<RelyingEnv>(relyingKitOptions(issuer, { signOut: { global: "yes" } })),
    ];
    expect(builds).toHaveLength(3);
  });
});
