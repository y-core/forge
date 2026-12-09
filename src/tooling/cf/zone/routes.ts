import type { WranglerConfig, WranglerRoute } from "../types";
import type { RouteCheckInput, RouteFinding } from "./types";

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

function readTopLevelRoutes(wrangler: WranglerConfig): WranglerRoute[] {
  return [...(wrangler.routes ?? []), ...(wrangler.route === undefined ? [] : [wrangler.route])];
}

function routePattern(route: WranglerRoute): string {
  return typeof route === "string" ? route : route.pattern;
}

function routeHost(pattern: string): string {
  return (pattern.replace(SCHEME, "").split("/")[0] ?? "").toLowerCase();
}

function coversHost(routeHostName: string, host: string): boolean {
  return routeHostName === host || (routeHostName.startsWith("*") && host.endsWith(routeHostName.slice(1)));
}

/** Finds each route whose host the site config does not declare, and whether the origin host is served at all. @internal */
export function checkWorkerRoutes(input: RouteCheckInput): RouteFinding[] {
  const originHost = input.originHost.toLowerCase();
  const declared = [originHost, ...input.redirectHosts.map((host) => host.toLowerCase())];
  const routes = readTopLevelRoutes(input.wrangler).map((route) => {
    const pattern = routePattern(route);
    return { pattern, host: routeHost(pattern) };
  });
  const undeclared: RouteFinding[] = routes
    .filter((route) => !declared.some((host) => coversHost(route.host, host)))
    .map((route) => ({ kind: "undeclared-host", pattern: route.pattern, host: route.host }));
  const workersDev = originHost.endsWith(".workers.dev") && input.wrangler.workers_dev !== false;
  const routed = workersDev || routes.some((route) => coversHost(route.host, originHost));
  return routed ? undeclared : [...undeclared, { kind: "origin-unrouted", host: originHost }];
}
