---
title: Workers Platform
description: "The V8 isolate model and what module scope may hold, post-response work, rate limiting, deploy safety and secret handling, and static asset serving."
defers:
  - warden/canon/shared/CODE_RULES.md
  - warden/canon/apps/APP_ARCHITECTURE.md
  - warden/canon/apps/BOUNDARIES.md
  - warden/canon/apps/TESTING.md
---

# Workers platform

The `@y-core/forge/tooling/cf` and `@y-core/forge/security` READMEs show the forge pieces named here.

## 1. The isolate model

An isolate serves many requests, in turn and concurrently, so whatever one leaves at module scope the next one reads
([`CODE_RULES.md` §1a](../shared/CODE_RULES.md#1a-no-module-level-mutable-variables)).

### 1b. Safe and unsafe module scope

Per-request data lives on the request context, read through a typed accessor
([`APP_ARCHITECTURE.md` §3b](./APP_ARCHITECTURE.md#3b-environment-and-context-type-parameters)). A memo keyed on something request-scoped is
per-request state; a memo keyed on something deployment-scoped, such as a parsed config, is a lazy constant and is fine.

Async work is either awaited inside the handler or handed to the execution context (§2); there are no background threads or timers to fall back on.

### 1d. Cold start versus warm reuse

<!-- rule:workers-platform-pure-module-init --> Module scope runs once per cold start and every later request inherits its result, so it stays cheap
and independent of which request arrived first. Under bursty traffic, cold starts are frequent, so an expensive module-level computation is paid
often.

## 2. Work after the response is sent

`c.executionCtx.waitUntil(promise)` keeps the isolate alive after the response, for work such as a log flush that must not add latency. A
rejection there reaches no response and is silent, so attach a `.catch` wherever the failure is worth knowing. Large work, such as a bulk import
or a fan-out, belongs in a queue or a Durable Object, because `waitUntil` work spends the request's CPU budget.

### 2c. Cover every started promise

<!-- rule:workers-platform-waituntil-covers-work --> The isolate may suspend before a detached branch settles. Light traffic hides the bug, because
the isolate lives long enough anyway, so it ships and appears under load.

## 3. Rate limiting through a platform binding

The rate-limit guard names only its binding, so the limit and period are deployment config: an operational dial that needs no code review.

### 3b. An absent limiter fails closed

**A guard whose binding is absent answers `503`** in tests, under plain `wrangler dev` and in production. Only a `forge cf dev` build skips it,
through the `#relax/rate-limit` development module, because a module the deployed build never resolves cannot ship, while an option could
([`APP_ARCHITECTURE.md` §1c](./APP_ARCHITECTURE.md#1c-development-relaxations-are-modules-the-build-selects)). A test that needs the route to
answer binds a limiter.

**Key on the client IP until the request authenticates, then on its subject.** The connecting-IP header is trusted only because the request came
through the platform edge ([`BOUNDARIES.md` §3c](./BOUNDARIES.md#3c-trust-boundaries-on-inbound-headers)). Extend the IP key with `keySuffix`
rather than a custom key, which drops that trust posture.

## 4. Deploying secrets and config safely

<!-- rule:workers-platform-no-hardcoded-secret --> Declare each secret by name with `defineSecrets`. Its value lives only on the platform, set
through `forge cf` from the deploy pipeline or the host, so no clone of the repository holds it.

<!-- rule:workers-platform-local-secrets-ignored --> Local values live in `.forge/secrets/`, never in `.dev.vars` or `.env`; a value written there
before the ignore entry exists is one `git add` from history.

<!-- rule:workers-platform-gate-before-deploy --> A deploy ships whatever tree it is handed, and the gate
([`TESTING.md` §6](./TESTING.md#6-the-verification-gate)) is the one run that proves that tree whole. Only forge's deploy verbs refuse a bundle
holding a development module, so wrangler run directly, or a flag passed after `--`, uploads an unjudged bundle. A skipped asset build leaves
markup pointing at assets that were never uploaded.

### 4e. Development transport posture

**Development is https at every hop.** Origin guards compare origins as exact strings, so an http hop behind a TLS-terminating proxy turns the
browser's `https://` origin into `http://` and every write answers `403`.

- **The dev server's local protocol is https.** It is what carries the scheme through the round trip.
- **The site origin is the origin the app is served at**, https included. It is one variable, the source of the allowed-origin set, and under
  `forge cf dev` that command sets it.
- <!-- rule:workers-platform-no-scheme-rewrite --> Rewriting a guard's input launders an attacker-supplied origin into a trusted one; fix the
  transport, not the evidence.
- **A browser suite targets loopback https**, so it tests the posture production runs.
- <!-- rule:workers-platform-transport-headers-unconditional --> Under this posture all three already hold in development, so a switch on them can
  only weaken production.

An origin the site origin cannot express, such as a container proxy's, comes from a development entry point the production bundle never imports.
An extra-origins environment variable would be a production allowlist that a typo can widen.

## 5. Serving static assets from the edge

The public directory is build output of the asset pipeline, not source. If the pipeline starts fingerprinting filenames, update the markup that
references them in the same change, or the references 404 after the first deploy.

<!-- rule:workers-platform-assets-before-worker --> A handler spends CPU on a file that needs no logic and bypasses the edge cache.

<!-- rule:workers-platform-no-public-file-route --> A file-serving route also adds a path-handling surface open to directory traversal, which the
asset pipeline lacks because it never takes a path from a request.
