---
title: Site Surface Derived From Routes
description: "robots.txt, sitemap.xml and an edge allow-list, all derived from the route map rather than hand-maintained beside it."
audience: consumer
---

# `@y-core/forge/site`

Use this subpath to derive `robots.txt`, `sitemap.xml` and a Cloudflare edge allow-list from your route map.

```ts
import { buildAllowRule, defineSiteConfig, renderRobotsTxt, renderSitemapXml } from "@y-core/forge/site";
```

## Getting started

Write `config/site.config.ts`, where `forge cf sync zone` reads it. Take the paths from the router:

```ts
import { listRoutePaths } from "@y-core/forge/router";
import { defineSiteConfig } from "@y-core/forge/site";
import { routes } from "../src/routes";

export const siteConfig = defineSiteConfig({
  origin: "https://example.com", // a bare origin, as `new URL(origin).origin` spells it
  pages: listRoutePaths(routes, { method: "GET" }),
  robots: { rules: [{ userAgent: "*", allow: ["/"], disallow: ["/api/"] }], sitemap: true },
  sitemap: { exclude: ["/api/*"], entries: { "/": { changefreq: "monthly", priority: 1.0 } } },
  zone: {
    allow: { action: "managed_challenge", paths: listRoutePaths(routes), prefixes: ["/assets/"], files: ["/favicon.ico"] }, // every method
  },
});
```

`forge cf sync zone` adds `/robots.txt` and the sitemap to `zone.allow.files`; list any other root file yourself.

## Emitting `robots.txt` and `sitemap.xml`

The `site` block of an assets config makes [`@y-core/forge/tooling/assets`](../tooling/assets/README.md) emit both files. To emit them yourself:

```ts
import { renderRobotsTxt, renderSitemapXml, resolveSiteConfig } from "@y-core/forge/site";

const config = resolveSiteConfig(siteConfig);
await Bun.write("public/robots.txt", renderRobotsTxt(config));
await Bun.write("public/sitemap.xml", renderSitemapXml(config));
```

The sitemap leaves out parameterized and wildcard routes.

## Building the zone rules

`buildAllowRule` turns the served surface into a Cloudflare custom rule that actions every request the surface does not account for:

```ts
import { listRoutePaths } from "@y-core/forge/router";
import { buildAllowRule } from "@y-core/forge/site";

const rule = buildAllowRule(
  { apex: "example.com", paths: listRoutePaths(routes), prefixes: ["/assets/"], files: ["/favicon.ico", "/robots.txt", "/sitemap.xml"] },
  { action: "managed_challenge" },
);
```

`buildAllowRule` throws `ZonePatternError` on a route whose first segment is dynamic, on a prefix with no static first segment, and on a path a
browser would percent-encode. Write such a path percent-encoded (`/caf%C3%A9/`). Start on `managed_challenge`, so a path caught by mistake gets a
challenge a person can pass. `buildRedirectRule({ from: ["www.example.com"], apex: "example.com" })` builds the rule that sends each `from` host to
the apex.

## Gotchas

- If you deploy a path the zone does not allow yet, real users get a `403`. Sync the zone, then push, then deploy
  ([`ROUTING_AND_MIDDLEWARE.md`](../../docs/ROUTING_AND_MIDDLEWARE.md#7b-the-edge-allow-list-and-its-deploy-order) §7b).
- A param that is part of a segment can match empty: `/files/:name.pdf` lets `/files/.pdf` through.
- Leave `zone.apex` out unless your host differs from the origin's. Every redirect `from` host is a subdomain of it.
- If the allow-list exceeds `EXPRESSION_MAX_CHARS`, the build throws. Collapse exact paths into a prefix, or split the surface across rules.

## See also

- [`src/tooling/cf/README.md`](../tooling/cf/README.md#reconciling-zone-rules) — `forge cf sync zone`, which writes these rules to your zone
