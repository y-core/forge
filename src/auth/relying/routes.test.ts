import { describe, expect, it } from "bun:test";

import { defineAuthRelyingRoutes } from "./routes";

describe("defineAuthRelyingRoutes", () => {
  it("builds the sign-in, callback, step-up and sign-out under the base path", () => {
    const routes = defineAuthRelyingRoutes("/auth");
    expect([routes.signin, routes.callback, routes.stepUp, routes.signout].map((leaf) => [leaf.method, leaf.href()])).toEqual([
      ["GET", "/auth/signin"],
      ["GET", "/auth/callback"],
      ["GET", "/auth/step-up"],
      ["POST", "/auth/signout"],
    ]);
  });
});
