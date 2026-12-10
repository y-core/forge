---
title: Code Review Standards
description: "How to review an application: the blocking invariants, tiered detection with a command per rule, severity calibration, verification, and known false positives."
---

# Code review standards

> Owns the review process: what blocks a merge, how to _detect_ each violation rather than hand-inspect for it, how to calibrate severity, and which
> suspicious-looking patterns are correct.
>
> **This document restates no rule that another document owns.** Such a rule appears here as its gate step (§3a), its register pattern (§3b), or a
> link to the document that owns it. To know _why_ a rule exists, follow the link.
>
> Reader: whoever reviews an application change, a person or an agent.
>
> Defers to: the document each invariant and detection row links, for the rule itself; [`AGENT_WORKFLOW.md`][aw-4] §4 for the task check the
> reviewer runs as its baseline; [`TESTING.md`][t-6] §6 for the gate's tiers; [`PLAIN_LANGUAGE.md`][pl-1] §1 for a prose finding, cited by its
> `DOC-` id.

---

## 0. Quick Reference

- §1 How a review proceeds: what to do before and while reviewing
- §1a Preparing before the review starts: establish a green baseline and read the route map
- §1b Review output format: the fields a finding carries, impact first
- §2 Invariants that block a merge: each invariant and the document that owns it
- §3 Detection by tier: how each rule is actually checked
- §3a Tier 1 — gated: rules a gate step already proves
- §3b Tier 2 — pattern sweep with triage: `warden check`, and the rules its patterns hold
- §3c Tier 3 — judgment: what to read when no command can decide
- §4 Calibrating a finding's severity: critical, major, minor, informational
- §5 Verify a finding by disproving it: the default is reject, and what to check before reporting
- §6 Valid patterns — do not flag: correct code that looks wrong

---

## 1. How a review proceeds

### 1a. Preparing before the review starts

1. **Establish a green baseline** — run the `unit` tier yourself on the tree under review before reviewing, so pre-existing failures are not
   attributed to the change (`AGENT_WORKFLOW.md` §4). A reuse answers only from a receipt for those exact bytes (`TESTING.md` §6c), so the
   author's report of a green task check never does. Where the scope is not the checkout as it stands, the baseline speaks for the checkout
   and the report says so. The full gate is not the reviewer's to run.
2. **Read the route map, then the controller binding.** Together they answer "which routes exist and what guards each one" — the single question
   most review findings turn on.
3. **Read each changed handler end to end** before judging any line in it.
4. **Note which library capabilities are imported versus re-implemented** ([`FORGE_CONSUMPTION.md`][fc-1a] §1a).
5. Work §2, then §3a → §3b → §3c. **Verify per §5 before reporting; classify per §4.**

**A pre-review that skips step 2 produces the single most common false positive**: claiming a guard is missing when it is present in the route's
middleware list.

### 1b. Review output format

**Name the consequence, not the rule.** A finding that only cites a rule number gives the author nothing to weigh, and a reader who has to look the
rule up before they can judge the finding will not look it up.

Every finding carries six fields, in this order. The order matters: a busy engineer decides in about ninety seconds whether to act, and impact
is what decides it.

- **Impact** — what an attacker gets, or what breaks, in one sentence. First, because it sets priority.
- **Where** — `path/file.ts:123`, and the function name.
- **What** — two or three sentences: the untrusted source, the dangerous operation it reaches, and why nothing in between stops it.
- **Exploit scenario** — concrete. Not "an attacker could inject SQL": what they send, what the code then does, and what they get back.
- **Preconditions** — what has to be true for this to work: an authenticated session, a feature flag, a specific deployment. An empty list is worth
  writing, because "none" is the strongest version of this field.
- **Fix** — stated as an outcome, and aimed at the root cause. The sink is where the fix belongs; patching one caller leaves the next one.

**If you cannot write the exploit scenario, downgrade the severity**: one that reads "an attacker could somehow" is a §5 question, not a finding.

Not this:

    [api/users.ts:88] Possible SQL injection
    Severity: High
    The query may be vulnerable to injection. Consider parameterized queries as a best practice.

This:

    Impact: Any unauthenticated caller can read the whole users table, password hashes included.
    Where: api/users.ts:88, in `searchUsers`.
    What: `req.query.q` is concatenated into the SQL string at line 88. It is never escaped or
      parameterised, and the only validation on the path is a length cap applied at line 61.
    Exploit scenario: GET /api/users?q=' UNION SELECT email, password_hash FROM users-- returns
      every row in the response body, which the endpoint renders without filtering.
    Preconditions: none — the endpoint is unauthenticated.
    Fix: parameterise the query in `searchUsers`. Every caller reaches the sink through this one
      function, so fixing it there closes the class rather than this instance.

A report groups its findings by file, then by severity, critical first. **Never write a secret's value into a finding** (`AGENT_WORKFLOW.md` §7).

---

## 2. Invariants that block a merge

**Any one of these blocks a merge, whatever the argument about its severity.**

| Invariant | Owner |
| --- | --- |
| No deprecation shim or backward-compatible path before v1.0.0 | This section, below the table |
| No hardcoded secret, key, or credential in source | §3c |
| Every state-changing route is guarded by a covering chain group or its route middleware, never inline | [`BOUNDARIES.md`][b-2b] §2b |
| Untrusted input is validated at the boundary; services take typed objects | [`BOUNDARIES.md`][b-3a] §3a |
| Security-critical paths fail closed, and no verification error is swallowed | [`BOUNDARIES.md`][b-5] §5 |
| No PII reaches a log record | [`BOUNDARIES.md`][b-4] §4 |
| Browser-only code is never imported from a Worker path | [`BOUNDARIES.md`][b-1] §1 |
| No module-level mutable state written per request | [`CODE_RULES.md`][cr-1a] §1a |
| A wrapped dependency is never imported outside the library facade | [`FORGE_CONSUMPTION.md`][fc-2a] §2a |
| A security surface is never worked around locally | [`FORGE_CONSUMPTION.md`][fc-3d] §3d |
| A security guard has both a pass and a fail test | [`TESTING.md`][t-5a] §5a |
| No comment outside the permitted budget | [`CODE_RULES.md`][cr-5a] §5a |
| A behavioral claim deleted from a comment is landed as an assertion | [`CODE_RULES.md`][cr-5e] §5e, [`TESTING.md`][t-3f] §3f |
| No interface field carries a gloss that spells its own name back | [`CODE_RULES.md`][cr-5f] §5f |

**The pre-1.0 shim ban is the one most often argued away.** A shim shipped to production is unrecoverable once anything depends on it, which is
what a pre-1.0 version exists to avoid.

---

## 3. Detection by tier

### 3a. Tier 1 — gated

**A rule with a gate step is not a review item**: run the gate and read its output.

| Rule class | detect |
| --- | --- |
| Type correctness across every changed signature | the typecheck step |
| Style violations and banned import patterns | the lint step |
| Behavior of the changed route or service | the test runner, scoped to the changed path |
| Markup referencing an asset the pipeline does not produce | the asset build |
| A comment outside the budget, and a field gloss that earns nothing | `bun run verify --only validate-comment-budget` |

**If a Tier-1 check passes and you still believe the rule is violated, the check is wrong — fix the check, not the review.**

### 3b. Tier 2 — pattern sweep with triage

**Run `warden check` and read each hit against the triage it carries.** Each pattern is a register entry with its
false-positive class beside it. The sweep is therefore one call, and each command lives once, in the register. `rg` reproduces any pattern, and
`warden check` prints its command. A `warn` hit is a candidate, not a verdict. A `fail` pattern already holds in the gate.

- <!-- rule:apps-code-review-raw-env --> Configured values are validated once ([`APP_ARCHITECTURE.md`][aa-3a] §3a).
- <!-- rule:apps-code-review-controller-fetch --> Layer skipping ([`APP_ARCHITECTURE.md`][aa-2c] §2c).
- <!-- rule:apps-code-review-facade-breach --> The consumer lint base refuses each wrapped package ([`FORGE_CONSUMPTION.md`][fc-2a] §2a).
- <!-- rule:apps-code-review-client-import --> The runtime boundary ([`BOUNDARIES.md`][b-1b] §1b).
- <!-- rule:apps-code-review-script-nonce --> A strict policy refuses a script the nonce does not name.
- <!-- rule:apps-code-review-substring-markup --> Exact match ([`TESTING.md`][t-3a] §3a).
- <!-- rule:apps-code-review-host-header-url --> A header trusted without a decision to trust it ([`BOUNDARIES.md`][b-3c] §3c).
- <!-- rule:apps-code-review-open-redirect --> A local check is the surface [`FORGE_CONSUMPTION.md`][fc-3d] §3d keeps out of application code.
- <!-- rule:apps-code-review-method-override --> A route answers only the method it declares ([`BOUNDARIES.md`][b-2e] §2e).

The comment budget is gated (§3a) and carries no command here. What a gate cannot decide — whether a sentence earns its place — is §3c.

### 3c. Tier 3 — judgment

No command decides these. Read the named files and answer the named question.

**Hardcoded secrets.** Read every added constant and test fixture. _Does any string look like a key, token, or hex secret that is not obviously a
test value?_ A 64-character hex literal is fine in a fixture and fatal in a config module ([`TESTING.md`][t-2c] §2c).

**Guard placement and order.** Read the chain declaration and the controller binding, not the handler. _Is every check that needs only the
request — shape, origin, an address-keyed limit — in a chain guard group covering the route, every identity or parameter check in the route's
middleware list, and the whole in the order [`BOUNDARIES.md`][b-2c] §2c requires?_ A state-changing route guarded by neither is the
finding; an empty middleware list under a covering group is not. An inline guard is invisible to that audit even when it works.

**Fail-closed posture.** Read every new conditional around a security dependency, and every `try`. _When the binding, key, or header is absent, does
the code refuse — or continue?_ A `catch` that proceeds is the defect ([`BOUNDARIES.md`][b-5c] §5c).

**Validation reach.** Read each service signature. _Does any parameter accept raw form data, a query string, or an unvalidated record?_
([`BOUNDARIES.md`][b-3a] §3a.)

**Login and logout routes.** Read their controller bindings. _Is each guarded like every other state-changing route, although no session exists
before login?_ A login form without the guard lets another site sign a visitor in as the attacker ([`BOUNDARIES.md`][b-2b] §2b). _Is the
signed-in session established through the library's session handling rather than a cookie of the application's making?_
([`FORGE_CONSUMPTION.md`][fc-3d] §3d.)

**Inbound webhooks.** Read every route a third party calls. _Is its signature verified through the library before the body is acted on — and where
the library has no verifier, is the request refused rather than checked by local code?_ ([`FORGE_CONSUMPTION.md`][fc-1a] §1a,
[`FORGE_CONSUMPTION.md`][fc-3d] §3d.)

**Shared cacheability.** Read every route and response declared `public`. _Is the body the same for every reader — or does it read the session, name
the visitor, or set a cookie?_ ([`BOUNDARIES.md`][b-6a] §6a.)

**Re-implementation.** For each new utility, _does the shared library already publish it?_ Search the library's export map before accepting a local
one ([`FORGE_CONSUMPTION.md`][fc-1a] §1a).

**Async lifetime.** Read every function whose promise reaches a post-response hook. _Does the returned promise cover every piece of work the
function started, or only the headline one?_ ([`WORKERS_PLATFORM.md`][wp-2c] §2c.)

**Test sufficiency — the deletion check.** For each new test, _if the mechanism it names were deleted, would it still pass?_ A negative case that
omits several things at once passes as soon as any guard fires ([`TESTING.md`][t-5b] §5b).

**Test derivation — the copied-literal check.** For each new test, _where did the expected value come from?_ Read the expectation beside the source
it covers: a constant map transcribed entry by entry, a registration list copied as an array of names, or a class string hoisted out of a recipe
pins agreement between two files rather than behavior, and passes the deletion check while doing it. The question that decides it is whether the
same rename applied to both files would turn anything red ([`TESTING.md`][t-3e] §3e).

**Name reachability.** Read each new export. _Could a reader who knows the domain but not this codebase name this symbol from the question it
answers — and conversely, does the name carry a word that earns nothing?_ ([`CODE_RULES.md`][cr-7] §7.)

**Prose that earns nothing.** Read every comment and every README paragraph in the diff. _Does this sentence say something the name, the type, the
signature, or a test does not?_ A per-field gloss, a per-symbol restatement, and a paragraph narrating how the code works are the same defect at
different scales ([`CODE_RULES.md`][cr-5b] §5b, [`AGENT_GUIDE.md`][ag-6c] §6c). Where the sentence asserts behavior, the question is sharper:
_which test pins this?_ — and where none does, the finding is the missing assertion ([`CODE_RULES.md`][cr-5e] §5e). For document prose, the
`doc-standard` rules are the test, and a finding cites the one it breaks by `DOC-` id (`PLAIN_LANGUAGE.md` §1).

**Net entropy.** Read the change as a whole, after the items above. _Is the repository more ordered for it, or less?_ A second way to do a thing
that had one, a rule nothing checks, a claim no test holds, or a pattern added beside the one it should have retired is entropy added, and a green
gate does not clear it. The reverse holds too: disorder fixed outside the change's footprint is a widened diff, not a merit
(`AGENT_WORKFLOW.md` §1b).

---

## 4. Calibrating a finding's severity

- **Critical — blocks merge.** Any §2 invariant; a hardcoded secret; a missing guard on a reachable state-changing route; an inline script without
  a nonce; a service accepting raw form data; module-level mutable state written per request.
- **Major — fix before merge.** A handler calling an external API directly; a view containing business logic or a service call; a route defined
  outside the route map; a re-implementation of a library capability; a missing fail-case test on a guarded route; wrong guard order; a raw
  environment read for a configured value; any gate step failing; a comment outside the [`CODE_RULES.md`][cr-5a] §5a budget.
- **Minor — a nit, fixed before the commit.** An exported function with no TSDoc line at all; a substring assertion where an exact one is possible;
  an unused import; an imperative loop where an array method reads better.
- **Informational — a nit, fixed before the commit.** An edge-case test beside a path already covered; a performance cost with no security impact
  that a local change removes; a missing second layer where another layer already blocks the attack.

**A speculative observation is not a finding**: a future split, an alternative design or a suggested integration has no change that closes
it, so it is not reported as one.

**What a severity does in the ledger is `AGENT_WORKFLOW.md` §5a's.**

**Excess prose is Major, absence is Minor — the asymmetry is deliberate.** A missing summary line costs one read; an unbudgeted one is re-read on
every pass, reachable by no gate, and stale silently. **"Expand this comment" is not a finding.**

**The asymmetry reaches README prose on the same terms.** A section restating a signature, narrating how the code works, or re-housing prose the
comment budget evicted is Major; a task a README does not yet teach is Minor. "Document this more fully" is not a finding.

**Calibrate by consequence, not by effort.** A one-character fix to a fail-closed check is Critical; a large refactor that improves readability is
Minor.

---

## 5. Verify a finding by disproving it

**The verification pass tries to disprove the finding, and the finding survives only if that attempt fails.** The default is reject. A review that
verifies by looking for confirmation will confirm almost everything it looked at, which is how a report arrives long, plausible and mostly wrong —
and a reader who finds two false positives stops trusting the other thirty.

Before reporting any finding:

1. **Read the whole function, not the flagged line** — surrounding guards or validation often already address the concern.
2. **Check the controller binding before claiming a guard is missing.** This is the highest-yield check in the list.
3. **Run the gate** to distinguish a type error from a style preference.
4. **Search for the library export before claiming something is re-implemented** — it may already be used elsewhere in the same file.
5. **Check the runtime** before flagging an API as unavailable — `crypto.subtle`, streams, and `URL` are all present in Workers.

**A security finding shows the whole path or it is not reported.** It names who acts — a caller trusted less than the code assumes — what they send,
which control that input gets past, and what it then reaches; one that cannot fill in all four has found a pattern, not an attack.

**A finding you could not verify is a question, not a finding.** Report it as a question. Name the one fact you could not establish and the check
that would settle it: a file to read or a command to run.

---

## 6. Valid patterns — do not flag

These look wrong and are correct.

| Pattern | Why it is correct |
| --- | --- |
| A 503 from a rate-limited route when the limiter binding is absent outside `forge cf dev` | The guard fails closed by design — [`WORKERS_PLATFORM.md`][wp-3b] §3b |
| A minimum test environment missing optional bindings | Deliberate — it is what proves degradation — [`TESTING.md`][t-2d] §2d |
| A `*.dev.ts` target behind an `imports` alias, layering a weaker policy | The dev/production split is structural, not accidental — [`APP_ARCHITECTURE.md`][aa-1c] §1c |
| An intentionally trusted raw HTML value for an inline script | Needed for a script that runs before paint; it carries a nonce and no interpolation |
| `export const X = …` at module scope | A constant is not mutable state — [`CODE_RULES.md`][cr-1c] §1c |
| A camelCase module-level `const` holding a handle, a function or a call result (`createContextVar(...)`, `cva(...)`) | Only a fixed value that acts as a setting is a module constant — [`CODE_RULES.md`][cr-7e] §7e |
| A mutable module-scope cache in a browser-only module | Browser-only modules are exempt — [`CODE_RULES.md`][cr-1e] §1e |
| A value constructor not following `create*` | The documented naming exception — [`ERROR_HANDLING.md`][eh-1a] §1a |
| A page view composing its own layout | Presentation belongs to the view — [`APP_ARCHITECTURE.md`][aa-2d] §2d |
| A raw binding read for a binding _object_ | The config rule covers configured scalars only — [`APP_ARCHITECTURE.md`][aa-3a] §3a |
| No ambient type packages in the compiler config | Deliberate: platform types come from generated declarations |
| A non-null assertion in a test file | Permitted where the lint config relaxes it for tests; it stays an error in production source |
| `@public` / `@internal` on a TSDoc line | Machine-readable markers, explicitly budgeted — [`CODE_RULES.md`][cr-5a] §5a |

**The application's own `docs/` review doc extends this table, never replaces it**, recording a repository-specific pattern — an editor workaround,
a documented gap, a fail-open surface ratified under [`BOUNDARIES.md`][b-5d] §5d — in the same two columns; a reviewer reads both.

[aa-1c]: ./APP_ARCHITECTURE.md#1c-development-relaxations-are-modules-the-build-selects
[aa-2c]: ./APP_ARCHITECTURE.md#2c-no-layer-skipping
[aa-2d]: ./APP_ARCHITECTURE.md#2d-views-are-pure
[aa-3a]: ./APP_ARCHITECTURE.md#3a-typed-config-access
[ag-6c]: ../shared/AGENT_GUIDE.md#6c-decisions-versus-usage--the-readme-boundary
[aw-4]: ../shared/AGENT_WORKFLOW.md#4-which-tier-verifies-each-moment
[b-1]: ./BOUNDARIES.md#1-ssr-versus-browser--the-hard-runtime-boundary
[b-1b]: ./BOUNDARIES.md#1b-splitting-a-component-across-the-boundary
[b-2b]: ./BOUNDARIES.md#2b-guards-are-declared-never-inline
[b-2c]: ./BOUNDARIES.md#2c-guard-order-within-a-route
[b-2e]: ./BOUNDARIES.md#2e-a-route-answers-only-the-method-it-declares
[b-3a]: ./BOUNDARIES.md#3a-the-boundary-rule
[b-3c]: ./BOUNDARIES.md#3c-trust-boundaries-on-inbound-headers
[b-4]: ./BOUNDARIES.md#4-no-pii-in-logs
[b-5]: ./BOUNDARIES.md#5-security-dependencies-fail-closed
[b-5c]: ./BOUNDARIES.md#5c-no-silent-error-swallowing
[b-5d]: ./BOUNDARIES.md#5d-recording-a-fail-open-exception
[b-6a]: ./BOUNDARIES.md#6a-a-per-visitor-response-is-never-public
[cr-1a]: ../shared/CODE_RULES.md#1a-no-module-level-mutable-variables
[cr-1c]: ../shared/CODE_RULES.md#1c-constants-are-acceptable
[cr-1e]: ../shared/CODE_RULES.md#1e-browser-only-modules-are-exempt
[cr-5a]: ../shared/CODE_RULES.md#5a-the-entire-permitted-budget
[cr-5b]: ../shared/CODE_RULES.md#5b-comments-forbidden-in-every-touched-file
[cr-5e]: ../shared/CODE_RULES.md#5e-a-behavioral-claim-is-an-assertion
[cr-5f]: ../shared/CODE_RULES.md#5f-a-field-is-a-symbol
[cr-7]: ../shared/CODE_RULES.md#7-name-distinctiveness-rule
[cr-7e]: ../shared/CODE_RULES.md#7e-casing-prefixes-and-exports
[eh-1a]: ./ERROR_HANDLING.md#1a-the-unified-result-primitive
[fc-1a]: ./FORGE_CONSUMPTION.md#1a-the-check-before-writing-code
[fc-2a]: ./FORGE_CONSUMPTION.md#2a-import-through-the-library-subpath-always
[fc-3d]: ./FORGE_CONSUMPTION.md#3d-what-is-never-worked-around-locally
[pl-1]: ../shared/PLAIN_LANGUAGE.md#1-surfaces-this-document-governs
[t-2c]: ./TESTING.md#2c-the-minimum-environment-fixture
[t-2d]: ./TESTING.md#2d-optional-bindings-are-deliberately-absent
[t-3a]: ./TESTING.md#3a-exact-match--never-substring-matching-on-markup
[t-3e]: ./TESTING.md#3e-assert-the-contract-not-the-implementation-restated
[t-3f]: ./TESTING.md#3f-a-deleted-claim-lands-in-a-test
[t-5a]: ./TESTING.md#5a-both-pass-and-fail-cases-required
[t-5b]: ./TESTING.md#5b-one-test-per-rejection-path
[t-6]: ./TESTING.md#6-the-verification-gate
[wp-2c]: ./WORKERS_PLATFORM.md#2c-cover-every-started-promise
[wp-3b]: ./WORKERS_PLATFORM.md#3b-an-absent-limiter-fails-closed
