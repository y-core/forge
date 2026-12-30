---
title: Code Review Standards
description: "How to review: the blocking invariants, tiered detection with a command per rule, severity calibration, the verification protocol, and known false positives."
defers:
  - warden/canon/shared/AGENT_WORKFLOW.md
  - warden/canon/libs/TESTING.md
  - warden/canon/shared/PLAIN_LANGUAGE.md
---

# Code review standards

## 1. How a review proceeds

### 1a. Preparing before the review starts

1. **Establish a green baseline**: run the `unit` tier yourself on the tree under review, so a pre-existing failure is not blamed on the change
   (`AGENT_WORKFLOW.md` §4). A reused step answers only from a pass on those exact bytes (`TESTING.md` §6e), never from the author's report. Where
   the scope is not the checkout as it stands, say the baseline covers the checkout. The full gate is not the reviewer's to run.
2. Read the barrels of the affected namespaces; the public surface is where a change does lasting damage.
3. Work §2, then §3a → §3b → §3c. Verify each finding per §5 and classify it per §4.

### 1b. Review output format

**Name the consequence, not the rule**: a reader decides whether to act from the impact. Every finding carries these fields, in this order:

- **Impact**: what an attacker gets, or what breaks, in one sentence.
- **Where**: `path/file.ts:123`, and the function name.
- **What**: the untrusted source, the dangerous operation it reaches, and why nothing in between stops it.
- **Exploit scenario**: what is sent, what the code then does, and what comes back.
- **Preconditions**: what the exploit depends on, such as a session or a flag. Write "none" when it is none; that is the strongest value.
- **Fix**: an outcome aimed at the root cause. Fix the sink, not one caller.

**If you cannot write the exploit scenario, downgrade the severity**; "an attacker could somehow" is a §5 question, not a finding.

    Impact: Any unauthenticated caller can read the whole users table, password hashes included.
    Where: api/users.ts:88, in `searchUsers`.
    What: `req.query.q` is concatenated into the SQL string unescaped; the only check is a length cap at line 61.
    Exploit scenario: GET /api/users?q=' UNION SELECT email, password_hash FROM users-- returns every row.
    Preconditions: none — the endpoint is unauthenticated.
    Fix: parameterize the query in `searchUsers`, the one function every caller reaches the sink through.

Group findings by file, then by severity, critical first. **Never write a secret's value into a finding** (`AGENT_WORKFLOW.md` §7).

## 2. Invariants that block a merge

**Any one of these blocks a merge, whatever argument is made about its severity.**

| Invariant | Owner |
| --- | --- |
| No deprecation shim or backward-compatible path before v1.0.0 | This section |
| No hardcoded secret, key, or credential in source | §3c |
| A barrel uses named exports only — no `export *` | `NAMESPACE_DESIGN.md` §1b |
| No sibling-barrel import outside the named exemptions | `NAMESPACE_DESIGN.md` §2 |
| Runtime namespaces use only Web APIs | `LIBRARY_ARCHITECTURE.md` §1d |
| A wrapped dependency is never imported outside its facade | `LIBRARY_ARCHITECTURE.md` §1a |
| Browser-only code is never imported from a Worker path | `BOUNDARIES.md` §1 |
| Security-critical paths fail closed | `BOUNDARIES.md` §5 |
| Untrusted input is validated at the boundary | `BOUNDARIES.md` §3 |
| No PII reaches a log record | `BOUNDARIES.md` §4 |
| A security guard has both a pass and a fail test | `TESTING.md` §5a |
| Each behavior a change adds or alters has a test seen to fail without it | `CODE_RULES.md` §4c |
| A behavioral claim deleted from a comment is landed as an assertion | `CODE_RULES.md` §5e, `TESTING.md` §3f |
| No interface field carries a gloss that spells its own name back | `CODE_RULES.md` §5f |

The pre-1.0 shim ban is the one most often argued away. A published shim is unrecoverable: once a consumer depends on it, removing it is itself
a breaking change.

## 3. Detection by tier

### 3a. Tier 1 — gated

**A rule with a gate step is not a review item**: run the gate and read its output.

| Rule class | Detected by |
| --- | --- |
| Barrel discipline, `export *` ban, export-map drift | the export-validation step |
| Leaf/integration classification, undeclared or stale edges | the namespace-graph step |
| Governing-doc numbering, references, and registration | the docs step |
| Banned import patterns, including the no-sibling-barrel rule | the lint step |
| A browser-only import reaching a Worker-executed file | the SSR-boundary step, where one exists |
| Type correctness across every changed signature | the typecheck step |
| Behavior of the changed unit | the test runner, scoped to the changed path |

These are rule classes, not step names; the step-list config names the steps (`TESTING.md` §6e). **If a Tier-1 check passes and you still believe
the rule is broken, the check is wrong: fix the check, not the review.**

### 3b. Tier 2 — pattern sweep with triage

Every §2 invariant that no gate step proves has a pattern in the repository's rule register, run by `warden check`. The patterns name real
packages and paths, so they live in the register, not here. Most are `warn`, and each hit's triage note says which false-positive class to read
it against:

- **An exempt tier.** A runtime-only rule excludes build-time tooling and tests by glob; a hit inside one is not a finding.
- **A pattern that also occurs as data.** A test fixture or a generator's template literal matches too; read the hit before deleting anything.

A numeric threshold, such as a character or line count, is a heuristic floor, not the rule; judge each hit against the owning document. What no
command reaches, such as narration or a judgment about surface, belongs to §3c.

### 3c. Tier 3 — judgment

No command decides these. Read the named code and answer the question.

| Item | Read | Ask |
| --- | --- | --- |
| Hardcoded secrets | every added constant and fixture | Does a string look like a key, token or hex secret that is not obviously a test value? A 64-character hex literal is fine in a test and fatal in config. |
| Fail-closed posture | each new conditional around a security dependency | When the binding, key or header is absent, does the code refuse or continue? (`BOUNDARIES.md` §5a) |
| Facade intent | the changed barrel | Does a new export widen the surface past need, or leak a third-party type? (`LIBRARY_ARCHITECTURE.md` §4a) |
| Namespace classification | new imports in the namespace | Is there a cross-namespace edge the graph does not declare? (`NAMESPACE_DESIGN.md` §3b) |
| Guard placement | the chain declaration and the controller | Is each guard declared in a covering chain group or the route's middleware list, not inline in the handler? A route guarded by neither is the finding. |
| Async lifetime | each function whose promise reaches `waitUntil` or a flush | Does the promise cover every piece of work the function started? (`LIBRARY_ARCHITECTURE.md` §6) |
| Test sufficiency | each new test, and the red proof in the task's resolution | If the mechanism it names were deleted, would it still pass? (`TESTING.md` §3d) Where no red proof is given, remove the code with `forge red-proof` and see. |
| Weakened bar | each skipped or deleted test, removed assertion, `warden-allow` or other suppression, raised baseline, detector exclusion | Is the reason stated, in the change or the task's resolution? |
| Name reachability | each new export | Could a domain reader name it from the question it answers, and does every word earn its place? (`CODE_RULES.md` §7) |
| Prose that earns nothing | every comment and README paragraph in the diff | Does it say what no name, type or test says? A behavioral claim needs a pinning test (`CODE_RULES.md` §5b, §5e). |
| Net entropy | the change as a whole | Is the repository more ordered for it, within the change's footprint? (`AGENT_WORKFLOW.md` §1b) |

A finding on document prose cites the `doc-standard` rule it breaks by `DOC-` id (`PLAIN_LANGUAGE.md` §1).

## 4. Calibrating a finding's severity

- **Critical — blocks merge.** Any §2 invariant; a missing guard on a reachable state-changing endpoint; an unchecked error on a security-critical
  path.
- **Major — fix before merge.** A new export missing from its barrel; a security test missing its fail case; an undeclared cross-namespace edge;
  wrong entity encoding in an assertion; a weakened bar with no stated reason (§3c). Also a route registered outside the declarative pattern,
  any failing gate step, or a comment outside the `CODE_RULES.md` §5a budget.
- **Minor — a nit, fixed before the commit.** An export with no TSDoc line; an imperative loop where an array method reads better; a name
  breaking the `NAMESPACE_DESIGN.md` §4b suffix convention.
- **Informational — a nit, fixed before the commit.** An edge-case test beside a covered path; a performance cost with no security impact that a
  local change removes; a missing second layer where another layer already blocks the attack.

**Calibrate by consequence, not effort**: a one-character fix to a fail-closed check is Critical. `AGENT_WORKFLOW.md` §5a owns what a severity
does in the ledger.

**A speculative observation is not a finding**: a future split or an alternative design has no change that closes it.

**Excess prose is Major and missing prose is Minor**, in comments and READMEs alike: an unbudgeted sentence is re-read every pass and goes stale
silently. A README section restating a signature or narrating the code is Major. "Expand this" or "document this more fully" is not a finding.

**A fact outside its one home is Major** (`AGENT_GUIDE.md` §8). So is a duplicate, prose restating a rule or behavior, or a `shall` with no
register entry. So is a TSDoc line restating its signature, or a document grown with no check holding what it adds.

## 5. Verify a finding by disproving it

**Try to disprove each finding; it survives only if that fails.** A review that looks for confirmation confirms almost everything, and two false
positives cost the reader's trust in the rest.

Before reporting:

1. **Read the whole file, not the diff**; the missing guard is often just above the hunk.
2. **Check the lint and compiler configuration** before flagging style or a type pattern; test files often differ.
3. **Check the export map** before claiming a symbol or subpath does not exist.
4. **Check the runtime** before calling an API unavailable: `crypto.subtle`, streams and `URL` all exist in Workers.

**A security finding shows the whole path**: who acts, what they send, which control it gets past, and what it reaches. Missing any of these,
it is a pattern, not an attack.

**A finding you could not verify is a question.** Report it with the one fact you could not establish and the check that would settle it.

## 6. Valid patterns — do not flag

| Pattern | Why it is correct |
| --- | --- |
| A test file beside its source rather than in `tests/` | Co-location is the rule — `TESTING.md` §2a |
| `export const X = "…"` at module scope | A constant is not mutable state — `CODE_RULES.md` §1c |
| A camelCase module-level `const` holding a handle, a function or a call result (`createContextVar(...)`, `cva(...)`) | Only a fixed value acting as a setting is a module constant — `CODE_RULES.md` §7e |
| A mutable module-scope cache in a browser-only module | Browser-only modules are exempt from zero-global-state — `CODE_RULES.md` §1e |
| Node built-ins in build-time tooling | Exempt by reachability — `LIBRARY_ARCHITECTURE.md` §1e |
| A value constructor not following `create*` | The documented naming exception — `ERROR_HANDLING.md` §1a |
| An HTTP-boundary method returning a `Response`, not a `Result` | A ratified boundary exception — `ERROR_HANDLING.md` §5d |
| A barrel import of a facade or sealed-internal module | A sanctioned exemption — `NAMESPACE_DESIGN.md` §2c |
| Duplicated markup or constants across a leaf boundary | An accepted cost — `NAMESPACE_DESIGN.md` §3e |
| The same symbol name exported from two barrels | Deliberate shadowing where a bound and unbound variant coexist |
| `@public` / `@internal` on a TSDoc line | Machine-readable markers, explicitly budgeted — `CODE_RULES.md` §5a |
| A one-line inline comment carrying an external _why_ | The third budgeted form, under its stated conditions — `CODE_RULES.md` §5a |
| A one-line note on an adversarial test fixture | The one test-side addition to the budget — `CODE_RULES.md` §5d |
| A non-null assertion in a test file | Permitted where the lint config relaxes it for tests; still an error in production source |

The repository's own `docs/` review document extends this table, never replaces it. It records each repository-specific pattern, including a
fail-open surface ratified under `BOUNDARIES.md` §5c.
