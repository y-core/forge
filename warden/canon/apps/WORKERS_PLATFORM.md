---
title: Workers Platform
description: "The V8 isolate model and what module scope may hold, post-response work, rate limiting, deploy safety and secret handling, and static asset serving."
---

# Workers platform

> Owns the runtime facts an application designs around: the isolate model, work that outlives a response, rate limiting, deployment safety, and
> asset serving. These are platform properties, not preferences.
>
> Reader: a developer who designs application code that runs on Cloudflare Workers.
>
> Defers to: [`CODE_RULES.md`][cr-1] §1 for the zero-global-state rule §1 here justifies; [`APP_ARCHITECTURE.md`][aa-3] §3 for typed config access;
> [`BOUNDARIES.md`][b-5] §5 for the fail-closed posture §3 depends on; [`AGENT_GUIDE.md`][ag-8a] §8a for the normative words.

---

## 0. Quick Reference

- §1 The isolate model: one isolate, no shared heap, no background threads
- §1a One request at a time, recycled isolates: what bleeds between requests
- §1b Safe and unsafe module scope: the two patterns
- §1c No background threads: the two places async work can live
- §1d Cold start versus warm reuse: keep module init cheap and pure
- §2 Work after the response is sent: extending the isolate past the response
- §2a The `waitUntil` pattern: what it is for
- §2b Errors do not propagate: catching for visibility
- §2c Cover every started promise: the untracked-branch failure
- §2d Limits on post-response work: CPU time, and when to reach for a queue
- §3 Rate limiting through a platform binding: the binding, degradation, and key selection
- §3a The rate limit binding: configuration and the response it produces
- §3b An absent limiter fails closed: the 503 everywhere but `forge cf dev`
- §3c Choosing the rate-limit key: client IP by default, identity after auth
- §4 Deploying secrets and config safely: secrets, parity, and the pre-deploy gate
- §4a Secrets are provisioned, never committed: declared in code, provisioned through forge
- §4b Local secret values: the gitignored `.forge/` directory
- §4c The pre-deploy gate: the gate, then a forge deploy verb
- §4d Environments validate config on first access: schema validation surfaces misconfiguration early
- §4e Development transport posture: https at every hop, so origins survive the round trip
- §5 Serving static assets from the edge: serving files without spending Worker CPU
- §5a The public directory and build outputs: what lands where
- §5b Serve assets before the Worker: the routing decision
- §5c Cache busting and asset fingerprints: fingerprinting and the reference it forces
- §5d Never serve files from a handler: the anti-pattern

---

## 1. The isolate model

### 1a. One request at a time, recycled isolates

Each request is handled in a V8 isolate. There is no shared heap between concurrent requests, and there are no worker pools — everything inside a
request handler runs sequentially or through `await` chains.

**The consequence that matters is recycling, not concurrency.** An isolate handles one request at a time, so two requests never interleave in memory
— but a _second_ request may reuse the same isolate and observe whatever the first left behind at module scope. That is the leak: not a race, a
residue.

### 1b. Safe and unsafe module scope

```ts
// SAFE: computed once at cold start, never mutated
export const securityHeaders = createSecurityHeaders({/* … */});
export const configStore = createConfig(appConfig, AppConfigSchema);
export const routes = route({ health: { method: "GET", pattern: "/api/health" } });

// UNSAFE: per-request mutable state at module scope
let currentUser: User | null = null;
```

**Module-level constants are safe; module-level mutable state is not.** Per-request data belongs on the request context, read through typed
accessors ([`APP_ARCHITECTURE.md`][aa-3b] §3b).

The subtle version is a **cache**. A memo keyed on something request-scoped is per-request mutable state wearing a performance argument; a memo
keyed on something deployment-scoped — a parsed config, a compiled schema — is a constant computed lazily and is fine.

### 1c. No background threads

There is no timer-driven background processing, no worker threads, and no process-level concurrency. All async work is one of exactly two things:

1. **Awaited within the handler** — it completes before the response is returned.
2. **Handed to the execution context** — it completes after the response (§2).

There is no third option, and code written as though there were one silently loses work.

### 1d. Cold start versus warm reuse

<!-- rule:workers-platform-pure-module-init --> Module scope runs only on cold start, and every request the isolate later serves inherits what it
left, so initialization stays cheap and owes nothing to which request came first. The platform refuses I/O at global scope outright; the
environment is the input it still admits there.

An expensive module-level computation is not amortized in the way it would be in a long-lived process — it is paid on every cold start, which under
bursty traffic is often.

---

## 2. Work after the response is sent

### 2a. The `waitUntil` pattern

`c.executionCtx.waitUntil(promise)` keeps the isolate alive until the promise settles, _after_ the response is sent. Use it for work that
finishes before the isolate is recycled but does not block the response.

Log flushing is the canonical case: the records accumulate during the request and are written afterwards, so storage latency never lands on the
user's response time.

### 2b. Errors do not propagate

**An error thrown inside a `waitUntil` promise does not reach the HTTP response** — the response has already been sent. An unhandled rejection there
is silent.

```ts
c.executionCtx.waitUntil(logChannel.flush().catch((err) => console.error("flush failed", err)));
```

Wherever the failure is worth knowing about, attach a catch.

### 2c. Cover every started promise

<!-- rule:workers-platform-waituntil-covers-work --> A detached branch — a fire-and-forget cleanup, a probabilistic purge — is untracked, and the
isolate may suspend before it settles.

The failure is load-dependent and therefore ships: under light traffic the isolate lives long enough for the detached work to finish anyway, and the
bug appears only when it matters.

### 2d. Limits on post-response work

`waitUntil` work counts against the isolate's CPU budget. Keep post-response work small. Work that is large — a bulk import, a fan-out —
belongs in a queue or a durable object, not in the tail of a request.

---

## 3. Rate limiting through a platform binding

### 3a. The rate limit binding

Rate limiting is configured as a platform binding with an explicit limit and period, and the guard that consumes it returns `429` when the window is
exceeded. **The guard names only the binding, so the limit and period live in the deployment config**: an operational dial, changed without a
code review.

### 3b. An absent limiter fails closed

**When the rate-limit binding is absent, the guard answers `503`** — in tests, under plain `wrangler dev` and in production alike. The one
exception is a build armed by `forge cf dev`, where the `#relax/rate-limit` development module skips the guard and logs a warning, so a local run
without the binding still serves.

**No option turns the skip on.** A registration flag is a value a production config can carry; a module the deployed
build never resolves is not ([`APP_ARCHITECTURE.md`][aa-1c] §1c). A test that needs the route to answer binds a limiter; a test asserting the
`503` leaves it out, and [`CODE_REVIEW.md`][cr-6] §6 records that this `503` is not a finding.

### 3c. Choosing the rate-limit key

**The default key is the client IP**, read from the platform's own connecting-IP header. That header is trustworthy only because the request
provably arrived through the platform edge — the trust boundary [`BOUNDARIES.md`][b-3c] §3c states.

**A custom key replaces the client-IP key and escapes its trust posture**, so extend the trusted IP key with `keySuffix` rather than reading the
connecting-IP header.

**After authentication, key on identity instead.** IP-keyed limits are simultaneously too loose for shared egress and too tight for a large NAT;
once a request has an authenticated subject, that subject is the honest key.

---

## 4. Deploying secrets and config safely

### 4a. Secrets are provisioned, never committed

<!-- rule:workers-platform-no-hardcoded-secret --> A secret is declared in code by name, with `defineSecrets`, and its value lives only on the
platform, which encrypts it at rest and injects it into the environment at runtime beside the ordinary bindings. `forge cf sync --commit`
generates a key root's deployed slots, and `forge cf secret set` reads a provided value from stdin, each run from the deploy pipeline or the
host, never a workspace. The `@y-core/forge/tooling/cf` README teaches both.

A secret in git is compromised the moment it is pushed and stays compromised after it is deleted, because history retains it. Rotation is the only
remedy, and it is not a code change.

### 4b. Local secret values

**Local development reads secrets from `.forge/secrets/`, and from no variables file.** `forge cf dev` generates each key root's local slots
there, reads the provided values a developer stored with `forge cf secret set`, and hands every value to the dev server through its
environment. A `.dev.vars` or `.env` supplies nothing under it, and the gate refuses a `.dev.vars` beside the wrangler config, because a plain
`wrangler dev` reads one in place of the environment.

<!-- rule:workers-platform-local-secrets-ignored --> A value written there before the ignore entry exists is one `git add` from history, where
§4a's rotation is the only remedy.

**The secrets declaration is the list of required keys**, so a checkout needs no example file. `forge cf dev` refuses a missing provided value
by name, and `forge cf dev --tests` serves the committed fixtures with no setup at all.

### 4c. The pre-deploy gate

<!-- rule:workers-platform-gate-before-deploy --> A deploy ships whatever tree it is handed, and the gate ([`TESTING.md`][t-6] §6) is the one
run that proves that tree whole. Only forge's deploy verbs judge the bundle wrangler uploads, refusing a development module or an armed build
in it, and they build wrangler's arguments themselves; wrangler run directly, its GitHub action, or a flag passed through after `--` uploads a
bundle nothing judged. A forge deploy verb uploads only as a Workers Builds command, so a deploy script runs there, from a pushed commit or a
build retried in the dashboard, and never from a developer's machine or another CI. There the gate runs as the build command, or at the head of
the deploy script, before the forge deploy verb. Asset builds run before the deploy, not as part of it, and no
force flag skips the build or asset validation: a deploy that half-succeeds leaves markup pointing at assets that were never uploaded, and the
symptom is an unstyled production site.

### 4d. Environments validate config on first access

**The config schema validates the environment on first access**, so a missing or malformed variable throws a structured error naming the field
rather than defaulting silently ([`ERROR_HANDLING.md`][eh-5d] §5d).

This is what makes staging worth having: a misconfiguration surfaces as an immediate, legible failure in the first environment it reaches, instead
of as a subtly wrong behavior in the last one.

### 4e. Development transport posture

**Development is https at every hop.** Origin guards compare origins by exact string, so any scheme mismatch between what the browser sends and what
the app believes its own origin to be rejects every write. The dev server stamps its configured local protocol onto the request URL and onto every
origin-bearing header. An app that serves http behind a TLS-terminating proxy therefore sees the browser's `https://` origin arrive as
`http://`, and it answers its own forms with `403`.

The ruling:

- **The dev server's local protocol is set to https.** This is what makes the scheme survive the round trip; it is not optional tuning.
- **The configured site origin is the origin the app is served at**, https and all. It is one variable with one meaning, supplied by the surface
  that owns the environment: the deployed origin in production, and under `forge cf dev` the origin it serves, which it sets over any other
  value, its browser-suite profile included. It is the single source of truth from which the allowed-origin set is derived. It is validated on
  first access like every other environment value (§4d).
- <!-- rule:workers-platform-no-scheme-rewrite --> A guard whose input the app rewrites launders an attacker-supplied origin into a trusted one,
  and is a dev-only path in the production chain. Fix the transport, not the evidence.
- **A browser suite targets loopback https**, rather than dropping to http and diverging from the posture under test.
- <!-- rule:workers-platform-transport-headers-unconditional --> Under this posture all three are correct in development by construction, so a
  switch on them can only ever weaken production.

An origin that the site origin cannot express, such as a TLS-terminating proxy's in a container, comes from a development entry point that the
production bundle never imports. Each such origin is a normalized https-or-loopback origin, and any other throws at boot. If an extra-origins
list is carried as an ordinary environment variable instead, it is a production allowlist that a typo can widen.

---

## 5. Serving static assets from the edge

### 5a. The public directory and build outputs

Stylesheets, client bundles, images, and fonts are emitted into a public directory that the platform uploads and serves from its edge. **The
directory is build output, not source** — it is generated by the asset pipeline from the application's stylesheet entry and client entry.

### 5b. Serve assets before the Worker

<!-- rule:workers-platform-assets-before-worker --> Routing an asset request through a handler spends CPU on a file that needs no dynamic logic and
bypasses edge caching.

### 5c. Cache busting and asset fingerprints

Where the pipeline does not fingerprint filenames, cache correctness depends on the platform's own asset versioning. **If fingerprinting is added,
the markup that references the assets shall be updated in the same change**, or the reference 404s after the first deploy.

### 5d. Never serve files from a handler

<!-- rule:workers-platform-no-public-file-route --> A file-serving route wastes CPU, bypasses the edge cache, and — worse — introduces a
path-handling surface where directory traversal becomes possible. The asset pipeline has no such surface because it never takes a path from a
request.

[aa-1c]: ./APP_ARCHITECTURE.md#1c-development-relaxations-are-modules-the-build-selects
[aa-3]: ./APP_ARCHITECTURE.md#3-dependency-injection-through-config
[aa-3b]: ./APP_ARCHITECTURE.md#3b-environment-and-context-type-parameters
[ag-8a]: ../shared/AGENT_GUIDE.md#8a-normative-words-and-their-meanings
[b-3c]: ./BOUNDARIES.md#3c-trust-boundaries-on-inbound-headers
[b-5]: ./BOUNDARIES.md#5-security-dependencies-fail-closed
[cr-1]: ../shared/CODE_RULES.md#1-zero-global-state-rule
[cr-6]: ./CODE_REVIEW.md#6-valid-patterns--do-not-flag
[eh-5d]: ./ERROR_HANDLING.md#5d-startup-invariants--config-and-resolvers-throw
[t-6]: ./TESTING.md#6-the-verification-gate
