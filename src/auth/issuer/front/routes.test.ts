import { describe, expect, it } from "bun:test";

import { defineAuthIssuerRoutes } from "./routes";

describe("defineAuthIssuerRoutes", () => {
  it("places /authorize and the sign-out pair under the base path", () => {
    const routes = defineAuthIssuerRoutes("/sso");
    expect([
      [routes.authorize.method, routes.authorize.href()],
      [routes.signout.show.method, routes.signout.show.href()],
      [routes.signout.submit.method, routes.signout.submit.href()],
    ]).toEqual([
      ["GET", "/sso/authorize"],
      ["GET", "/sso/signout"],
      ["POST", "/sso/signout"],
    ]);
  });

  it("mounts at the host's root with no doubled slash", () => {
    expect(defineAuthIssuerRoutes("/").authorize.href()).toBe("/authorize");
  });
});
