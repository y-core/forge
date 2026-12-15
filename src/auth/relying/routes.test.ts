import { describe, expect, it } from "bun:test";

import { defineAuthRelyingRoutes } from "./routes";

describe("defineAuthRelyingRoutes", () => {
  it("builds the sign-in, sign-up, callback, step-up and sign-out under the base path", () => {
    const routes = defineAuthRelyingRoutes("/auth");
    const leaves = [routes.signin, routes.signup, routes.callback, routes.stepUp, routes.signout];
    expect(leaves.map((leaf) => [leaf.method, leaf.href()])).toEqual([
      ["GET", "/auth/signin"],
      ["GET", "/auth/signup"],
      ["GET", "/auth/callback"],
      ["GET", "/auth/step-up"],
      ["POST", "/auth/signout"],
    ]);
  });
});
