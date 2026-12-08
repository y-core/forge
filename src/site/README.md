---
title: Site Surface Derived From Routes
description: "robots.txt, sitemap.xml and an edge allow-list, all derived from the route map rather than hand-maintained beside it."
audience: consumer
---

# `@y-core/forge/site`

You are about to write a `robots.txt` by hand, or paste a path list into a Cloudflare rule. Your route map already knows every path you serve, so
this namespace derives both from it: what a crawler may index, what a sitemap advertises, and what the edge lets through. Each function is a pure
transform, so you can call it from a build step, a Worker route or a CLI.

```ts
import { buildAllowRule, defineSiteConfig, renderRobotsTxt, renderSitemapXml } from "@y-core/forge/site";
```

---

## Getting started

Write `config/site.config.ts`, where `forge cf sync zone` reads it. Take the page list from the router, never from a literal.

```ts
import { listRoutePaths } from "@y-core/forge/router";
import { defineSiteConfig } from "@y-core/forge/site";
import { routes } from "../src/routes";

export default defineSiteConfig({
  // A build-time artifact is generated once and uploaded, so the production origin is the correct
  // constant — a sitemap advertising a dev host would be wrong everywhere that matters.
  origin: "https://example.com",
  pages: listRoutePaths(routes, { method: "GET" }),
  robots: { rules: [{ userAgent: "*", allow: ["/"], disallow: ["/api/"] }], sitemap: true },
  sitemap: { exclude: ["/api/*"], entries: { "/": { changefreq: "monthly", priority: 1.0 } } },
  zone: {
    allow: { action: "managed_challenge", paths: listRoutePaths(routes), prefixes: ["/assets/"], files: ["/favicon.ico"] }, // every method, not `pages`
  },
});
```

**`origin` is a bare origin**: a scheme, a lowercase host and a non-default port, spelled as `new URL(origin).origin` spells it. A path, a
query, a fragment, a trailing slash or a control character is refused, because every sitemap `loc` and the `Sitemap:` line are `origin` plus a
path. `pages` is a plain `string[]` ([`ROUTING_AND_MIDDLEWARE.md`][ram-7a] §7a). `resolveSiteConfig` fills in the
`robots.sitemap` and `sitemap` defaults and `zone.apex`; an absent `zone` block resolves to `null`, not to defaults. `SiteConfigSchema` validates a
config that did not come through `defineSiteConfig`.

**`forge cf sync zone` adds `/robots.txt` and the sitemap path to `zone.allow.files` for you**, since the site emits both. Any other root file,
such as `/favicon.ico`, you list yourself.

---

## Emitting `robots.txt` and `sitemap.xml`

```ts
import { renderRobotsTxt, renderSitemapXml, resolveSiteConfig } from "@y-core/forge/site";

const config = resolveSiteConfig(siteConfig);
await Bun.write("public/robots.txt", renderRobotsTxt(config));
await Bun.write("public/sitemap.xml", renderSitemapXml(config));
```

In practice you will not call these directly: the `site` block of an assets config makes [`@y-core/forge/tooling/assets`][assets-readme] emit both
files as a pipeline step.

The sitemap leaves out a parameterized or wildcard route ([`ROUTING_AND_MIDDLEWARE.md`][ram-7a] §7a). Each path that remains gets its
configured `changefreq`, `priority` and `lastmod`.

---

## Building the zone rules

`buildAllowRule` turns the served surface into a Cloudflare custom rule that actions everything the surface does _not_ account for.

```ts
import { listRoutePaths } from "@y-core/forge/router";
import { buildAllowRule, buildRedirectRule } from "@y-core/forge/site";

const rule = buildAllowRule(
  {
    apex: "example.com", // in a config, omit `zone.apex` — it defaults to the origin's hostname
    paths: listRoutePaths(routes), // every method — a POST endpoint must not be filtered by a GET-only view
    prefixes: ["/assets/"],
    files: ["/favicon.ico", "/robots.txt", "/sitemap.xml"],
  },
  { action: "managed_challenge" },
);

const redirect = buildRedirectRule({ from: ["www.example.com"], apex: "example.com" });
```

The rule matches a dynamic route by its shape: each `:param` or `*wildcard` becomes a `strict wildcard` `*`, and an optional `(…)` is allowed
both ways. Cloudflare's `*` also matches `/`, so a route with no `*wildcard` is paired with a refusal of any path holding more `/` than it. A
`:param` then matches within one segment, and a trailing slash the route does not write is refused. A `*wildcard` still matches across segments.

No path holding `//` matches a dynamic route. A route ending in a whole-segment `:param` refuses a trailing `/`, so an empty param is refused as
the router refuses it. **A param that is part of a segment can still match empty:** `/files/:name.pdf` lets `/files/.pdf` through, since only a
regex could refuse it.

A route whose first segment is dynamic (`/:slug`, `/:a/:b`), or that the router cannot parse (`/x/:a-:b`), or that names a host or search
part is refused with `ZonePatternError`. So is any path, prefix or file a browser would percent-encode, such as `/café/`: write it percent-encoded
(`/caf%C3%A9/`) and it passes unchanged.

**Start on `managed_challenge`, not `block`**, so that a path caught by mistake gets a challenge a person can pass
([`ROUTING_AND_MIDDLEWARE.md`][ram-7b] §7b).

---

## Gotchas

**If you deploy a path the zone does not allow yet, real users get a `403`.** Sync the zone, then push, then deploy
([`ROUTING_AND_MIDDLEWARE.md`][ram-7b] §7b).

**Every allow-list includes `RESERVED_PREFIXES` (`/cdn-cgi/` and `/.well-known/`), whether you list them or not.** Turnstile's challenge platform
is served from `/cdn-cgi/` ([`ROUTING_AND_MIDDLEWARE.md`][ram-7b] §7b).

**Leave `zone.apex` out unless your host differs from the origin's.** It defaults to the origin's hostname, and every `from` host of a redirect
has to be a subdomain of it; anything else is refused when the rule is built ([`ROUTING_AND_MIDDLEWARE.md`][ram-7c] §7c).

**If the allow-list is too long, the build refuses it before any request.** `EXPRESSION_MAX_CHARS` holds Cloudflare's cap on a rule expression.
The error names how many dynamic routes the surface holds and what each costs: collapse exact paths into a prefix, or split the surface across
rules that each scope to one path prefix.

---

## See also

- [`src/router/README.md`][router-readme] — `listRoutePaths`, the source of every path list here
- [`src/tooling/assets/README.md`][assets-readme] — the pipeline step that emits both files for you
- [`docs/ROUTING_AND_MIDDLEWARE.md`][ram-7] §7 — why the surface is derived, the deploy order, and the apex rules
- [`src/tooling/cf/README.md`][cf-readme] — `forge cf sync zone`, which writes these rules to your zone

[assets-readme]: ../tooling/assets/README.md
[cf-readme]: ../tooling/cf/README.md#reconciling-zone-rules
[ram-7]: ../../docs/ROUTING_AND_MIDDLEWARE.md#7-the-site-surface-derived-from-routes
[ram-7a]: ../../docs/ROUTING_AND_MIDDLEWARE.md#7a-the-served-surface-is-derived
[ram-7b]: ../../docs/ROUTING_AND_MIDDLEWARE.md#7b-the-edge-allow-list-and-its-deploy-order
[ram-7c]: ../../docs/ROUTING_AND_MIDDLEWARE.md#7c-the-apex-is-stated-once
[router-readme]: ../router/README.md
