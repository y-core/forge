---
title: Per-Request Context Accessors
description: "Reading Workers env and executionCtx off a request context, carrying your own values between middleware and handlers, and checking bindings."
audience: consumer
---

# `@y-core/forge/context`

Every handler and middleware in a forge app is handed a `RequestContext` from `@remix-run/fetch-router` — a thin object around the request, with a
stringly-keyed store hanging off it. This namespace is how you read the Workers state forge put on it, and how you put your own values there without
inventing keys.

```ts
import { createContextVar, getAppContext, type AppContext } from "@y-core/forge/context";
```

It runs only where a request does: inside the Worker, never in browser code.

---

## Getting started

`getAppContext` narrows the context you were handed to an `AppContext`, which is the same object plus typed `env`, `executionCtx` and `config`. Pass
your bindings interface as the type argument, and `c.env` is typed from it.

```ts
import { getAppContext } from "@y-core/forge/context";
import type { RequestContext } from "@y-core/forge/context";
import type { KVNamespace } from "@y-core/forge/storage/kv";

interface Bindings {
  SITE_ORIGIN: string;
  SESSIONS: KVNamespace;
}

async function handler(context: RequestContext) {
  const c = getAppContext<Bindings>(context);

  c.env.SITE_ORIGIN; // typed binding
  c.executionCtx.waitUntil(auditLog(c.request)); // work that outlives the response
  c.config; // the app config `createApp` resolved
  return new Response(c.url.pathname);
}
```

The call is an assertion as much as a cast: it throws if forge never injected per-request state. [`ROUTING_AND_MIDDLEWARE.md`][ram-5d] §5d says
what else to read off `c`, and that a response is built with the `http` helpers rather than by hand.

---

## Carrying a value from middleware to a handler

Authentication resolves a user; a handler downstream needs it. `createContextVar` mints one accessor that owns both ends of that slot, so no caller
has to remember a string.

```ts
import { createContextVar } from "@y-core/forge/context";

export const userCtx = createContextVar<User>("user");

// in the auth middleware
userCtx.set(context, user);

// in a handler that requires it
const signedInUser = userCtx.get(context, "Authentication middleware must run first");

// in a handler that renders differently when signed out
const maybeUser = userCtx.getOptional(context);
```

**Choosing between `get` and `getOptional` is choosing what absence means.** `get` treats an unset slot as a bug and throws, so use it where an
earlier middleware was supposed to guarantee the value; the optional message argument is what the next developer will read when it did not run.
`getOptional` treats absence as an answer and returns `undefined`. Use it whenever "nobody set this" is a state your code handles.

Export the accessor rather than the key, because [`ROUTING_AND_MIDDLEWARE.md`][ram-5d] §5d has every read and write of a slot go through its
accessor. Forge namespaces export theirs — `requestIdCtx` from `security`, `csrfMinterCtx` from `form` — and [§4a][ram-4a] has you use one of those
instead of minting your own. `createContextKey<T>()` is re-exported for the rare middleware that holds the raw key itself.

---

## Reading which route a request matched

`matchedRoutePattern` holds the pattern source of the route that serves a request — `"/orders/:id"`, not the `/orders/8c1e…` in the URL — for a
metric label or a log field that carries no ids.

```ts
import { matchedRoutePattern } from "@y-core/forge/context";

app.use("*", async (context, next) => {
  const res = await next();
  const pattern = matchedRoutePattern.getOptional(context) ?? "unmatched";
  // record `pattern` against res.status
  return res;
});
```

**Read it before or after `next()` in an `app.use` middleware.** Forge resolves the route before the first `app.use` middleware runs, so a guard
that refuses the request still sees the pattern of the route it refused. It stays unset when no route matches the URL and method — a 404 or a 405 —
so read it with `getOptional`. `createRequestLogger` already records it as `routePattern` ([`src/logging/README.md`][logging-readme]).

---

## Refusing to serve a request against a broken binding

`validateBindings` builds a middleware that checks `env` against a valibot schema on the first request and again whenever the env reference changes,
throwing if the shape is wrong. `createBindingSchema` writes that schema for one binding, `createBindingSetSchema` for a whole set in one pass.

```ts
import { createBindingSetSchema, validateBindings } from "@y-core/forge/context";

app.use(
  "*",
  validateBindings(
    createBindingSetSchema([
      { name: "DB", methods: ["prepare"], label: "a D1 database binding" },
      { name: "LOGS_KV", methods: ["get", "put"], label: "a KV namespace binding", optional: true },
    ]),
  ),
);
```

`methods` is what makes it a **shape** check: the check fails unless the named binding carries every method listed. A string where a KV
namespace belongs fails even though the key is present. `label` completes the failure message —
`Invalid environment: LOGS_KV: must be a KV namespace binding`.

**`optional: true` relaxes presence and never shape.** Mark a binding optional when the code is written to run without it — a log channel, a rate
limiter — and never when it is security-critical ([`STORAGE_BINDINGS.md`][sb-5b] §5b). [§4b][sb-4b] of that document says where the middleware is
registered. The storage namespaces' `validateKVBinding`, `validateD1Binding` and `validateR2Binding` are thin wrappers over `validateBindings`.

Outside a request — a script, a test, a bootstrap path where you already hold the raw env — `validateEnv(env, schema)` runs the same check once and
returns the typed env.

---

## Answering a refusal from your own guard

A guard of your own can answer through the hook the chain declared, so its refusal takes the same medium as forge's guards. When
`applyMiddlewareChain` is given an `onRefuse`, it publishes the hook on `refuseHookCtx` for every request
([`src/app/README.md`][app-readme]). Read it with `getOptional`, and keep your own answer for a chain that declared none:

```ts
import { getAppContext, type Middleware, type Refusal, refuseHookCtx } from "@y-core/forge/context";

const requireStaff: Middleware = async (context, next) => {
  if (isStaff(context)) return next();
  const refusal: Refusal = { guard: "admin", status: 403 };
  const answer = await refuseHookCtx.getOptional(context)?.(getAppContext(context), refusal);
  return answer ?? new Response("Forbidden", { status: 403 });
};
```

The hook may decline with `undefined`, so the fallback answer is not optional.

---

## Building a value once per env

`memoizePerEnv(compute)` turns `(env) => T` into `(c) => Promise<T>` that computes once for each `env` object. Every request that one Worker
isolate serves shares that object. Calls racing on a cold `env` share one computation. The cache does not keep a rejection, so the next request
retries it.

```ts
import { memoizePerEnv } from "@y-core/forge/context";

const resolveCatalog = memoizePerEnv((env: Env) => buildCatalog(env.CATALOG_JSON));

// inside a handler
const catalog = await resolveCatalog(c);
```

**`compute` is handed the `env` and nothing else.** The value is shared by every later request under that `env`, and the signature hands
`compute` no request, so no request's host, session or headers can reach the cache. `createKeyRingResolver`, `createWebhookSigningResolver` and a
`createCors` origins resolver are built on it.

---

## Gotchas

**`getAppContext` throws outside the forge request chain.** The message names `provideRequestState`, which is what a unit test calling a handler
with a hand-built `RequestContext` is missing — use `createTestContext` from [`src/testing/README.md`][testing-readme] instead. An empty
bindings object counts as present, so a context built with `{}` satisfies the assertion.

**A binding failure is a throw, not a `Result`** ([`FORGE_ERRORS.md`][fe-5e] §5e). The message carries the field and the reason, never the
rejected value.

---

## See also

- [`docs/ROUTING_AND_MIDDLEWARE.md`][ram-4] §4 — why this is a public subpath, and what it is the canonical home of
- [`docs/STORAGE_BINDINGS.md`][sb] — the resolve-then-validate pattern the storage namespaces build on `validateBindings`
- [`src/app/README.md`][app-readme] — `createApp`, which injects the per-request state `getAppContext` asserts on, and where the binding middleware
  sits in the global chain
- [`src/config/README.md`][config-readme] — the typed config that arrives on `c.config`
- [`src/testing/README.md`][testing-readme] — `createTestContext`, which builds a context carrying the state `getAppContext` requires

[app-readme]: ../app/README.md
[config-readme]: ../config/README.md
[fe-5e]: ../../docs/FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[logging-readme]: ../logging/README.md
[ram-4]: ../../docs/ROUTING_AND_MIDDLEWARE.md#4-context-is-a-public-subpath
[ram-4a]: ../../docs/ROUTING_AND_MIDDLEWARE.md#4a-createcontextvar-typed-accessor
[ram-5d]: ../../docs/ROUTING_AND_MIDDLEWARE.md#5d-the-appcontext-surface
[sb]: ../../docs/STORAGE_BINDINGS.md
[sb-4b]: ../../docs/STORAGE_BINDINGS.md#4b-registering-binding-checks
[sb-5b]: ../../docs/STORAGE_BINDINGS.md#5b-never-degrade-security
[testing-readme]: ../testing/README.md
