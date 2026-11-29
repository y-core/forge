---
title: Site Surface Derived From Routes
description: "robots.txt, sitemap.xml and an edge allow-list, all derived from the route map rather than hand-maintained beside it."
audience: consumer
---

# `@y-core/forge/site`

A route map already knows the entire served surface, so what sits downstream of it — what a crawler may index, what a sitemap advertises, and what
the edge lets through — should be **derived** from it, not maintained by hand beside it.

Use it when you are about to write a `robots.txt` by hand, or paste a path list into a Cloudflare rule. Every function here is a pure string or
data transform that uses no `fs` and no `fetch`, so the same code serves a build step, a Worker route or a CLI.

```ts
import { buildAllowRule, defineSiteConfig, renderRobotsTxt, renderSitemapXml } from "@y-core/forge/site";
```

---

## Getting started

Write `config/site.config.ts`, where `forge cf sync zone` reads it. Take the page list from the router, never from a literal.

```ts
import { routePaths } from "@y-core/forge/router";
import { defineSiteConfig } from "@y-core/forge/site";
import { routes } from "../src/routes";

export default defineSiteConfig({
  // A build-time artifact is generated once and uploaded, so the production origin is the correct
  // constant — a sitemap advertising a dev host would be wrong everywhere that matters.
  origin: "https://example.com",
  pages: routePaths(routes, { method: "GET" }),
  robots: { rules: [{ userAgent: "*", allow: ["/"], disallow: ["/api/"] }], sitemap: true },
  sitemap: { exclude: ["/api/*"], entries: { "/": { changefreq: "monthly", priority: 1.0 } } },
  zone: {
    allow: { action: "managed_challenge", paths: routePaths(routes), prefixes: ["/assets/"], files: ["/favicon.ico"] }, // every method, not `pages`
  },
});
```

`pages` is a plain `string[]`, which is what keeps this namespace a leaf and its schema validating plain data. `resolveSiteConfig` fills in the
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

**The sitemap drops a parameterised or wildcard route**, because no single URL stands for it. Each path that remains gets its configured
`changefreq`, `priority` and `lastmod`.

---

## Building the zone rules

`buildAllowRule` turns the served surface into a Cloudflare custom rule that actions everything the surface does _not_ account for.

```ts
import { routePaths } from "@y-core/forge/router";
import { buildAllowRule, buildRedirectRule } from "@y-core/forge/site";

const rule = buildAllowRule(
  {
    apex: "example.com", // in a config, omit `zone.apex` — it defaults to the origin's hostname
    paths: routePaths(routes), // every method — a POST endpoint must not be filtered by a GET-only view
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

**Start on `managed_challenge`, not `block`.** A legitimate path caught by mistake then gets a challenge a human can pass. Cloudflare's `log`
action is Enterprise-only, so this is the available shakedown, and either action ends the request at the edge — the saved Worker invocation is
identical from day one.

---

## Gotchas

**Deploy order is asymmetric: sync the zone, then push, then deploy.** An allow-list needs no maintenance, but it carries the opposite failure mode
to a deny-list — it blocks a _real_ route the edge has not been told about, which is a 403 to a genuine user rather than a probe getting through.
Allowing a path that does not exist yet is harmless. If you deploy a path that the zone does not allow yet, real users get a 403 — an outage.

**Every allow-list includes `RESERVED_PREFIXES` (`/cdn-cgi/` and `/.well-known/`) whether you ask or not.** Neither is application surface, so
neither appears in a route table, which is why forge supplies them. `/cdn-cgi/` is not optional cleanup: it is Cloudflare's own path, and
**Turnstile's challenge platform is served from it** — a rule that filters it takes down every form on the site.

**The apex is stated once.** `zone.apex` defaults to the origin's hostname, because stating the host twice is how the two drift and there is no case
for a zone whose apex is not the host the site declares itself served from. The redirect follows: **every `from` host shall be a subdomain of the
apex.** `buildRedirectRule` consolidates a zone onto one hostname and is not a general URL forwarder — a source outside the apex could never fire,
since the rule is deployed to the apex's own zone, and a source equal to the apex is a loop. Both are refused at build time.

**The apex host clause in `buildAllowRule` is defence in depth, not load-bearing for the `www` redirect.** It scopes the expression to
`surface.apex` because that is the only host whose surface was enumerated. `http_request_dynamic_redirect` is the first application-layer phase and
`http_request_firewall_custom` runs several phases later, so a `www` request is answered with its 301 and never reaches the WAF.

**Expression length is the ceiling that binds first.** Cloudflare caps the length of a rule expression on every plan, and `EXPRESSION_MAX_CHARS`
holds the cap. An expression over it fails the write with error 20127; Cloudflare does not truncate it. `buildAllowExpression` checks the length
before the request. Its error names how many dynamic routes the surface holds, what each costs, and the ways out: collapse exact paths into a
prefix, or split the surface across rules that each scope to one path prefix. Rule _count_ is not the binding limit, since a generated
allow-list is a single rule.

---

## See also

- [`src/router/README.md`][router-readme] — `routePaths`, the source of every path list here
- [`src/tooling/assets/README.md`][assets-readme] — the pipeline step that emits both files for you
- [`docs/SOURCE_OF_TRUTH.md`][sot-2f] §2f — why this README, and not a `docs/` document, owns the rulings above

[assets-readme]: ../tooling/assets/README.md
[router-readme]: ../router/README.md
[sot-2f]: ../../docs/SOURCE_OF_TRUTH.md#2f-the-prose-rows
