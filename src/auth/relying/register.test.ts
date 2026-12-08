import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { registerAuthRelying } from "./register";
import { CLIENT_ID, mountRelying, RELYING_ROUTES, relyingBrowser, relyingRouteOptions, stubIssuer } from "./relying.fixture";
import type { RelyingEnv } from "./relying.fixture";

describe("registerAuthRelying", () => {
  it("serves the sign-in, step-up, callback and sign-out on the routes it was handed", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const answers = [await browser.get("/auth/signin"), await browser.get("/auth/step-up"), await browser.signIn(), await browser.signOut()];
    expect(answers.map((res) => res.status)).toEqual([302, 302, 303, 303]);
  });

  it("checks its options once, at registration", () => {
    const options = relyingRouteOptions(stubIssuer().binding, { issuer: "https://auth.example.test/" });
    expect(() => registerAuthRelying(new Forge<RelyingEnv>(), RELYING_ROUTES, options)).toThrow(/`issuer` must be/);
  });

  it("takes no binding, client id or secret of its own", () => {
    const { issuer, services } = relyingRouteOptions(stubIssuer().binding);
    const app = new Forge<RelyingEnv>();
    const mounts = [
      // @ts-expect-error — the routes reach the auth host only over `services.client`
      () => registerAuthRelying(app, RELYING_ROUTES, { issuer, services, binding: () => stubIssuer().binding }),
      // @ts-expect-error — the routes reach the auth host only over `services.client`
      () => registerAuthRelying(app, RELYING_ROUTES, { issuer, services, clientId: CLIENT_ID }),
      // @ts-expect-error — the routes reach the auth host only over `services.client`
      () => registerAuthRelying(app, RELYING_ROUTES, { issuer, services, clientSecret: () => "secret" }),
    ];
    expect(mounts).toHaveLength(3);
  });
});
