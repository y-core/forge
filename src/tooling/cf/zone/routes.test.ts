import { describe, expect, it } from "bun:test";

import type { WranglerConfig } from "../types";
import { checkWorkerRoutes } from "./routes";
import type { RouteCheckInput } from "./types";

function check(fields: Partial<WranglerConfig>, overrides: Partial<RouteCheckInput> = {}) {
  return checkWorkerRoutes({ originHost: "example.com", redirectHosts: ["www.example.com"], wrangler: { name: "w", ...fields }, ...overrides });
}

const UNROUTED = { kind: "origin-unrouted", host: "example.com" } as const;

describe("checkWorkerRoutes", () => {
  it("finds nothing when the one route serves the origin host", () => {
    expect(check({ routes: ["example.com/*"] })).toEqual([]);
  });

  it("flags a route whose host the site config does not declare", () => {
    expect(check({ routes: ["example.com/*", "shop.other.com/*"] })).toEqual([
      { kind: "undeclared-host", pattern: "shop.other.com/*", host: "shop.other.com" },
    ]);
  });

  it("flags the origin host when no route serves it", () => {
    expect(check({ workers_dev: false })).toEqual([UNROUTED]);
  });

  it("reports an undeclared route before the unrouted origin", () => {
    expect(check({ routes: ["other.com/*"] })).toEqual([{ kind: "undeclared-host", pattern: "other.com/*", host: "other.com" }, UNROUTED]);
  });

  it("counts a route on a redirect host as declared", () => {
    expect(check({ routes: ["example.com/*", "www.example.com/*"] })).toEqual([]);
  });

  it("asks no route of a redirect host", () => {
    expect(check({ routes: ["example.com/*"] })).toEqual([]);
  });

  it("reads the singular route", () => {
    expect(check({ route: "example.com/*" })).toEqual([]);
    expect(check({ route: "other.com/*" })).toEqual([{ kind: "undeclared-host", pattern: "other.com/*", host: "other.com" }, UNROUTED]);
  });

  it("reads routes and route together", () => {
    expect(check({ routes: ["example.com/*"], route: "other.com/*" })).toEqual([
      { kind: "undeclared-host", pattern: "other.com/*", host: "other.com" },
    ]);
  });

  it("reads a route table by its pattern", () => {
    expect(check({ routes: [{ pattern: "example.com/*", zone_name: "example.com" }] })).toEqual([]);
    expect(check({ routes: [{ pattern: "example.com", custom_domain: true }] })).toEqual([]);
  });

  it("applies Cloudflare's leading-wildcard rule", () => {
    expect(check({ routes: ["*example.com/*"] })).toEqual([]);
    expect(check({ routes: ["*.example.com/*"] })).toEqual([UNROUTED]);
  });

  it("drops the scheme and compares hosts without case", () => {
    expect(check({ routes: ["https://Example.COM/*"] })).toEqual([]);
  });

  it("counts workers_dev as serving a workers.dev origin unless it is turned off", () => {
    const origin = { originHost: "app.acct.workers.dev" };
    expect(check({}, origin)).toEqual([]);
    expect(check({ workers_dev: true }, origin)).toEqual([]);
    expect(check({ workers_dev: false }, origin)).toEqual([{ kind: "origin-unrouted", host: "app.acct.workers.dev" }]);
  });

  it("does not let workers_dev serve an origin outside workers.dev", () => {
    expect(check({ workers_dev: true })).toEqual([UNROUTED]);
  });

  it("reads the top-level routes only, never an environment's", () => {
    expect(check({ routes: ["example.com/*"], env: { staging: { routes: ["staging.other.com/*"] } } })).toEqual([]);
  });
});
