---
title: Application Architecture
description: "The composition-root factory, the layer stack and its dependency rules, dependency injection through config, concern-first placement, and the feature sequence."
---

# Application architecture

> Owns how an application is assembled: the single composition root, the layers it wires, the rules governing which layer may import which, how
> dependencies reach a handler, and the order in which a feature is built.
>
> Reader: a developer who assembles an application or adds a feature to one, and needs to know which layer each piece belongs in.
>
> Defers to: [`FORGE_CONSUMPTION.md`][fc] for what to take from the shared library before writing app code; [`WORKERS_PLATFORM.md`][wp] for the
> runtime constraints the composition root operates under; [`BOUNDARIES.md`][b] for middleware ordering and guard placement;
> [`AGENT_GUIDE.md`][ag-8a] §8a for the normative words.

---

## 0. Quick Reference

- §1 The composition root: one factory, one place the application is assembled
- §1a The Worker factory: what it takes as a parameter and why
- §1b `createApp` runs steps in fixed order: the fixed sequence inside the factory
- §1c Development relaxations are modules the build selects: making an environment difference structural
- §2 The layer stack: what layers exist and what each owns
- §2a Each layer and what it holds: the canonical directory per layer, the `model/` ruling, and the optional members
- §2b Layer dependency rules: which layer may import which
- §2c No layer skipping: the handler-to-service boundary
- §2d Views are pure: no services, no business rules
- §3 Dependency injection through config: never a global, never a raw binding read
- §3a Typed config access: one accessor, validated once
- §3b Environment and context type parameters: threading bindings through the app
- §3c Per-request presentation state: what a view is handed
- §4 Place each unit by concern first: deciding where a new unit belongs
- §4a The resolution order: concern, then latency, then thread cost
- §4b When two layers fit: pick the one further from the request path
- §4c What each layer tends to accumulate: each layer's drift
- §5 Feature development sequence: the fixed order for adding a feature
- §5a The ordered steps: model through tests
- §5b Each handler step exits on failure: parse, validate, act, respond

---

## 1. The composition root

### 1a. The Worker factory

<!-- rule:app-architecture-worker-factory --> One function holds the whole assembly, and every difference between deployments is an argument to
it.

```ts
export function createWorker(security: SecurityHeadersOptions) {
  return createApp<AppEnv>({
    config: configStore,
    notFound: notFoundController,
    middleware: (app) => registerMiddleware(app, security),
    routes: (app) => app.map(routes, controller),
    assets: true,
  });
}
export default createWorker(securityHeaders); // the production app
```

**The parameter list is the honest statement of what varies between environments.** A factory that takes nothing, and reads an environment flag
internally to decide policy, has moved the difference somewhere no reader can see it.

### 1b. `createApp` runs steps in fixed order

`createApp` executes the steps in a fixed order, whatever order its options are written in, and the order is load-bearing:

1. **Create the app** — with config integration and the not-found handler.
2. **Register middleware** — request identity, security headers, logging, CORS.
3. **Map routes to controllers** — the declarative route map bound to its controller.
4. **Finalize** — the `finalize` hook, for what registers after the routes.
5. **Apply static assets** — falling back to the not-found handler for a path no asset serves.

**Middleware precedes routes** so that headers and request context are established before any handler runs. **Assets are last** because that step
catches every unmatched path; anything registered after it is unreachable.

### 1c. Development relaxations are modules the build selects

<!-- rule:app-architecture-dev-policy-module --> There is one entry. The weaker policy lives in a `*.dev.ts` module behind a package `imports`
alias, whose `forge-dev` target is the development module and whose `default` target is the strict one. Both targets are annotated with one shared
type, and the development module checks the armed flag itself, so a bundle built under the condition without the define still answers strictly.

The canonical case is a content-security policy: a dev server injects a live-reload script that runs only if the policy allows its hash, and
production shall not hold that allowance. The production build resolves the alias to the strict module, so the deployed bundle cannot contain
the dev allowance, because no file it holds does. The guarantee is **structural**.

These properties follow, and both are the reason for the shape:

- A build flag can be set wrongly; a module the build never resolves cannot leak its value.
- Upgrading the tool that injects the script means editing one constant in the development module, with the production policy provably unaffected.

<!-- rule:app-architecture-one-relax-alias --> What a development build loosens stays auditable only while it sits in one file pair, so a
new relaxation is an export on the existing pair, never a new alias or a second pair.

The `@y-core/forge/relax` README teaches the alias map and the shared annotation. The `@y-core/forge/tooling/gate` README teaches the gate steps
that hold the line.

---

## 2. The layer stack

### 2a. Each layer and what it holds

    worker entry           ← the composition root (§1)
    app/                   ← config schema, context types, middleware registration
    routes                 ← the declarative route map — data only
    router                 ← controller binding: routes to handlers and middleware
    controllers/           ← request handling: loaders, views, mutation handlers
    services/              ← external integrations — the only layer that calls out
    views/                 ← JSX components — pure rendering
    model/                 ← domain types and schemas
    client/                ← browser-only entry, bundled for the page
    assets/                ← stylesheets and static source

<!-- rule:app-architecture-model-directory --> The name says what the directory holds; `core/` names a location, and a location is what every
directory in the tree has. A repository that uses another name renames the directory to `model/`, and updates its own architecture document and
growth-rules table in the same change.

**Any application may add these optional members to `src/`; neither is one repository's exception:**

    types/                 ← ambient or shared type declarations with no runtime
    vendor/                ← third-party code and the glue that adapts it

An application carries one only when it has the content for it. Neither is a layer: `types/` holds no behavior, and `vendor/` is code this
repository did not write and does not hold to §2b's dependency rules. That is why `vendor/` is named apart from the layers that §2b holds.

### 2b. Layer dependency rules

Each layer may import only from the layers listed:

| Layer | May import from |
| --- | --- |
| `controllers/` | `services/`, `model/`, `app/`, `views/`, routes, the shared library |
| `services/` | `model/`, app config |
| `views/` | `model/`, app context types, other views |
| `app/` middleware | app config, the shared library |
| routes | nothing — route data only, no handlers and no views |
| router | `controllers/`, `app/` middleware |
| worker entry | routes, router, `controllers/`, `app/` |

<!-- rule:app-architecture-controller-imports-controller --> Shared behavior between two controllers is either middleware or a service; making one
controller a dependency of another turns the route map into a call graph nobody can read.

<!-- rule:app-architecture-service-imports-ui --> A service that renders is not a service.

<!-- rule:app-architecture-view-imports-service --> A view that reaches a service has stopped being pure (§2d).

The consumer lint base refuses each such import, so none reaches review.

### 2c. No layer skipping

**Handlers delegate to services; services own every external call.** The rule is `apps-code-review-controller-fetch` in
[`CODE_REVIEW.md`][cr-3b] §3b.

```ts
// BAD — the handler owns the integration
const res = await fetch("https://api.example.com/send", { body: JSON.stringify(payload) });

// GOOD — the handler calls the service; the service owns the call
await emailService.send(c, config, formData);
```

The boundary makes the handler testable against a fake service rather than a network, and makes the integration reusable from a second route
without a copy. A handler that calls out directly loses both.

### 2d. Views are pure

<!-- rule:app-architecture-view-reads-config --> **A view receives typed props and returns markup.** Config reaches it the way every other value
does, resolved by the controller and passed in, so a view calls no service and decides no business rule.

A page view composes its own layout, but never _fetches_ what the layout needs: the controller resolves it and passes it in.

---

## 3. Dependency injection through config

### 3a. Typed config access

**A single config accessor validates the environment against a schema on first access and caches the result.** Every handler and service reads
configuration through it.

```ts
const config = configStore.get(c.env); // typed, validated
const baseUrl = config.site.url.origin;
const apiKey = config.services.email.apiKey;
```

**Never read a raw binding for a configured value in a handler or a service**: a missing variable then surfaces as `undefined` deep inside a
request rather than as a startup error naming the field. The rule is `apps-code-review-raw-env` in [`CODE_REVIEW.md`][cr-3b] §3b.

Raw binding access remains correct for **binding objects themselves** — a KV namespace, a database, a rate limiter — which are resolved rather than
validated ([`ERROR_HANDLING.md`][eh-5d] §5d).

### 3b. Environment and context type parameters

The bindings type is threaded through the app type, the context type, and the middleware type as a single parameter, so a handler's `c.env` is typed
everywhere it is touched.

<!-- rule:app-architecture-context-typed-accessor --> Middleware sets the nonce, the request id, the CSRF token and the logger, and handlers far
from it read them. A string-keyed bag defers every error to runtime and makes "who sets this" unanswerable by the type system.

### 3c. Per-request presentation state

**The controller materializes the per-request values a view needs once, as one typed object** — base URL, nonce, CSRF token, public site keys —
and passes it as a prop.

This is what keeps §2d honest: the view has no reason to reach for context because everything contextual arrived as data. It also makes the cost
visible — minting a CSRF token, for instance, happens only for pages that declare a form target, because the controller decides rather than the view
discovering it.

---

## 4. Place each unit by concern first

### 4a. The resolution order

Resolve every new unit by **concern first, then latency, then thread cost**:

1. **Concern decides the layer before any performance question is asked.** Something needing trust, a secret, or a capability the browser lacks goes
   server-side. Something that is pure domain data — a schema, a table, a type — goes to the model. DOM, rendering, and input handling go to the
   browser tier. **Most units are decided here.**
2. **Latency budget.** Work whose answer is needed within one frame of user input is synchronous and in-thread; anything else may be deferred.
3. **Thread cost.** Work heavy enough to drop frames belongs off the render thread, where the platform allows it.

### 4b. When two layers fit

**Pick the one further from the request path.** A unit that does not run per-request can neither slow a request down nor leak per-request state. In
the browser, pick the layer further from the render thread.

### 4c. What each layer tends to accumulate

Each layer has a characteristic drift, and naming it is cheaper than re-deriving it in review:

- **Controllers** accumulate business rules. A rule that would be identical for a second entry point belongs in the model or a service.
- **Views** accumulate data fetching (§2d).
- **Services** accumulate presentation — a service that formats a message for a user has taken on a view's job and will be wrong for the next
  caller.
- **The browser tier** accumulates domain logic; it stays presentation and adapters, never deriving a fact the server or a domain module owns.

---

## 5. Feature development sequence

### 5a. The ordered steps

**Follow this sequence for every new feature, in order**: the early steps prevent rework.

1. **Model** — define the domain types and the schema.
2. **Service** — implement any external integration against those types.
3. **Controller** — a render handler as a loader/view pair; a mutation handler as parse → validate → act → respond.
4. **View** — the JSX component, accepting typed props from the model.
5. **Route** — add the route entry, then bind handler and middleware in the controller map.
6. **Middleware** — add or reuse the guards the route needs: CSRF, rate limiting, origin, method enforcement ([`BOUNDARIES.md`][b-2] §2).
7. **Tests** — drive the full composition root through its request entry point ([`TESTING.md`][t-1] §1).

### 5b. Each handler step exits on failure

<!-- rule:app-architecture-handler-no-nesting --> A well-formed mutation handler is **parse → validate → act → respond**, and each step that can
fail is followed by its own exit:

```ts
export async function handleContact(c: AppContext): Promise<Response> {
  const config = configStore.get(c.env);
  const formData = await parseFormData(c);
  const parsed = validateContact(formData);
  if (!parsed.ok) return createFragmentResponse(renderValidationErrors(parsed.error), 422);
  const sent = await emailService.send(parsed.data, config.services.email);
  if (!sent.ok) return createFragmentResponse(renderError("Something went wrong."), 503);
  return createFragmentResponse(renderSuccess("Message sent."));
}
```

A render handler splits the same shape across a **loader** that resolves data and a **view** that renders it, so the data path is testable without
rendering and the markup is testable without a request.

**Keep handlers thin.** When validation grows branches, it belongs in the model; when the action grows steps, it belongs in the service. A handler
long enough to need section comments has absorbed a layer below it ([`CODE_RULES.md`][cr-5b] §5b).

[ag-8a]: ../shared/AGENT_GUIDE.md#8a-normative-words-and-their-meanings
[b]: ./BOUNDARIES.md
[b-2]: ./BOUNDARIES.md#2-middleware-ordering-and-guard-placement
[cr-3b]: ./CODE_REVIEW.md#3b-tier-2--pattern-sweep-with-triage
[cr-5b]: ../shared/CODE_RULES.md#5b-comments-forbidden-in-every-touched-file
[eh-5d]: ./ERROR_HANDLING.md#5d-startup-invariants--config-and-resolvers-throw
[fc]: ./FORGE_CONSUMPTION.md
[t-1]: ./TESTING.md#1-the-app-request-pattern
[wp]: ./WORKERS_PLATFORM.md
