import { describe, expect, it } from "bun:test";

import { defineAuthRelyingRoutes } from "./routes";

describe("defineAuthRelyingRoutes", () => {
  it("builds the sign-in, popup sign-in, callback, step-up and sign-out under the base path", () => {
    const routes = defineAuthRelyingRoutes("/auth");
    expect([routes.signin, routes.signinPopup, routes.callback, routes.stepUp, routes.signout].map((leaf) => [leaf.method, leaf.href()])).toEqual([
      ["GET", "/auth/signin"],
      ["GET", "/auth/signin/popup"],
      ["GET", "/auth/callback"],
      ["GET", "/auth/step-up"],
      ["POST", "/auth/signout"],
    ]);
  });
});
