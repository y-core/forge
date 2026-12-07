---
title: Code Rules
description: "The coding rules: zero global state, explicit errors, validation first, testability, the comment budget, declarative style, and name distinctiveness."
---

# Code rules

> The rules that keep every TypeScript file in the repository testable, predictable, and safe in the Cloudflare Workers runtime.
>
> Reader: anyone who writes or reviews that code.
>
> Defers to: `ERROR_HANDLING.md` §1 for the `Result` primitive; `TESTING.md` for test placement and fake patterns; `BOUNDARIES.md` for the
> boundaries these rules serve.

---

## 0. Quick Reference

- §1 Zero global state rule: request state never lives at module scope
- §1a No module-level mutable variables: why isolates make this unsafe
- §1b Factory function pattern: capture config, not request state
- §1c Constants are acceptable: the permitted module-level form
- §1d Factory verbs and bare constructors: `create*` / `resolve*` / `define*`, and the private-constructor rule
- §1e Browser-only modules are exempt: why page-scoped state is safe, and what still applies
- §2 Explicit errors via result monad: return failures, do not throw them
- §2a When to throw vs return result: the taxonomy that owns the split, and the canonical throw
- §2b Per-route recovery hooks: the deliberate page/fragment divergence, and hooks over ad-hoc `try/catch`
- §3 Validation first rule: untrusted input stops at the boundary
- §3a Validate at system boundaries: the handler and the config loader
- §3b The validation facade: never import the schema library directly
- §3c Abort early on form validation: the form-validation default
- §4 Logic is tested with fakes: design so tests need no mocks
- §4a No globals to mock: what factory functions buy
- §4b Capturing arguments in fakes: captures over call assertions
- §5 Comment budget rule: a ceiling on prose, not a floor
- §5a The entire permitted budget: one-line TSDoc, visibility tags, the rare inline why
- §5b Comments forbidden in every touched file: what is deleted on sight
- §5c Where rationale belongs instead: the routing table
- §5d Tests are not exempt: the test name is the documentation
- §5e A behavioral claim is an assertion: find the test that pins it, or write it
- §5f A field is a symbol: a gloss that spells the field name back earns nothing
- §5g A count is not a comment: no tally of the things a reader can already see
- §6 Declarative over imperative rule: expression over statement
- §7 Name distinctiveness rule: a name is the only index from a question to the code
- §7a The name is the first hop: discovery is name-shaped, understanding is tool-shaped
- §7b One domain word, and no more: the floor, and the ceiling beside it
- §7c One spelling per concept: two words for one entity get built twice
- §7d Parameters distinguished by type, not order: make the compiler reject the transposition
- §7e Casing, prefixes and exports: the spelling every symbol takes, and named exports only

---

## 1. Zero global state rule

### 1a. No module-level mutable variables

<!-- rule:code-rules-module-state --> Each Workers isolate handles one request at a time, but isolates are recycled — module-level mutations bleed
between requests sharing a module instance.

The prohibition and its rationale are scoped to **request-scoped data in a Worker**; code that never executes in one is §1e's.

```ts
let currentUser: User | null = null; // never do this
```

**Inject state as factory parameters, or read it from the request context** (`c.env`, a `createContextVar` accessor).

### 1b. Factory function pattern

**Use a factory to create stateful behavior**: it captures configuration once, immutable after creation, and reads everything request-scoped off
the context its returned function is called with.

```ts
export function createSecurityHeaders(options?: SecurityHeadersOptions): Middleware {
  const scriptSrc = options?.scriptSrc ?? ["'self'", NONCE]; // captured once
  return async (c, next) => next(); // request work uses `c`
}
```

### 1c. Constants are acceptable

Module-level **immutable** constants are permitted — a default field name, a size cap, a header name: the fixed values §7e names a module
constant. A module-level handle or call result (a context var, a `cva` recipe) is not mutable state either, and §7e spells it camelCase.

```ts
export const CSRF_FIELD_DEFAULT = "_csrf";
export const CSRF_HEADER_DEFAULT = "X-CSRF-Token";
```

One file owns each such value, and it is named in the source-of-truth register (`AGENT_GUIDE.md` §8) rather than restated anywhere else.

### 1d. Factory verbs and bare constructors

**Each verb carries one rule:**

- <!-- rule:code-rules-factory-verb --> **`create*`** names **any factory** that instantiates behavior from captured configuration.
- **`resolve*`** names a **request-time accessor** that reads a binding or a value off the context and fails closed when it is absent.
- **`define*`** names a **declarative configuration object** consumed by a builder.

A library corpus refines these verbs against its own layering — [`NAMESPACE_DESIGN.md`][nd-4a] §4a owns the value-constructor exception class and
the suffix rules that sit beside it.

<!-- rule:code-rules-config-class-factory --> Where a class is unavoidable, pair a `private constructor` with a `static create`. The rule targets
_configuration holders_ — objects that would otherwise expose partially-initialized state to a caller who has no way to tell.

**A carve-out is written down or it does not exist.** Where a public constructor is correct — an app object whose constructor takes only
optional collaborators, for instance — the exception is recorded in the repository's `docs/` and in `CODE_REVIEW.md` §6, so a reviewer does
not re-litigate it every pass.

### 1e. Browser-only modules are exempt

**§1a does not apply to modules that never execute in a Worker**, because a module loaded only by the browser has neither a request nor an isolate
to bleed between: its module scope is the page, discarded on navigation.

Module-level mutable state is therefore the house style in browser-only code — reactive-graph bookkeeping, mounted-controller registries,
per-document caches. Rewriting them as factories would buy nothing: there is one document, and these are page-scoped singletons by nature.
`BOUNDARIES.md` §1 owns the import-path boundary that makes the exemption safe.

**It is stated explicitly** because otherwise browser-only files, which carry no exemption marker and need none, draw a recurring review finding.

**§4a still applies in full**: where page-scoped module state is observable, ship the seam that drains it — a disposer, a registry keyed on
`Document`, an explicit reset.

<!-- rule:code-rules-order-independent-tests --> Where no such seam exists, nothing clears that state between tests, so a suite green in one
order hides a test reading another's leftovers; the unit step runs its files in a random order to surface one.

---

## 2. Explicit errors via result monad

**There is exactly one result primitive, with a single `error` failure field.** Return a `Result` for expected failures rather than throwing; build
values with `ok()` / `err()`; wrap a throwing call with `captureResult()`.

`ERROR_HANDLING.md` §1 owns the primitive, its constructors, and its domain aliases.

### 2a. When to throw vs return result

`ERROR_HANDLING.md` §5a and §5b own the split between an expected failure that returns a `Result` and the programming error that throws;
`ERROR_HANDLING.md` §5d owns the startup-invariant case. This section adds no rule to either, only the canonical illustration.

A component that merges props onto a single element child cannot accept a string, fragment, array, or empty child, so it throws rather than emitting
malformed markup:

```tsx
if (asChild && !isValidElement(children)) {
  throw new Error("Button with asChild requires exactly one JSX element child");
}
```

That is a caller bug surfaced at render time — not an expected runtime failure — so a throw is correct where a parse or validation failure would
return a `Result`.

### 2b. Per-route recovery hooks

A declarative handler builder accepts a recovery hook, and **the default differs by handler kind on purpose**:

- A **full-page** handler with no hook lets the error **re-throw**, so the error boundary (`ERROR_HANDLING.md` §5b) renders the whole document. A
  half-rendered navigation is worse than an error page.
- A **fragment** handler with no hook returns a **self-contained error fragment**, because it is swapping into a page that is already correct.

**Both log on the way out**; they differ only in what the client receives. **Use these hooks for per-route recovery instead of ad-hoc
`try/catch`**, which is invisible to a reader auditing the route map.

---

## 3. Validation first rule

### 3a. Validate at system boundaries

**Validate all untrusted input — form data, request params, env vars — before it enters business logic.** The boundary is the handler or the config
loader. `BOUNDARIES.md` §3 owns the rule and the ordered pipeline.

### 3b. The validation facade

<!-- rule:code-rules-validation-facade --> Schemas are built from the facade's re-exported combinators, so a version bump to the library reaches
every schema through one file.

Code reaches the facade by the spelling the repository publishes it under. Inside the library that owns the facade, that is a relative path to the
namespace; from an application that consumes the library, it is the published subpath:

```ts
import { v } from "../validation"; // inside the library that owns the facade
import { v } from "@y-core/forge/validation"; // from an application consuming it
const Schema = v.object({ name: v.string(), email: v.pipe(v.string(), v.email()) });
```

A direct import in a test bypasses the facade as it would in production code, and does not follow a version bump. That is why the ban reaches test
files too.

### 3c. Abort early on form validation

**Use `{ abortEarly: true }` in the facade's `v.safeParse` call for form validation** so the first failing field is reported immediately. Omit it
when a response lists every error.

---

## 4. Logic is tested with fakes

**Source with logic is tested, and dependencies are faked rather than mocked.** Which files need a test and where it sits differ between a library
and an application, so `TESTING.md` §2 owns placement and §4 owns fakes.

### 4a. No globals to mock

Because the codebase uses factory functions and Web-standard APIs, **tests call functions directly without mocking global state**; a function that
needs a mock should take its dependency as an argument.

### 4b. Capturing arguments in fakes

<!-- rule:code-rules-fake-capture --> **Use a capture variable at the top of the test block**, and reset it in a lifecycle hook when the fake is
shared across cases; the fake's method assigns the argument to it. A call count says the fake was reached, not what it was handed, so it passes
on the wrong argument.

```ts
let capturedKey = "";
const kv: KVNamespace = {
  put: async (key) => {
    capturedKey = key;
  } /* …rest */,
};

await handler(fakeContext);
expect(capturedKey).toBe("session:abc123");
```

---

## 5. Comment budget rule

**Code is the documentation; the tests are the use cases.** The code states the feature and its purpose. The tests state the use cases. A comment is
what is left when neither could be made to say it, and most of the time that is nothing. This rule is a _ceiling_, not a floor: §5a is the entire
permitted budget. Anything not named there is a defect to be deleted. Deleting it is not a judgment call, not a matter of taste, and not something
to skip because the text is already written.

Prose does not compile, is not typechecked, is not tested, and is not reachable by any gate. It therefore goes stale silently and asserts things no
one can verify. Every line of it is read — by a human or an agent — on every pass over the file, and then discarded. That cost is paid
continuously; the comment's value is paid once, at most.

**A name is the alternative to a comment, and it is the better one.** The first fix for an unclear line is a better name, a smaller function, or a
named intermediate. Naming and convention done well leave no compelling reason for prose that repeats what is already evident. §7 is what makes
that possible, and §7a states the pairing from the naming end.

**A restatement goes**: prose saying what the code or another comment already says is deleted unless it clarifies what nothing else can express.

### 5a. The entire permitted budget

<!-- rule:code-rules-comment-budget --> **Machine-readable directives are not comments and are outside this budget entirely** — they are
compiler or tooling _input_ that happens to use comment syntax: `@jsx*` pragmas, `biome-ignore`, lint suppressions, and project-specific allow
markers. Never delete one.

<!-- rule:code-rules-directive-reason --> A reason reading "see the note above" breaks the moment the note it points at is deleted.

**A linter override's reason in a configuration file is a directive reason, not source prose.** Where a repository's configuration baseline requires
one above every override, that requirement stands and this budget does not contradict it. The carve-out is scoped to the override it sits above; it
does not license prose elsewhere in the same file.

**1. One line of TSDoc on an exported symbol.** One sentence, on one line, saying what the symbol does. Not why it exists, not what it does not do,
not what was considered instead.

**The operative test is shape, not length: a TSDoc block closes on the line it opens on.** "Multi-paragraph" is a label an author writing three
wrapped lines does not apply to themselves; "closes on its opening line" is one they cannot avoid applying. This is also what a comment-budget gate
step checks, so the rule and the check say the same thing.

```ts
/** Creates an app with a structured error boundary, wiring middleware → routes → finalize → assets. */
export function createApp<Bindings extends object = Record<string, unknown>>(options?: AppOptions<Bindings>): Forge<Bindings>;
```

**2. The visibility tags `@public` and `@internal`**, machine-readable markers appended to the TSDoc line without earning it extra lines.
`@internal` keeps a symbol off the published surface without keeping it out of cross-module use.

**3. A rare inline comment carrying a non-obvious _why_.** This is the exceptional case, and it is exceptional in the literal sense — most
files contain zero. It is permitted only when all four hold:

- the _what_ is already plain from the code, and only the _why_ is missing;
- the reason is external to the file — a spec quirk, a browser or runtime bug, a wire-format constraint, a security invariant that a plausible
  "simplification" would silently break;
- a reader who did not know it would reasonably change the code and be wrong;
- it fits in one or two lines.

```ts
// The platform rewrites this header at the edge, so the inbound value is not the client's.
const clientIp = trustedClientIp(request) ?? fallbackIp(request);
```

### 5b. Comments forbidden in every touched file

<!-- rule:code-rules-comment-forbidden --> Delete these from every file a change touches, in existing code as readily as in new code; there is no
deprecation window. A file the change does not touch is outside its footprint, so what you notice there is filed as a task rather than fixed in
passing (`AGENT_WORKFLOW.md` §1b).

- **Multi-paragraph TSDoc.** Design rationale, alternatives weighed, history, numbered justifications, "for four reasons", "two earlier attempts
  were wrong".
- **`@example` blocks.** A signature plus a one-line summary is the usage documentation; an API unusable from its types is a defect to fix, and
  consumer-facing usage belongs in the unit's `README.md` or its governing document.
- **Restating the code.** `// increment the counter`, `// Returns true if valid`. §5f owns the interface-field form of this defect.
- **Section banners and separators.** `// ---- helpers ----`, `// === Types ===`, box-drawing rules. File structure is what files and exports are
  for.
- **Commented-out code.** Git holds it.
- **Narration of the obvious.** `// Guard clause`, `// Early return`, `// Loop over items`.
- **Self-referential meta-commentary** — why a comment exists, or what an earlier attempt at it got wrong.
- **Justifying a decision the code cannot observe.** A choice provably indistinguishable to every caller needs no defense in the source; one that
  matters is asserted by a _test_.
- **TODO / FIXME / XXX.** A reader cannot act on it in the source. Open a ledger task.

### 5c. Where rationale belongs instead

The instinct behind a long comment is usually sound — the reasoning is real and worth keeping. It is the _placement_ that is wrong. Route it to the
one place that owns it:

| The content is… | Its single home |
| --- | --- |
| A portable architectural rule, boundary, or trade-off | the governing canon document |
| A ruling specific to this repository | the matching `docs/` doc |
| Consumer-facing usage, examples, recipes | the unit's `README.md` |
| A claim about behavior | a test that asserts it (§5e owns the procedure) |
| Work not yet done | a ledger task |
| The history of a decision | the commit message |
| A capability the repository deliberately does **not** have | the matching `docs/` doc |

A comment that could live in any row above does not also live in the source. Duplicating it there is how the two copies drift.

### 5d. Tests are not exempt

A test name is the test's documentation, and it is the one form of description that runs. A test whose intent needs a comment needs a better name.
The same budget applies to `*.test.ts` / `*.test.tsx`, with one addition: a fixture holding a deliberately malformed or adversarial value may carry
a one-line note saying what makes it malformed, when that is not visible from the literal itself.

### 5e. A behavioral claim is an assertion

**A behavioral claim is an assertion, not a sentence**, because a claim nothing asserts is one no reader can falsify and that every reader
re-reads.

The procedure, in order:

1. **Read the claim as a proposition.** "Returns the cached value when the entry has not expired" is a proposition about behavior; "this is the
   cache module" is not, and is deleted under §5b without further work.
2. **Find the test that pins it.** Run a reference lookup on the symbol, then read the co-located test file.
3. **Where none does, the assertion is the missing work** — not a reason to keep the comment. Write the test.
4. **Then delete the prose.** The claim now lives where it is executed, and a change that breaks it fails rather than lies.

**A claim deleted without an assertion added leaves the change incomplete**, because the system lost a statement of its own behavior and gained
nothing that holds it. `TESTING.md` §3f states the same handoff from the receiving end.

### 5f. A field is a symbol

<!-- rule:code-rules-field-gloss --> A field is a symbol, judged as one: it earns at most one line, and earns nothing when its name and its type
already say it.

```ts
interface ScanOptions {
  /** Repository root. */ root: string; // earns nothing — the words reduce to the field's own name
  /** The directories. */ dirs?: string[]; // earns nothing
  /** Max bytes. */ maxBytes?: number; // earns nothing
}
```

```ts
interface ScanOptions {
  /** Repository root; every reported path is relative to it. */ root: string;
  /** Directories walked for source files. Defaults to `["src"]`. */ dirs?: string[];
  /** Hard ceiling in bytes; a larger file is skipped, not truncated. */ maxBytes?: number;
}
```

The passing lines carry a fact the signature does not: a relationship, a default, a unit, a failure mode. The failing ones carry the field name
again. Where neither is available, the line itself is what goes — a field with no gloss at all is the ordinary case, not an omission.

**§7's naming rules apply to a field exactly as to an export.** A field whose gloss is the only thing making it comprehensible has a naming defect,
and §7b is the fix — not the gloss. A field-gloss rule in a comment-budget gate step is what makes this checkable rather than advisory.

### 5g. A count is not a comment

**A comment counts nothing.** `AGENT_GUIDE.md` §9b owns the reasoning and the test. It binds a TSDoc line and an inline comment exactly as it binds
a governing document, so a tally of the exports below, the branches handled, or the callers affected is deleted on sight. §5b already names
`"for four reasons"` and `"two earlier attempts"` among the forbidden spellings — this extends that list rather than opening a new one.

A number that is a unit, a spec or RFC citation, a limit the code enforces, or an inline enumeration whose items immediately follow it is not a
tally.

---

## 6. Declarative over imperative rule

- **Prefer array methods over loops** — `origins.filter(o => o.startsWith("https://"))`, not an accumulator loop.
- **Prefer object spread over mutation** — `{ ...defaults, ...overrides }`, not assign-then-patch.
- **Prefer nullish coalescing and optional chaining** — `input ?? fallback`, `user?.profile?.displayName`.

The rule is about expressing intent, not about avoiding loops on principle: reach for a loop when the operation is sequential or
early-exiting.

---

## 7. Name distinctiveness rule

### 7a. The name is the first hop

**A symbol you cannot name, you cannot navigate to — by any tool.** Once in hand, its definition, references and type each cost one exact lookup,
but nothing supplies the symbol itself. A question arrives as words — _where is the retry delay computed_ — and the only index from them to the
code is the words already in it.

This is the division of labor `AGENT_WORKFLOW.md` §2 states, seen from the other end: **discovery is name-shaped, understanding is
tool-shaped.** §7 governs the first half only. A symbol whose name carries no word from its domain is unreachable by the question that should find
it, and stays unreachable until someone happens on it while reading something else.

**This is also the other half of §5.** A name is what §5 reaches for before a comment, and §7 is what makes that reach succeed: the budget can be a
ceiling only because naming is expected to carry the weight prose would otherwise be asked to.

### 7b. One domain word, and no more

**Every exported symbol carries at least one word naming its domain, not only its shape.** The verb rule fixes the prefix and the suffix rules fix
the tail: `create*` says a factory is being called, `*Options` says a bag of knobs is being passed. Neither says _what of_. A name assembled only
from those parts — `createClient`, `createStore`, `createLogger` — is a prefix and a shape with nothing between them, and the missing middle is the
only part a question can match on. §1d owns the verb; this section owns the word the verb is applied to.

```ts
export function createSecurityHeaders(options?: SecurityHeadersOptions): Middleware; // nameable from a question
export function createMiddleware(options?: SecurityHeadersOptions): Middleware; // prefix and shape only
```

**The floor is one domain word. It is also, near enough, the ceiling.** Past that word, added words buy nothing a reader or a tool did not already
have. References resolve exactly whichever name is chosen, so a longer name purchases precision that is already supplied and charges it to every
call site that has to read and retype it. `createStripeApiClientFactory` is a defect in the same way `createClient` is — one name says nothing, the
other says one thing four times. **This is a floor of one domain word, not a target to exceed.** The terseness §6 asks for applies here unchanged.

### 7c. One spelling per concept

**One concept, one word, across the whole tree.** Where `org`, `customer`, and `tenant` all name the same entity, the codebase holds three names for
one thing and no way to say so.

The cost is comprehension, not retrieval: a reader holding two words for one entity cannot tell whether the code models one thing or two, assumes
two, and writes a second helper beside the first, so the synonym pair becomes a real duplicate.

<!-- rule:code-rules-import-alias --> **An import alias is the same defect at smaller scale**: it swaps the agreed name for one only that file
knows, so its reader meets a second word for one concept.

### 7d. Parameters distinguished by type, not order

**Where two or more parameters share a primitive type, the signature admits a swapped-argument bug that nothing catches.** Hover shows the parameter
names, but a transposed pair of same-typed arguments typechecks, lints, and ships:

```ts
function grantAccess(userId: string, resourceId: string, role: string): Result<Grant>;
grantAccess(resourceId, userId, role); // compiles, and is wrong
```

**Give the compiler something to reject** — a branded or wrapper type per argument, or a single named options object. Either turns the transposition
into a type error:

```ts
function grantAccess(grant: { userId: UserId; resourceId: ResourceId; role: Role }): Result<Grant>;
```

The compiler is the one reviewer that cannot be skipped. Where §3 governs _untrusted_ input at a boundary, §7d governs _internal_ signatures, whose
values are trusted and whose whole risk is positional.

### 7e. Casing, prefixes and exports

**One spelling per kind of symbol**, so a reader knows what a name is before opening it:

- **Functions** are camelCase and verb-first (`parseUrl`, `sendMessage`); §1d owns which verb, and a function that is not verb-first is a
  carve-out written down as §1d's are.
- **Types and interfaces** are PascalCase (`SecurityHeadersOptions`, `AppConfig`).
- **Module constants** are SCREAMING_SNAKE_CASE. A module constant is a **fixed value that acts as a setting**: a literal written in place that a
  reader may tune or look up — `SECONDS_PER_DAY = 86_400`, a size cap, a header name, a literal defaults table. A literal wrapped to freeze or
  index it (`new Set([...])`, `Object.freeze({...})`, a regex literal) is still one.
- **Every other module-level `const` is camelCase**: one holding a handle, a function or a value built by a call
  (`csrfHookCtx = createContextVar(...)`, `buttonBox = cva(...)`). Being a module-level `const` does not make it a setting.
- **A private field** takes a `_` prefix.
- **A test fake** is made by a `createFake`-prefixed factory (`createFakeKV`, `createFakeContext`).

<!-- rule:code-rules-named-exports --> A named export is the name §7a makes the first hop: every importer spells it alike, where a default export
takes whatever name each importer gives it.

[nd-4a]: ../libs/NAMESPACE_DESIGN.md#4a-factory-and-accessor-verbs
