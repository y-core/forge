import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { registerAuthRelying } from "./register";
import { relyingRoutes, relyingOptions, relyingRouteOptions, createFakeIssuer } from "./relying.fixture";
import type { RelyingEnv } from "./relying.fixture";
import { createAuthRelyingServices } from "./services";
import type { AuthRelyingRouteOptions } from "./types";

function register(overrides: Partial<AuthRelyingRouteOptions<RelyingEnv>>): () => void {
  return () => registerAuthRelying(new Forge<RelyingEnv>(), relyingRoutes, relyingRouteOptions(createFakeIssuer().binding, overrides));
}

describe("registerAuthRelying — construction", () => {
  it("accepts the defaults", () => {
    expect(register({})).not.toThrow();
  });

  it("accepts a publicOrigin with a port", () => {
    expect(register({ publicOrigin: "https://notes.example.test:8443" })).not.toThrow();
  });

  it.each([
    ["an authorize path on another host", { issuerPaths: { authorize: "//evil.example/authorize" } }, /`issuerPaths.authorize` must be/],
    ["a signed-out path that is a URL", { signedOutPath: "https://evil.example/" }, /`signedOutPath` must be/],
    ["a settled path without its slash", { settledPath: "home" }, /`settledPath` must be/],
    ["a step-up window under a second", { stepUpMaxAgeMs: 999 }, /stepUpMaxAgeMs is 999, below the 1000-millisecond floor/],
    ["a step-up window past a session", { stepUpMaxAgeMs: 604_800_001 }, /stepUpMaxAgeMs is 604800001, above/],
    ["a timeout past its ceiling", { timeoutMs: 60_000 }, /timeoutMs is 60000/],
    ["an http publicOrigin", { publicOrigin: "http://notes.example.test" }, /`publicOrigin` must be/],
    ["a publicOrigin with a trailing slash", { publicOrigin: "https://notes.example.test/" }, /`publicOrigin` must be/],
    ["a publicOrigin with a path", { publicOrigin: "https://notes.example.test/app" }, /`publicOrigin` must be/],
    ["a publicOrigin with no scheme", { publicOrigin: "notes.example.test" }, /`publicOrigin` must be/],
    ["a publicOrigin with an uppercase host", { publicOrigin: "https://Notes.example.test" }, /`publicOrigin` must be/],
    ["a wildcard publicOrigin", { publicOrigin: "https://*.example.com" }, /`publicOrigin` must be the https origin/],
  ])("refuses %s", (_label, overrides, message) => {
    expect(register(overrides)).toThrow(message);
  });

  it("refuses services whose client carries a slug in place of its UUID", () => {
    const binding = createFakeIssuer().binding;
    const services = { ...createAuthRelyingServices(relyingOptions(binding)), client: { ...relyingOptions(binding), clientId: "notes" } };
    expect(register({ services })).toThrow(/`clientId` must be/);
  });
});
