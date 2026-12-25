import { describe, expect, it } from "bun:test";

import { createSession } from "@remix-run/session";

import type { Refusal, RefuseHook } from "../context/types";
import { brandSessionMiddleware, sessionCtx } from "../session/session";
import { createQuietChannel } from "../testing/logs";
import { mapHandler } from "../testing/route";
import { Forge } from "./forge-app";
import { applyMiddlewareChain } from "./middleware-chain";
import type { MiddlewareChainOptions } from "./types";

type Env = { PARTNER_ORIGIN?: string; FORGE_DEV_ORIGINS?: string };

const OWN = "http://localhost";
const PARTNER = "https://partner.example";
const EVIL = "https://evil.example.net";
const UPGRADE = { upgrade: "websocket", connection: "Upgrade" };

type Outcome = { status: number; body: string; ran: string[]; refusals: Refusal[] };

function socketApp(options: Partial<MiddlewareChainOptions<Env>> = {}) {
  const ran: string[] = [];
  const refusals: Refusal[] = [];
  const recordAndDecline: RefuseHook<Env> = async (_c, refusal) => {
    refusals.push(refusal);
    return undefined;
  };
  const session = brandSessionMiddleware((context, next) => {
    ran.push("session");
    sessionCtx.set(context, createSession("upgrade-test-session"));
    return next();
  }, undefined);
  const handler = () => {
    ran.push("handler");
    return new Response("socket");
  };
  const app = new Forge<Env>();
  applyMiddlewareChain<Env>(app, {
    csrf: false,
    securityHeaders: {},
    logging: { channels: () => [createQuietChannel()] },
    session,
    onRefuse: recordAndDecline,
    ...options,
  });
  mapHandler(app, "GET", "/socket", handler);
  mapHandler(app, "POST", "/socket", handler);

  return async (headers: Record<string, string>, init: { method?: string; env?: Env } = {}): Promise<Outcome> => {
    const res = await app.request("/socket", { method: init.method ?? "GET", headers }, init.env ?? {});
    return { status: res.status, body: await res.text(), ran, refusals };
  };
}

const passed: Outcome = { status: 200, body: "socket", ran: ["session", "handler"], refusals: [] };
const refused = (reason: string): Outcome => ({
  status: 403,
  body: "Forbidden",
  ran: [],
  refusals: [{ guard: "origin", status: 403, reason } as Refusal],
});

describe("applyMiddlewareChain — a WebSocket upgrade on a route in no guard group, by default", () => {
  const cases: { name: string; headers: Record<string, string>; expected: Outcome }[] = [
    { name: "refuses a foreign Origin", headers: { ...UPGRADE, origin: EVIL }, expected: refused("disallowed") },
    { name: "refuses a missing Origin", headers: UPGRADE, expected: refused("missing") },
    {
      name: "refuses a missing Origin that Sec-Fetch-Site: same-origin would vouch for on a mutation",
      headers: { ...UPGRADE, "sec-fetch-site": "same-origin" },
      expected: refused("missing"),
    },
    {
      name: "refuses a missing Origin whose same-origin Referer cannot stand in for it",
      headers: { ...UPGRADE, referer: `${OWN}/chat` },
      expected: refused("missing"),
    },
    {
      name: "refuses Sec-Fetch-Site: cross-site beside a foreign Origin",
      headers: { ...UPGRADE, origin: EVIL, "sec-fetch-site": "cross-site" },
      expected: refused("cross-site"),
    },
    {
      name: "refuses Sec-Fetch-Site: same-site beside a sibling subdomain's Origin",
      headers: { ...UPGRADE, origin: "http://sub.localhost", "sec-fetch-site": "same-site" },
      expected: refused("same-site"),
    },
    {
      name: "passes the app's own Origin whatever Sec-Fetch-Site says, since the handshake's Origin decides",
      headers: { ...UPGRADE, origin: OWN, "sec-fetch-site": "cross-site" },
      expected: passed,
    },
    {
      name: "refuses the app's own host on another port",
      headers: { ...UPGRADE, origin: "http://localhost:8787" },
      expected: refused("disallowed"),
    },
    {
      name: "refuses a foreign Origin when websocket is one token of a mixed-case Upgrade list",
      headers: { upgrade: "h2c, WebSocket", connection: "Upgrade", origin: EVIL },
      expected: refused("disallowed"),
    },
    { name: "passes the app's own Origin", headers: { ...UPGRADE, origin: OWN }, expected: passed },
    {
      name: "passes the app's own Origin with Sec-Fetch-Site: same-origin",
      headers: { ...UPGRADE, origin: OWN, "sec-fetch-site": "same-origin" },
      expected: passed,
    },
  ];

  for (const { name, headers, expected } of cases) {
    it(name, async () => {
      expect(await socketApp()(headers)).toEqual(expected);
    });
  }

  it("admits no FORGE_DEV_ORIGINS origin in a build not armed for development", async () => {
    expect(await socketApp()({ ...UPGRADE, origin: PARTNER }, { env: { FORGE_DEV_ORIGINS: PARTNER } })).toEqual(refused("disallowed"));
  });
});

describe("applyMiddlewareChain — a request that is not a WebSocket upgrade is untouched by the upgrade check", () => {
  const cases: { name: string; headers: Record<string, string>; method?: string }[] = [
    { name: "a GET with a foreign Origin and Sec-Fetch-Site: cross-site", headers: { origin: EVIL, "sec-fetch-site": "cross-site" } },
    { name: "a GET with no Origin", headers: {} },
    { name: "a GET asking to upgrade to h2c from a foreign Origin", headers: { upgrade: "h2c", connection: "Upgrade", origin: EVIL } },
    { name: "a POST with a foreign Origin", headers: { origin: EVIL }, method: "POST" },
  ];

  for (const { name, headers, method } of cases) {
    it(`passes ${name}`, async () => {
      expect(await socketApp()(headers, method === undefined ? {} : { method })).toEqual(passed);
    });
  }
});

describe("applyMiddlewareChain — upgradeOrigin", () => {
  const shapes: { name: string; upgradeOrigin: NonNullable<MiddlewareChainOptions<Env>["upgradeOrigin"]>; env: Env }[] = [
    { name: "an array", upgradeOrigin: [PARTNER], env: {} },
    {
      name: "a function of the request context",
      upgradeOrigin: (c) => (c.env.PARTNER_ORIGIN === undefined ? [] : [c.env.PARTNER_ORIGIN]),
      env: { PARTNER_ORIGIN: PARTNER },
    },
  ];

  for (const { name, upgradeOrigin, env } of shapes) {
    describe(`as ${name}`, () => {
      it("passes an upgrade from the origin it lists", async () => {
        expect(await socketApp({ upgradeOrigin })({ ...UPGRADE, origin: PARTNER }, { env })).toEqual(passed);
      });

      it("still passes an upgrade from the app's own origin", async () => {
        expect(await socketApp({ upgradeOrigin })({ ...UPGRADE, origin: OWN }, { env })).toEqual(passed);
      });

      it("still refuses an upgrade from an origin it does not list", async () => {
        expect(await socketApp({ upgradeOrigin })({ ...UPGRADE, origin: EVIL }, { env })).toEqual(refused("disallowed"));
      });

      it("passes a browser's upgrade from the origin it lists, which carries Sec-Fetch-Site: cross-site", async () => {
        expect(await socketApp({ upgradeOrigin })({ ...UPGRADE, origin: PARTNER, "sec-fetch-site": "cross-site" }, { env })).toEqual(passed);
      });

      it("still refuses Sec-Fetch-Site: cross-site from an origin it does not list", async () => {
        expect(await socketApp({ upgradeOrigin })({ ...UPGRADE, origin: EVIL, "sec-fetch-site": "cross-site" }, { env })).toEqual(
          refused("cross-site"),
        );
      });
    });
  }

  it("as a function, is read per request, so a request whose bindings name no partner refuses it", async () => {
    const upgradeOrigin = (c: { env: Env }) => (c.env.PARTNER_ORIGIN === undefined ? [] : [c.env.PARTNER_ORIGIN]);
    expect(await socketApp({ upgradeOrigin })({ ...UPGRADE, origin: PARTNER }, { env: {} })).toEqual(refused("disallowed"));
  });

  describe("as false", () => {
    const cases: { name: string; headers: Record<string, string> }[] = [
      { name: "a foreign Origin", headers: { ...UPGRADE, origin: EVIL } },
      { name: "a missing Origin", headers: UPGRADE },
      { name: "Sec-Fetch-Site: cross-site", headers: { ...UPGRADE, origin: EVIL, "sec-fetch-site": "cross-site" } },
    ];

    for (const { name, headers } of cases) {
      it(`drops the check, passing an upgrade with ${name}`, async () => {
        expect(await socketApp({ upgradeOrigin: false })(headers)).toEqual(passed);
      });
    }
  });
});

describe("applyMiddlewareChain — an upgradeOrigin list's entries", () => {
  const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

  for (const entry of ["null", `${PARTNER}/`, `${PARTNER}/socket`, `${PARTNER}:443`, "https://*.partner.example", "*"]) {
    it(`throws on ${entry}, naming the option and the entry, and registers nothing`, async () => {
      const app = new Forge<Env>();
      expect(() => applyMiddlewareChain<Env>(app, { csrf: false, securityHeaders: {}, upgradeOrigin: [PARTNER, entry] })).toThrow(
        `applyMiddlewareChain: upgradeOrigin entry ${JSON.stringify(entry)} `,
      );
      mapHandler(app, "GET", "/socket", () => new Response("socket"));
      const res = await app.request("/socket", {}, {});
      expect({ status: res.status, nosniff: res.headers.get("x-content-type-options") }).toEqual({ status: 200, nosniff: null });
    });
  }

  for (const origin of ["http://localhost:8787", EXTENSION]) {
    it(`builds with ${origin} and passes an upgrade from it`, async () => {
      expect(await socketApp({ upgradeOrigin: [origin] })({ ...UPGRADE, origin })).toEqual(passed);
    });
  }

  it("builds with an empty list, which passes the app's own origin alone", async () => {
    expect(await socketApp({ upgradeOrigin: [] })({ ...UPGRADE, origin: OWN })).toEqual(passed);
    expect(await socketApp({ upgradeOrigin: [] })({ ...UPGRADE, origin: PARTNER })).toEqual(refused("disallowed"));
  });

  it("refuses Origin: null though a function names it, and passes the partner named beside it", async () => {
    const upgradeOrigin = () => ["null", PARTNER];
    expect(await socketApp({ upgradeOrigin })({ ...UPGRADE, origin: "null" })).toEqual(refused("disallowed"));
    expect(await socketApp({ upgradeOrigin })({ ...UPGRADE, origin: PARTNER })).toEqual(passed);
  });

  it("does not check a function's list: a trailing slash refuses the partner with a 403, not a throw", async () => {
    expect(await socketApp({ upgradeOrigin: () => [`${PARTNER}/`] })({ ...UPGRADE, origin: PARTNER })).toEqual(refused("disallowed"));
  });

  it("throws on a malformed entry in a guard group's own static allowlist too", () => {
    expect(() => socketApp({ guards: [{ paths: ["/socket"], origin: { allowedOrigins: [OWN, "null"] } }] })).toThrow(
      'createOriginProtection: allowedOrigins entry "null" ',
    );
  });
});

describe("applyMiddlewareChain — an upgrade on a route in a guard group with its own origin check", () => {
  const partnerGroup = { guards: [{ paths: ["/socket"], origin: { allowedOrigins: [OWN, PARTNER] } }] };

  it("is refused by the default check for an origin only the group lists, before the group or the session runs", async () => {
    expect(await socketApp(partnerGroup)({ ...UPGRADE, origin: PARTNER })).toEqual(refused("disallowed"));
  });

  it("passes once upgradeOrigin lists the origin too", async () => {
    expect(await socketApp({ ...partnerGroup, upgradeOrigin: [PARTNER] })({ ...UPGRADE, origin: PARTNER })).toEqual(passed);
  });

  it("passes a browser's upgrade from that origin, which carries Sec-Fetch-Site: cross-site, through both checks", async () => {
    const headers = { ...UPGRADE, origin: PARTNER, "sec-fetch-site": "cross-site" };
    expect(await socketApp({ ...partnerGroup, upgradeOrigin: [PARTNER] })(headers)).toEqual(passed);
  });

  it("is still refused by the group for an origin only upgradeOrigin lists", async () => {
    const outcome = await socketApp({ guards: [{ paths: ["/socket"], origin: { allowedOrigins: [OWN] } }], upgradeOrigin: [PARTNER] })({
      ...UPGRADE,
      origin: PARTNER,
    });
    expect(outcome).toEqual({ status: 403, body: "Forbidden", ran: [], refusals: [{ guard: "origin", status: 403, reason: "disallowed" }] });
  });
});
