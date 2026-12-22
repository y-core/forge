---
title: UI Class Composition
description: "The cn and cva class utilities, the conflict table and its derivation, the @utility recipe layer, and the contract a color scheme file is declared against."
audience: consumer
defers:
  - src/ui/core/utils/class-groups.ts
  - src/ui/core/utils/cn.ts
  - src/tooling/gate/checks/class-groups-parse.ts
  - src/ui/assets/css/forge-ui.css
  - docs/UI_SSR_COMPONENTS.md
  - docs/THEME_GENERATION.md
  - src/ui/core/README.md
---

# UI class composition

## 1. Compose classes with `cn` and `cva`

### 1a. Conflict resolution, the fail-open boundary, and the memo

**`cn` keeps the last utility to claim a CSS concern, and `src/ui/core/utils/class-groups.ts` maps each utility to its concern.** That `@internal`
table is the only statement of forge's covered utility surface. A modifier prefix and the importance marker belong to the key, so `hover:h-5` never
displaces `h-full`. `src/ui/core/utils/cn.test.ts` pins the variant ordering and each pair a merge keeps.

**A utility the table does not cover is kept, which inverts the fail-closed posture of
[`BOUNDARIES.md` §5a](../warden/canon/libs/BOUNDARIES.md#5a-fail-closed-on-missing-critical-context) on purpose.** The failure is forge's incomplete
knowledge of a third-party vocabulary, not untrusted input, and failing closed would delete a consumer's own class with no fix from outside forge.

**Importance is kept, unlike tailwind-merge.** `!important` wins regardless of source order, so deleting `h-full!` for a later `h-5` would change
what renders.

**A closed value space is matched by whole utility, and only an open one by prefix.** A `select-` prefix entry would let a consumer's
`select-wrapper` delete a real `select-none`.

**The resolver is in-house**, because a runtime dependency costs every consumer bundle and every SSR render, and forge's fixed set of primitives
keeps its own table tractable.

**`cn` memoizes on the joined string, and clears a full cache whole rather than evicting by age**, because an LRU's per-hit bookkeeping is a
material share of a sub-microsecond hit. `src/ui/core/utils/cn.ts` owns the caps. The cache satisfies
[`CODE_RULES.md` §1](../warden/canon/shared/CODE_RULES.md#1-zero-global-state-rule): nothing except `cn` reads the map, and a memo of a pure
function returns what recomputation would.

### 1b. Class order is not load-bearing within a literal

**Every class literal is a fixed point of `cn`: no two of its tokens claim one conflict group.** `validate-class-order` enforces it with the real
`cn` and ships to consuming apps; `src/tooling/gate/checks/class-order.ts` owns which positions it judges.

**The invariant lets the formatter sort classes**, because sorting within one literal then preserves the output, and the caller still wins in
`cn(BASE, cls)`. The sorter reads `src/ui/assets/css/tailwind.css`; pointed at any other stylesheet, it hoists every forge token utility to the head
of its literal.

**The sorter, the lint and the gate name the same callees, `cn` and `cva`** (`sortTailwindcss.functions` in `.oxfmtrc.json`, `CLASS_CALLEES` in
`src/tooling/lint/ast.ts`). A callee that one list judges and another does not is a span checked in an order no sorter keeps.

<!-- rule:forge-class-const-wrapped --> A bare `const` sits in no class position, so neither the sorter nor the class-order gate reads it.

### 1c. The conflict table is generated, not authored

**`gen:class-groups` compiles `tailwind.css`, asks the design system what each utility writes, and renders `class-groups.ts`**, so the table states
what Tailwind states. `src/tooling/gate/checks/class-groups-parse.ts` is the derivation, and `src/ui/core/utils/class-groups.test.ts` pins it.

**A group id is the utility's full CSS signature: every `--tw-*` variable and every ordinary property it sets, with the selector and at-rules it
sets them under.** Either half alone merges utilities that do not conflict, as `ring-2` and `shadow-md` would on `box-shadow`. `GROUP_OVERRIDES`
adds the shorthand closure, a CSS fact that does not move with a Tailwind release, with edges from shorthand to longhand only.

**`sr-only` and `not-sr-only` share a group by forge's ruling**, not by a signature Tailwind states, so that group takes part in no override edge.

**`validate-class-groups` regenerates the table and fails on any difference**, so a `tailwindcss` release that moves the ground truth is reported,
and a hand edit fails the same way. It runs wherever the optional `tailwindcss` peer resolves.

**An ambiguity is a derivation-time throw, never an edge left out**, because it would otherwise surface at runtime as `cn` dropping a class
depending on argument order.

### 1d. A narrower later utility layers, not displaces

`cn("text-size-hero", "text-size-[20px]")` keeps both, as `cn("p-4", "px-2")` does: the named form also writes `line-height`, so the later utility
is narrower. An edge that collapsed the pair would also make `cn("p-4", "px-2")` drop padding the caller asked for.

### 1e. The `@utility` recipe layer

**A state or chrome recipe is an `@utility` in `forge-ui.css`, declared once and spelled nowhere else**, because a recipe spelled per call site
drifts. It is a utility rather than a component class because `cn` reads its compiled signature, so a caller's `rounded-lg` after `field-chrome`
wins, as [`UI_SSR_COMPONENTS.md` §1c](./UI_SSR_COMPONENTS.md#1c-button-and-the-aschild-invariant) promises.

**`focus-ring` reaches a wrapped control through `:has()`**, so it paints the label around a hidden input. A sibling is out of its reach, so
`Switch`'s track keeps `peer-focus-visible:ring-2` with a reason at the site.

<!-- rule:forge-state-recipe-descendant --> A state prop landing on a hidden inner control while the recipe sits on the wrapping label is the
ordinary shape in `ui`, not the exception. A recipe without the descendant branch leaves `<Switch busy>` and `<Toggle busy>` silently inert.

<!-- rule:forge-state-recipe-slot-keyed --> A caller's `class` is always last, so if `<Input class="ring-primary">` displaced `state-invalid`, the
control would announce `aria-invalid` while looking valid. The slot, named through `FORGE_STATE_RECIPES` in `config/steps.config.ts`, has no CSS
property, so no override edge enters or leaves it.

<!-- rule:forge-state-recipe-in-base-literal --> In its own slot a recipe contends with nothing, so a separate argument buys no separation. A
base-scope token that does contend earns one: `cursor-pointer` stands apart because `state-busy` paints `cursor: progress`.

**A paint recipe is a shared class const, not an `@utility`.** An `@utility` would key `background-color` under its own selector while a caller's
`has-[:checked]:bg-accent` keys it under a modifier prefix, so `cn` would keep both. A const such as `pressedPaint` carries the caller's prefix, so
the caller's later token replaces it. `src/ui/assets/css/state-recipes.test.ts` pins every recipe's signature and scope.

**`--tone` is a companion mechanism.** `resolveToneClasses` in `src/ui/core/utils/tone.ts` sets per-tone custom properties that one recipe per
appearance reads, and each property is its own `cn` group, so a caller re-tones a component with `[--tone:…]`.
[`THEME_GENERATION.md` §3a](./THEME_GENERATION.md#3a-audited-pairs-and-criteria) owns the audited pairs. A toned surface the pointer cannot act on
takes the paint without the hover fill, because a panel that recolors on hover reads as a button.

### 1f. Choosing `const`, `cva` or `cn`, and argument order

<!-- rule:forge-static-class-const --> A const resolves once at load rather than once per element, and one name serves every call site that shares
it. `src/ui/core/utils/recipes.ts` is the pattern.

<!-- rule:forge-cva-class-slot --> A `cva` resolver already ends in `cn` (`src/ui/core/utils/cva.ts`), so an outer call is a second pass over a
settled string that buys nothing `class` does not already get.

**`cn` combines two or more independent sources, or resolves a conflict inside one string**, since `cn("p-4 p-8")` returns `"p-8"`.

<!-- rule:forge-caller-class-last --> This order is the whole of the caller-wins guarantee of
[`UI_SSR_COMPONENTS.md` §1c](./UI_SSR_COMPONENTS.md#1c-button-and-the-aschild-invariant): `cn` keeps the last claimant, and `cva` appends `class`
after base, variants and compounds. Placed earlier, the caller's class loses silently, and only for the utilities that happen to collide.

## 2. Color scheme declaration contract

<!-- rule:forge-theme-dark-one-site --> The two-block form, every step under `:root` and again under `.dark`, cannot be supplied safely. Both
selectors weigh 0-1-0, and a consumer's scheme loads after forge's, so a consumer who supplies only the `:root` half leaks light values into dark
mode with no error. A step that differs by mode is written once with `light-dark()`, and `color-scheme` selects the branch.

**`color-scheme` is declared in `theme-base.css`, not in a scheme file**, so a scheme carries color only and is the one file a consumer replaces. A
`.dark` rule that declares no custom property is a mode site, and the gate passes it.

**A root stamped `data-theme-preference="system"` follows the operating system with no script**, so a page that loads no theme toggle still paints
dark for a reader who asked for dark.

**A generated scheme is standalone-complete**: `formatSchemeCss` emits every property a scheme owns, because a file correct only when layered over
forge's default is the same silent half-supply.

**A browser without `light-dark()` loses the page's colors, and forge accepts that**: `light-dark()` is Baseline, and forge owes no shim before
v1.0.0.

### 2a. OKLCh, the space steps are written in

**A step is written in OKLCh, the space `src/ui/contracts/theme/color.ts` authors the ramps in**, so a scheme is legible and hand-editable. The
written coordinate is gamut-mapped to sRGB, because a raw coordinate renders wider on a wide-gamut display than the color the audit measured.

### 2b. The rejected wide-gamut branch

<!-- rule:forge-scheme-no-p3 --> WCAG relative luminance is defined over sRGB, so values behind a feature query form a second theme the gate cannot
measure. Forge's accessibility claims would then hold only for the fallback a wide-gamut reader does not receive.

### 2d. The `dark:` variant follows the theme class

**`forge.css` redefines `dark:` to follow the theme class, and `prefers-color-scheme: dark` under a `system` root**, because every forge token
follows the user's choice. A `dark:` utility following only the operating system would disagree with it. The takeover also reconfigures a
consumer's own `dark:` utilities, which no gate checks; a consumer escapes it by declaring a `@custom-variant` later.

### 2e. Consumer rules lose by layer

**A component default sits in `@layer components`, so a call-site utility wins over it.** State rules and the forced-colors restorations sit in
`@layer utilities`, so a component's own utility cannot outrank them. An app rule in `@layer components` loses to every forge utility whatever
its specificity. The remedy is a layer declared after `utilities`, never a higher specificity, which breaks again at the next utility.

### 2f. A reserved root separates two concerns

<!-- rule:forge-css-token-reserved-root --> A table cannot tell a concern from a name that two concerns share. Tailwind's `--text-*` is a font size
while `text-*` also paints color, so `cn("text-hero text-red-500")` silently returns `text-red-500` alone, and `cn("font-display", "font-semibold")`
drops the face.

**Forge reserves a root rather than guessing**, because an app's theme is not in the compile the table derives from. `text-size` resolves to the
size group and `font-face` to the family group. `validate-css-tokens` fails a token in an overloaded namespace, in forge and in an app that sets
`design.cssDir` on `createCloudflareWorkerSteps`; an app without `cssDir` reads the convention in `src/ui/assets/README.md`.

### 2g. Forge's own scheme files and source

<!-- rule:forge-ui-color-scale-gray-complete --> A consuming theme needs to know the contract, and a gap in the middle is an anomaly, not a saving.

<!-- rule:forge-ui-color-alpha-swap-step --> A translucent value that changes with the mode is a step like any other. A component rule that built
its own would put a mode swap where no reader of the theme looks.

<!-- rule:forge-ui-color-no-dark-utility --> The corpus lets an app's own hue outside the token set carry a `dark:` twin, and forge has no such hue.
Every surface it renders resolves through a step that answers both modes, so a twin would be a hand-kept copy.
