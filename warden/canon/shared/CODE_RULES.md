---
title: Code Rules
description: "The coding rules: zero global state, explicit errors, validation first, testability, the comment budget, declarative style, and name distinctiveness."
---

# Code rules

## 1. Zero global state rule

### 1a. No module-level mutable variables

<!-- rule:code-rules-module-state --> A Workers isolate is recycled across requests, so a module-level mutation bleeds into the next request served
by that instance. Inject state as a factory parameter, or read it from the request context (`c.env`, a `createContextVar` accessor).

### 1b. Factory function pattern

A factory captures its configuration once, immutable after creation, and its returned function reads everything request-scoped from the context
it is called with.

### 1c. Constants are acceptable

A module-level immutable constant, such as a default field name, a size cap or a header name, is not state. Nor is a module-level handle or call
result, such as a context var or a `cva` recipe; §7e sets how each is spelled. One file owns each value, named in the source-of-truth register
(`AGENT_GUIDE.md` §8).

### 1d. Factory verbs and bare constructors

- <!-- rule:code-rules-factory-verb --> **`create*`** marks a factory that builds behavior from captured configuration, so a reader knows a call
  instantiates something.
- **`resolve*`** reads a binding or value off the request context, failing closed when it is absent.
- **`define*`** returns a declarative configuration object that a builder consumes.

A library refines these verbs against its layering in `NAMESPACE_DESIGN.md` §4a.

<!-- rule:code-rules-config-class-factory --> Where a class is unavoidable, pair a `private constructor` with a `static create`, so a caller never
holds a partly initialized configuration holder. A public-constructor carve-out exists only once the repository records it
(`AGENT_GUIDE.md` §8).

### 1e. Browser-only modules are exempt

**§1a does not apply to a module that never runs in a Worker**: its module scope is the page, discarded on navigation. Page-scoped registries and
caches are the house style there, and `BOUNDARIES.md` §1 owns the import boundary that keeps them out of a Worker. §4 still applies, so
observable page state ships a seam that drains it, such as a disposer or an explicit reset.

<!-- rule:code-rules-order-independent-tests --> Without that seam nothing clears the state between tests, so a suite green in one order can
hide a test reading another's leftovers. The test step runs with `--randomize` to surface it.

## 2. Explicit errors via result monad

**Return a `Result` for an expected failure, and throw only for a programming error.** `ERROR_HANDLING.md` §1 owns the primitive, and §5 owns the
split between the two.

### 2b. Per-route recovery hooks

**Recover per route through the handler builder's recovery hook, not an ad-hoc `try/catch`**, which a reader auditing the route map cannot see.
By default a full-page handler re-throws to the error boundary and a fragment handler returns a self-contained error fragment
(`ERROR_HANDLING.md` §3). Both log.

## 3. Validation first rule

Validate untrusted input, such as form data, request params and env vars, at the handler or config loader before it reaches logic.
`BOUNDARIES.md` §3 owns the pipeline.

### 3b. The validation facade

<!-- rule:code-rules-validation-facade --> One file then carries a schema-library upgrade to every schema, tests included. Inside the library that
owns the facade, import it by relative path; an application imports the published subpath.

Form validation passes `{ abortEarly: true }` to `v.safeParse`, so the first failing field reports at once. A response that lists every error
omits it.

## 4. Logic is tested with fakes

**Fake a dependency; never mock a global.** A function that needs a mock takes its dependency as an argument instead, which factories make the
ordinary case. `TESTING.md` §2 owns placement and §4 owns fakes.

### 4b. Capturing arguments in fakes

<!-- rule:code-rules-fake-capture --> A call count says the fake was reached, not what it was handed, so it passes on the wrong argument. The fake
assigns its argument to a variable declared at the top of the test block, reset in a lifecycle hook when cases share the fake.

### 4c. A change starts from a failing test

<!-- rule:code-rules-failing-test-first --> A test written after the code tends to assert what the code does, and a test never seen to fail has not
shown that it can. This holds for a feature as for a fix, and a fix's test fails for the reported reason. The `red-proof` gate step fails an
alteration of changed code that no test notices, once per change, a commit made outside the process included. No step sees which came first, so
the red proof an author returns shows the order.

A failure for another reason, such as a missing import, proves nothing yet. Declare a new symbol with its planned signature and a body that throws,
so that the test fails at the missing behavior.

Where the code already exists, the `red-proof` step alters what `bun test` loads. Remove by hand, with `forge red-proof`, only code its warnings
leave to you, and see the test fail. The command works on a copy, so no reader of the checkout meets the tree without its guard. A change that
alters no behavior, such as a refactor or a document, starts from no new test.

## 5. Comment budget rule

**Code is the documentation and the tests are the use cases**, so a comment is what neither could say, which is usually nothing. Prose is not
compiled, typed, tested or gated, so it goes stale silently, and every reader pays for it on every pass. The budget is a ceiling: anything outside
§5a is deleted, and the first fix for an unclear line is a better name (§7).

### 5a. The entire permitted budget

<!-- rule:code-rules-comment-budget --> A pragma, a lint suppression or an allow marker is tool input in comment syntax, outside the budget, and
never deleted. Within the budget, a TSDoc block closes on the line it opens on, which is the test the gate applies. An inline why is permitted
only when all of these hold:

- the code makes the _what_ plain, and only the _why_ is missing;
- the reason lies outside the file: a spec quirk, a runtime bug, a wire format, or a security invariant a "simplification" would break;
- a reader without it would reasonably change the code and be wrong.

<!-- rule:code-rules-directive-reason --> A pointer to a nearby note breaks when that note is deleted. A linter override's reason in a configuration
file is a directive reason, and a baseline that requires one stands.

### 5b. Comments forbidden in every touched file

<!-- rule:code-rules-comment-forbidden --> Each is deleted from every file a change touches, old code included, with no deprecation window. A
defect in an untouched file is filed as a task rather than fixed in passing (`AGENT_WORKFLOW.md` §1b). A TODO becomes a ledger task. A tally of
the exports, branches or callers below is forbidden too (`AGENT_GUIDE.md` §9b).

### 5c. Where rationale belongs instead

Content evicted from a comment goes to the home `AGENT_GUIDE.md` §8 names for its kind, and a ruling goes to the canon or `docs/` by
`AGENT_GUIDE.md` §6d. A capability the repository deliberately lacks is a ruling, and the history of a decision belongs in its commit message.

### 5d. Tests are not exempt

A test's name is its documentation, so a test whose intent needs a comment needs a better name. The one addition: a deliberately malformed fixture
may carry a line saying what makes it malformed, when the literal does not show it.

### 5e. A behavioral claim is an assertion

**A claim about behavior lives in a test, never in a sentence**, because a sentence cannot fail. To remove one: find the test that pins it by a
reference lookup and the co-located test file. Where none does, write it, then delete the prose. A claim deleted with no assertion added leaves
the change incomplete (`TESTING.md` §3f).

### 5f. A field is a symbol

<!-- rule:code-rules-field-gloss --> `/** Repository root. */ root` repeats the name, while `/** Every reported path is relative to it. */` adds a
relationship. A field with no gloss is the ordinary case. A field that only its gloss makes clear has a naming defect (§7b).

## 6. Declarative over imperative rule

Prefer array methods to an accumulator loop, object spread to mutation, and `??` with `?.` to explicit checks. Use a loop when the work is
sequential or exits early.

## 7. Name distinctiveness rule

**A name is the only index from a question to the code.** A question arrives as words, and a symbol whose name lacks a word from its domain cannot
be found by it. Discovery is name-shaped and understanding is tool-shaped (`AGENT_WORKFLOW.md` §2).

### 7b. One domain word, and no more

**Every export carries one word naming its domain.** `createSecurityHeaders` can be found from a question, while `createClient` is a verb and a
shape with nothing between them. One word is also near the ceiling: `createStripeApiClientFactory` says one thing four times, and every call site
pays for it.

### 7c. One spelling per concept

**One concept takes one word across the tree.** A reader meeting `org`, `customer` and `tenant` for one entity assumes two models, and writes a
second helper beside the first.

<!-- rule:code-rules-import-alias --> An alias is the same defect inside one file: its reader meets a second word for one concept.

### 7d. Parameters distinguished by type, not order

**Same-typed parameters admit a transposition that compiles.** Give each a branded type, or take one named options object, so the compiler
rejects `grantAccess(resourceId, userId, role)`.

### 7e. Casing, prefixes and exports

- **A function** is camelCase and verb-first (`parseUrl`); §1d sets the verb.
- **A type or interface** is PascalCase.
- **A module constant**, a fixed value that acts as a setting, is SCREAMING_SNAKE_CASE (`SECONDS_PER_DAY`), even wrapped in a `Set` or a freeze.
- **Any other module-level `const`**, a handle or a value built by a call, is camelCase (`buttonBox = cva(...)`).
- **A private field** takes a `_` prefix, and **a test fake** comes from a `createFake*` factory.

<!-- rule:code-rules-named-exports --> A named export is spelled alike by every importer, which is what makes the name a first hop. A default
export takes whatever name each importer gives it.
