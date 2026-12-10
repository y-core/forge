import { describe, expect, it } from "bun:test";

import { createCookieSessionStorage } from "@remix-run/session/cookie-storage";

import { Forge } from "../../app/forge-app";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { sha256 } from "../../crypto/primitives/digest";
import { createSessionMiddleware, sessionCtx } from "../../session/session";
import { mapHandler } from "../../testing/route";
import { requireAuth } from "../web/guards";
import { AUTH_SESSION_TOKEN_KEY } from "../web/identity";
import { fakeSessionCookie } from "../web/web.fixture";
import { mountRelying, relyingBrowser, relyingOptions, createFakeIssuer } from "./relying.fixture";
import { requireClientRole } from "./roles";
import { authGrantCtx, createAuthRelyingServices } from "./services";

const TOKEN = "t".repeat(43);

describe("requireClientRole", () => {
  it("admits a grant whose role is listed", async () => {
    const browser = relyingBrowser(mountRelying(createFakeIssuer("admin")).app);
    await browser.signIn();
    const res = await browser.get("/admin");

    expect({ status: res.status, body: await res.text() }).toEqual({ status: 200, body: "admin" });
  });

  it("refuses with 403 a grant whose role is not listed", async () => {
    const browser = relyingBrowser(mountRelying(createFakeIssuer("member")).app);
    await browser.signIn();
    const res = await browser.get("/admin");

    expect({ status: res.status, body: await res.text() }).toEqual({ status: 403, body: "Forbidden" });
  });

  it("answers the refusal through onRefuse with requireAdmin's refusal", async () => {
    const issuer = createFakeIssuer("member");
    const services = createAuthRelyingServices(relyingOptions(issuer.binding));
    issuer.sessions.add(base64urlEncode(await sha256(TOKEN)));
    const refusals: unknown[] = [];
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    app.use("*", (context, next) => (sessionCtx.get(context).set(AUTH_SESSION_TOKEN_KEY, TOKEN), next()));
    mapHandler(app, "GET", "/x", {
      middleware: [
        requireAuth({ services, factors: services.factors, signinPath: "/auth/signin", stepUpPath: "/auth/step-up" }),
        requireClientRole(["editor", "admin"], { onRefuse: (_c, refusal) => (refusals.push(refusal), new Response("no", { status: 403 })) }),
      ],
      handler: () => new Response("ok"),
    });
    const res = await app.request("/x");

    expect({ status: res.status, body: await res.text(), refusals }).toEqual({
      status: 403,
      body: "no",
      refusals: [{ guard: "admin", status: 403 }],
    });
  });

  it.each([
    ["no grant was resolved", false],
    ["a grant was resolved but requireAuth did not admit the request", true],
  ])("throws, naming requireAuth, when %s", async (_label, granted) => {
    const app = new Forge();
    let thrown: unknown;
    mapHandler(app, "GET", "/x", {
      middleware: [
        async (_context, next) => {
          try {
            return await next();
          } catch (error) {
            thrown = error;
            return new Response(null, { status: 500 });
          }
        },
        (context, next) => (granted ? authGrantCtx.set(context, { role: "admin" }) : undefined, next()),
        requireClientRole(["admin"]),
      ],
      handler: () => new Response("ok"),
    });
    await app.request("/x");
    expect((thrown as Error).message).toBe(
      "requireClientRole: no grant on this request — `requireAuth` reading `createAuthRelyingServices` must run before it, which resolves the grant it reads.",
    );
  });

  it("refuses an empty role list at construction", () => {
    expect(() => requireClientRole([])).toThrow(/`roles` is empty/);
  });
});
