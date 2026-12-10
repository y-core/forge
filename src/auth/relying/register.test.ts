import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { registerAuthRelying } from "./register";
import { CLIENT_ID, mountRelying, relyingRoutes, relyingBrowser, relyingRouteOptions, createFakeIssuer } from "./relying.fixture";
import type { RelyingEnv } from "./relying.fixture";

describe("registerAuthRelying", () => {
  it("serves the sign-in, step-up, callback and sign-out on the routes it was handed", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const answers = [await browser.get("/auth/signin"), await browser.get("/auth/step-up"), await browser.signIn(), await browser.signOut()];
    expect(answers.map((res) => res.status)).toEqual([302, 302, 303, 303]);
  });

  it("checks its options once, at registration", () => {
    const options = relyingRouteOptions(createFakeIssuer().binding, { settledPath: "home" });
    expect(() => registerAuthRelying(new Forge<RelyingEnv>(), relyingRoutes, options)).toThrow(/`settledPath` must be/);
  });

  it("takes no issuer, binding, client id or secret of its own", () => {
    const { services } = relyingRouteOptions(createFakeIssuer().binding);
    const app = new Forge<RelyingEnv>();
    const mounts = [
      // @ts-expect-error — the routes reach the auth host only over `services.client`
      () => registerAuthRelying(app, relyingRoutes, { services, binding: () => createFakeIssuer().binding }),
      // @ts-expect-error — the routes reach the auth host only over `services.client`
      () => registerAuthRelying(app, relyingRoutes, { services, clientId: CLIENT_ID }),
      // @ts-expect-error — the routes reach the auth host only over `services.client`
      () => registerAuthRelying(app, relyingRoutes, { services, clientSecret: () => "secret" }),
      // @ts-expect-error — the routes read the issuer off `services`, the one place it is stated
      () => registerAuthRelying(app, relyingRoutes, { services, issuer: "https://auth.example.test" }),
    ];
    expect(mounts).toHaveLength(4);
  });
});
