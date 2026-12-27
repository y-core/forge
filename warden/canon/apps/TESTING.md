---
title: Testing Discipline
description: "The app-request pattern, environment fixtures, exact-match assertions and entity encoding, fakes over mocks, fail-closed expectations, and the gate."
defers:
  - warden/canon/apps/BOUNDARIES.md
  - warden/canon/apps/APP_ARCHITECTURE.md
  - warden/canon/shared/CODE_RULES.md
---

# Testing discipline

## 1. The app-request pattern

**A route is tested through the composition root**: the real app, its real middleware registration and its real route map
([`APP_ARCHITECTURE.md` §1](./APP_ARCHITECTURE.md#1-the-composition-root)). A handler wired by hand proves nothing about the chain, and the chain
is where guards, headers and context live. A test that still passes with every guard removed is not testing the route.

Drive the app through its request entry, which takes a path, a request init and an environment object; the `@y-core/forge/app` README teaches
the call. The environment is an argument, not a global, which is what makes a missing-binding case testable at all.

### 1c. What is still a unit test

**Pure functions, schemas and formatters are tested directly.** Route a test through the app only when the behavior depends on the middleware
chain, the route map or the environment.

## 2. Test placement and the environment fixture

### 2a. Each repository states its test placement once

**A repository records whether tests sit beside their source or in a dedicated directory (`AGENT_GUIDE.md` §8), and holds every test to it.** A
mix of both leaves a reader unable to tell whether a missing neighbor means missing coverage.

**Wherever a test sits, its file name matches the source file it covers**: `headers.ts` is tested by `headers.test.ts`. A dedicated directory may
group tests by the question they answer, but grouping governs placement, never names.

<!-- rule:apps-testing-browser-dir-name --> A dedicated browser directory takes the word of the `test:browser` verb that runs it, so directory and
command read as one name. The rule names a directory that exists; it requires none. A suite that reaches node sits under `tests/`
([`CONFIG_BASELINE.md` §1](./CONFIG_BASELINE.md#1-the-tsconfig-base)).

### 2b. The browser-spec suffix is `*.browser.ts`

<!-- rule:apps-testing-browser-suffix --> The unit runner collects `*.test.*`, `*_test.*`, `*.spec.*` and `*_spec.*`, so a `.spec.ts` browser spec
lands in a bare unit run that cannot execute it. The suffix makes that collision impossible rather than avoided by hand.

**Never narrow the preset's `tests` option to dodge the unit collector.** Narrowing it for a deliberate tier split stays legitimate. A set whose
every spec starts a real runtime, held to its own step, keeps `.test.ts`, because its own runner collects it.

### 2c. The minimum environment fixture

**One shared fixture holds the smallest environment that boots the app**, and every variant spreads and overrides it. The
`@y-core/forge/testing` README teaches the fakes that stand in for its bindings.

- **Every value is obviously a test value.** A secret that looks real will eventually be treated as one.
- **A field is present only because its absence breaks the boot.** A fixture holding every binding the app ever had no longer says what is
  required.

### 2d. Optional bindings are deliberately absent

**A binding the app degrades gracefully without stays out of the minimum fixture**, so its absence proves the degradation path
([`BOUNDARIES.md` §5b](./BOUNDARIES.md#5b-required-false--non-security-features-only)). Add it only in the test that exercises it; on the shared
fixture it silently deletes that coverage.

A rate limiter is not such a binding: its absence answers `503`, so leaving it out asserts the refusal
([`WORKERS_PLATFORM.md` §3b](./WORKERS_PLATFORM.md#3b-an-absent-limiter-fails-closed)).

### 2e. A configuration file gets no test

<!-- rule:apps-testing-no-config-test --> A config holds no logic to exercise, so its test can only restate the file and break on every legitimate
edit. Test the code that reads it instead: for a route map, that each declared path reaches a handler (§3e).

## 3. Rules for what a test asserts

### 3a. Exact match — never substring matching on markup

```ts
// BAD — passes even when the entity encoding is wrong
expect(html).toContain("O'Brien");

// GOOD — catches encoding exactly
expect(html).toBe("<td>O&#39;Brien &amp; Associates</td>");
```

**Shorten an assertion that is too long by extracting the element under test and asserting it exactly**, never by switching to a substring
match. A substring match stays legitimate on a non-markup string: an error message, a log line, a query fragment.

### 3b. Removing nondeterminism from page output

A page carries per-request values such as a CSP nonce, a CSRF token or a generated id. **Remove the nondeterminism; never weaken the
assertion.** Prefer replacing each such token with a fixed placeholder and asserting the whole document exactly. Where that costs more than the
test is worth, assert the exact markup of the element under test. **Assert the value's shape separately**: present, non-empty, and different
across two requests.

### 3c. The entity encoding map

| Character | Escaped form |
| --- | --- |
| `'` | `&#39;` |
| `&` | `&amp;` |
| `<` | `&lt;` |
| `>` | `&gt;` |
| `"` | `&quot;` |

<!-- rule:apps-testing-escaped-markup --> A renderer escapes every string child, static or interpolated, so an expectation holding the raw
character passes only against a renderer that failed. A URL-bearing attribute is sanitized, so a hostile scheme renders as a safe placeholder;
assert that form.

### 3d. Headers and status are always exact

<!-- rule:apps-testing-exact-header-status --> A range check on a status passes for `403` when the test meant `422`, the distinction
[`BOUNDARIES.md` §2d](./BOUNDARIES.md#2d-rejection-status-discipline) exists to keep.

### 3e. Assert the contract, not the implementation restated

Apply both checks before a test counts as written; each catches what the other misses.

**The deletion check: delete the mechanism the test names, and a test that still passes never tested it.** Such a test reads an outcome that
a second mechanism also produces, usually a guard clause whose early return makes "nothing happened" true anyway. Pin the mechanism and that it
was armed: "the timer never fired" is worthless without "a timer was scheduled". A negative assertion over an optional path, such as
`expect(probe?.[0]).not.toBe("x")`, passes when `probe` is absent.

**The copied-literal check: if one rename edited the test and the source together, would anything go red?** If not, the test pins agreement
between two files, not behavior. The common shapes are a constant map asserted back entry by entry, a middleware roster or command list copied as
names, and a class string lifted from a recipe. Assert what reads the table, or drive a request through the real stack and pin which mount got
which guard.

This does not weaken §3a: the exact markup a view emitted, written out whole, **is** the contract. §3e refuses an expectation recomposed from the
source's own constants.

**Take the expected value from outside the source.** Strongest first: a published standard's test vectors, a table generated from the
domain rule, a real dependency's own answer, then the whole observable outcome of a request.
Write a constant that is the contract as a literal. Import a value the repository does not own, such as a library's cap, so a library
change fails here.

**Negative space is evidence.** A refusal test that also pins that nothing downstream ran, with no statement issued, no row written and no call
made, proves what the refusal cost.

### 3f. A deleted claim lands in a test

The test that lands a claim deleted under
[`CODE_RULES.md` §5e](../shared/CODE_RULES.md#5e-a-behavioral-claim-is-an-assertion) is held to §3e.

## 4. Fakes over mocks

### 4a. Fake pattern — implement the interface

**A fake is a plain object literal typed to the real interface**, so interface drift breaks the test at compile time. Prefer the shared library's
fixtures to a hand-rolled fake, which drifts per suite.

<!-- rule:apps-testing-no-mock-library --> A mock library detects no API change, couples the test to call order, and passes against a stale
signature.

### 4b. Stubbing an outbound call

<!-- rule:apps-testing-network-seam-stub --> Replacing the global fetch keeps the service's request shaping, error mapping and `Result`
construction under test; replacing the service deletes the code the test was for. A **handler** test is the exception: there the service is a
collaborator, so inject a fake service and assert the handler's branch on each outcome.

## 5. Security and fail-closed expectations

### 5a. Both pass and fail cases required

**Every security-sensitive feature has a case the guard allows and a case it blocks.** A happy-path-only suite is not merged.

| Feature | Positive case | Negative case |
| --- | --- | --- |
| CSRF protection | Valid token → 200 | Missing or invalid token → 403 |
| Origin check | Same-origin → proceeds | Cross-origin → 403 |
| Expected client hints | Present → proceeds | Absent → 403 |
| Rate limiting | Under limit → 200 | Over limit → 429 |
| Input validation | Valid input → renders values | Invalid input → renders field errors |
| Content type | Expected type → proceeds | Wrong or missing → 415 |
| Body size | Under cap → proceeds | Over cap → 413 |

**Record a map naming the suite that covers each row** (`AGENT_GUIDE.md` §8); an unmapped matrix is a checklist, not coverage.

### 5b. One test per rejection path

**Write one case per way a request can be refused**, each valid in every respect but the one it tests. A single "invalid request" case passes once
any guard fires, so it stays green after its own guard is deleted.

### 5c. Negative case structure

**A negative case asserts the exact status and the exact element carrying the error** (§3a), which proves the error path renders. "Body is
non-empty" asserts nothing.

**A guarded route that answers 200 where the test expected a refusal has a hole.** Investigate the root cause; never adjust the assertion to the
observed status.

### 5e. No mocking of security primitives

<!-- rule:apps-testing-no-mock-security-primitive --> A mocked guard is a test that passes when the guard is deleted. Mint a real token with the
utility the app uses and let the real verifier check it against a fake binding. A primitive too hard to invoke is a signal to inject its
dependencies.

## 6. The verification gate

### 6a. One command, nested tiers

**One gate command runs four nested tiers, `static ⊆ unit ⊆ runtime ⊆ scheduled`, selected with `--tier`.** A bare run is `runtime`, the
approval gate. The `@y-core/forge/tooling/gate` README teaches the flags, and the app's step table is the only list of its rows.

**A run passes only when every step it ran reports zero errors**; one lint warning is a failure. Fix type errors first, since they cascade into
misleading lint and test failures.

**A step's tier follows from what it needs:**

| Tier | A step belongs here when it |
| --- | --- |
| `static` | judges the source and runs nothing |
| `unit` | runs code in the test process, with nothing installed but the app's dependencies |
| `runtime` | needs workerd or a local database, and runs only where the pending changes reach it |
| `scheduled` | is heavy, or judges a finished change such as the deployed bundle |

**A heavy step goes to `scheduled`, the only boundary cost decides.** A step is heavy when it:

- starts a browser, or runs any suite under Playwright, a Worker-runtime suite included;
- runs a Worker-runtime suite on every change, with nothing declaring which changes reach it;
- is a soak, live-network or deep property run;
- takes more than 60 seconds for its set, or more than 10 seconds for one test.

A step that is not heavy stays where its needs put it, however slow it feels.

<!-- rule:apps-testing-split-not-dropped --> Dropping a heavy test loses its coverage for good, while moving it costs only latency: a break
surfaces at the next push to `main`, tag or cron run, never at approval.

**A table declares each tier as its own list in run order, each tier above `static` leading with a reference to the tier below.** A
fail-fast run then stops on the fastest check. A row changes tier by moving, never by being declared twice.

**An absent prerequisite skips its step below `runtime` and fails it from `runtime` up**, because those tiers promise a runtime ran. The tier
and any skip are part of the verdict: a green that skipped a step is not the green that ran it. A scoped run, narrowed by `--only` or
`--affected`, is never a gate green.

<!-- rule:apps-testing-declares-gate-scripts --> Each name says the moment it guards. The push hook, the tag and the cron look for `verify:push`
by name, so an app lacking it is unguarded and outside the cron ([`CONFIG_BASELINE.md` §4](./CONFIG_BASELINE.md#4-the-script-set)).

### 6d. Port slots declare a port and address

| Slot | Port | Bind address | Used by |
| --- | --- | --- | --- |
| The app's dev server | 8787 | `0.0.0.0` | `bun run dev`, and anything reaching it across the container network |
| The browser set | 8788 | `127.0.0.1` | `test:browser`, and the `dev:browser` script that attaches to it |
| Ad-hoc observation | 8789 | `127.0.0.1` | Reserved; a repository claims it only when it has a use |

**The bind address is load-bearing.** `0.0.0.0` makes 8787 reachable from other containers, so a browser set bound there answers **as** the dev
server, driving the real app against its real bindings and database.

<!-- rule:apps-testing-origin-spelling --> The allowed-origin check compares strings, so `https://localhost:8788` and `https://127.0.0.1:8788`
differ, and the wrong one fails the run's own origin guard. Several Workers cannot share one IP: a `__Host-` cookie is scoped by host, and a
passkey RP ID cannot be an IP. The `@y-core/forge/tooling/playwright` README teaches serving each Worker on its own host.

<!-- rule:apps-testing-port-in-runner --> The port is the harness's property; moving the app's declared number moves the app.

<!-- rule:apps-testing-ephemeral-port --> A fixed port is for a server a human starts or attaches to, and wrangler's `createTestHarness`
`listen()` already takes a free port from the OS. A fixed 8788 still collides when two repositories' browser sets run at once; an
environment-variable override fixes that.

<!-- rule:apps-testing-no-reuse-server --> The dev command builds the stylesheet at boot, so a reused server measures the previous layout and
reports it as current. A repository that cannot meet this records the exception and its compensating control.

### 6e. One tier per moment

| Moment | Command |
| --- | --- |
| Interim, while writing | `bun run verify:edit`, as often as it helps; it closes nothing |
| Task close, before review | `bun run verify:review` |
| Approval, before the user approves a commit | `bun run verify:commit`, by the verification runner |
| Tag | `bun run verify:push`, run by `forge release`; the remote CI then runs `verify:review` on the tag |
| Push to `main`, before the user pushes | `bun run verify:push` on a clean checkout of the commit to push |
| Push to `production` | nothing more for the commit pushed to `main`; `bun run verify:push` on any other commit of `main` |
| Daily cron | `bun run verify:push` on the default branch as committed, run by the ledger host |

**`verify:push` belongs to the push, the tag and the cron.** An agent runs it only for a push, a release or a deploy the user asked for, and
never plans it into a task or reports it as owed. One run is enough for all the commits a push to `main` carries. A break any of these runs finds
reaches the ledger as a task.

**The host's `pre-push` hook, where installed, refuses a commit that run has not passed on**, to `main`, to `production` and under a version tag.
An app deploys from `production`, which takes only commits already on `main`. Forge's `docs/BUILD_TOOLING.md` §2j and
`docs/CLOUDFLARE_TOOLING.md` §2 own the rulings, and the `@y-core/forge/tooling/cf` README teaches the steps.

**The browser set starts at `scheduled`**, because a browser makes a step heavy (§6a). Between pushes to `main`, a browser spec is the developing
agent's call: one spec on one engine, `bun run test:browser -- <spec>`, where a UI change needs confirming. That run is scoped, never a task
check.

**Chromium is the browser set's engine.** An app needing wider compatibility merges `createCrossEngineStep()` into its `scheduled` tier, and
then every spec runs on Firefox and WebKit too; it tags no cross-engine subset. Its wiring is in the `@y-core/forge/tooling/gate` README.
An engine difference is fixed, or skipped as the case's first line with
`test.skip(browserName === "…", "<task-id>: <symptom on this engine>")` after the task is filed. A spec needing a Chromium-only capability, such
as the CDP virtual authenticator, is skipped the same way.

<!-- rule:apps-testing-no-retries --> A retry turns an intermittent failure into a green.

**A browser run takes no more workers than its Playwright server's client limit**, the default, because an extra worker only queues. A set whose
specs share one database sets `1` and says why.
