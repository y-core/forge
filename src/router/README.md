---
title: Declarative Route Configuration
description: "Declaring routes as data, binding them to handlers, generating URLs from the same map, and wiring middleware onto the paths it declares."
audience: consumer
---

# `@y-core/forge/router`

Routes in a forge app are **data**: a map of names to `{ method, pattern }` pairs, written once and bound to handlers separately. That one map is
what dispatch, URL generation, and middleware wiring all read, so a path exists in exactly one place.

The namespace is a curated re-export of the [`@remix-run/fetch-router`](https://github.com/remix-run/fetch-router) engine and the
[`@remix-run/route-pattern`](https://github.com/remix-run/route-pattern) URL helpers, plus forge's own `listRoutePaths` and `createMethodFilter`. Pattern syntax
and the resource helpers are upstream's to document.

```ts
import { createController, get, post, route, listRoutePaths } from "@y-core/forge/router";
```

---

## Getting started

Describe the routes, bind each name to a handler, then register the pair on the app.

```ts
import { createController, get, post, route } from "@y-core/forge/router";

const routes = route({
  home: get("/"),
  save: post("/api/save"),
  logs: get("/admin/logs"),
});

const controller = createController(routes, {
  actions: {
    home: homeHandler, // a bare handler
    save: { middleware: [requireSignedIn], handler: saveHandler }, // checks that need this route matched
    logs: { middleware: [adminAuth], handler: logsHandler },
  },
});

app.map(routes, controller); // `app` is a `Forge` from `@y-core/forge/app`
```

The binding is checked structurally: every route name needs exactly one action, and every action needs a route. A misspelled or forgotten handler
is therefore a type error, not a 404 you find in production. At dispatch the order is controller middleware, then action middleware, then the
handler.
[`ROUTING_AND_MIDDLEWARE.md`][ram-1c] §1c sets when global `app.use` middleware may be registered and which routes it wraps.

An action's `middleware` holds only the checks that need the route matched ([`ROUTING_AND_MIDDLEWARE.md`][ram-3c] §3c). A request-shape check
such as `requireFormContentType()` goes on a guard group's `shape` instead ([§3e][ram-3e]):

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { requireFormContentType } from "@y-core/forge/security";

import { csrfRing } from "./keys"; // the `APP_KEY` ring resolver, as the form README builds it

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false }, // without a policy the chain refuses every POST
  guards: [{ paths: ["/api/save"], shape: [requireFormContentType()] }],
});
```

Each of these ways to write a route definition produces the same `Route`:

```ts
import { get, Route, route } from "@y-core/forge/router";

const routes = route({
  home: get("/"), // verb helper: get, post, put, patch, del, options
  save: { method: "POST", pattern: "/api/save" }, // object literal
  health: new Route("ANY", "/health"), // explicit Route
  legacy: "/legacy/*path", // bare pattern — method ANY
});
```

For a handler in its own file, `createAction(routes.save, handler)` types the handler against its route, so `context.params` is inferred.
`createAction` returns the handler unchanged. For complete RESTful maps, upstream's `resource`, `resources` and `form` helpers are re-exported
here too.

---

## Grouping routes under a shared prefix

`route()` nests, and an optional first argument is a base pattern joined onto every pattern inside.

```ts
import { get, route } from "@y-core/forge/router";

const routes = route({
  home: get("/"),
  admin: route("/admin", {
    logs: get("/logs"), // → /admin/logs
    users: get("/users"), // → /admin/users
  }),
});

routes.admin.logs.href(); // "/admin/logs"
```

A nested name is addressed by its path through the map. The controller's `actions` object has the same shape. Prefer a base pattern to repeating
the prefix in each child: a renamed mount point then changes one line, and every `href` and `listRoutePaths` result follows it.

---

## Building a URL for a route

`href` builds the URL from the route's own pattern, so no path is written twice. The pattern's params are part of its type, so a forgotten
required param is a compile error and a wrong one throws.

```ts
import { get, route } from "@y-core/forge/router";

const routes = route({ user: get("/users/:id"), search: get("/search") });

routes.user.href({ id: "42" }); // "/users/42"
routes.search.href(undefined, { searchParams: { q: "a b&c" } }); // "/search?q=a+b%26c" — search values are encoded
```

`href` takes the params first and every other setting in an options object. The options object has the type `CreateHrefOptions`, and its
`searchParams` field has the type `CreateHrefSearchParams`, so a helper that builds either value can name its type. If `baseURL` is the URL of the
page that holds the link, a same-origin target comes back path-relative. Use this when the markup is rendered once and served under more than one
origin. If `baseURL` is not absolute, or no same-origin target can be resolved from it, `href` throws a `TypeError`.

For a pattern that is not part of a route map, `createHref` builds the URL on its own. `joinPatterns` applies the same join that `route()` applies
to a base pattern. Use it when you compute a mount point instead of declaring one.

```ts
import { createHref } from "@y-core/forge/router";

createHref("/search", undefined, { searchParams: { q: "a b&c" } }); // "/search?q=a+b%26c"
```

---

## Typing a helper from a route's params

A page or action built with `definePage` / `defineAction` names its route, so its own `c.params` is already typed
([`src/app/README.md`][app-readme]). When the page or action passes its context to a helper, the helper types that context with `RouteParams`,
read from the same route:

```ts
import type { AppContext } from "@y-core/forge/context";
import { get, post, route, type RouteParams } from "@y-core/forge/router";

export const routes = route({
  task: get("/tasks/:id"),
  completeTask: post("/tasks/:id/complete"),
  archive: get("/archive(/:year)"),
});

export function loadTask(c: AppContext<AppEnv, RouteParams<typeof routes.task>>) {
  return c.env.TASKS.get(c.params.id); // `id` is a string
}
```

`loadTask` takes the context of the `task` page and of the `completeTask` action alike, because both patterns capture the same params. A param
inside an optional segment may be absent, so `RouteParams<typeof routes.archive>` is `{ year: string | undefined }`. A helper shared by routes whose
params differ types its context on a route carrying only the params they share ([`ROUTING_AND_MIDDLEWARE.md`][ram-2e] §2e).

---

## Listing the paths a route map declares

`listRoutePaths` flattens the map into its declared path strings. It recurses into nested maps and keeps the declaration order. Use it to drive a
navigation menu, a sitemap or a middleware loop from the routes themselves, instead of from a second hand-written list.

```ts
import { createMethodFilter, listRoutePaths } from "@y-core/forge/router";

listRoutePaths(routes); // every declared path, in order
listRoutePaths(routes, { method: "POST" }); // paths that serve POST

for (const path of listRoutePaths(routes, { method: "POST" })) {
  app.use(path, createMethodFilter("POST", auditMutation));
}
```

**The filter answers "which paths serve this method?", not "which were declared with it".** A route declared `ANY` serves every method, so it shows
up under any concrete filter; `{ method: "ANY" }` is the one exception and selects only the routes declared `ANY`.

**`app.use` matches on path alone** — dispatch never consults the method — so a filtered list selects paths, not method-and-path pairs.
`createMethodFilter` closes the gap: it wraps a middleware so that it runs for the given method (or array of methods) and calls `next()` otherwise.
Without it, the loop above would run on every method those paths serve, `/health` on GET included. `createMethodFilter` reads `context.method`, the
same value dispatch matched on, so a method override is honored. On a forge app, `createMethodFilter("GET", …)` also covers `HEAD`, because
`Forge.fetch` serves a `HEAD` request as a `GET`, and a `"HEAD"` filter never runs there; on a router built with `createRouter`, `HEAD` stays
`HEAD`.

---

## Gotchas

**There is no `head` verb.** Declare the route with `get`: forge answers a `HEAD` request through it ([`ROUTING_AND_MIDDLEWARE.md`][ram-1d] §1d).
A `HEAD` branch inside a middleware is still correct.

**A method filter that matches nothing throws**, so a middleware loop is never attached to nothing without a signal. An unfiltered call never
throws, and neither does a route map with no routes in it.

**`href` and `createHref` throw `CreateHrefError`, not a `Result`.** Its `details` carries a discriminant (`missing-params`, `missing-hostname`,
`nameless-wildcard`, …) for a caller that wants to branch. A missing _required_ param is caught at compile time. The error is the runtime
backstop for values that were not statically known.

**A route pattern and a URL are both held to a budget, and both throw `MatcherResourceError`.** `app.map` and `app.use` throw it at registration
when a pattern exceeds forge's per-pattern ceiling; a URL that exhausts the match-work budget throws it during matching, where the error boundary
answers `500`. Its `details` carries the discriminant that tells the two apart, typed as `MatcherResourceErrorDetails`. Import it from
`@y-core/forge/router` to catch it. The budgets, and why the import goes through `router`, are [`ROUTING_AND_MIDDLEWARE.md`][ram-1f] §1f's.

**`createRouter` is exported, but you rarely call it.** `createApp` from [`src/app/README.md`][app-readme] builds and owns the router, including its
`defaultHandler` and matcher. Call `createRouter` only outside the forge app lifecycle. **A router you build yourself runs no CSRF verify,**
so `createCsrfMintStage` on it throws on every mutation unless you pass `verifiedInRoute: true` and call `verifyCsrfToken` in the route
([`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f).

---

## See also

- [`docs/ROUTING_AND_MIDDLEWARE.md`][ram] — the governing doctrine: routes as a map, controllers, registration order, and middleware composition
- [`src/app/README.md`][app-readme] — `createApp`, `app.map`, and the route-first `definePage` / `defineAction` that fill a controller's actions
- [`src/context/README.md`][context-readme] — what a handler reads off the context these routes dispatch to

[app-readme]: ../app/README.md
[context-readme]: ../context/README.md
[ram]: ../../docs/ROUTING_AND_MIDDLEWARE.md
[ram-1c]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1c-registering-routes-with-appmap
[ram-1d]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1d-no-head-verb-export
[ram-1f]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1f-matcher-resource-budgets
[ram-2e]: ../../docs/ROUTING_AND_MIDDLEWARE.md#2e-a-page-or-action-names-its-route
[ram-3c]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3c-route-middleware-array-ordering
[ram-3e]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder
[ram-3f]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once
