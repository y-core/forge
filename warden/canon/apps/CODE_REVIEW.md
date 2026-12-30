---
title: Code Review Standards
description: "How to review an application: the blocking invariants, tiered detection with a command per rule, severity calibration, verification, and known false positives."
defers:
  - warden/canon/shared/AGENT_WORKFLOW.md
  - warden/canon/shared/CODE_RULES.md
  - warden/canon/shared/PLAIN_LANGUAGE.md
  - warden/canon/apps/TESTING.md
  - warden/canon/apps/BOUNDARIES.md
---

# Code review standards

## 1. How a review proceeds

### 1a. Preparing before the review starts

1. **Run the `unit` tier yourself on the tree under review** (`AGENT_WORKFLOW.md` §4), so a pre-existing failure is not blamed on the change.
   Neither the author's report of a green check nor a reuse without a pass on these exact bytes stands in for it. Where the scope is not
   the checkout as it stands, say so. The full gate is not the reviewer's to run.
2. **Read the route map, then the controller binding.** Together they say which routes exist and what guards each, the question most findings
   turn on. Skipping this produces the most common false positive: a "missing" guard that sits in the route's middleware list.
3. **Read each changed handler end to end** before judging any line in it.
4. **Note which library capabilities are imported and which are re-implemented**
   ([`FORGE_CONSUMPTION.md` §1a](./FORGE_CONSUMPTION.md#1a-the-check-before-writing-code)).
5. Work §2, then §3a, §3b and §3c. Verify each finding per §5 and classify it per §4.

### 1b. Review output format

**Name the consequence, not the rule.** Every finding carries these fields, impact first, because impact decides whether a busy reader acts:

- **Impact**: what an attacker gets, or what breaks, in one sentence.
- **Where**: `path/file.ts:123` and the function name.
- **What**: the untrusted source, the dangerous operation it reaches, and why nothing between stops it.
- **Exploit scenario**: what the caller sends, what the code then does, what they get back.
- **Preconditions**: what has to be true, such as a session or a flag. Write "none" when it applies; it is the strongest value.
- **Fix**: an outcome aimed at the root cause. Fix the sink; patching one caller leaves the next.

**A finding whose exploit scenario reads "an attacker could somehow" is a §5 question, not a finding**; downgrade it.

    Impact: Any unauthenticated caller can read the whole users table, password hashes included.
    Where: api/users.ts:88, in `searchUsers`.
    What: `req.query.q` is concatenated into the SQL string unescaped; the only check is a length cap at line 61.
    Exploit scenario: GET /api/users?q=' UNION SELECT email, password_hash FROM users-- returns every row.
    Preconditions: none — the endpoint is unauthenticated.
    Fix: parameterize the query in `searchUsers`, the one function every caller reaches the sink through.

Group findings by file, then by severity, critical first. **Never write a secret's value into a finding** (`AGENT_WORKFLOW.md` §7). A prose
finding cites the `doc-standard` rule it breaks by its `DOC-` id (`PLAIN_LANGUAGE.md` §1).

## 2. Invariants that block a merge

**Any one of these blocks a merge, whatever the argument about its severity.**

| Invariant | Owner |
| --- | --- |
| No deprecation shim or backward-compatible path before v1.0.0 | This section |
| No hardcoded secret, key or credential in source | §3c |
| Every state-changing route is guarded by a covering chain group or its route middleware, never inline | [`BOUNDARIES.md` §2b](./BOUNDARIES.md#2b-guards-are-declared-never-inline) |
| Untrusted input is validated at the boundary; services take typed objects | [`BOUNDARIES.md` §3a](./BOUNDARIES.md#3a-the-boundary-rule) |
| Security-critical paths fail closed, and no verification error is swallowed | [`BOUNDARIES.md` §5](./BOUNDARIES.md#5-security-dependencies-fail-closed) |
| No PII reaches a log record | [`BOUNDARIES.md` §4](./BOUNDARIES.md#4-no-pii-in-logs) |
| Browser-only code is never imported from a Worker path | [`BOUNDARIES.md` §1](./BOUNDARIES.md#1-ssr-versus-browser--the-hard-runtime-boundary) |
| No module-level mutable state written per request | [`CODE_RULES.md` §1a](../shared/CODE_RULES.md#1a-no-module-level-mutable-variables) |
| A wrapped dependency is never imported outside the library facade | [`FORGE_CONSUMPTION.md` §2a](./FORGE_CONSUMPTION.md#2a-import-through-the-library-subpath-always) |
| A security surface is never worked around locally | [`FORGE_CONSUMPTION.md` §3d](./FORGE_CONSUMPTION.md#3d-what-is-never-worked-around-locally) |
| A security guard has both a pass and a fail test | [`TESTING.md` §5a](./TESTING.md#5a-both-pass-and-fail-cases-required) |
| Each behavior a change adds or alters has a test seen to fail without it | [`CODE_RULES.md` §4c](../shared/CODE_RULES.md#4c-a-change-starts-from-a-failing-test) |
| A behavioral claim deleted from a comment is landed as an assertion | [`TESTING.md` §3f](./TESTING.md#3f-a-deleted-claim-lands-in-a-test) |
| No interface field carries a gloss that spells its own name back | [`CODE_RULES.md` §5f](../shared/CODE_RULES.md#5f-a-field-is-a-symbol) |

**The pre-1.0 shim ban is the one most often argued away.** A shim in production becomes unremovable once anything depends on it, which is what
a pre-1.0 version exists to avoid.

## 3. Detection by tier

### 3a. Tier 1 — gated

**A rule with a gate step is not a review item**: run the gate and read its output. The typecheck, lint, test and asset-build steps, and
`validate-comment-budget` for the comment budget, hold their rules whole. **If a Tier-1 check passes and you still believe the rule is broken,
the check is wrong: fix the check, not the review.**

### 3b. Tier 2 — pattern sweep with triage

**Run `warden check` and read each hit against the triage it carries.** Each pattern is a register entry with its false-positive class beside
it, and `warden check` prints the `rg` command that reproduces it. A `warn` hit is a candidate, not a verdict; a `fail` pattern already holds in
the gate.

- <!-- rule:apps-code-review-raw-env --> Configured values are validated once
  ([`APP_ARCHITECTURE.md` §3a](./APP_ARCHITECTURE.md#3a-typed-config-access)).
- <!-- rule:apps-code-review-controller-fetch --> Layer skipping ([`APP_ARCHITECTURE.md` §2c](./APP_ARCHITECTURE.md#2c-no-layer-skipping)).
- <!-- rule:apps-code-review-facade-breach --> The consumer lint base refuses each wrapped package
  ([`FORGE_CONSUMPTION.md` §2a](./FORGE_CONSUMPTION.md#2a-import-through-the-library-subpath-always)).
- <!-- rule:apps-code-review-client-import --> The runtime boundary
  ([`BOUNDARIES.md` §1b](./BOUNDARIES.md#1b-splitting-a-component-across-the-boundary)).
- <!-- rule:apps-code-review-script-nonce --> A strict policy refuses a script the nonce does not name.
- <!-- rule:apps-code-review-substring-markup --> Exact match
  ([`TESTING.md` §3a](./TESTING.md#3a-exact-match--never-substring-matching-on-markup)).
- <!-- rule:apps-code-review-host-header-url --> A header trusted without a decision to trust it
  ([`BOUNDARIES.md` §3c](./BOUNDARIES.md#3c-trust-boundaries-on-inbound-headers)).
- <!-- rule:apps-code-review-open-redirect --> A local check is the surface
  [`FORGE_CONSUMPTION.md` §3d](./FORGE_CONSUMPTION.md#3d-what-is-never-worked-around-locally) keeps out of application code.
- <!-- rule:apps-code-review-method-override --> A route answers only the method it declares
  ([`BOUNDARIES.md` §2e](./BOUNDARIES.md#2e-a-route-answers-only-the-method-it-declares)).

### 3c. Tier 3 — judgment

No command decides these. Read the named code and answer the question.

**Hardcoded secrets.** In every added constant and fixture: _does any string look like a key, token or hex secret that is not obviously a test
value?_ A 64-character hex literal is fine in a fixture and fatal in a config module
([`TESTING.md` §2c](./TESTING.md#2c-the-minimum-environment-fixture)).

**Guard placement and order.** In the chain declaration and controller binding, not the handler: _does each guard sit where
[`BOUNDARIES.md` §2b](./BOUNDARIES.md#2b-guards-are-declared-never-inline) puts it, in the order
[`BOUNDARIES.md` §2c](./BOUNDARIES.md#2c-guard-order-within-a-route) gives?_ A state-changing route guarded by neither is the finding.

**Fail-closed posture.** Around every security dependency and every `try`: _when the binding, key or header is absent, does the code refuse
or continue?_ A `catch` that proceeds is the defect ([`BOUNDARIES.md` §5c](./BOUNDARIES.md#5c-no-silent-error-swallowing)).

**Validation reach.** In each service signature: _does any parameter take raw form data, a query string or an unvalidated record?_

**Login and logout routes.** _Is each guarded like any state-changing route, though no session exists before login?_ An unguarded login form
lets another site sign a visitor in as the attacker. _Is the session established through the library's session handling, not a cookie of the
app's making?_

**Inbound webhooks.** On every route a third party calls: _is the signature verified through the library before the body is acted on, and
refused where the library has no verifier?_

**Shared cacheability.** On every response declared `public`: _is the body the same for every reader, or does it read the session, name the
visitor or set a cookie?_ ([`BOUNDARIES.md` §6a](./BOUNDARIES.md#6a-a-per-visitor-response-is-never-public))

**Re-implementation.** For each new utility: _does the library's export map already publish it?_

**Async lifetime.** For every promise handed to a post-response hook: _does it cover all the work the function started, or only the headline
one?_ ([`WORKERS_PLATFORM.md` §2c](./WORKERS_PLATFORM.md#2c-cover-every-started-promise))

**Test sufficiency.** For each new test: _if the mechanism it names were deleted, would it still pass?_
([`TESTING.md` §5b](./TESTING.md#5b-one-test-per-rejection-path)) Where the task's resolution gives no red proof, get one as
[`CODE_RULES.md` §4c](../shared/CODE_RULES.md#4c-a-change-starts-from-a-failing-test) says.

**Test derivation.** For each new test: _would one rename applied to the test and its source together turn anything red?_ If not, it pins
agreement between two files, not behavior ([`TESTING.md` §3e](./TESTING.md#3e-assert-the-contract-not-the-implementation-restated)).

**Weakened bar.** For each skipped or deleted test, removed assertion, new suppression or `warden-allow`, raised baseline and new detector
exclusion: _does the change or the task's resolution say why the check may be weaker?_

**Name reachability.** For each new export: _could a reader who knows the domain but not this code name it from the question it answers, and
does any word in it earn nothing?_ (`CODE_RULES.md` §7)

**Prose that earns nothing.** In every comment and README paragraph: _does this sentence say what the name, type, signature or a test does
not?_ A field gloss, a symbol restatement and a narrated mechanism are one defect at three scales (`CODE_RULES.md` §5b). A sentence asserting
behavior asks _which test pins this?_, and where none does, the missing assertion is the finding (`CODE_RULES.md` §5e).

**Net entropy.** Last, the change as a whole: _is the repository more ordered for it, within the change's footprint?_ A green gate does not
clear entropy (`AGENT_WORKFLOW.md` §1b).

## 4. Calibrating a finding's severity

- **Critical, blocks merge.** Any §2 invariant; a missing guard on a reachable state-changing route; an inline script without a nonce; a
  service accepting raw form data.
- **Major, fixed before merge.** A handler calling an external API directly, or a view holding business logic or a service call. A route
  outside the route map, or a re-implemented library capability. A guarded route missing its fail-case test, or wrong guard order. A raw
  environment read for a configured value, a failing gate step, or a comment outside the budget. A weakened bar with no stated reason (§3c).
- **Minor, a nit fixed before the commit.** An export with no TSDoc line; a substring assertion where an exact one fits; an unused import; an
  imperative loop where an array method reads better.
- **Informational, a nit fixed before the commit.** An edge-case test beside a covered path; a performance cost with no security impact that a
  local change removes; a missing second layer where another layer already blocks the attack.

**Calibrate by consequence, not effort**: a one-character fix to a fail-closed check is Critical. **A speculative observation is not a
finding**, since no change closes it. What a severity does in the ledger is `AGENT_WORKFLOW.md` §5a's.

**Excess prose is Major and absent prose is Minor, deliberately**: a missing line costs one read, while an unbudgeted one is re-read on every
pass and goes stale silently. The same holds for a README section restating a signature or narrating the code. "Expand this comment" and
"document this more fully" are not findings.

**Prose holding a fact that has another home is Major** (`AGENT_GUIDE.md` §8). That covers a duplicated fact, a restated rule or behavior, an
unregistered `shall`, TSDoc that repeats the signature, and a document that grew while no check grew with it.

## 5. Verify a finding by disproving it

**Try to disprove each finding; it survives only if the attempt fails.** A review that looks for confirmation confirms almost everything, and a
reader who finds two false positives stops trusting the rest. Before reporting:

1. **Read the whole function**, not the flagged line.
2. **Check the controller binding before calling a guard missing**; this is the highest-yield check.
3. **Run the gate** to tell a type error from a style preference.
4. **Search for the library export before calling something re-implemented.**
5. **Check the runtime before calling an API unavailable**: `crypto.subtle`, streams and `URL` all exist in Workers.

**A security finding shows the whole path**: who acts, what they send, which control the input gets past, and what it reaches. Missing any one,
it has found a pattern, not an attack.

**An unverified finding is reported as a question**, naming the one fact not established and the file or command that would settle it.

## 6. Valid patterns — do not flag

| Pattern | Why it is correct |
| --- | --- |
| A 503 from a rate-limited route when the limiter binding is absent outside `forge cf dev` | It fails closed by design ([`WORKERS_PLATFORM.md` §3b](./WORKERS_PLATFORM.md#3b-an-absent-limiter-fails-closed)) |
| A minimum test environment missing optional bindings | It proves degradation ([`TESTING.md` §2d](./TESTING.md#2d-optional-bindings-are-deliberately-absent)) |
| A `*.dev.ts` target behind an `imports` alias, layering a weaker policy | The split is structural ([`APP_ARCHITECTURE.md` §1c](./APP_ARCHITECTURE.md#1c-development-relaxations-are-modules-the-build-selects)) |
| A trusted raw HTML value for an inline script | A pre-paint script needs it; it carries a nonce and no interpolation |
| `export const X = …` at module scope | A constant is not mutable state (`CODE_RULES.md` §1c) |
| A camelCase module `const` holding a handle, function or call result (`createContextVar(...)`, `cva(...)`) | Only a fixed setting is a module constant (`CODE_RULES.md` §7e) |
| A mutable module-scope cache in a browser-only module | Browser-only modules are exempt (`CODE_RULES.md` §1e) |
| A value constructor not following `create*` | The documented naming exception ([`ERROR_HANDLING.md` §1a](./ERROR_HANDLING.md#1a-the-unified-result-primitive)) |
| A page view composing its own layout | Presentation belongs to the view ([`APP_ARCHITECTURE.md` §2d](./APP_ARCHITECTURE.md#2d-views-are-pure)) |
| A raw binding read for a binding _object_ | The config rule covers configured scalars only ([`APP_ARCHITECTURE.md` §3a](./APP_ARCHITECTURE.md#3a-typed-config-access)) |
| No ambient type packages in the compiler config | Platform types come from generated declarations |
| A non-null assertion in a test file | The lint config relaxes it for tests only |
| `@public` / `@internal` on a TSDoc line | Budgeted machine-readable markers (`CODE_RULES.md` §5a) |

**An app's own record extends this table, never replaces it** (`AGENT_GUIDE.md` §8), adding repository-specific patterns such as a fail-open surface
ratified under [`BOUNDARIES.md` §5d](./BOUNDARIES.md#5d-recording-a-fail-open-exception). A reviewer reads both.
