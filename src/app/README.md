---
title: App Bootstrap and Request Lifecycle
description: "Turns a route table, middleware and handlers into a single Workers fetch export, wrapped in a fail-closed error boundary."
audience: consumer
---

# `@y-core/forge/app`

Use this subpath to build a Worker's default export: config, middleware, routes, the page shell and the error boundary in one object.

```ts
import { applyMiddlewareChain, createApp, createHandlerFactory, createHealthCheck } from "@y-core/forge/app";
```

## Getting started

`createApp` returns a `Forge` whose `fetch` is the Workers module handler:

```ts
import { applyMiddlewareChain, createApp, type AssetsFetcher } from "@y-core/forge/app";
import { createConsoleChannel } from "@y-core/forge/logging";
import { nonceKey } from "@y-core/forge/security";
import type { KVNamespace } from "@y-core/forge/storage/kv";

import { appConfig } from "./config";
import { EnvSchema } from "./env.schema";
import { csrfRing } from "./keys"; // the `APP_KEY` ring resolver, as the form README builds it
import { registerRoutes } from "./register";

export type Bindings = { SITE_ORIGIN: string; TASKS: KVNamespace; ASSETS: AssetsFetcher };

export default createApp<Bindings>({
  config: appConfig,
  middleware: (app) =>
    applyMiddlewareChain(app, {
      logging: { channels: () => [createConsoleChannel()] },
      securityHeaders: { scriptSrc: ["'self'", nonceKey] },
      bindings: EnvSchema,
      csrf: { ring: csrfRing, subject: false },
    }),
  routes: registerRoutes,
  assets: true,
});
```

The hooks run as `middleware`, `routes`, `finalize`, then `assets`. The chain refuses every mutation with `403 no-policy` until you pass `csrf`, or
`csrf: false` if you verify posts another way.

## Building the app from env

`createWorkerModule` builds the app on the first request, for wiring that needs `env`. Spread it beside your other handlers:

```ts
import { createApp, createWorkerModule } from "@y-core/forge/app";
import { createConsoleChannel, createLogger } from "@y-core/forge/logging";

const build = (env: Bindings) => createApp<Bindings>({ config: appConfig, routes: (app) => registerSiteRoutes(app, env.SITE_ORIGIN) });

export default {
  ...createWorkerModule(build, { logger: () => createLogger("app", { channels: [createConsoleChannel()] }) }),
  scheduled: runNightlyCleanup,
};
```

`build` is synchronous. Without `logger`, a failed build logs to the console.

## Wiring the middleware chain

`applyMiddlewareChain` fixes the order, so you choose only which guards cover which paths:

```ts
import { applyMiddlewareChain, refuseAsProblem } from "@y-core/forge/app";
import { createHtmlResponse } from "@y-core/forge/http";
import { createConsoleChannel } from "@y-core/forge/logging";
import { isHxRequest } from "@y-core/forge/render/htmx";
import { nonceKey } from "@y-core/forge/security";
import { createSessionMiddleware } from "@y-core/forge/session";

applyMiddlewareChain<Bindings>(app, {
  trustCfHeaders: true, // behind Cloudflare only: every rateLimit keys by CF-Connecting-IP
  logging: { channels: (c) => [createConsoleChannel()] },
  securityHeaders: { scriptSrc: ["'self'", nonceKey] }, // the one required member
  bindings: EnvSchema,
  rateLimits: RATELIMITS, // generated beside EnvSchema by `forge cf gen env`
  session: createSessionMiddleware(storage, sessionCookie),
  csrf: { ring: csrfRing, subject: "session" }, // the app's one policy, bound to the session above
  onRefuse: (c, refusal) => (isHxRequest(c) ? asFragment(c, refusal) : createHtmlResponse(refusedPage(refusal.status), refusal.status)),
  globals: [{ middleware: navIdentity, exclude: ["/api/*"] }],
  guards: [
    {
      paths: ["/api/*"],
      origin: { allowedOrigins: (c) => [c.env.SITE_ORIGIN] },
      rateLimit: { binding: "RATE_LIMITER" }, // also a key of `rateLimits`
      onRefuse: refuseAsProblem(), // this group's refusals as problem+json
    },
    { paths: ["/admin/*"], exclude: ["/admin/health"], guards: [adminOnly] },
  ],
});
```

- `upgradeOrigin` lists the other origins a WebSocket may upgrade from, or `false` drops the check.
- `app.use("*" | "/admin/*" | [paths], handler)` adds middleware the chain has no field for; `"/*"` means `"*"`.
- `onRefuse` receives a `Refusal` carrying `guard`, `status` and `reason`. Log the reason; keep it out of the response. Which hook answers where you
  declare none is [`FORGE_ERRORS.md`](../../docs/FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard) §3e's.

`asFragment` above is an htmx-retargeting refusal panel:

```tsx
import { refuseAsFragment } from "@y-core/forge/app";

const asFragment = refuseAsFragment({ target: "#form-status", render: () => ({ message: "Try again.", panel: <p>Try again.</p> }) });
```

### Letting a feature slice bring its part of the chain

Each `MiddlewareContribution` in `contributions` lands its `bindings`, `session`, `globals` and `guards` after the options' own:

```ts
import type { MiddlewareContribution } from "@y-core/forge/app";
import { defineD1Binding } from "@y-core/forge/storage/db";

const db = defineD1Binding<Bindings>({ name: "DB" });
const databaseMiddleware: MiddlewareContribution<Bindings> = { bindings: [db.spec], formAction: ["https://pay.example.com"] };
// applyMiddlewareChain(app, { …, contributions: [databaseMiddleware] })
```

A contribution has no `csrf`; the root owns it. `sessionMaxAgeAtLeastMs`, `csrfCovers` and `formAction` are checked at registration.

## Registering routes

A route map names `{ method, pattern }` pairs, a controller binds them to handlers, and `app.map` registers both:

```ts
import { createHealthCheck, serveLiveness, type Forge } from "@y-core/forge/app";
import { createController, route } from "@y-core/forge/router";

export const routes = route({
  task: { method: "GET", pattern: "/tasks/:id" },
  addNote: { method: "POST", pattern: "/tasks/:id/notes" },
  health: { method: "GET", pattern: "/api/health" },
  healthDeep: { method: "GET", pattern: "/api/health/deep" },
});

export function registerRoutes(app: Forge<Bindings>): void {
  const controller = createController(routes, {
    actions: {
      task: taskPage,
      addNote: { middleware: [requireTaskMember], handler: addNote }, // only checks that need the route matched
      health: serveLiveness,
      healthDeep: createHealthCheck<Bindings>({ kv: (c) => Boolean(c.env.MY_KV) }, { access: monitorAccess }),
    },
  });
  app.map(routes, controller);
}
```

## Rendering a page

Bind the app's types once with `createHandlerFactory`, then name the route first; params and data types are inferred:

```tsx
import { createHandlerFactory } from "@y-core/forge/app";
import { renderPage } from "@y-core/forge/render/jsx";

export const { definePage, defineAction } = createHandlerFactory<Bindings, AppConfig>(); // in one shared module

export const taskPage = definePage(routes.task, {
  cache: { maxAge: 60 },
  loader: async (c, config) => ({ task: await c.env.TASKS.get(c.params.id), site: config.site.name }),
  view: (_c, _config, state) => renderPage(<Task task={state.data.task} site={state.data.site} />),
  onError: (err, c) => renderErrorPage(err, c),
});
```

- The loader or the view may return a `Response`, such as a redirect.
- `query: schema` validates the query string, and the loader receives its output as a third argument; `onQueryError` replaces the `400`.
- `cache` applies only to a response that states none. A `maxAge` covers a `2xx` that is no htmx redirect, so set `cache-control` on a redirect
  you want cached; `"no-store"` covers every status; `scope` defaults to `"private"`; `headers` overrides both.
- With a `schema` and an `action`, the view receives the action's result as `state.actionData` (`undefined` on a `GET`).

## Handling a form submission

`defineAction` reads, guards and validates the body, then answers with a fragment:

```ts
import { createFragmentResponse } from "@y-core/forge/http";
import { renderSuccess } from "@y-core/forge/render/htmx";
import { createFormMultilineText, createFormText, v } from "@y-core/forge/validation";

const ContactSchema = v.strictObject({
  name: v.pipe(createFormText(), v.minLength(1)),
  email: v.pipe(createFormText(), v.email()),
  message: v.pipe(createFormMultilineText(), v.minLength(10)),
});

export const contactAction = defineAction(routes.contact, {
  schema: ContactSchema,
  turnstile: { action: "contact" }, // optional: the widget's data-action
  handle: async (data, c, config) => {
    await sendEmail(config.email, data);
    return createFragmentResponse(renderSuccess("Thanks — we'll be in touch."));
  },
});
```

- Use `v.strictObject` and the `createFormText` family: the body arrives as submitted, so a bare `v.string()` accepts `" "`.
- `onValidationError`, `onBotDetected` and `onError` replace the default refusal fragments. Render no more than a field name
  ([`INPUT_VALIDATION.md`](../../docs/INPUT_VALIDATION.md#4b-guard-refusal-shape-and-its-residual-oracle) §4b).
- `turnstile` reads `TURNSTILE_SECRET_KEY`; `secretKey` and `verify` override it. No schema declares the token field.
- `rateLimit` takes `createRateLimiter`'s options, keyed per user or target with `c.params` resolved. Put an address-keyed limit on a guard group.

## Wrapping pages in a document shell

One shell renders every page, forge's own included:

```tsx
import { createApp, mergeMeta, renderMetaTags } from "@y-core/forge/app";
import { getNonce } from "@y-core/forge/security";

const SITE_META = { title: "Acme", og: { type: "website", image: "https://cdn.acme.com/og.png" } } as const;

createApp<Bindings>({
  shell: (c, content, slot) => (
    <html lang='en'>
      <head>
        {renderMetaTags(mergeMeta(SITE_META, slot.meta), { nonce: getNonce(c) })}
        <link rel='stylesheet' href={assets.path("css/main.css")} />
      </head>
      <body>{content}</body>
    </html>
  ),
});
```

`createPageShell({ stylesheet, script, lang, colorScheme, theme })` is the built-in shell; `theme`, such as `resolveThemeHint` from
`@y-core/forge/auth/web`, wins over `colorScheme: "system"`. `slot.mount` is an open string, so branch on it with a default arm. Render your own
page through the shell:

```tsx
import { renderShell } from "@y-core/forge/app";

export const homePage = definePage(routes.home, {
  view: (c, _config, state) => renderShell(c, <HomeView data={state.data} />, { mount: "app", page: "home", meta: { title: "Home" } }),
});
```

## Serving static files and unmatched URLs

`assets: true` registers the `ASSETS` catch-all last; `applyAssets(app, pattern?)` registers it by hand, and a more specific route still wins:

```tsx
import { applyAssets, createApp } from "@y-core/forge/app";
import { renderPage } from "@y-core/forge/render/jsx";

const app = createApp<Bindings>({ notFound: (c) => renderPage(<NotFound />), methodMismatch: "advertise" });
applyAssets(app, "/static/*");
```

`notFound` answers every unmatched URL and every method mismatch. `methodMismatch: "advertise"` answers a mismatch `405` with `Allow` instead,
outside the paths an asset route covers ([`ROUTING_AND_MIDDLEWARE.md`](../../docs/ROUTING_AND_MIDDLEWARE.md) §1e).

## Serving the app under a subpath

Strip the prefix in the Worker's `fetch` export, never in middleware, where `context.url` is read-only:

```ts
const PREFIX = "/app";

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === PREFIX || url.pathname.startsWith(`${PREFIX}/`)) url.pathname = url.pathname.slice(PREFIX.length) || "/";
    return app.fetch(new Request(url, request), env, ctx);
  },
};
```

## Reporting whether the app is healthy

Map `serveLiveness` publicly and `createHealthCheck` behind `access`, as `registerRoutes` shows. A check that throws or outlasts `timeoutMs` is
`false`, and any `false` answers `503`; [`health.ts`](./health.ts) holds the defaults. For an uptime monitor, admit a secret header:

```ts
import { createSharedSecretCheck } from "@y-core/forge/security";

export const monitorAccess = createSharedSecretCheck<Bindings>("x-health-secret", (env) => keys.get(env).healthSecret);
```

- A check reads bindings from `c`, never the request: the result is shared across requests in a window.
- `access: "allow-unauthenticated"` is safe only while every hostname serving the Worker sits behind Cloudflare Access.
- A cron-triggered self-check carries no `CF-Connecting-IP`, so keep the deep path out of address-keyed rate limits.
- `createHealthChecks([sliceChecks, …]).handler({ access })` collects checks from feature slices.

## Closing the app for maintenance

During a risky upgrade, keep the landing page and static files up while every other route answers `503`. The switch is the Worker secret
`MAINTENANCE_MODE`. Declare it with your other secrets ([`src/config/README.md`](../config/README.md#declaring-your-secrets)), then run
`forge cf sync --commit` to list it in `wrangler.jsonc`
([`src/tooling/cf/README.md`](../tooling/cf/README.md#keeping-secretsrequired-in-step-with-the-declaration)) and `forge cf gen env` to type it on
`Env`:

```ts
// src/app/secrets.ts
import { MAINTENANCE_SECRET } from "@y-core/forge/app";
import { defineSecrets } from "@y-core/forge/config";

export const secrets = defineSecrets({
  MAINTENANCE_MODE: MAINTENANCE_SECRET,
  // …your other secrets
});
```

Then list what stays open in the chain:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createHtmlResponse } from "@y-core/forge/http";
import { nonceKey } from "@y-core/forge/security";

applyMiddlewareChain<Bindings>(app, {
  securityHeaders: { scriptSrc: ["'self'", nonceKey] },
  // …the rest of the chain
  maintenance: {
    open: ["/", "/robots.txt", "/api/health"],
    onRefuse: (_c, refusal) => createHtmlResponse(maintenancePage(), refusal.status), // optional: your own page
  },
});
```

- `open` admits `GET` and `HEAD` only, so a form on the landing page answers `503` too.
- The route that `applyAssets` or `assets: true` maps is open already. Your own `*` handler, or `serveAssets` mapped by hand, is closed.
- Pass `refusal.status` in `onRefuse`: the page is sent with whatever status you give it.
- `onRefuse` runs before `bindings` and `session`, so read neither. Without one, the chain's own `onRefuse` answers, under the same limit.
- An open page that throws or answers `500`, as when its table is mid-migration, becomes the maintenance `503`, and the error is logged.
- An app config that does not resolve, as when a new variable is missing, closes the open pages too: each answers the default `503` text, as does an
  `onRefuse` that throws.
- A `build` that throws under `createWorkerModule` answers that `503` on every path, and the error is logged.
- `Retry-After` counts down to the end you give `--until`, else it is `retryAfterSeconds`, 600 by default.

To try it locally, `wrangler.jsonc` needs an `env.dev` block. Run `forge cf secret set MAINTENANCE_MODE`, enter `on` and
restart `forge cf dev`. To reopen, remove the key from `.forge/secrets/provided.json` and restart it again.

### Stopping scheduled and queued work

The chain sees requests only. Check `isUnderMaintenance` in a cron handler, a Durable Object alarm and a service entrypoint:

```ts
import { createWorkerModule, isUnderMaintenance } from "@y-core/forge/app";

export default {
  ...createWorkerModule(build),
  async scheduled(_controller: ScheduledController, env: Bindings) {
    if (isUnderMaintenance(env)) return; // this run is skipped, not postponed
    await runNightlyCleanup(env);
  },
};
```

Do not return early from a queue consumer, because that acknowledges the batch and loses its messages. Run
`wrangler queues pause-delivery <queue>` before the upgrade and `resume-delivery` after it.

### Upgrading behind the maintenance page

Run the `forge cf maintenance` commands on the host ([`src/tooling/cf/README.md`](../tooling/cf/README.md#putting-a-deployed-app-under-maintenance)):

1. Test the upgrade on a preview. No operator can bypass a closed route, so you cannot test it in production before you reopen.
2. Release the `maintenance` option on its own, before the upgrade. A deployed version without it ignores the switch.
3. Run `forge cf maintenance on --env X`.
4. Confirm that `curl -I` on a closed route answers `503`, then let requests already in flight finish.
5. Deploy the upgrade and its migrations. The switch stays on through each deploy.
6. Check the landing page, and run `forge cf secret status --env X`.
7. Run `forge cf maintenance off --env X`, then smoke-test the routes that were closed.

Before you start, plan for these:

- **A rollback restores the switch as the older version had it.** Run `forge cf maintenance status --env X` after one: it can reopen the app
  mid-upgrade, or close it again.
- **`on` and `off` are refused while an uploaded version is not deployed, or a gradual rollout is unfinished.** Hold `forge cf upload` previews of
  the same Worker until you have reopened, or `off` waits on a production deploy.
- **An open page still runs the rest of the chain**, session and `globals` included, so a store the upgrade breaks takes the page down with it.
- **Keep it to a day or two at most, and keep `/robots.txt` in `open`**, as Google's guide to
  [pausing a business online](https://developers.google.com/search/docs/crawling-indexing/pause-online-business) advises.

## Letting feature slices contribute

`createContributionSlots` gives the app named, ordered lists that slices fill:

```ts
import { createContributionSlots } from "@y-core/forge/app";

export const slots = createContributionSlots<{ home: HomeSection }>([contactSlots, notebookSlots]); // each slice exports { home: [...] }
const sections = slots.contributions("home");
```

## Validating bindings before anything reads them

Pass the generated schema as the chain's `bindings`; `validateEnv(env, schema)` from [`@y-core/forge/context`](../context/README.md) does the same
outside a request. Generate the schema with `forge cf gen env` ([`src/tooling/cf/README.md`](../tooling/cf/README.md)).

## Replacing the 500 page

```ts
import { createApp, createErrorPage } from "@y-core/forge/app";

export default createApp<Bindings>({ onError: createErrorPage<Bindings>({ stylesheetHref: () => assets.path("css/main.css"), homeHref: "/" }) });
```

It shows the thrown message only in an armed Worker. Add `@import "@y-core/forge/app/sources.css";` to your stylesheet to style it.

## Testing a request through the whole chain

`app.request(path, init?, env?)` runs every middleware and awaits `waitUntil` work:

```ts
const res = await app.request("/api/contact", { method: "POST", body: new URLSearchParams({ _csrf: token, name: "Jane" }) }, MINIMUM_ENV);
```

## Gotchas

- A `HEAD` request reaches your handler as a `GET`; forge strips the body.
- A tokenless mutation on a CSRF-covered path answers `403` before routing, so expect `403`, not `404`, in tests.
- Register everything before the first request; a later `app.use` throws.

## See also

- [`docs/ROUTING_AND_MIDDLEWARE.md`](../../docs/ROUTING_AND_MIDDLEWARE.md) — the route map, the chain, the handler factory and the shell
