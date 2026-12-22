---
title: Declarative Route Configuration
description: "Declaring routes as data, binding them to handlers, generating URLs from the same map, and wiring middleware onto the paths it declares."
audience: consumer
---

# `@y-core/forge/router`

Declare your routes once as a map of names to methods and patterns, then bind handlers, build URLs and wire middleware from that one map. Pattern
syntax and the resource helpers are [`@remix-run/fetch-router`](https://github.com/remix-run/fetch-router)'s to document.

```ts
import { createController, get, post, route, listRoutePaths } from "@y-core/forge/router";
```

## Getting started

Describe the routes, bind each name to a handler, then register the pair on the app:

```ts
import { createController, get, post, route } from "@y-core/forge/router";

const routes = route({
  home: get("/"),
  save: post("/api/save"),
});

const controller = createController(routes, {
  actions: {
    home: homeHandler,
    save: { middleware: [requireSignedIn], handler: saveHandler },
  },
});

app.map(routes, controller); // `app` is a `Forge` from `@y-core/forge/app`
```

Every route name needs exactly one action, so a missing handler is a type error. An action's `middleware` holds only the checks that need the
route matched ([`ROUTING_AND_MIDDLEWARE.md`][ram-3c] §3c); a request-shape check goes on a guard group instead.

A route is also an object literal `{ method: "POST", pattern: "/api/save" }`, a `new Route("ANY", "/health")`, or a bare pattern string, which
serves every method. For a handler in its own file, `createAction(routes.save, handler)` types `context.params` from the route.

## Grouping routes under a shared prefix

Give `route()` a base pattern as its first argument, and it joins the base onto every pattern inside:

```ts
import { get, route } from "@y-core/forge/router";

const routes = route({
  home: get("/"),
  admin: route("/admin", { logs: get("/logs"), users: get("/users") }),
});

routes.admin.logs.href(); // "/admin/logs"
```

The controller's `actions` object takes the same nested shape. `joinPatterns` applies the same join to a mount point you compute.

## Building a URL for a route

`href` fills the route's own pattern, so no path is written twice:

```ts
import { createHref, get, route } from "@y-core/forge/router";

const routes = route({ user: get("/users/:id"), search: get("/search") });

routes.user.href({ id: "42" }); // "/users/42"
routes.search.href(undefined, { searchParams: { q: "a b&c" } }); // "/search?q=a+b%26c"
createHref("/search", undefined, { searchParams: { q: "a b&c" } }); // a pattern outside any route map
```

Type a helper that builds the options as `CreateHrefOptions`. Pass `baseURL`, the page's own absolute URL, to get a same-origin target back
path-relative.

## Typing a helper from a route's params

A helper that takes a page's or action's context types it with `RouteParams`, read from the route:

```ts
import type { AppContext } from "@y-core/forge/context";
import { get, route, type RouteParams } from "@y-core/forge/router";

export const routes = route({ task: get("/tasks/:id") });

export function loadTask(c: AppContext<AppEnv, RouteParams<typeof routes.task>>) {
  return c.env.TASKS.get(c.params.id);
}
```

A param inside an optional segment, as in `/archive(/:year)`, types as `string | undefined`. A helper shared by routes whose params differ types
its context on a route that carries only the shared params ([`ROUTING_AND_MIDDLEWARE.md`][ram-2e] §2e).

## Running middleware on the paths that serve one method

`listRoutePaths` lists the declared paths, and `createMethodFilter` keeps a middleware to one method, because `app.use` matches on path alone:

```ts
import { createMethodFilter, listRoutePaths } from "@y-core/forge/router";

for (const path of listRoutePaths(routes, { method: "POST" })) {
  app.use(path, createMethodFilter("POST", auditMutation));
}
```

A route declared `ANY` appears under every method filter. `{ method: "ANY" }` selects only the routes declared `ANY`.

## Gotchas

- If you look for a `head` verb, there is none. Declare the route with `get`, and forge answers `HEAD` through it
  ([`ROUTING_AND_MIDDLEWARE.md`][ram-1d] §1d). On a forge app a `"HEAD"` method filter therefore never runs.
- If `href` gets a value it cannot place, it throws `CreateHrefError`, whose `details` names the case.
- If a pattern or a URL exceeds forge's matcher budget, `MatcherResourceError` is thrown; import it from here to catch it
  ([`ROUTING_AND_MIDDLEWARE.md`][ram-1f] §1f).
- If you build a router with `createRouter` outside `createApp`, it runs no CSRF verify. Pass `verifiedInRoute: true` to `createCsrfMintStage`
  and call `verifyCsrfToken` in the route ([`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f).

## See also

- [`docs/ROUTING_AND_MIDDLEWARE.md`][ram-1] §1 — routes as a map, controllers and registration
- [`src/app/README.md`][app-readme] — `createApp`, `app.map`, and the `definePage` / `defineAction` that fill a controller's actions
- [`src/context/README.md`][context-readme] — what a handler reads off its context

[app-readme]: ../app/README.md
[context-readme]: ../context/README.md
[ram-1]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1-router-namespace-exports
[ram-1d]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1d-no-head-verb-export
[ram-1f]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1f-matcher-resource-budgets
[ram-2e]: ../../docs/ROUTING_AND_MIDDLEWARE.md#2e-a-page-or-action-names-its-route
[ram-3c]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3c-route-middleware-array-ordering
[ram-3f]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once
