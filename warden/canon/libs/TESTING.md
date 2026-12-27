---
title: Testing Discipline
description: "Test placement, the exact-match assertion rule, fakes over mocks, security-test requirements, and the one-command verification gate."
defers:
  - warden/canon/libs/BOUNDARIES.md
  - warden/canon/shared/CODE_RULES.md
---

# Testing discipline

## 1. Each runner answers a different question

### 1a. Use the runner's own primitives

<!-- rule:libs-testing-runner-imports --> The runner already ships assertion and mocking APIs; a browser driver is the one external test
dependency, because nothing in-house drives a real browser.

<!-- rule:libs-testing-suite-nesting --> Deeper nesting costs more readability than the grouping buys.

### 1b. No runtime-specific type package

<!-- rule:libs-testing-no-runtime-types --> Such a package overrides standard globals like `fetch` with runtime-specific signatures, breaking
type-checks of Worker code and of fakes that implement platform interfaces.

Declare the runner's globals in a hand-written stub instead: only the lifecycle, assertion and runtime calls in use, as module declarations, adding
no global.

<!-- rule:libs-testing-runtime-global-ban --> The lint base holds this even under `nodejs_compat`, because any declaration elsewhere in the
program makes the reference typecheck and the stub cannot stop it.

### 1c. The browser set

A browser test runs in a real browser under its own verb and config. The set runs at `scheduled` (§6c), because starting a browser is heavy;
narrowing it buys little, since a spec reaches nearly every source file.

Chromium is the set's engine. Another engine is a `scheduled` row of the same table, added when consumers need wider compatibility.

<!-- rule:libs-testing-no-dom-shim --> A shim shadows the runtime's own `Request`, `Response` and `fetch`, whose semantics are the product, and
certifies components against a platform that lacks their features.

| Claim | Proven by |
| --- | --- |
| the server emitted this exact markup | the unit runner, exact-HTML assertion (§3) |
| a pure function returns this value | the unit runner |
| a controller moves focus, writes an attribute, consumes a key | **the browser set only** |

Neither subsumes the other: a component can behave correctly while emitting markup no stylesheet matches, so a markup change updates the
exact-HTML test rather than replacing it.

<!-- rule:libs-testing-browser-state --> A case that counts calls tests its own fixture; build real markup, dispatch a real event and read what
resulted.

## 2. Co-located test files

### 2a. Test file selection and naming

Every source file with non-trivial logic has a test file beside it, with the same name and a test suffix: `headers.ts` → `headers.test.ts`.

<!-- rule:libs-testing-colocated --> Co-location makes coverage visible at a glance and keeps relative imports short (§2c).

<!-- rule:libs-testing-no-config-test --> Such a test can only restate the file; what it seems to prove belongs to the code that reads the
config.

- **The browser set follows the same rule with its own suffix.** A subject may have both tests.
- **A spec with no single subject**, a scenario between two components, sits at the root of the tier it spans.
- **A cross-cutting sweep derives its subjects from a barrel's exports**, so a new symbol is covered the day it ships.

### 2b. Excluded from publish

<!-- rule:libs-testing-test-only-unpublished --> Shipping test modules bloats the package and invites consumers to import test helpers.

### 2c. Import concrete files in tests

<!-- rule:libs-testing-concrete-import --> Importing through the barrel masks the re-export bugs the export gate exists to catch.

The exceptions: a test-fixture namespace is imported by subpath, because consumer tests sit outside the source tree. A test whose subject _is_
the export surface imports it, with the lint rule suppressed at that one import.

## 3. Rules for what a test asserts

### 3a. Assert the escaped form

A renderer escapes every string child, static text included, so assert the escaped form exactly. Assert against the entity map the repository's
own testing document publishes.

The bypasses: an explicitly-trusted HTML value is emitted verbatim, so assert it unescaped. A URL-bearing attribute passes a URL sanitizer, so
assert the placeholder a hostile scheme renders as.

### 3b. Exact match — never substring matching

```ts
// BAD — passes even when the entity encoding is wrong
expect(html).toContain("O'Brien");

// GOOD
expect(html).toBe("<td>O&#39;Brien &amp; Associates</td>");
```

<!-- rule:libs-testing-exact-match --> A partial match hides an encoding bug. A substring check stays legitimate on non-markup strings: an error
message, a log line, a SQL fragment.

### 3c. Render once, assert once

Render through the shared render helper and assert the full markup once, never through a private render path or a second render.

### 3d. Assert the mechanism, not a redundant outcome

**Delete the mechanism the test names; a test that still passes was never testing it.**

The usual failure: the subject is a mechanism, such as a cleared timer, and the assertion reads an outcome a guard clause also produces. A negative
assertion over an optional path, `expect(probe?.[0]).not.toBe("x")`, also passes when `probe` is deleted outright.

Pin the mechanism and that it was armed, in one assertion: `expect(timers).toEqual({ scheduled: 1, fired: 0 })`. Counting the platform's own
invocation is not the call counting §1c bans.

### 3e. Assert the contract, not the implementation restated

**A literal copied from the source under test is not an expected value.** The check: if one rename edited the test and the source together,
would anything go red? If not, the test pins agreement between two files.

The common shapes are a transcribed constant map, a copied registration list and a class string lifted from a recipe. Test what reads the table,
or drive the real entry point and pin what it did.

Take an expected value from somewhere other than the source, strongest first:

1. a published standard's test vectors;
2. a table generated from the domain rule;
3. a real dependency's own answer, such as a real browser's DOM after a real event;
4. the observable outcome of a request, asserted whole.

Where a constant you own _is_ the contract, write it as a literal. Import a value you do not own, so a dependency's change fails the test.

A refusal test that also asserts nothing downstream ran pins what the refusal cost.

### 3f. A deleted claim lands in a test

The test that lands a claim deleted under `CODE_RULES.md` §5e is held to §3d and §3e.

## 4. Fakes over mocks

### 4a. Fake pattern — implement the interface

A fake is an object literal annotated with the real interface, each member the least it can be, so interface drift is a compile error. Ship
recurring fakes from a test-fixture namespace, since a fake each suite hand-rolls drifts per suite.

### 4b. Why fakes over mocks

<!-- rule:libs-testing-no-mock-library --> A mock passes with a stale signature and couples to call order and matchers. To inspect calls, use an
argument-capturing fake (`CODE_RULES.md` §4b).

## 5. Security test requirements

### 5a. Both pass and fail cases required

**Security-sensitive code has a positive case, where the guard allows a valid request, and a negative case, where it blocks one.** A
happy-path-only suite does not merge.

Build the app under test declaratively, as production does, and drive requests through its entry point. A hand-wired handler proves nothing about
the chain, which is where the guards live.

| Feature | Required positive case | Required negative case |
| --- | --- | --- |
| CSRF protection | Valid token → 200 | Missing or invalid token → 403 |
| Origin check | Same-origin → proceeds | Cross-origin → 403 |
| Rate limiting | Under limit → 200 | Over limit → 429 |
| Input validation | Valid input → renders values | Invalid input → renders field errors |
| Content type | Expected type → proceeds | Wrong or missing → 415 |
| Auth middleware | Valid session → proceeds | Missing or expired session → 401 |

Keep a map in `docs/` naming the suite that covers each row.

### 5b. Negative case structure

Assert the exact status **and** the body, which proves the error path rendered rather than that the request exited early:

```ts
expect(res.status).toBe(403);
expect(await res.text()).toBe("Forbidden");
```

"Body is non-empty" asserts nothing; reserve loose checks for runtime-dependent values such as signed tokens.

### 5c. No mocking of security primitives

<!-- rule:libs-testing-no-security-mock --> A mocked guard passes when the guard is deleted. A real implementation that is hard to invoke is a
signal to inject its dependencies.

## 6. The verification gate

### 6a. One command, nested tiers

There is one gate command, with tiers `static ⊆ unit ⊆ runtime ⊆ scheduled` selected by `--tier`. A bare invocation runs `runtime`.

| Moment | Runs |
| --- | --- |
| Interim, while writing | `verify:edit`, as often as it helps; it closes nothing (`AGENT_WORKFLOW.md` §4) |
| Task close, before review | `verify:review` |
| Approval, before the user approves a commit | `verify:commit`, by the verification runner |
| Push to `main`, before the user pushes | `verify:push` on a clean checkout of the commit to push |
| Tag | `verify:push`, by the release command; remote CI then runs `verify:review` on the tag |
| Daily cron | `verify:push` on a fresh checkout of the default branch, by the ledger host |

A browser spec is the developing agent's call: one spec on one engine where a UI change needs confirming, never the whole set.

**An agent runs `verify:push` only for a push or a release the user asked for**, and never plans it into a task or reports it as owed. The push,
the tag and the cron own it, and the cron files a break in the ledger as one open task. One run is enough for all the commits a push to `main`
carries.

**The host's `pre-push` hook, where installed, refuses a commit that run has not passed on**, to `main` and under a version tag. Forge's
`docs/BUILD_TOOLING.md` §2j owns the ruling.

### 6c. The lines between the tiers

A step's tier follows from what it needs, so it is predictable from the step alone:

| Tier | A step belongs here when it |
| --- | --- |
| `static` | judges the source and runs nothing |
| `unit` | runs code in the test process, with nothing installed but the repository's dependencies |
| `runtime` | needs a Worker runtime or a local database, and runs only when the pending changes reach it |
| `scheduled` | is heavy, or judges a finished change; every row at this tier runs whole |

**Cost moves a step only into `scheduled`.** A slow type-aware lint stays in `static`, because a tier chosen by taste is one nobody can predict.
A step is heavy when any of these holds:

- it starts a browser, or runs any suite under Playwright;
- it runs a Worker-runtime suite on every change, with nothing declaring which changes reach it;
- it is a soak, a live-network or a deep property run;
- its test set takes more than 60 seconds, or one test in it more than 10.

A heavy test inside `unit` is split into its own `scheduled` set, never deleted or skipped. The price is that a heavy step's break surfaces at
the next push to `main`, tag or cron run, not at approval.

<!-- rule:libs-testing-no-dropped-case --> A skip or a todo drops its own case, and a focus can drop every other one, while the step still reports
green. A condition on a prerequisite the machine may lack is not a drop: the case runs wherever the prerequisite is installed.

<!-- rule:libs-testing-declares-gate-scripts --> Each name says the moment it guards, so a command learned in one repository works in the next.
The push hook and the cron look for `verify:push` by name, so a repository without it is unguarded and outside the cron.

Below `scheduled`, a step runs only when the pending changes reach it. Derive its reach from a graph a check already holds, never a hand-kept path
list; `scheduled` runs every step whole as the backstop. `selectStepRuns` and `resolveTiers` document selection and table expansion.

### 6d. A scoped run is not a gate run

A narrowed run brands itself scoped, and a selection of zero steps is refused, so a gate that ran nothing never looks like one that passed.
Leaving untouched rows out at `runtime` is the tier's own definition, not a scoping.

### 6e. What the runner promises

The step-list config owns the steps; the gate's `--help` owns the flags. **Every step the run executed passes with zero errors before a task
closes**; one lint warning is a failure. Fix type failures first, since they cascade into misleading lint and test failures.

An absent prerequisite skips its step below `runtime` and fails it from `runtime` up, because those tiers promise a runtime ran. The runner stops at
the first failing step. The verdict is its summary line, never raw tool output; it names the tier and any skipped step, since a green that skipped
a step is a different assurance.
