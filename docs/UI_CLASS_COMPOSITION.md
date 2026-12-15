---
title: UI Class Composition
description: "The cn and cva class utilities, the conflict table and its derivation, the @utility recipe layer, and the contract a color scheme file is declared against."
audience: consumer
---

# UI class composition

> Owns how a class list is composed and how it resolves: the `cn` / `cva` utilities, the conflict table they read and the design system it is
> derived from, the `@utility` recipe layer, and the contract a color scheme file is declared against.
>
> Reader: a developer who composes classes on forge components or writes a color scheme file.
>
> Defers to: [`UI_SSR_COMPONENTS.md`][usc] for the `ui/core` component contract these classes land on, and for the caller-wins guarantee this
> document's precedence rules deliver; [`THEME_GENERATION.md`][tg] for the dials a scheme file is generated from and the contrast audit it reports
> against; [`UI_DESIGN_GUIDANCE.md`][udg] for which utility a page should reach for; `src/ui/README.md` for worked call-site examples.

---

## 0. Quick Reference

- §1 Compose classes with `cn` and `cva`: ratified public composition helpers
- §1a Conflict resolution, the fail-open boundary, and the memo: what the resolver decides, where it stops, the ratified inversion, and the cache
- §1b Class order is not load-bearing within a literal: the fixed-point invariant the gate enforces, and what a sorter cannot reach
- §1c The conflict table is generated, not authored: the generator, the signature rule and its selector context, the integer slot, the
  arbitrary background kinds, the drift gate, the scale probe and its agreement condition, the equal-reach throw
- §1d A narrower later utility layers, not displaces: why `text-size-hero` and `text-size-[20px]` both survive
- §1e The `@utility` recipe layer: one name per state or chrome recipe, why it is a utility and not a class, the subset-group argument rule, the
  admission test that rules out a paint recipe, and the `--tone` mechanism
- §1f Choosing `const`, `cva` or `cn`, and argument order: the rule over `const`, `cva` and `cn`, and why the caller's class is last
- §2 Color scheme declaration contract: one declaration site per step, and what selects between the modes
- §2a OKLCh, the space steps are written in: why a scheme's steps are written in the space the ramps are authored in
- §2b The rejected wide-gamut branch: why a second set of values would outrun the contrast audit
- §2c Forge owns status hues, apps own fills: which color roles an app may re-point, and which carry meaning
- §2d The `dark:` variant follows the theme class: the takeover a consumer stylesheet inherits
- §2e Consumer rules lose by layer: why the remedy is a layer and never specificity
- §2f A reserved root separates two concerns: the reserved `--text-size-*` and `--font-face-*` spellings, and what they fix
- §2g Forge's own scheme files and source: a complete gray scale, a mode-swapping alpha declared as a step, and no `dark:` twin

---

## 1. Compose classes with `cn` and `cva`

`cn` and `cva` are **ratified `@public` utilities** — apps compose classes with them exactly as forge's own components do.

### 1a. Conflict resolution, the fail-open boundary, and the memo

**Conflict resolution is a table lookup, and the table is `src/ui/core/utils/class-groups.ts`** — a utility mapped to the CSS concern it sets, with
`cn` keeping the last utility to claim a concern. The file is `@internal` and absent from every barrel, being data rather than API, and it is
**authoritative over any prose describing forge's covered utility surface**: a second copy of a table is indistinguishable from an amendment the
moment the two disagree. A utility's **modifier prefix** and its **importance marker** both belong to the key, so `hover:h-5` never displaces
`h-full`. Variants that only narrow one element compare in any order; a pseudo-element, `*`, `**` or an arbitrary variant keeps its position,
because moving it changes which element the utility styles.

**The coverage boundary.** The table covers every utility the stylesheet compiles to (§1c) and nothing beyond it. A consumer's own theme name, a
utility from a Tailwind release newer than that compile, and a bespoke class alike pass through untouched, so two conflicting utilities from an
uncovered family are _both_ emitted and stylesheet order decides. An uncovered family is a gap, not a regression — and not the only way the table is
wrong about an app's own theme, §2f being the other.

**Fail-open, and the inversion is deliberate.** An unrecognized utility is always kept, inverting the fail-closed posture of
[`BOUNDARIES.md`][b-5a] §5a. The reasoning is specific to this seam and does not generalize. The "failure" is forge's incomplete knowledge
of a third-party utility vocabulary rather than untrusted input. There is no security boundary either, since `cn` produces a `class` attribute the
renderer escapes anyway ([`UI_SSR_COMPONENTS.md`][usc-1a] §1a). Failing closed would silently delete a consumer's own class or a utility from a
newer Tailwind, with no fix available from outside forge; failing open's worst case is what an uncovered family already gets: both utilities
emitted, and stylesheet order deciding.

**Importance is kept, diverging from the design reference.** A later _normal_ utility cannot displace an earlier _important_ one, so
`cn("h-full!", "h-5")` keeps both, where tailwind-merge strips importance and drops the first. That is wrong at the cascade — `!important` wins
regardless of source order — so deleting the important utility changes what renders.

**Closed value spaces are matched by exact whole-utility entry; only open ones are matched by prefix.** The reason is false positives: a `select-`
prefix entry would let a consumer's `select-wrapper` claim the user-select concern and silently delete a real `select-none`. A value space that can
be enumerated is enumerated.

**The ratified decision is an in-house resolver, with tailwind-merge as a design reference only.** A Workers library pays a runtime dependency's
cost into every consumer bundle and again per render on the SSR path, against a general-purpose Tailwind parser almost none of which forge needs.
The in-house table is tractable because forge is a fixed set of primitives.

**`cn` memoizes, and the cache is cleared whole rather than evicted by age.** `cn` joins its arguments, looks the joined string up in a module
`Map`, and resolves only on a miss. A full map is **cleared entirely**, and a joined string over a length cap is resolved but never stored, so no
entry grows with request data (`src/ui/core/utils/cn.ts` owns both limits). A hit costs a small fraction of a resolution and a miss costs exactly
what an unmemoized call costs, while a page recomputes identical class strings on every request. Isolate eviction does not cancel the gain: an
isolate serves many requests before it is evicted.

**Clear-on-full rather than LRU, because an LRU's per-hit bookkeeping is a material fraction of a sub-microsecond hit.** A whole-map reset is O(1)
amortized and needs no ordering structure, and the limit comfortably exceeds the distinct class strings one page produces, so a full map is the rare
case. **The key is the joined string, not the argument list**, so `cn("p-4 p-8")` and `cn("p-4", "p-8")` share one entry — sound, because resolution
reads only the joined string.

**Reconciled with [`CODE_RULES.md`][cr-1] §1, not exempted from it.** §1 forbids state that carries across requests _observably_, and nothing but
`cn` reads this map: no enumeration path, no export, no API reporting whether a string was cached. Stated rather than left to be discovered, because
the shape invites the question — **entries are class strings that may derive from consumer props, and they do outlive the request that produced
them**. What makes that acceptable is that no read path leads out of the map, and a memo of a pure function returns what recomputation would. Logs
stay governed by [`BOUNDARIES.md`][b]'s no-PII rule; the cache adds no log surface.

### 1b. Class order is not load-bearing within a literal

**The invariant: every class literal is a fixed point of `cn`.** For any literal `L`, `cn(L) === L`. Equivalently, no two tokens in one literal
claim the same conflict group. A literal that breaks it already contains dead code — one of the tokens is dropped at render — so the rule costs
nothing and buys everything below.

**The gate enforces it; this paragraph does not.** `validate-class-order` judges class positions with the real `cn`, imported rather than
reimplemented, for the reason §1a gives about a second copy of the table. It ships to consuming apps, so an app gets the same guarantee against the
same resolver. It judges _position_ only. `validate-class-tokens` reports a token that compiles to no CSS yet near-misses a utility the design
system declares, and a class fragment ending in a variant; a token near no declared utility passes it. It owns its own rules (`class-tokens.ts`)
as a derived check does.

**The positions it reaches are the ones the formatter sorts**, which is what makes the two agree; `src/tooling/gate/checks/class-order.ts` owns
which positions those are, and skips a span whose brackets do not balance rather than fabricate a literal to fail.

**What that buys: the formatter may sort classes.** A sorter reorders tokens within one literal and never moves one between literals, so under the
invariant sorting is output-preserving. The sorter reads `src/ui/assets/css/tailwind.css`, the stylesheet an app compiles; pointed at any other, it
hoists every forge token utility to the head of its literal.

**The agreement rests on the lists naming the same callees**, and they do: `sortTailwindcss.functions` in `.oxfmtrc.json`, `CLASS_CALLEES` in
`src/tooling/lint/ast.ts`, and the call spans `design-parse.ts` reads are each exactly `cn` and `cva`. A callee one list judges and another does not
is a span gate-checked in an order no sorter maintains.

**What sorting cannot touch, and this is the consumer-facing guarantee:** cross-argument precedence, so in `cn(BASE, cls)` the caller still wins;
and `cva`'s `base → variants → matching compounds → class` layering, which is composition order rather than token order inside any one string. An
app formatting its own tree with forge's `.oxfmtrc.json` keeps both.

**Only literals in a class position are sorted.** A bare `const FOO = "…"` sits in no such position, so forge's own class consts are wrapped —
`const INPUT_BASE = cn("…")` — which reaches them with a call the invariant proves is the identity. Some files cannot be wrapped, because reaching
`cn` would close a namespace cycle; their literals are unsorted and unreachable by any sorter, which is why they are also unbreakable by
one.

### 1c. The conflict table is generated, not authored

**The table is generated, not authored.** `gen:class-groups` compiles `src/ui/assets/css/tailwind.css` to a Tailwind design system, asks it what
each utility writes, and renders `class-groups.ts` from the answers — so the table states what Tailwind states rather than a hand-written
approximation of it. `src/tooling/gate/checks/class-groups-parse.ts` is the derivation, and is authoritative over what it authors rather than
derives — the signature rule and the shorthand closure immediately below.

**A group id is the CSS signature a utility writes: every `--tw-*` custom property and every ordinary CSS property it sets, together.** The
variables tell apart `ring-2` and `shadow-md`, which both write `box-shadow`; the ordinary properties tell apart utilities that share a variable but
paint different things. A signature built from either half alone merges utilities that do not conflict.

**Each property carries the selector and at-rules it is set under, unless that is the utility's own class alone.** The utility's class is written
`&` inside the tag. `divide-solid` sets `border-style` on the element's children and `border-dashed` sets it on the element itself, so the two keep
different groups. `outline-hidden` sets `outline-offset` only under `@media (forced-colors: active)`, so it does not displace an `outline-offset-2`
that sets it everywhere.

**No override edge is derived onto a group made only of `--tw-*` variables.** Such a utility is a modifier read by another utility, not a paint of
its own. `space-x-reverse` sets only the variable that `space-x-4` also sets, so a subset edge would delete it, and the two are meant to be used
together.

**A root whose bare integers reach a different group from its named values gains an integer slot.** Tailwind accepts any bare integer for a width,
so `border-3` compiles, but the class list enumerates only the listed widths, and an unlisted integer would otherwise take the named group: the
`border-color` of `border-red-500`. The derivation compiles two integers outside the class list. When both land in one group and it differs from the
named group, every bare integer on that root resolves to it.

**An arbitrary background value is grouped by the kind of value it holds.** `bg-[image:…]`, `bg-[size:…]` and `bg-[position:…]` each reach their own
property, and an untyped gradient (`linear-`, `radial-` or `conic-gradient`, repeating or not) is read as an image. None of them displaces the
background color that `bg-background` sets. `class-groups-parse.ts` holds the probe values, and `src/ui/core/utils/cn.test.ts` pins each pair that
a merge keeps.

**`GROUP_OVERRIDES` names which of those signatures a CSS shorthand swallows**, property identity being unable to see that `padding` hides
`padding-left`. That closure is CSS-standard fact rather than a Tailwind one, so — unlike everything else in the table — it does not move when
Tailwind ships a minor. Its edges run one way: accepting a shorthand marks its longhands consumed, never the reverse.

**Merging `sr-only` with `not-sr-only` into one group is forge's ruling, not a fact the design system states** — Tailwind gives the two different
signatures. Their shared id is therefore not a CSS signature at all, so it takes part in no shorthand closure and carries no override edge.

**The rendered module interns value sets and not group ids.** The `mask-*` roots share one long list of named values between them, so interning it
removes a real repetition; a group id is its own documentation at the point of use, and gzip already collapses the repetition an index would.

**`validate-class-groups` regenerates the table and fails the gate on any difference**, so a `tailwindcss` release that moves the ground truth is
reported rather than silently absorbed, and a hand edit to the generated file fails the same way. It runs wherever the optional `tailwindcss` peer
resolves — skipped below the `runtime` tier, failed from `runtime` up ([`TEST_RUNNERS.md`][tr-6] §6).

**The class list is not authoritative for a root's named values.** `getClassList()` enumerates a value scale for `left`, `right` and `inset-s` but
nothing for `start` and `end` beyond three statics, so `start-*` and `end-*` would otherwise not merge against each other at all. A root the class
list leaves with no enumerated named value is therefore asked the design system directly, with `${root}-0` and `${root}-4`, **and gains a named
group only when both probes agree.**

**The agreement condition is what keeps the probe honest, and it is not optional.** Deriving a named group from the statics instead would hand
`cursor` one, breaking the pinned ruling that `classGroup("cursor-brand")` stays `undefined` so a consumer's bespoke class survives (§1a). A root
that takes a scale value answers both probes the same way; a root whose names are keywords compiles nothing for either and is left alone.

**Groups reaching exactly the same properties are a derivation-time throw, not an edge silently left out.** Equal reach is never a legitimate table
state, and a proper-subset check would emit no edge and leave the ambiguity invisible — surfacing later as `cn` dropping both classes at runtime
depending on argument order. Throwing surfaces it as a named `validate-class-groups` failure instead, which is how the derivation already treats its
other ambiguity conditions.

### 1d. A narrower later utility layers, not displaces

**`cn("text-size-hero", "text-size-[20px]")` keeps both, by design.** The named form writes `font-size` and `line-height`; the arbitrary form writes
only `font-size`. The later utility is therefore strictly narrower than the earlier one, and an override edge runs from the wider group to the
narrower and not back (§1c), so it layers over it — exactly as `cn("p-4", "px-2")` does. In the reverse order the pair does
collapse, because the wider group covers the narrower.

This is the resolver working, not a gap in it. Reading it as a defect leads to an edge that would make `cn("p-4", "px-2")` drop the padding a caller
asked for.

### 1e. The `@utility` recipe layer

**A state or chrome recipe every component needs is declared once, as an `@utility` in `forge-ui.css`, and spelled nowhere else.** Spelled per call
site, such a recipe drifts: one component ringing at 20% alpha, another at full, a third never clearing the outline. The `@utility` blocks at the
top of `forge-ui.css` are authoritative over which recipes exist and what each one paints.

**Why an `@utility` rather than a component class.** A Tailwind utility is something `cn` can reason about: the derivation (§1c) reads each recipe's
compiled signature, so `field-chrome` gets override edges to `h-*`, `rounded-*`, `border-*` and `px-*`, and a caller's `rounded-lg` after it still
wins — the relationship [`UI_SSR_COMPONENTS.md`][usc-1c] §1c promises for every component default. A class in the `components` layer would be
invisible to the resolver, making the caller's utility fight the cascade instead.

**`focus-ring` reaches a wrapped control through `:has()`.** `Toggle`, `Switch` and `ToggleGroup.Item` put the focus on a visually hidden input
inside a label, and `&:has(:focus-visible)` paints the label, so the recipe covers the focused element and its wrapper alike. WebKit also needs
`:has(:focus)` there, for the reason [`09-interaction.md`][interaction] §1b records. The one spelling it
cannot reach is a _sibling_ — `Switch`'s track is not an ancestor of its input — which keeps `peer-focus-visible:ring-2` on that track alone, with a
one-line reason at the site.

<!-- rule:forge-state-recipe-descendant --> `state-disabled`, `state-invalid` and `state-busy` reach it the same way: a state prop landing on a
hidden inner control while the recipe sits on the wrapping label is the ordinary shape here, not the exception. A recipe without the branch leaves
`<Switch busy>` and `<Toggle busy>` silently inert, so a new state recipe carries it from the start.

**A state recipe is keyed into a slot of its own, which no Tailwind utility can reach.** A recipe that paints under a state selector — at base scope
it sets at most `outline-style`, as `focus-ring` and `focus-ring-outset` do through `outline-none` — takes the group `forge:<name>` rather than
its compiled signature; `config/steps.config.ts` names them through `FORGE_STATE_RECIPES`. `expandGroupProperties()` finds no CSS property in such a
key, so no override edge is derived into or out of one either.

<!-- rule:forge-state-recipe-slot-keyed --> `state-invalid` sets `border-color` and `--tw-ring-color` only under `&[aria-invalid="true"]` and its
siblings. A caller's `class` is always last under last-wins `cn`, so if `<Input class="ring-primary">` displaced the recipe, the control would
announce `aria-invalid` while looking valid. Equally, `state-busy` shall not displace a caller's `cursor-wait`. The slot key guarantees both, and
the selector tag on a compiled signature (§1c) separates the same pairs.

<!-- rule:forge-state-recipe-in-base-literal --> Slot-keyed, a state recipe contends with nothing, so an argument of its own buys no separation.
What earns one is a base-scope token that does contend — `cursor-pointer` takes its own argument because `state-busy` paints `cursor: progress`.

**The paint recipes keep their compiled signature, deliberately.** A recipe such as `field-chrome` declares its whole payload at base scope, so a
consumer's later `rounded-lg`, `h-auto` or `w-20` should win — the override [`UI_SSR_COMPONENTS.md`][usc-1c] §1c promises. A **paint** recipe would
still be wrong as an `@utility`: a `state-pressed` would key its `background-color` under its own selector tag, and a caller's
`has-[:checked]:bg-accent` keys it under a modifier prefix (§1a), so `cn` would keep both and leave the cascade to choose. **What works there is a
shared class const** passed as its own `cn` argument (`PRESSED_PAINT`): its tokens carry the same modifier prefix a caller writes, so the caller's
later token replaces them. Every signature and scope is pinned in `src/tooling/gate/checks/state-recipes.test.ts`.

**`--tone` is a companion mechanism, not an `@utility`.** `resolveToneClasses` in `src/ui/core/utils/tone.ts` sets the per-tone custom properties
and one recipe per appearance reads them, so one recipe covers every tone. Each property is its own `cn` conflict group (`arb:--tone`), which is
what lets a caller re-tone a component by passing `[--tone:…]` after it. Every cell is measured against the 1.4.3 floor in `tone.browser.ts`, and
the `warning` tone's text property deliberately reads its step-11 rather than its fill because the fill does not clear it —
[`THEME_GENERATION.md`][tg-3a] §3a owns the audited pairs behind each property.

**A toned surface the pointer cannot act on takes the paint without the hover fill**, because a panel that recolors on hover reads as a button;
`tone.ts` keeps the paint and hover tables separate so both resolvers derive from one source.

### 1f. Choosing `const`, `cva` or `cn`, and argument order

**The ratified points deciding which of `const`, `cva` and `cn` a class expression uses**; `src/ui/README.md` owns the worked call-site examples.

<!-- rule:forge-static-class-const --> It resolves once at load rather than once per element, and is named for every call site that shares it.
`src/ui/core/utils/recipes.ts` (`PANEL_HEADER`, `FIELD_SIZE`, …) is the pattern.

<!-- rule:forge-cva-class-slot --> Variant axes belong in `cva`, as `resolveButtonClasses({ tone, size, class: cls })` shows. A `cva` resolver
already ends in `cn` (`src/ui/core/utils/cva.ts`), so an outer call is a second resolution pass over a settled string, buying the precedence the
resolver already gives `class`.

**`cn` is for combining two or more independent sources** — a base plus a caller's class, a base plus a conditional fragment, a resolver plus a
non-variant class — **or for resolving conflicts inside one string.** A single-argument `cn` is not a no-op: `cn("p-4 p-8")` returns `"p-8"`, so
wrapping one string is meaningful wherever it may carry a conflict (§1b gives the other reason a lone `cn` earns its place — it puts a bare const
in a class position a sorter can reach).

<!-- rule:forge-caller-class-last --> That order is the whole of the caller-wins guarantee [`UI_SSR_COMPONENTS.md`][usc-1c] §1c promises: `cn` keeps
the last utility to claim a conflict group (§1a), and `cva` appends `class` after base, variants and compounds. Placed earlier it loses to the
component's own defaults, silently and only for the utilities that happen to collide.

---

## 2. Color scheme declaration contract

<!-- rule:forge-theme-dark-one-site --> A step whose value differs by mode is written with `light-dark()`, and the branch is selected by
`color-scheme`, which `theme-base.css` sets on the light and dark roots.

The rule is about declaration _sites_, not the selector, which is why it is stated that way and not as "no `.dark` block": `theme-base.css` sets
`color-scheme: dark` under `.dark`, which carries no value a consumer's own scheme could half-supply. The gate enforces exactly that shape — a
`.dark` rule declaring no custom property passes.

The two-block form — the same steps under `:root` and again under `.dark` — cannot be supplied safely. Both selectors weigh 0-1-0 and both match the
document element, so source order decides, and a consumer's scheme is imported after forge's own. A consumer supplying only the `:root` half beats
forge's dark half and leaks light values into dark mode with no error: light mode looks correct, and the defect is visible only to a reader already
on the dark theme. **A documented requirement that fails silently is a design defect rather than a documentation gap.**

`color-scheme` is declared in `theme-base.css` rather than in the scheme files, so a scheme carries color and nothing structural: the scheme is the
file a consumer replaces, and the mode wiring is the file they do not. Declaring it also hands the mode to the user agent, so the UA-rendered
controls forge cannot paint follow the theme rather than contradicting it.

**A root stamped `data-theme-preference="system"` follows the operating system with no script.** `theme-base.css` sets `color-scheme: dark` on it
under `prefers-color-scheme: dark`, so a page `createPageShell({ colorScheme: "system" })` renders — one that loads no theme toggle — still paints
dark for a reader who asked for dark. The rule declares no custom property, so it is a mode site and not a second value site. Where the theme
script does run, it resolves `system` into `.dark` as well, and the two agree.

The generator that produces such a file — its dials, its pipeline, and the contrast audit it reports against — is [`THEME_GENERATION.md`][tg]'s. **A
generated scheme is standalone-complete**: `formatSchemeCss` emits every property a scheme owns, because a file that is correct only when layered
over forge's default is the same silent half-supply in a different shape.

**The degradation is accepted rather than mitigated.** A browser without `light-dark()` holds the declaration as an uninterpretable token stream, so
the page loses its colors rather than falling back to one mode. `light-dark()` is Baseline, and forge owes no compatibility shim before its first
stable release.

### 2a. OKLCh, the space steps are written in

**A step is written in OKLCh**, the space its value was produced in.

The ramps in `src/ui/contracts/theme/color.ts` are authored in OKLCh, so it is the scheme's own space and hex is a lossy render of it. Writing that
space into the file makes a scheme legible and hand-editable: shifting the hue of every step becomes a substitution rather than a regeneration. It
costs the contrast gate nothing, because the resolver already reads `oklch()`.

**The emitted OKLCh is gamut-mapped, never the raw ramp coordinate.** Chroma is reduced at constant lightness and hue until the color is
representable in sRGB, and the reduced coordinates are what the file carries. A raw coordinate outside sRGB renders wider on a display that can show
it, and the audited ratio would then describe a color that reader never sees.

### 2b. The rejected wide-gamut branch

<!-- rule:forge-scheme-no-p3 --> The wide-gamut values a feature query would carry are not the values forge audits. WCAG relative
luminance is defined over sRGB, so a second set of values behind a feature query is a second theme the gate does not walk and cannot measure,
leaving every pinned ratio describing the fallback alone. The gain is a slightly more saturated accent on a wide-gamut display. The cost is that
forge's accessibility claims would hold only for a branch that reader does not receive.

The same test rejects the per-scale surface, indicator, and track properties a wider palette library declares: forge resolves those through its
semantic layer, and a step nothing reads is surface a consumer can come to depend on before any component justifies it.

### 2c. Forge owns status hues, apps own fills

**`--status-*` is deliberately separate from `--destructive` / `--success` / `--warning`, and the split is an ownership one.** The latter are fills
an app owns and may re-point at its brand; the status hues are forge's, so a failure panel keeps meaning "failed" whatever `--destructive` has been
pointed at. An app that means to change what "failed" _looks like_ re-points the underlying step, not the semantic alias.

### 2d. The `dark:` variant follows the theme class

**`forge.css` redefines Tailwind's `dark:` variant to follow the theme class rather than `prefers-color-scheme`,** because otherwise a `dark:`
utility follows the _operating system_ while every forge token follows the _user's choice_ — and the two disagree the moment someone picks a theme
that is not `system`. **It also matches under `prefers-color-scheme: dark` beneath a `system` root**, in the block form of `@custom-variant`,
because that root's tokens follow the operating system (§2), and a `dark:` utility that did not would stay light on a page painted dark.

**It reconfigures a consumer's own `dark:` utilities too, and nothing catches that**: no gate checks a consumer's `dark:` utilities against the
redefined variant. Stating the takeover is the obligation this section carries. The escape hatch is the cascade, since `@custom-variant` is
last-declaration-wins.

### 2e. Consumer rules lose by layer

**A component default in `forge-ui.css` sits in `@layer components`, so a utility passed at a call site wins over it** — which is what makes `class`
on a forge component behave as it reads. A state rule and the forced-colors restorations sit in `@layer utilities`, because a component's own
utility shall not outrank them. The consequence runs the other way too: a rule an app puts in `@layer components` is outranked by every forge
utility in `@layer utilities`, whatever its specificity. **The remedy is a layer, not a selector** — one declared after `utilities`. Reaching for
higher specificity instead appears to work until the next utility is added.

### 2f. A reserved root separates two concerns

<!-- rule:forge-css-token-reserved-root --> **A theme token is declared in a namespace no other concern under the same root reads**, so the concern
is legible from the name, to a reader and to a table alike.

Tailwind's `--text-*` namespace carries font size while the `text-*` utility also carries color, so `--text-hero` and `--color-hero` produce the
same class name. A conflict table cannot tell them apart, guesses color — what nearly every unenumerated name under `text-` is — and drops the
other: `cn("text-hero text-red-500")` returns `text-red-500` alone, in a consuming app's markup, silently.

**`font-*` is the same shape, and the trap is worse for being unenumerated.** Tailwind compiles far more weight utilities than families, so the
derived row gives root `font` the weight concern and lists `mono | sans | serif` as its exceptions. A consumer's `--font-display` token yields
`font-display`, which reads as a _weight_, and `cn("font-display", "font-semibold")` silently drops the face. The row is mechanically correct — the
modal group is the named group — so the answer is not a hand-edit of the table, which is generated (§1c).

**Forge cannot close either from its own stylesheet, which is why the answer is a namespace and not a heuristic.** The table is derived from what
`tailwind.css` compiles to (§1c), and an app's theme is not in that compile; a discriminator inside `cn` would be forge encoding a guess about
someone else's naming. Forge reserves a root instead, synthesized from the overloaded row's own exceptions group: `text-size` resolves to the size
group the design system states, so the conforming spelling merges against `text-2xl` and coexists with `text-red-500`, and `font-face` resolves to
its family group, so `font-face-display` merges against `font-sans` and coexists with `font-semibold`. A non-conforming token keeps §1a's behavior,
unchanged and still silent.

**The gate holds forge to it, and holds an opted-in consumer to it.** `validate-css-tokens` fails any `@theme` token declared in an
overloaded namespace, deriving _overloaded_ from the compiled design system rather than a hand-kept list that would age: a root whose enumerated
values mean one concern and whose other names mean another. The row is not forge-only — `createCloudflareWorkerSteps({ design: { cssDir } })` runs
it against the app's own CSS directory, so a consumer naming `design.cssDir` has its non-conforming `--text-*` or `--font-*` token flagged. It is
opt-in on that key, so an app that names no `cssDir` runs no such row. For that app, the convention is published where it reads it, in
`src/ui/README.md`.

### 2g. Forge's own scheme files and source

These hold forge's own stylesheets and markup, not a consumer's, which is why they sit here rather than in the design corpus's Floor.

<!-- rule:forge-ui-color-scale-gray-complete --> A scale is a complete artifact, even where forge reads only some of it: a consuming theme has to
know what the contract is, and a gap in the middle of one is an anomaly rather than a saving.

<!-- rule:forge-ui-color-alpha-swap-step --> A translucent value that changes with the mode is a step like any other. The `--cast-*` and `--rim-*`
families are such steps, and a component rule that built its own would put a mode swap outside the theme files, where no reader of the theme looks
for one.

<!-- rule:forge-ui-color-no-dark-utility --> The corpus lets an app's own hue outside the token set carry a `dark:` twin, and forge has no such hue:
every surface it renders resolves through a step that answers both modes, so a `dark:` twin in its own source would be a second, hand-kept copy of
what the step already says.

[b]: ../warden/canon/libs/BOUNDARIES.md
[b-5a]: ../warden/canon/libs/BOUNDARIES.md#5a-fail-closed-on-missing-critical-context
[cr-1]: ../warden/canon/shared/CODE_RULES.md#1-zero-global-state-rule
[interaction]: ../src/ui/design/reference/09-interaction.md
[tg]: ./THEME_GENERATION.md
[tg-3a]: ./THEME_GENERATION.md#3a-audited-pairs-and-criteria
[tr-6]: ./TEST_RUNNERS.md#6-the-verification-gate
[udg]: ./UI_DESIGN_GUIDANCE.md
[usc]: ./UI_SSR_COMPONENTS.md
[usc-1a]: ./UI_SSR_COMPONENTS.md#1a-dropped-and-unsanitized-pass-through-attributes
[usc-1c]: ./UI_SSR_COMPONENTS.md#1c-button-and-the-aschild-invariant
