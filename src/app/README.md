---
title: App Bootstrap and Request Lifecycle
description: "Turns a route table, middleware and handlers into a single Workers fetch export, wrapped in a fail-closed error boundary."
audience: consumer
---

# `@y-core/forge/app`

Workers takes a Worker's default export as one object with a `fetch` method. Everything a request needs is reached from inside that object:
bindings, config, middleware, routing, a document to render into, and an answer for anything that throws. This namespace is that object.

This README is for a developer who writes a Worker's entry point, a route handler, or the document every page renders into.

```ts
import { applyMiddlewareChain, createApp, createHandlerFactory, createHealthCheck } from "@y-core/forge/app";
```

---

## Getting started

`createApp` returns a `Forge` instance whose `fetch` **is** the Workers module handler, so the whole entry point is one expression and an
`export default`.

```ts
import { applyMiddlewareChain, createApp, type AssetsFetcher } from "@y-core/forge/app";
import { createConsoleChannel } from "@y-core/forge/logging";
import { nonceKey } from "@y-core/forge/security";

import type { KVNamespace } from "@y-core/forge/storage/kv";

import { appConfig } from "./config";
import { EnvSchema } from "./env.schema";
import { csrfRing } from "./keys"; // the `APP_KEY` ring resolver, as the form README builds it
import { registerRoutes } from "./register";

export interface Bindings {
  SITE_ORIGIN: string;
  TASKS: KVNamespace;
  ASSETS: AssetsFetcher;
}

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

What that expression settles:

- **The wiring hooks run in a fixed order** — `middleware`, `routes`, `finalize`, then `assets` — whatever order you wrote the fields in. The
  router answers the most specific pattern, so no route depends on that order. It settles one tie: a `*` route of your own, in `routes` or
  `finalize`, wins over the asset catch-all. `finalize` is for late registrations, such as a route only a development build registers.
- **`Bindings` types `c.env` everywhere downstream**, in middleware, loaders, views and handlers alike.
- **The chain refuses every mutation until it has a `csrf` policy**, so the example passes one (the [`@y-core/forge/form`][form-readme] README
  builds it). An app that verifies its posts another way passes `csrf: false`. Without either, each mutation is refused with a `403` whose
  reason is `no-policy` ([`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f).
- **`config` is resolved once per request** and reaches handlers as their `config` argument, and the context as `c.config`. Pass a store built with
  `createConfig` from [`@y-core/forge/config`][config-readme].

Everything is optional: `createApp()` with no arguments is a valid app. Wiring by hand stays supported for a layout the hooks cannot express:
`createApp()`, then `app.use`, `app.map` and `applyAssets`. The rest of this document shows that form piecemeal.

---

## Wiring the middleware chain

`applyMiddlewareChain` encodes the global middleware order once, so the choice you are making is **which guards cover which paths**, not what runs
when.

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createConsoleChannel } from "@y-core/forge/logging";
import { nonceKey } from "@y-core/forge/security";
import { createSessionMiddleware } from "@y-core/forge/session";

applyMiddlewareChain<Bindings>(app, {
  requestId: true, // on unless you set it false — the id the 500 page quotes
  trustCfHeaders: true, // behind Cloudflare only: every rateLimit keys by CF-Connecting-IP; a group's throws at registration without it
  logging: { channels: (c) => [createConsoleChannel()] },
  securityHeaders: { scriptSrc: ["'self'", nonceKey] }, // the one required member
  bindings: EnvSchema,
  rateLimits: RATELIMITS, // generated beside EnvSchema by `forge cf gen env`
  session: createSessionMiddleware(storage, sessionCookie),
  csrf: { ring: csrfRing, subject: "session" }, // the app's one policy, bound to the session above
  guards: [
    {
      paths: ["/api/*"],
      origin: { allowedOrigins: (c) => [c.env.SITE_ORIGIN] },
      rateLimit: { binding: "RATE_LIMITER" },
    },
  ],
});
```

**A group's `rateLimit` names a binding that is declared in two places.** The first is `bindings`, as required or optional, or a contribution's
binding specs. The second is a key of `rateLimits`. Pass an array to stack limits, which run in order, and `methods` to count only some methods.
What throws at registration and how a limit refuses are the guard policy table's ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e).

**`session` takes only the `SessionMiddleware` that `createAnonymousSession` or `createSessionMiddleware` returns**, and a request it leaves without
a session throws. `subject: "session"` binds every CSRF token to that session's id, and a chain given it with no session slot throws at
registration ([`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h).

The encoded chain, the guard-major grouping that keeps one rate limiter per group, and the global-before-route-level rule are
[`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e's and [§3a][ram-3a]'s; why the nonce provider leads the chain is [§3d][ram-3d]'s.

**Every WebSocket upgrade is checked against the request's own origin**, whichever group covers its route. Pass `upgradeOrigin` the other origins
a socket serves, as an array or `(c) => string[]`, or `false` to drop the check ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e).

**`app.use` is the direct form**, for middleware the chain has no field for. `"*"` matches every request, `"/admin/*"` matches `/admin` and
everything beneath it, and an array of paths registers each handler **once**, matching any of them.

```ts
import { createRequestIdMiddleware } from "@y-core/forge/security";

app.use("*", createRequestIdMiddleware());
app.use(["/admin/*", "/internal/*"], adminOnly);
```

Those two are the only wildcard forms, and `use` throws at registration on any other — `"/admin*"` included — and on an empty array.

**`exclude` carves a subtree out of a guard group, or out of one global**, so the middleware does not test the path itself:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false },
  globals: [{ middleware: navIdentity, exclude: ["/api/*"] }],
  guards: [{ paths: ["/admin/*"], exclude: ["/admin/health"], guards: [adminOnly] }],
});
```

Which groups verify the CSRF token, and in what order, is the guard policy table's ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e).

**`onRefuse` answers every guard's refusal in one place.** Declared on the chain, it receives the request and a `Refusal`. The `Refusal` is narrowed
by `guard` (`csrf`, `origin`, `rate-limit`, `admin` or `auth`) and carries a `status` and, for the operator, a `reason`. A group's own `onRefuse`
answers that group's origin check, rate limit and CSRF verify instead. Which hook answers where none is declared is the same table's.

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createHtmlResponse, createJsonResponse } from "@y-core/forge/http";

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false },
  onRefuse: (_c, refusal) => createHtmlResponse(refusedPage(refusal.status), refusal.status),
  guards: [
    {
      paths: ["/api/*"],
      origin: { allowedOrigins: ["https://example.com"] },
      onRefuse: (_c, refusal) => createJsonResponse({ status: refusal.status }, refusal.status),
    },
  ],
});
```

The hook picks the representation, never the outcome: it has no `next`. Read `refusal.reason` to choose the answer and to log it;
[`FORGE_ERRORS.md`][fe-3e] §3e says why it stays out of the response.

**forge ships one hook per medium.** `refuseAsProblem()` answers problem+json for a JSON client. `refuseAsFragment({ target, swap, render })`
answers an announced panel, and under htmx it retargets that panel, because the request's own target is the form it submitted
([`FORGE_ERRORS.md`][fe-3e] §3e). A hook may branch on `isHxRequest` to pick between a fragment and a page, and the request is refused either way:

```tsx
import { applyMiddlewareChain, refuseAsFragment, refuseAsProblem, type RefusalPanel } from "@y-core/forge/app";
import type { Refusal } from "@y-core/forge/context";
import { createHtmlResponse } from "@y-core/forge/http";
import { isHxRequest } from "@y-core/forge/render/htmx";

const panelFor = (refusal: Refusal): RefusalPanel => {
  const message = refusal.status === 429 ? "Too many attempts. Wait a minute and try again." : "That did not go through. Reload and try again.";
  return { message, panel: <p>{message}</p> };
};
const asFragment = refuseAsFragment({ target: "#form-status", render: (_c, refusal) => panelFor(refusal) });

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false },
  onRefuse: (c, refusal) => (isHxRequest(c) ? asFragment(c, refusal) : createHtmlResponse(refusedPage(refusal.status), refusal.status)),
  guards: [{ paths: ["/api/*"], origin: { allowedOrigins: ["https://example.com"] }, onRefuse: refuseAsProblem() }],
});
```

An HTML `4xx` swaps under forge's client runtime; an app without it configures htmx's `responseHandling` to swap one. Neither helper writes the
reason to the client.

**`contributions` lets each feature slice bring its own part of the chain** without the entry point importing what is inside it. Each
`MiddlewareContribution` may carry `bindings`, a `session`, `globals` and `guards`; each lands in the slot of the same name, after the
options' own entries, in array order. It may also carry `sessionMaxAgeAtLeastMs`, the shortest session cookie it serves under, and
`csrfCovers`, a sample URL for each route it mints a CSRF token on. A `MiddlewareGuardGroup` may carry `csrfCovers` too, so the covers stay
with a group spread into another contribution.

```ts
import { applyMiddlewareChain, type MiddlewareContribution } from "@y-core/forge/app";
import { createSessionMiddleware } from "@y-core/forge/session";
import { defineD1Binding } from "@y-core/forge/storage/db";

const db = defineD1Binding<Bindings>({ name: "DB" });
const databaseMiddleware: MiddlewareContribution<Bindings> = { bindings: [db.spec] };
const authMiddleware: MiddlewareContribution<Bindings> = {
  session: createSessionMiddleware(storage, sessionCookie),
};

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: "session" }, // the app's policy, written at the root
  contributions: [databaseMiddleware, authMiddleware],
});
```

**Write the CSRF policy at the root.** The app root owns it ([`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h); a contribution has no `csrf`, and one
that carries it anyway throws at registration. A slice contributes its bindings as `BindingSpec`s, as `databaseMiddleware` does; the options'
own `bindings`, shown in the chain above, is one schema for an app that has no slices.

**A session cookie shorter than a contribution needs throws at registration.** The chain compares the largest `sessionMaxAgeAtLeastMs` with
the session slot's `maxAge`, and names both where the cookie is shorter or sets none. `createAuthGuards` contributes the auth session's absolute
lifetime this way ([`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h).

**A CSRF policy that leaves a contribution's or a guard group's `csrfCovers` uncovered throws at registration.** A URL is uncovered when the
chain has no `csrf`, when the policy's `paths` miss the URL, or when an `exclude` entry matches it. The error names the URL and the
contribution or group that lists it. Every group `createAuthGuards` returns carries every auth route this way, and `defineApproval`'s
contribution carries the approval prompt.

**A contribution declares where its forms may end with `formAction`.** Each entry is a serialized https origin that a form, or the redirects
after it, may end on, such as the auth host a sign-out goes to. The chain merges every contribution's origins into `securityHeaders` before
`createSecurityHeaders` builds it, into the Report-Only policy too when you state one, and duplicates collapse into one entry.
`createAuthRelyingGuards` declares the auth host this way. An entry that is not a serialized https origin throws at registration
([`SECURITY_HARDENING.md`][sh-2h] §2h).

```ts
import type { MiddlewareContribution } from "@y-core/forge/app";

const paymentsMiddleware: MiddlewareContribution<Bindings> = { formAction: ["https://pay.example.com"] };
```

The chain takes one session, so a second one throws at registration, the options' own `session` included. A binding name contributed twice throws
too. That check cannot see inside `bindings`, which is an opaque schema, so a binding named in both is validated by both. A throw registers nothing.

---

## Registering routes

Routes are data: a map of names to `{ method, pattern }`, a controller binding those names to handlers, and one `app.map` call. The route map holds
no handlers — why, and what registration order against `app.use` means, are [`ROUTING_AND_MIDDLEWARE.md`][ram-1a] §1a's and [§1c][ram-1c]'s.

```ts
// routes.ts
import { route } from "@y-core/forge/router";

export const routes = route({
  task: { method: "GET", pattern: "/tasks/:id" },
  addNote: { method: "POST", pattern: "/tasks/:id/notes" },
  contact: { method: "POST", pattern: "/api/contact" },
  health: { method: "GET", pattern: "/api/health" },
  healthDeep: { method: "GET", pattern: "/api/health/deep" },
});

// register.ts
import type { Forge } from "@y-core/forge/app";
import { createHealthCheck, serveLiveness } from "@y-core/forge/app";
import { createController } from "@y-core/forge/router";

import { addNote, contactAction, requireTaskMember, taskPage } from "./controllers";
import { monitorAccess } from "./health";

export function registerRoutes(app: Forge<Bindings>): void {
  const controller = createController(routes, {
    actions: {
      task: taskPage, // a bare handler
      addNote: { middleware: [requireTaskMember], handler: addNote }, // a check that reads c.params, so it needs the route matched
      contact: contactAction,
      health: serveLiveness,
      healthDeep: createHealthCheck<Bindings>({ kv: (c) => Boolean(c.env.MY_KV) }, { access: monitorAccess }),
    },
  });

  app.map(routes, controller);
}
```

A missing or misspelled handler is a compile error, and so is a page mapped to a route whose params differ from the one it was built for. Per-route
middleware goes in the controller entry and nowhere else — neither `definePage` nor `defineAction` accepts a `middleware` field
([`ROUTING_AND_MIDDLEWARE.md`][ram-1b] §1b). It holds only the checks that need the route matched; a content-type check, an origin check or an
address-keyed rate limit goes on a guard group covering the route ([§3f][ram-3f]).

**A route pattern has a size ceiling, and `app.map` throws `MatcherResourceError` at registration when one exceeds it.** The same ceiling
applies to an `app.use` path. No hand-written pattern reaches it. A generated one can, and then it fails at startup rather than on a request
([`ROUTING_AND_MIDDLEWARE.md`][ram-1f] §1f).

---

## Rendering a page

`definePage` turns a loader and a view into a route handler. The loader does the I/O; the view turns state into a `Response`, typically via
`renderPage` from [`@y-core/forge/render/jsx`][jsx-readme]. Keeping I/O out of the view is [`ROUTING_AND_MIDDLEWARE.md`][ram-5c] §5c's rule.

Take `definePage` and `defineAction` from one module that binds the app's `Bindings` and config type once:

```ts
// handlers.ts
import { createHandlerFactory } from "@y-core/forge/app";

export const { definePage, defineAction } = createHandlerFactory<Bindings, AppConfig>();
```

Then each page names its route first and states no type arguments — the params, the loader's data, the action's data and the schema are all
inferred:

```tsx
// controllers/task.tsx
import { renderPage } from "@y-core/forge/render/jsx";

import { definePage } from "../handlers";
import { routes } from "../routes";

export const taskPage = definePage(routes.task, {
  cache: { maxAge: 60 },
  loader: async (c, config) => ({ task: await c.env.TASKS.get(c.params.id), site: config.site.name }),
  view: (_c, _config, state) => renderPage(<Task task={state.data.task} site={state.data.site} />),
  onError: (err, c) => renderErrorPage(err, c),
});
```

**`c.params` is typed from the route.** `c.params.id` is a `string` because `/tasks/:id` always captures it; a param inside an optional segment is
`string | undefined`, and reading a name the pattern does not capture is a compile error. A helper the loader hands `c` to types it with
`RouteParams` from [`@y-core/forge/router`][router-readme].

**A `query` schema validates the query string before the loader runs**, on every method, and the loader receives its output as a third argument:

```tsx
import { renderPage } from "@y-core/forge/render/jsx";
import { v } from "@y-core/forge/validation";

import { listTasks } from "./tasks";

export const tasksPage = definePage(routes.tasks, {
  query: v.object({ page: v.pipe(v.string(), v.digits(), v.transform(Number)) }),
  loader: async (c, _config, query) => ({ tasks: await listTasks(c.env.TASKS, query.page) }),
  view: (_c, _config, state) => renderPage(<TaskList tasks={state.data.tasks} />),
});
```

A refused query answers `400` naming the field, and neither the loader nor the view runs. `onQueryError` receives the issues and renders your own
refusal instead ([`ROUTING_AND_MIDDLEWARE.md`][ram-2d] §2d).

Either the loader or the view may return a `Response` to short-circuit, and the configured headers still apply to it. A redirect from a loader is
the common case.

**`cache` and `headers` answer different questions.** `cache` is the page's _default_ policy, set only on a response that states none of its own, so
a redirect or a `no-store` refusal keeps what it said. `headers` is applied last and overrides everything, including `cache`. One
exception holds: a `public` on a response that carries a `Set-Cookie` is rewritten to `private`.

**`scope` defaults to `"private"`**: the browser may store the page, and a shared cache may not. Write `scope: "public"` when the page is the same
for every reader and you want an edge or proxy to serve it. The full lifecycle, including what a `schema` on a page changes, is
[`ROUTING_AND_MIDDLEWARE.md`][ram-2a] §2a's.

A page that also accepts a submission declares a `schema` and an `action`; the options that come with it are the next section's, and they mean the
same thing on a page as on an action.

---

## Handling a form submission

`defineAction` answers with a fragment; `definePage` with a whole page. That is the whole basis for choosing between them — both run the identical
read → guard → validate sequence first ([`ROUTING_AND_MIDDLEWARE.md`][ram-2d] §2d).

```ts
// controllers/contact.ts
import { createFragmentResponse } from "@y-core/forge/http";
import { renderSuccess } from "@y-core/forge/render/htmx";
import { createFormMultilineText, createFormText, v } from "@y-core/forge/validation";

import { defineAction } from "../handlers";
import { routes } from "../routes";

const ContactSchema = v.strictObject({
  name: v.pipe(createFormText(), v.minLength(1)),
  email: v.pipe(createFormText(), v.email()),
  message: v.pipe(createFormMultilineText(), v.minLength(10)),
});

export const contactAction = defineAction(routes.contact, {
  schema: ContactSchema,
  handle: async (data, c, config) => {
    await sendEmail(config.email, data);
    return createFragmentResponse(renderSuccess("Thanks — we'll be in touch."));
  },
});
```

`handle` receives the schema's **output**, so a transform reaches it as the type the transform produces. Reach for `v.strictObject` and the
`createFormText` family from [`@y-core/forge/validation`][validation-readme]: the body read passes values through exactly as submitted, so a bare
`v.pipe(v.string(), v.minLength(1))` accepts `" "`. The schema contract itself is [`INPUT_VALIDATION.md`][iv-1d] §1d's.

**The refusals are already written.** An oversized body, an unparseable one, a body the schema refused, and a throw all answer with a fragment
without you supplying anything. Optional hooks replace them one for one, and each is a decision about what a caller learns:

- `onValidationError` receives the **issues**, not formatted strings — an issue embeds the rejected value and, under a strict object, the caller's
  own key, so rendering more than the field name is a choice ([`INPUT_VALIDATION.md`][iv-1b] §1b).
- `onBotDetected` receives `{ guard, reason }`, so a siteverify outage can be told from an attack in your logs while the caller still sees what a
  mistyped field sees ([`INPUT_VALIDATION.md`][iv-4b] §4b).
- `onError` replaces the `500` fragment for anything that throws inside the sequence or in `handle`.

**Bot guards that read the body go here; transport guards do not.** `turnstile` names a field of _this_ form, and the pipeline drops that field
before the schema sees it — no schema declares it. CSRF, origin and address-keyed rate-limit guards decide from the request envelope and belong
in the chain or the controller's `middleware` array ([`ROUTING_AND_MIDDLEWARE.md`][ram-2b] §2b).

`turnstile: { action }` binds a token to this form. `action` is required: it is the value the form's widget renders as `data-action`, 1 to 32 of
`A-Z`, `a-z`, `0-9`, `-` and `_`, and a missing or malformed one throws when the route is defined, naming the route. A token solved on another
widget carries another action and is refused as `action-mismatch`. Forge reads the secret from `TURNSTILE_SECRET_KEY` and pins the request's own
hostname. It sends `CF-Connecting-IP` to siteverify as the remote address only when the chain sets `trustCfHeaders: true`: outside Cloudflare a
client writes that header itself. `secretKey` replaces the secret, and `verify` merges constraints over the defaults: it may set the hostname,
the cdata and the remote address, never the token field or the action, which forge owns. A site served on more than one hostname pins the one
its widget is registered for:

```ts
defineAction(routes.contact, {
  schema: ContactSchema,
  turnstile: { action: "contact", verify: () => ({ expectedHostname: "example.com" }) },
  handle: async (data) => sendContact(data),
});
```

**`rateLimit` limits a submission by who sent it or what it targets.** It runs first in the guard step: after the chain's CSRF verify and the
route's own identity check, ahead of Turnstile and the schema, with `c.params` resolved. It takes the same options as `createRateLimiter` from
[`@y-core/forge/security`][security-readme], or an array of them that is spent in order until one refuses. It refuses as every rate limit
does ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e). A limit keyed by address belongs on a guard group, ahead of CSRF, so a route that needs
both splits them ([`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f):

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createController, route } from "@y-core/forge/router";

import { defineAction } from "../handlers";

const routes = route({ addNote: { method: "POST", pattern: "/notebooks/:nb/notes" } });

applyMiddlewareChain<Bindings>(app, {
  securityHeaders: {},
  trustCfHeaders: true,
  rateLimits: RATELIMITS,
  csrf: { ring: csrfRing, subject: false },
  guards: [{ paths: ["/notebooks/*"], rateLimit: { binding: "ADDRESS_LIMITER" } }],
});

const addNote = defineAction(routes.addNote, {
  schema: NoteSchema,
  rateLimit: { binding: "NOTE_LIMITER", key: (c) => `${memberOf(c).userId}:${c.params.nb}` },
  handle: async (data, c) => saveNote(c.params.nb, data),
});

createController(routes, { actions: { addNote: { middleware: [requireMember], handler: addNote } } });
```

A `GET` page or a route without a `schema` has no guard step, so it mounts `createRateLimiter` from `@y-core/forge/security` in its `middleware`
array.

---

## Wrapping pages in a document shell

One shell, registered on the app, is the document every mounted page renders into — forge's own auth pages and log viewer included. A mountable
takes no chrome options of its own, and the reasoning is [`ROUTING_AND_MIDDLEWARE.md`][ram-6] §6's.

```tsx
import { createApp, mergeMeta, renderMetaTags } from "@y-core/forge/app";
import { getNonce } from "@y-core/forge/security";

const SITE_META = { title: "Acme", description: "…", og: { type: "website", image: "https://cdn.acme.com/og.png" } } as const;

createApp<Bindings>({
  shell: (c, content, slot) => (
    <html lang='en'>
      <head>
        <meta charset='utf-8' />
        <meta name='viewport' content='width=device-width, initial-scale=1' />
        {renderMetaTags(mergeMeta(SITE_META, slot.meta), { nonce: getNonce(c) })}
        <link rel='stylesheet' href={assets.path("css/main.css")} />
      </head>
      <body>{content}</body>
    </html>
  ),
});
```

`slot.mount` is an open string, so a shell that branches on it needs a default arm. `app.setShell(shell)` registers
one after construction ([`ROUTING_AND_MIDDLEWARE.md`][ram-6a] §6a).

**When the whole chrome is a stylesheet and a script**, `createPageShell` is the shell:

```ts
import { createApp, createPageShell } from "@y-core/forge/app";

createApp<Bindings>({ shell: createPageShell({ stylesheet: "/assets/app.css", script: "/assets/app.js" }) });
```

**Render your own pages through the same shell** with `renderShell`, naming the slot yourself:

```tsx
import { renderShell } from "@y-core/forge/app";

import { Home } from "./views/home";

export const homePage = definePage(routes.home, {
  view: (c, _config, state) => renderShell(c, <Home data={state.data} />, { mount: "app", page: "home", meta: { title: "Home" } }),
});
```

Meta is a typed descriptor, not a tag array: `mergeMeta` merges a page over the site base one level deep for `og` and `twitter`, and
`renderMetaTags` renders it. What `canonical`, `og.image`, `jsonLd` and `robots` require is [`ROUTING_AND_MIDDLEWARE.md`][ram-6d] §6d's. A fragment
never reaches the shell ([§6c][ram-6c]).

---

## Serving static files and unmatched URLs

`assets: true` on `createApp` registers the catch-all over the `ASSETS` binding as the last route, and `applyAssets` registers it by hand. **A route
registered after the catch-all still wins**, because the router answers the most specific pattern. Only a pattern as broad as `*` ties with it, and
then the one registered first answers.

```tsx
import { applyAssets, createApp } from "@y-core/forge/app";
import { renderPage } from "@y-core/forge/render/jsx";

const app = createApp<Bindings>({ notFound: (c, config) => renderPage(<NotFound site={(config as AppConfig).site} />) });
app.map(routes, controller);
applyAssets(app); // or applyAssets(app, "/static/*") for a narrower pattern
```

**`notFound` is the single answer to a URL that matches no route** — the router's no-match and every asset miss alike. Omitted, forge answers a
hardened plain-text `404` that does not echo the request path ([`ROUTING_AND_MIDDLEWARE.md`][ram-1e] §1e).

**A method mismatch reaches that same hook by default**, so a `GET` to a `POST`-only route is answered exactly as an unknown URL is. Pass
`methodMismatch: "advertise"` for the RFC answer instead: a hardened `405` with `Allow` naming the route's methods. A JSON API usually wants
that answer, and a page surface rarely does:

```tsx
import { createApp } from "@y-core/forge/app";

const app = createApp<Bindings>({ methodMismatch: "advertise" });
```

**A mutation without a valid token never reaches either answer on a path the CSRF policy covers.** The check runs before routing, so under the
default `paths: ["*"]` a tokenless `POST` answers `403` on real and unreal paths alike. Only a token-bearing mutation or a safe-method request
reaches the `methodMismatch` answer, `404` by default or `405` with `Allow` under `"advertise"`.

The trade, the guard line that bounds it, and why an `ANY` asset catch-all overrides it are [`ROUTING_AND_MIDDLEWARE.md`][ram-1e] §1e's.

`serveAssets(app)` is the underlying handler, for registering on a route of your own rather than a catch-all.

---

## Serving the app under a subpath

When the Worker serves the app under a path prefix such as `/app`, strip the prefix in the Worker's `fetch` export. Rebuild the `Request`
on the stripped URL and pass it to `app.fetch`:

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

The routes then match the stripped path, so declare them without the prefix. A `href()` built from them carries no prefix either.

**Do not strip the prefix in middleware.** Once forge has the request, `context.url` is read-only, and a middleware that changes it gets a `500`
([`ROUTING_AND_MIDDLEWARE.md`][ram-3a] §3a).

---

## Reporting whether the app is healthy

**Map two routes: a public liveness route, and a deep route behind an access check.** `serveLiveness` answers `200` with `{ ok: true }` and
`no-store`, runs no check and reads nothing from the request, so anything may poll it. The deep route runs your checks only for a request
its `access` admits. Both are bare handlers in the controller's `actions` map ([`ROUTING_AND_MIDDLEWARE.md`][ram-2c] §2c).

`createHealthCheck` takes named predicates, runs them concurrently, and answers `{ ok, checks }` as JSON — `200` when all pass, `503` otherwise,
always `no-store`. A predicate that throws or rejects counts as `false`, so a probe needs no error handling of its own. A predicate still
pending after `timeoutMs` counts as `false` too, so a hung binding cannot hang the probe. `createHealthCheck(checks, { access, timeoutMs })` sets
it, and [`health.ts`][health-source] holds the default.

**`access` is required.** A request it refuses gets `403 Forbidden` before any check runs, and an `access` that throws fails the request
through the app's error handler. `"allow-unauthenticated"` opts out explicitly. For an uptime monitor, `createSharedSecretCheck` from
`@y-core/forge/security` admits a request carrying a secret in a header you name ([Admitting an uptime monitor with a shared
secret][security-monitor]), read from a config store ([Reading a secret in a config store][config-secrets]):

```ts
import { createHealthCheck, serveLiveness } from "@y-core/forge/app";
import { createSharedSecretCheck } from "@y-core/forge/security";

import { keys } from "./config";

export const monitorAccess = createSharedSecretCheck<Bindings>("x-health-secret", (env) => keys.get(env).healthSecret);

const actions = {
  /* … */
  health: serveLiveness,
  healthDeep: createHealthCheck<Bindings>(
    { kv: (c) => Boolean(c.env.MY_KV), r2: async (c) => (await c.env.MY_BUCKET.head("__probe")) !== null },
    { access: monitorAccess },
  ),
};
```

**The deep result is held per `env` for 30 seconds.** Requests in that window, concurrent ones included,
share one run of the checks, so a monitor polling every few seconds costs one run per window. Each check is handed the context of the request that
started the run, so a check reads bindings, never the request. A failing result is held as long as a passing one.

**Cloudflare Access keeps the secret out of an outside monitor.** Put the deep route behind an Access application and give the
monitor a service token: it sends `CF-Access-Client-Id` and `CF-Access-Client-Secret`, and Access refuses anyone else before the Worker
runs. Pass `"allow-unauthenticated"` then only while every hostname that serves the Worker, `workers.dev` and preview URLs included, is
behind that application.

**Or check from inside, with a cron trigger.** Its `scheduled` handler calls the app's own `fetch` with a request carrying the header and
logs a non-`200`, so the secret never leaves the account. That request carries no `CF-Connecting-IP`, so keep the deep path out of any rate
limit keyed on the client address, which refuses it with `503`.

**`createHealthChecks` lets each feature slice bring its own checks.** The slice that owns a binding exports its checks as a plain object,
and the app root passes the list of them. The route maps `handler(options)`, which takes the same options as `createHealthCheck`, `access`
included. The JSON lists checks in list order, and a name two slices both use throws when the app root builds it.

```ts
import { createHealthChecks } from "@y-core/forge/app";
import type { AppContext } from "@y-core/forge/context";

// the slice that owns the binding
export const storageChecks = { kv: (c: AppContext<Bindings>) => Boolean(c.env.MY_KV) };

// the app root
const health = createHealthChecks<Bindings>([storageChecks, authChecks]);
// …and in the controller's actions map:
const actions = { /* … */ healthDeep: health.handler({ access: monitorAccess, timeoutMs: 2_000 }) };
```

---

## Letting feature slices contribute

`createContributionSlots<AppSlots>(list)` gives an app named, ordered lists that feature slices fill — home-page sections, shell parts, anything a
page assembles from slices it does not import. You declare the slots and what each holds. Each slice exports the slots it fills as a plain
object, and the app root passes the list of them; an item of the wrong type fails `bun check`.

```ts
import { createContributionSlots } from "@y-core/forge/app";
import type { JSXNode } from "@y-core/forge/render/jsx";

interface AppSlots {
  home: HomeSection;
  headerActions: JSXNode;
}

// the contact slice
export const contactSlots = { home: [{ title: "Contact", href: routes.contact.href() }] };

// the app root
export const slots = createContributionSlots<AppSlots>([contactSlots, notebookSlots]);
const sections = slots.contributions("home"); // in the home page
```

`contributions(slot)` returns the slot's items in list order, frozen, and an empty list for a slot nobody filled. The same item object listed
twice throws. Why a slice exports data rather than calling into the app is [`ROUTING_AND_MIDDLEWARE.md`][ram-3g] §3g's. For the navbar, use
`createPrimaryNav` from [`src/ui/README.md`][ui-readme] instead.

---

## Validating bindings before anything reads them

Both forms check a Worker's bindings against a valibot schema and **throw** on failure ([`FORGE_ERRORS.md`][fe-5e] §5e). Both are exported by
`@y-core/forge/context` ([`src/context/README.md`][context-readme]), not by this barrel. Choose by where you are standing:

- `validateBindings(schema)` — middleware. Validates `c.env` on the first request and again whenever the env reference changes. Pass it as
  `applyMiddlewareChain`'s `bindings` field, or register it with `app.use("*", …)`.
- `validateEnv(env, schema)` — one-shot, returning the typed env. Use it where you already hold the raw env, outside a request.

```ts
import { validateEnv } from "@y-core/forge/context";

const env = validateEnv(rawEnv, EnvSchema); // or throws `Invalid environment: <field>: <reason>; …`
```

**Generate the schema rather than writing it.** `forge cf gen env` emits `env.schema.ts` from `wrangler.jsonc` alone, so it cannot drift
from the real binding surface. [`src/tooling/cf/README.md`][cf-readme] covers the command, and [`src/config/README.md`][config-readme] shows how
the generated layer sits under your app config. Hand-writing one stays fine for a small surface.

---

## Replacing the 500 page

Every throw already produces a hardened `500` carrying security headers, whether it happened inside the middleware chain or outside it
([`FORGE_ERRORS.md`][fe-5b] §5b). Replace the page when you want it to look like your app:

```ts
import { createApp, createErrorPage } from "@y-core/forge/app";

export default createApp<Bindings>({
  config: appConfig,
  onError: createErrorPage<Bindings>({ stylesheetHref: () => assets.path("css/main.css"), homeHref: "/" }),
});
```

`createErrorPage` works as `definePage`'s `onError` too, and keeps the default boundary's guarantees. Everything interpolated is escaped. The thrown
message appears **only** in an armed Worker ([armed builds][cf-dev]), so you see what broke locally and a deployed Worker never says. It takes no
option for this. A `stylesheetHref` resolver that throws yields the page without the link rather than no page. The page carries its own CSP,
`default-src 'none'; style-src 'self'`, wherever your chain's security headers do not replace it, so a stylesheet on another origin does not load on
a throw outside the chain.

A `Reference: <id>` line appears when `createRequestIdMiddleware` ran, matching the `x-request-id` header for a user to quote. Neither page mints an
id, so without that middleware the line is absent.

The page is Tailwind-classed markup that `forge.css` does not scan. If your stylesheet does not import the page's `@source` lines, the page
renders unstyled. Add `@import "@y-core/forge/app/sources.css";` to your own stylesheet ([`FORGE_STRUCTURE.md`][fs-3d] §3d).

---

## Testing a request through the whole chain

`app.request(path, init?, env?)` builds a `Request`, dispatches it through every middleware, and **awaits any `waitUntil` work** before resolving.
Fire-and-forget work has therefore finished by the time you assert.

```ts
const res = await app.request(
  "/api/contact",
  {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ _csrf: token, name: "Jane", email: "j@x.io", message: "Hello there" }),
  },
  MINIMUM_ENV,
);

expect(res.status).toBe(200);
```

A bare path is resolved against `http://localhost`; a full URL is used as given. `env` defaults to `{}`, and `executionCtx` is supplied for you.

`app.fetch` supplies nothing: it takes all three Workers arguments, so the entry point you export passes all three on.

```ts
export default { fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx) };
```

`fetch` refuses a missing `ctx` rather than degrading. Outside a Worker, `@y-core/forge/testing` supplies `createFakeExecutionContext()` and
`collectExecutionContext()`.

---

## Gotchas

**A `HEAD` request never reaches a handler as itself.** The app copy-constructs it into a `GET`, runs the full chain, then strips the body — so
handlers never special-case it, and `router` ships no `head` verb ([`ROUTING_AND_MIDDLEWARE.md`][ram-1d] §1d).

**A submission option without a `schema` throws at registration.** `definePage` refuses each of `rateLimit`, `turnstile`, `onBotDetected`,
`onValidationError` and `maxBytes` by name rather than ignoring it ([§2d][ram-2d]). A `schema` without an `action` throws too, because
nothing would consume the body its guards protect.

**Raising `maxBytes` on the handler is half the change.** The app's CSRF policy parses the body first, so its cap, which is app-wide, is what a
large submission meets — see [`src/form/README.md`][form-readme].

**An aborted request gets no page and no log record.** The boundary answers `499`.

**No config store means `c.config` is an empty object**, and handlers receive `{}` for their `config` argument. Nothing throws.

**The router is built on the first request, not at construction.** Register everything before the app serves anything — which is what the wiring
hooks guarantee. A `use()` after the first request throws rather than being silently dropped; a `map()` after it still takes effect.

---

## See also

- [`docs/ROUTING_AND_MIDDLEWARE.md`][ram] — the route map, the middleware chain, the handler factory and why a handler names its route (§2e), and
  the page shell
- [`docs/FORGE_ERRORS.md`][fe] — the error boundary's three paths (§5b), and why the two builders recover differently (§5d)
- [`docs/INPUT_VALIDATION.md`][iv] — the submission sequence, and what a refusal is allowed to say
- [`src/config/README.md`][config-readme] — the store `createApp({ config })` resolves per request
- [`src/router/README.md`][router-readme] — `route`, `createController`, and route-pattern syntax

[cf-dev]: ../tooling/cf/README.md#running-the-app-locally
[cf-readme]: ../tooling/cf/README.md
[config-readme]: ../config/README.md
[config-secrets]: ../config/README.md#reading-a-secret-in-a-config-store
[context-readme]: ../context/README.md
[fe]: ../../docs/FORGE_ERRORS.md
[fe-3e]: ../../docs/FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard
[fe-5b]: ../../docs/FORGE_ERRORS.md#5b-unexpected-errors--the-router-error-boundary
[fe-5e]: ../../docs/FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[form-readme]: ../form/README.md
[fs-3d]: ../../docs/FORGE_STRUCTURE.md#3d-css-source-scanning-stops-at-ui
[health-source]: ./health.ts
[iv]: ../../docs/INPUT_VALIDATION.md
[iv-1b]: ../../docs/INPUT_VALIDATION.md#1b-vsafeparse-with-abortearly
[iv-1d]: ../../docs/INPUT_VALIDATION.md#1d-defineaction--the-schema-contract
[iv-4b]: ../../docs/INPUT_VALIDATION.md#4b-guard-refusal-shape-and-its-residual-oracle
[jsx-readme]: ../render/jsx/README.md
[ram]: ../../docs/ROUTING_AND_MIDDLEWARE.md
[ram-1a]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1a-declarative-route-map-pattern
[ram-1b]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1b-controller--mapping-route-names-to-actions
[ram-1c]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1c-registering-routes-with-appmap
[ram-1d]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1d-no-head-verb-export
[ram-1e]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1e-the-unmatched-url
[ram-1f]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1f-matcher-resource-budgets
[ram-2a]: ../../docs/ROUTING_AND_MIDDLEWARE.md#2a-full-page-routes-with-definepage
[ram-2b]: ../../docs/ROUTING_AND_MIDDLEWARE.md#2b-action-only-routes-with-defineaction
[ram-2c]: ../../docs/ROUTING_AND_MIDDLEWARE.md#2c-health-routes--serveliveness-and-createhealthcheck
[ram-2d]: ../../docs/ROUTING_AND_MIDDLEWARE.md#2d-the-shared-submission-pipeline
[ram-3a]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3a-global-vs-route-level-middleware
[ram-3d]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3d-security-middleware-placement
[ram-3e]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder
[ram-3f]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once
[ram-3g]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3g-a-slice-exports-its-contribution-as-data
[ram-3h]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3h-the-session-is-a-typed-chain-slot
[ram-5c]: ../../docs/ROUTING_AND_MIDDLEWARE.md#5c-view--definepage-render-function
[ram-6]: ../../docs/ROUTING_AND_MIDDLEWARE.md#6-the-page-shell
[ram-6a]: ../../docs/ROUTING_AND_MIDDLEWARE.md#6a-registering-a-shell
[ram-6c]: ../../docs/ROUTING_AND_MIDDLEWARE.md#6c-fragments-never-reach-the-shell
[ram-6d]: ../../docs/ROUTING_AND_MIDDLEWARE.md#6d-the-meta-descriptor
[router-readme]: ../router/README.md
[security-monitor]: ../security/README.md#admitting-an-uptime-monitor-with-a-shared-secret
[security-readme]: ../security/README.md
[sh-2h]: ../../docs/SECURITY_HARDENING.md#2h-form-action-lists-every-form-destination
[ui-readme]: ../ui/README.md#compose-the-bar-from-contributions
[validation-readme]: ../validation/README.md
