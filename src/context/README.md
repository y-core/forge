---
title: Per-Request Context Accessors
description: "Reading Workers env and executionCtx off a request context, carrying your own values between middleware and handlers, and checking bindings."
audience: consumer
---

# `@y-core/forge/context`

Read the Workers state forge puts on a request context, carry your own values between middleware and handlers, and check bindings. It runs
only inside the Worker.

```ts
import { createContextVar, getAppContext, type AppContext } from "@y-core/forge/context";
```

## Getting started

`getAppContext` narrows the context a handler is handed to an `AppContext`, with `env` typed from your bindings:

```ts
import { getAppContext, type RequestContext } from "@y-core/forge/context";

interface Bindings {
  SITE_ORIGIN: string;
}

async function handler(context: RequestContext) {
  const c = getAppContext<Bindings>(context);
  c.executionCtx.waitUntil(auditLog(c.request)); // work that outlives the response
  return new Response(`${c.env.SITE_ORIGIN}${c.url.pathname}`);
}
```

Off `c`, read the Web API `request`, `c.env` and `c.config`, the config `createApp` resolved. Build the response with the
[`@y-core/forge/http`][http-readme] helpers, and read a form body with `parseFormData(c)` from [`@y-core/forge/form`][form-readme].

## Carrying a value from middleware to a handler

`createContextVar` mints one accessor for a slot. Export the accessor, never the key:

```ts
import { createContextVar } from "@y-core/forge/context";

export const userCtx = createContextVar<User>("user");

userCtx.set(context, user); // in the auth middleware
const signedInUser = userCtx.get(context, "Authentication middleware must run first"); // throws when unset
const maybeUser = userCtx.getOptional(context); // undefined when unset
```

Use `get` where an earlier middleware guarantees the value, and `getOptional` where "nobody set this" is a state you handle. Where a forge
namespace exports an accessor, such as `requestIdCtx` from `security`, read that one.

## Reading which route a request matched

`matchedRoutePattern` holds the matched pattern, such as `"/orders/:id"`, for a metric label that carries no ids. Read it in an `app.use`
middleware with `matchedRoutePattern.getOptional(context)`, which answers `undefined` on a 404 or a 405.

## Refusing to serve a request against a broken binding

`validateBindings` builds a middleware that checks `env` against a schema, and `createBindingSetSchema` writes that schema for a set of bindings:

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

Mark a binding `optional` only when the code runs without it, never when it is security-critical ([`STORAGE_BINDINGS.md`][sb-5b] §5b).
Outside a request, `validateEnv(env, schema)` runs the same check once and returns the typed env.

## Answering a refusal from your own guard

A guard of your own answers through the hook the chain declared on `refuseHookCtx`, and keeps its own answer for when the hook declines:

```ts
import { getAppContext, type Middleware, type Refusal, refuseHookCtx } from "@y-core/forge/context";

const requireStaff: Middleware = async (context, next) => {
  if (isStaff(context)) return next();
  const refusal: Refusal = { guard: "admin", status: 403 };
  const answer = await refuseHookCtx.getOptional(context)?.(getAppContext(context), refusal);
  return answer ?? new Response("Forbidden", { status: 403 });
};
```

## Building a value once per env

`memoizePerEnv(compute)` computes a value once per `env` object and shares it with every request under that `env`:

```ts
import { memoizePerEnv } from "@y-core/forge/context";

const resolveCatalog = memoizePerEnv((env: Env) => buildCatalog(env.CATALOG_JSON));

const catalog = await resolveCatalog(c); // inside a handler
```

## Gotchas

- If a unit test hands a handler a bare `RequestContext`, `getAppContext` throws. Build it with `createTestContext` from
  [`src/testing/README.md`][testing-readme].
- If the request that started `compute` is canceled, later requests under that `env` wait up to ten seconds from its start, then compute again.
- If `compute` needs the request, it does not belong in `memoizePerEnv`: the value is shared by every later request.

## See also

- [`docs/STORAGE_BINDINGS.md`][sb-4b] §4b — where the binding middleware is registered
- [`src/app/README.md`][app-readme] — `createApp`, which injects the state `getAppContext` reads

[app-readme]: ../app/README.md
[form-readme]: ../form/README.md
[http-readme]: ../http/README.md
[sb-4b]: ../../docs/STORAGE_BINDINGS.md#4b-registering-binding-checks
[sb-5b]: ../../docs/STORAGE_BINDINGS.md#5b-never-degrade-security
[testing-readme]: ../testing/README.md
