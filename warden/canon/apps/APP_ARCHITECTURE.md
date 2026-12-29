---
title: Application Architecture
description: "The composition-root factory, the layer stack and its dependency rules, dependency injection through config, concern-first placement, and the feature sequence."
defers:
  - warden/canon/apps/FORGE_CONSUMPTION.md
  - warden/canon/apps/WORKERS_PLATFORM.md
  - warden/canon/apps/BOUNDARIES.md
  - warden/canon/shared/AGENT_GUIDE.md
---

# Application architecture

## 1. The composition root

### 1a. The Worker factory

<!-- rule:app-architecture-worker-factory --> The factory's parameter list is the honest statement of what varies between environments; a flag read
inside it hides the difference where no reader can see it. The `@y-core/forge/app` README shows the `createApp` call the factory wraps.

### 1c. Development relaxations are modules the build selects

<!-- rule:app-architecture-dev-policy-module --> A build flag can be set wrongly, but a module the production build never resolves cannot leak
its value, so the guarantee is structural. The canonical case is a content-security policy that allows a dev server's live-reload script.

<!-- rule:app-architecture-one-relax-alias --> What a development build loosens stays auditable only while it sits in one file pair, so a new
relaxation is another export on that pair.

The `@y-core/forge/relax` README teaches the alias map and the shared annotation; the `@y-core/forge/tooling/gate` README teaches the
`validate-dev-boundary` step that holds the line.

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

<!-- rule:app-architecture-model-directory --> A directory's name says what it holds, and `core/` names only a location. A repository that renames
the directory updates its own architecture document in the same change.

Any application may add `types/` (type declarations with no runtime) and `vendor/` (third-party code and its glue) when it has the content. Neither
is a layer, so §2b does not bind them.

### 2b. Layer dependency rules

| Layer | May import from |
| --- | --- |
| `controllers/` | `services/`, `model/`, `app/`, `views/`, routes, the shared library |
| `services/` | `model/`, app config |
| `views/` | `model/`, app context types, other views |
| `app/` middleware | app config, the shared library |
| routes | nothing — route data only |
| router | `controllers/`, `app/` middleware |
| worker entry | routes, router, `controllers/`, `app/` |

<!-- rule:app-architecture-controller-imports-controller --> Behavior two controllers share is middleware or a service; a controller dependency
turns the route map into a call graph nobody can read.

<!-- rule:app-architecture-service-imports-ui --> A service that renders is not a service.

<!-- rule:app-architecture-view-imports-service --> A view that reaches a service has stopped being pure (§2d).

### 2c. No layer skipping

Handlers delegate to services, and services own every external call (`apps-code-review-controller-fetch`). The handler then tests against a fake
service rather than a network, and a second route reuses the integration without a copy.

### 2d. Views are pure

<!-- rule:app-architecture-view-reads-config --> A view receives typed props and returns markup; config reaches it resolved by the controller, like
every other value. The controller materializes the per-request values once, as one typed object: base URL, nonce, CSRF token and public site keys.
That keeps the cost visible, since only a page that declares a form mints a CSRF token.

### 2e. Import the declaring file

<!-- rule:app-architecture-no-internal-barrel --> An application has no published surface, so a barrel inside it only hides which file
declares a symbol and lets an import cycle form through its re-exports. A dependency still comes through its package specifier
([`FORGE_CONSUMPTION.md` §2a](./FORGE_CONSUMPTION.md#2a-import-through-the-library-subpath-always)).

## 3. Dependency injection through config

### 3a. Typed config access

Handlers and services read configuration through the one validated config store (`apps-code-review-raw-env`), so a missing variable fails at
startup naming the field, not as `undefined` deep inside a request. Binding objects themselves, such as a KV namespace or a rate limiter, are read
raw because they are resolved rather than validated ([`ERROR_HANDLING.md` §5d](./ERROR_HANDLING.md#5d-startup-invariants--config-and-resolvers-throw)). The `@y-core/forge/config` README teaches the store.

### 3b. Environment and context type parameters

One bindings type parameter threads through the app, context and middleware types, so `c.env` is typed wherever it is touched.

<!-- rule:app-architecture-context-typed-accessor --> Middleware sets the nonce, request id, CSRF token and logger for handlers far away. A
string-keyed bag defers every error to runtime and leaves "who sets this" unanswerable by the type system.

## 4. Place each unit by concern first

Resolve a new unit by concern, then latency, then thread cost. Trust, secrets and capabilities the browser lacks go server-side; pure domain data
goes to the model; DOM, rendering and input handling go to the browser tier. Only then ask whether the answer is needed within one frame, and
whether the work is heavy enough to belong off the render thread.

When two layers fit, pick the one further from the request path, or in the browser further from the render thread. A unit that does not run per
request can neither slow one down nor leak its state.

Each layer drifts in a known direction. Controllers accumulate business rules, views accumulate data fetching, services accumulate presentation,
and the browser tier accumulates domain logic. Move each back to its layer.

## 5. Feature development sequence

### 5a. The ordered steps

Build a feature as types, failing tests, model, service, controller, view, route, then middleware; the early steps prevent rework
([`CODE_RULES.md` §4c](../shared/CODE_RULES.md#4c-a-change-starts-from-a-failing-test)). The middleware step adds the guards the route needs
([`BOUNDARIES.md` §2](./BOUNDARIES.md#2-middleware-ordering-and-guard-placement)). The tests drive the whole composition root through its request
entry point ([`TESTING.md` §1](./TESTING.md#1-the-app-request-pattern)).

### 5b. Each handler step exits on failure

<!-- rule:app-architecture-handler-no-nesting --> A mutation handler is parse, validate, act, respond, and each step that can fail has its own
exit. A render handler splits into a loader that resolves data and a view that renders it, so each tests without the other. Validation that grows
branches moves to the model, and an action that grows steps moves to the service. The `@y-core/forge/app` README shows both handler shapes.
