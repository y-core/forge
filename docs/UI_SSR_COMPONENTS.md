---
title: UI SSR Components
description: "The ui/core server-rendered component surface, its attribute pass-through contract, the ui/controls bound variants, and the server-side half of the signal-binding seam."
audience: consumer
---

# UI SSR components

> Owns the server-rendered UI tier: the `ui/core` component contract, the `ui/controls` bound variants, and the server-side half of the
> signal-binding seam. Components produce a forge element tree that `renderToString` (`@y-core/forge/render/jsx`) serializes to `SafeHtml`, through
> forge's own JSX runtime, which each `.tsx` file names with `/** @jsxImportSource @y-core/forge/render/jsx */`.
>
> Reader: a developer who renders forge components on the server, or a contributor who adds one to `ui/core`.
>
> Defers to: [`UI_CLASS_COMPOSITION.md`][ucc] for the `cn` / `cva` utilities, the conflict table, the `@utility` recipe layer, and the color-scheme
> declaration contract; [`UI_CLIENT_RUNTIME.md`][ucr] for everything that runs in the browser and for the hard SSR/client boundary;
> [`STATE_ATTRIBUTES.md`][sa] for the `data-*` vocabulary a component emits and the sweep that holds it to one declaration; `src/ui/README.md` for
> the component gallery, props, and worked usage; [`SECURITY_HARDENING.md`][sh-2d] §2d for automatic URL sanitization;
> [`NAMESPACES.md`][n-5b] §5b for the one-import rule that governs the `ui/core` / `ui/controls` name collision.

---

## 0. Quick Reference

- §1 ui/core component contract: the rules every SSR component obeys
- §1a Dropped and unsanitized pass-through attributes: why `style` never arrives, and the one family left unsanitized
- §1c Button and the asChild Invariant: the ratified throw, and the `data-slot` token list
- §1e Switch and slider — painted native inputs: the `peer-*` trap, the sanitized readout and who keeps it true, the declined formatter seam
- §1f Turnstile — server-rendered mount point: deliberate omission of auto-render
- §1g Composite widgets share one tab stop: the markers that make many focusable items one tab stop
- §1h Overlays and disclosures: native overlays only; the rulings are §3
- §1i Native-input primitive decisions: an axis that is not an orientation, a scroll area that hijacks nothing, the bounds content-sizing needs, and
  a frame clipped rather than scrolled
- §1j Derived ids are id tokens: why a whitespace-bearing `name` or `scope` derives no wiring, why suppressing won, and the reserved item values
- §1k One consumption path, not two: JSX as the terminal surface, the `data-scope` route, the rejected Custom Element mirror
- §1l Chrome navigation announces only what it implements: the not-a-menubar and not-a-rail-stop rulings
- §1m The prop vocabulary: the ratified props, the ban on `variant`, and the props outside the table
- §1n Optional input props carry an explicit `| undefined`: where the rule lives, and the guard-form spread it retires
- §1o Announcer — The One Live Region: where the layout stamps it, and where the rule that makes every other component visual lives
- §2 The signal-binding seam: how SSR markup names a client-side binding
- §2a The binding ownership boundary: what forge owns in both directions, and what the app supplies
- §2c ui/controls — Bound Variants: the static barrel, the bespoke case, and the deliberate name collision
- §2d Scoped components require the client scope import: the `resume()` precondition
- §3 Overlays and disclosures: the rulings behind every overlay and disclosure component
- §3a Platform overlays, never re-created in JavaScript: native popover, `<dialog>` and `<details>`, and why `Tooltip` is `hint`
- §3b An Accordion Header Is Not a Heading: the cost accepted, and what a caller does instead
- §3c Trigger and Close Primitives' sm Button Box: the Floor, `shape="icon"`, and where `asChild` is offered
- §3d Tooltip triggers — naming and the inert state: `kind="label"`, and `aria-disabled` over `disabled`
- §3e Stamp only what the server can keep true: which overlays stamp a scope, and why open state is never stamped
- §3f A popup's side and the reader's direction: one value space, `:dir()` selection, and the renderable subset
- §3g Popover.Content Is Always Named: the required name and the unforwardable `role`
- §3h A derived reference needs the caller's assertion: `titled`, `triggered`, and the `Tabs.Content` exception
- §3i Dialog Names, Descriptions and closedby: the caller's name first, `described`, and which surfaces light-dismiss
- §3j Table Rows and Wide Tables: `selected` paints without announcing, the named scroller, and `pinRows`

---

## 1. ui/core component contract

<!-- rule:forge-labels-from-contracts --> Forge ships no i18n surface, so a name a consumer cannot reach cannot be translated, and a default spelled
at its call site is a second home for the string the table exists to hold. `LABEL_DEFAULTS` is `@public` because a translating consumer's only other
option is re-typing each string in a repository forge's gate cannot see, where it silently stops matching.

**Key a catalog on the key, never on the English value** — type it `Record<keyof typeof LABEL_DEFAULTS, string>`, so a site forge adds is a
compile error rather than a silent miss. `STEP_STATE_LABELS` stays a separate `as const` table because it is indexed by a runtime value, and
`ui/contracts` is a declared leaf that may not import `StepState`.

**The `Navbar` landmark is carved out and holds no key.** An unnamed `<nav>` already announces as "navigation", so a constant default replaces a
correct platform default with a guess — and gives two Navbars on one page the same name, which the demonstrator's catalog spec (forge-starter
`tests/unit/showcase/components.test.tsx`) catches. `Dock` keeps `LABEL_DEFAULTS.dock` because it is not the same case: a
page renders one Dock, and it is that page's primary navigation by construction, so its default is a fact rather than a guess.
`aria-label` / `aria-labelledby` stay the consumer's, passed through. A key with no default would translate into a string forge never emits.

**`Navbar`'s name is also deliberately not required at the type level, unlike every other container forge names.** Those refuse to compile unnamed,
because each renders a role that takes no name from its contents and is anonymous without one. A `<nav>` is the opposite case: one on a page is
correctly named by its role alone, so requiring a name would make every single-nav page invent one — the same guess the paragraph above rejects,
moved from forge to the consumer. The obligation is therefore a documented one, owed wherever a page renders more than one `<nav>` — a `Dock`,
`Breadcrumbs` or `Pagination` with `landmark` is one too — and forge's own pages are held to it by that test rather than by the compiler.

**Import `../contracts/labels` at each call site, never `../contracts/mod`, and reference `LABEL_DEFAULTS.x` rather than re-spelling the literal** —
the narrow import keeps the barrel from pulling every contract table into the Worker graph (`forge-sibling-barrel-import`,
`forge-labels-from-contracts`).

### 1a. Dropped and unsanitized pass-through attributes

**Never pass `style`.** Forge's CSP carries no `style-src 'unsafe-inline'`, so an inline style attribute could never take effect. Use `class` and
the theme tokens.

The renderer HTML-escapes forwarded values and routes URL-bearing attributes through `sanitizeUrl`, collapsing a `javascript:`-style value to `"#"`.
**This is automatic; never call it from a component** ([`SECURITY_HARDENING.md`][sh-2d] §2d). htmx selector and JSON attributes are **not**
sanitized — [`HTMX.md`][h-7] §7 owns that trust obligation.

### 1c. Button and the `asChild` invariant

**Give `asChild` exactly one JSX element child.** A string, number, fragment, array or empty child is a programming error, and **`Button` throws
rather than degrading** — a ratified invariant, consistent with [`ERROR_HANDLING.md`][eh-5a] §5a.

**Check the fragment case in `cloneAsChild`, not at the call site.** `isValidElement` accepts a `Fragment` — it is an element of this runtime — but
a fragment carries no attributes, so cloning onto one merges the class, the `data-slot` and every caller prop into a value the renderer never reads.
The failure is silent and total, and every `asChild` compound can reach it, so the guard belongs in the one place they all pass through. `Button`
would reach it by wrapping its children to make room for a loading spinner; the spinner is injected into the cloned child instead.

<!-- rule:forge-data-slot-merged --> It is a token list, under `asChild` and on plain render alike, so composing compounds yields one element that
is both: `<Tooltip.Trigger asChild><Menu.Trigger/></Tooltip.Trigger>` renders a single button carrying
`data-slot="menu-trigger tooltip-trigger"`. Overwriting silently unmakes the inner compound, and every rule and query keyed on its slot stops
matching.

<!-- rule:forge-idref-merged --> Each is an IDREF list, so a caller's ids come first and forge's derived ids follow, each id once, through
`mergeIdRefs` in `src/ui/core/utils/id-refs.ts`. Destructure the caller's value out of props and rewrite the attribute in place, as with
`data-slot`. Under `asChild`, the compound merges the child's value itself before calling `cloneAsChild`, which still overwrites: no other `asChild`
compound derives a description to lose.

<!-- rule:forge-data-slot-token-select --> The two have identical specificity (0,1,0), so nothing about the cascade shifts; `=` is wrong on a
composed element. A consumer keying on `[data-slot="…"]` exactly shall make the same change to keep matching one.

<!-- rule:forge-ui-one-anchor-name --> `anchor-name` does not union across rules, so a composed element named by two leaves the cascade to pick one.
`forge-ui.css` declares forge's one named anchor on the tooltip trigger slot alone, and the set is closed: `Tooltip.Trigger` is the only trigger
compound offering `asChild`, which makes it always the outer wrapper.

**Apply the intrinsic-element rules to an intrinsic child, and the anchor rules to anything carrying an `href`** — `cloneAsChild`
(`src/ui/core/utils/as-child.ts`) owns the normalization. A non-intrinsic component gets no default `type`, because one rendering an `<input>` would
come out `type="button"` and stop being a form control.

**Destructure the inherited `"data-slot"` out of props and rewrite the literal in place** as `data-slot={slotToken("own-token", inherited)}`, own
token first (`slotToken` is owned by `src/ui/core/utils/as-child.ts`). A bare literal loses the compound's own token to any caller that passes
`data-slot`, because the rest-props spread that follows it wins. Rewrite in place rather than merging through a spread-last helper, which would move
the attribute's serialized position.

<!-- rule:forge-data-slot-before-spread --> The order is lint-enforced, not conventional: `forge/data-slot-before-spread` fails any JSX
element carrying a literal `data-slot` before a spread of a **bare identifier** (`{...rest}`, `{...props}`, `{...attrs}`). A computed spread such as
`{...createStateAttrs({ selected })}` is outside the rule: it is built at the call site out of values the component controls, so no caller token can
hide inside it. It is off for `*.test.tsx` alone, where a probe overrides its own caller token on purpose.

### 1e. Switch and slider — painted native inputs

<!-- rule:forge-ui-peer-from-sibling --> `peer-*` compiles to a general-sibling combinator, so on the thumb, a child of the track, it silently
matches nothing — the thumb keys off a `data-slot`-anchored descendant selector instead.

**`Slider`'s `output` prop carries the _sanitized_ value, never the raw `value` prop**, because the sanitized string is what positions the thumb, so
a readout from the prop would disagree with it from first paint (the algorithm is module-local to `slider.tsx`).

**After the first paint, the client keeps the readout true.** An unbound readout `Slider` stamps the lazy `slider` scope and a `data-on-input`
action, so `ui/core/client` mirrors the thumb's value into the `<output>` on every `input`. A bound `Slider` stamps neither: its `<output>` carries
the `data-field`, and `bindControls` paints it from the signal on every input and every signal write (§2c).

**`output` stays a boolean, and the unformatted readout is a decision rather than a gap.** A consumer wanting `"50%"` composes their own `<output
aria-live="off">` — a bare `<output>` is an implicit `status` region that `forge-ui-a11y-one-live-region` reports — and any future formatter seam
takes the _sanitized_ string.

### 1f. Turnstile — server-rendered mount point

**`Turnstile` omits Cloudflare's `cf-turnstile` auto-render class deliberately** — the client controller owns rendering, so the widget lifecycle is
deterministic rather than implicit. The markup is inert without the controller, whose options arrive as `data-` attributes
([`UI_CLIENT_RUNTIME.md`][ucr-2c] §2c).

<!-- rule:forge-turnstile-sitekey-from-env --> The key is the deployment's, so the Worker injects it server-side.

**Stamp an option only where it differs from its default**, so a new option is additive rather than a change to every widget's markup.

### 1g. Composite widgets share one tab stop

A **composite** is a widget made of many focusable items that behaves as **one tab stop**, and every composite shares one roving-focus controller
([`src/ui/README.md`][ui-readme]). **Declare which elements are items in the markup; the controller never guesses.**

**`Toolbar` marks its items with an explicit `data-toolbar-item`, not a `data-slot` prefix**, because `Toolbar.Group` and `Toolbar.Separator` are
slots that shall _not_ be focus stops and a prefix selector cannot express the exception. The marker is public: any foreign element inside a toolbar
opts in by carrying it.

**`Menu` identifies items by ARIA role, never by a forge-specific attribute**, so a row built in the browser is navigable the moment it is correctly
roled — a navigating `<a>` and a nested popup's trigger included.

**`ToggleGroup` emits no `role` at all**, because `<fieldset>` already has an implicit `group`; a hardcoded `role="toolbar"` would announce a
segmented control as a toolbar and offer the wrong interaction model. Its `type` prop publishes as `data-multiple`, present exactly when several
items may be pressed at once, and that is what the client reads to decide whether a click replaces the pressed item or adds to it (§2a).

An unselected `Tabs.Content` is `hidden="until-found"` — the platform's own mechanism, so the initial render is correct with no JavaScript — and
the controller writes the same value, selecting a panel's tab on `beforematch`; a disabled tab's panel alone becomes a plain `hidden`.

### 1h. Overlays and disclosures

**Every overlay is a platform element, never a script re-creation of one; §3a carries the rule.** The rulings that follow from it — the
trigger box, naming, open state, direction, dialog dismissal and tables — are §3, one subsection each.

### 1i. Native-input primitive decisions

**`Switch` takes `labelPlacement` and publishes it as `data-label-placement`** (`before` / `after`) for the label's side of the track. It is not an
orientation: orientation is the widget's own axis, a switch is always horizontal, and the two would fight the moment a stylesheet matched on either
(§1m).

**`ScrollArea` adds nothing to the platform's scrolling** — no hijacking, no synthetic thumb, no wheel listener.

**`ToggleGroup` does not compose `Join`, because the two reach the joined shape through different cascades.** `Join` squares its children's inner
corners and overlaps their borders by a negative margin, with child-combinator rules in `forge-ui.css`'s `utilities` layer that no class on a
child can see. A `ToggleGroup` item drops its inner border and rounds only its end caps through `group-data-[orientation]` classes in its own
recipe, which go through `cn`, so a caller's class on an item resolves against them and its pressed paint never sits under a neighbor's
overlapping edge.

**`Textarea` sizes to its content, and the two bounds either side of it are not optional.** `field-sizing-content` takes the height away from
`rows`, so `h-auto` is needed to clear the fixed height `field-chrome` sets ([`UI_CLASS_COMPOSITION.md`][ucc-1e] §1e), and the control shall carry
both a floor and a cap: with no floor, every consumer that passes `rows` gets a collapsed one-line box, and with no cap the control grows without
bound. `src/ui/core/textarea.tsx` is authoritative over which utilities express them.

<!-- rule:forge-otp-frame-clip --> The editor deliberately overhangs the frame's interior to leave the caret room after the last glyph
(`forge-ui.css`, `otp-editor`). Under `overflow: hidden` that frame is also a scroll container, so revealing the caret at the clipped edge scrolls
the whole grid a pad's width off its cells — permanently, on the first full code typed. `clip` forbids scrolling and clips the same overhang. The y
axis stays visible because the editor also reaches over the frame's top and bottom border, so the whole frame is its hit target.

### 1j. Derived ids are id tokens

**Derive an id only where it is a single id token.** A field whose `name` — or whose non-blank `scope` — is not one derives no `id`, no `for` and no
`aria-describedby` at all. HTML forbids ASCII whitespace inside an id and splits every IDREF list on it, so such an id can be _declared_ but never
_named_: the browser tokenizes the reference into fragments matching nothing, and deriving the same unusable string on both halves does not redeem
it. The field still renders and its `name` is still passed through; only the wiring is withheld. `src/ui/core/field.tsx` owns the id-token
predicate, and `src/ui/core/utils/id-refs.ts` owns the separator set; both are authoritative over any prose restating them.

<!-- rule:forge-idref-ascii-whitespace --> `\s` also matches U+00A0 and the Unicode spaces, which are legal id characters no parser treats as a
separator — so splitting an IDREF on one breaks a _resolvable_ id into pieces, manufacturing the dangling reference this rule exists to prevent.

**Suppress rather than sanitize**: collapsing whitespace would have forge rewrite caller input, which it does not do (§1e emits the caller's `value`
verbatim), and any collapse maps distinct names onto one id, so two distinguishable fields silently share wiring. **Suppress rather than throw**:
§1c's ratified throw is for a component that cannot render at all, and here it renders correctly with only the association unexpressible — a
degraded field rather than a broken one.

**Treat a blank `scope` as no scope, and a whitespace-bearing one as neither.** Blank falls back to the unscoped id, because the caller named no
scope. A non-blank scope that is not an id token **suppresses instead of falling back**: the unscoped id is the one the scope exists to
avoid colliding with, so falling back would re-create the cross-wiring the prop exists to prevent.

**The rule governs references forge emits, not ids it merely declares.** An id that is declared and never named by any IDREF stays outside the rule
and round-trips a `value` verbatim. Give any such id a reference and it shall route through the same gate first.

**An item value that is one of the field's own message suffixes derives no item id.** `description` or `error` would make `${fieldId}-${value}` the
group's own description or error id, so the item id is suppressed on the same reasoning as a whitespace-bearing value.

**Never name a field `<group>-<value>` after a checkable group and one of its values in the same form.** `field-plan-pro` is both the id of a
field named `plan-pro` and the item id of `value="pro"` in the group named `plan`, and every `for` and IDREF naming it resolves to whichever comes
first. No derivation can tell the two apart, since a field name may hold any character an id may, so the rule is the caller's: rename the field.

### 1k. One consumption path, not two

**JSX is the only component surface, and that is terminal** — there is no Custom Element mirror and none will be added. A consumer without the forge
JSX runtime hand-writes the DOM contract instead ([`UI_CLIENT_RUNTIME.md`][ucr-5] §5). That path is supported rather than tolerated, and reaches
forge markup inside a consumer's own open shadow root.

**Leave form participation to the platform.** Every form control wraps a real `<input>` (§1e), so it submits, restores and validates with no script;
a form-associated element would hand-maintain `setFormValue` and `setValidity` to reach less, and lose it entirely without JS.

**Rejected — Custom Elements as a second path.** Each of these costs is sufficient alone: the spec's mandated hyphenated name moves the namespace
out of the import and into every consumer's markup as a vendor prefix; the registry is process-global and early-binding, reintroducing global
mutable state ([`CODE_RULES.md`][cr-1] §1) plus collision and FOUC failure modes late-binding delegation does not have; and the audience does not
exist under the no-build-step constraint ([`LIBRARY_ARCHITECTURE.md`][la-1b] §1b), since a consumer able to load the registering module already runs
the bundler that compiles the JSX. **Form-associated elements for the form controls alone** are rejected for the narrower version of the same
reason.

### 1l. Chrome navigation announces only what it implements

<!-- rule:forge-navbar-no-menubar --> **It is a decision rather than an omission.** A menubar owes its triggers a roving tab stop of their own,
forge ships no menubar controller, and claiming the role without the behavior announces a keyboard interface that is not there. A bar-level link
stays a plain link for the same reason. **A flyout's title action is likewise not a rail stop**: roving focus queries the whole rail subtree, so
marking that button would splice flyout content into the rail's arrow-key ring (§1g).

<!-- rule:forge-navbar-group-label-p --> A group heading is the same announcement: `Navbar` cannot know which heading level it is nested under, and
picking one for its type size is what `forge-ui-heading-order` forbids, so the `role="group"` pairing names the group without asserting a level.

<!-- rule:forge-navbar-details-not-drawer --> The two are different overlay kinds: a `Drawer` is a `<dialog>` — top layer, backdrop, inertness, a
focus trap — and the collapsed nav is a disclosure with none of those, whose open state the platform owns with no script. Rewiring one onto the
other would turn a no-JS disclosure into a modal that needs `showModal()`, which is a behavior change rather than an extraction.

### 1m. The prop vocabulary

**Draw every presentational prop from one vocabulary**, declared in `src/ui/contracts/vocabulary.ts` and `types.ts` — authoritative over the
values; a component's props interface says which of them it takes.

<!-- rule:forge-no-variant-prop --> One name answering two questions — which color, and how much emphasis — is what would let `secondary` mean an
outlined button and a filled chip at once. Asked separately the pair reads identically everywhere, and `resolveToneClasses`
([`UI_CLASS_COMPOSITION.md`][ucc-1e] §1e) paints both.

**`orientation` carries the two layout axes and nothing else**, because a stylesheet matches `data-orientation` on exactly that: `Switch`'s label
side is `labelPlacement` (§1i), and `FormField`'s width-driven collapse a separate `responsive` boolean.

**Some props sit outside the table.** `Turnstile`'s Cloudflare-owned props pass through verbatim (§1f). `level` picks the heading tag on
`EmptyState.Title` and `Dialog`/`Drawer.Title`, and nothing else — `data-slot`, the class and the derived `id` are identical at every level, so
`aria-labelledby` still resolves. It is the tool `forge-ui-heading-order` needed. Not `as`, which already names a type scale on `FormField.Legend`.

**Where a native attribute collides with the vocabulary, the vocabulary wins and the native one is renamed.** `Select` omits the DOM's `size` and
takes `rows` for the visible option count, because `size` on every other control is the `Size` token and one name meaning a height token here and a
row count there is the `variant` mistake in a second costume. What was weighed and is settled: `rows` over `visibleRows` because it is the
name `<textarea>` already uses for the same idea; one prop over a separate `Listbox`, because the two render the same element and differ only in
whether the popup collapses — a second component would double the surface to express a boolean; and the shadowing is safe rather than a trap,
because `Omit` makes a spread carrying a numeric `size` a type error at the call site rather than a silent resize.

**`src/ui/conformance.test.tsx` enforces these rules** by scanning the component namespaces, and it owns the list of exemptions, each with its
reason — so adding one is visible, not a quiet edit.

### 1n. Optional input props carry an explicit `| undefined`

**Declare every optional property of a type a consumer passes values into with an explicit `| undefined`.** The rule,
`forge-ui-optional-prop-undefined`, its scope and its accessibility reason are [`10-accessibility.md`][accessibility-6] §6's.

<!-- rule:forge-no-guard-form-spread --> A guard-form spread, `{...(x !== undefined ? { "aria-label": x } : {})}`, hides the attribute from
`jsx-a11y`, and widening the declaration costs nothing at runtime: `renderToString` skips an undefined attribute value
(`src/render/jsx/render-to-string.ts`), so absent and `undefined` are one state. What stays is the **truthiness** spread,
`{...(open ? { open: true } : {})}`, an omit-when-false HTML semantic.

### 1o. `Announcer` — the one live region

**Stamp `<Announcer />` once, in the page layout, and render no other live region** (`forge-ui-a11y-one-live-region`). It is a visually hidden
container holding the page's only live regions, one polite and one assertive, and every announcement reaches them through `announce()`
([`UI_CLIENT_RUNTIME.md`][ucr-2m] §2m). **It belongs in the first render** ([`10-accessibility.md`][accessibility-5a] §5a). Forge's
`createPageShell` cannot stamp it: `app` has no edge to `ui`, and one element does not earn one, so the application's layout stamps it. A page
without it still renders, and `announce()` warns once and speaks nothing. It is a scope as well, which announces an error already on the page at
load, so it needs the client import of §2d.

**Every other component that shows a message is visual**, with no live-region role or `aria-live`. The rule
`forge-ui-a11y-one-live-region` and how each component reaches `announce()` are [`10-accessibility.md`][accessibility-5a] §5a's.

---

## 2. The signal-binding seam

### 2a. The binding ownership boundary

**Forge owns the whole binding in both directions; the app supplies the signal record and whatever domain effects it layers on top.** The SSR side
stamps the field name and the browser side binds it — one delegated listener on the scope root for DOM → signal, one effect per field for signal →
DOM. **Value parsing and pressed-state reconciliation are forge's, not the app's**, the alternative having every consumer hand-write the write-back.

**Treat the signal as the state and the DOM as a paint of it.** Nothing is read back out of `aria-pressed`, so a signal-driven repaint restores a
group after markup that was replaced wholesale — which a design keeping pressed state in the DOM cannot do at all. Each paint is guarded by a
differs-check, load-bearing rather than an optimization: assigning `value` mid-drag resets a range input. **Both directions cross an open shadow
boundary**, the repaint walking into every open shadow root under the scope root rather than running one flat `querySelectorAll`, which a selector
cannot make cross. A closed root is stepped over — the same answer the platform gives everywhere else.

**A button group expresses any value its signal can hold**, the type being inferred from the signal's current value rather than pinned by the
markup. Only a split that pinned the type ahead of the signal would limit a button group to strings.

**A `data-field` naming no signal in the record warns rather than throws.** It is a property of the markup rather than of the call, so
`bindControls` reports it and the rest of the widget keeps working.

### 2c. `ui/controls` — bound variants

**The static `ui/controls` barrel is the only bound-control API — there is no runtime factory to call.** The single-element wrappers come from an
internal, unexported factory, so their shape is uniform. **Each group compound — `CheckboxGroup`, `RadioGroup` and `ToggleGroup` — comes from the
compound factory with its own `.Item`**, because its binding lives on `.Item` and stamps an extra `data-value`.

<!-- rule:forge-bound-control-no-data-on --> `bindControls` listens once on the scope root instead, so a bound-control scope shall be `eager: true`,
which [`UI_CLIENT_RUNTIME.md`][ucr-3c] §3c already requires of any markup carrying no `data-on-*` action of its own.

**`Toggle` has no resumable scope of its own, and deliberately so.** It is a native checkbox whose `:checked` the CSS keys on, so there is no state
for a controller to maintain and no bespoke runtime to keep in step with `ToggleGroup`'s — which does have one, for the roving focus a checkbox
group lacks.

The name collision with `ui/core` is intentional; [`NAMESPACES.md`][n-5b] §5b owns the one-barrel import rule it implies.

### 2d. Scoped components require the client scope import

Some `ui/core` components render a **resumable scope**, whose behavior wakes only once the matching scope is registered. **Import
`@y-core/forge/ui/core/client` once in the client entry, before calling `resume()`** — it is the side-effect module holding the registrations.

Without it the markup still renders but no handler is registered, so **`resume()` warns on every `data-scope` it finds unregistered. Treat that
warning as a missing client-entry import or a scope-name typo — never as an expected runtime condition.**

---

## 3. Overlays and disclosures

### 3a. Platform overlays, never re-created in JavaScript

<!-- rule:forge-overlay-native --> The top layer, light-dismiss, Escape, exclusive-open and the disclosure toggle are then all the platform's and
cost nothing. **`<details>` owns open and closed; mirror neither** — style the native `[open]`. `Menu` opens, closes and dismisses with **no
JavaScript at all**, through invoker commands against a `popover="auto"` popup; the client adds only what ARIA's menu pattern asks for and the
platform does not supply (§1g). **`Tooltip` is `popover="hint"` deliberately**: `auto` would put it in the platform's exclusive-open stack, so
opening a tooltip would close an open menu beneath it. `hint` has a light-dismiss stack of its own, which is the behavior a tooltip wants and the
reason it is not `manual`. `Accordion` is not a composite — each item is its own disclosure and tab stop, as a native `<details>` list is.

### 3b. An `Accordion` header is not a heading

**Accept that an `Accordion` header is not a heading, and do not simulate one.** A native `<summary>` cannot take APG's heading wrapper — a heading
around the `<details>` encloses the panel, and one inside the `<summary>` is flattened — so `H` navigation skips the accordion, and the cost buys
everything §3a sets out. **A caller who needs `H` navigation renders their own heading before each `Accordion.Item`**, never inside its trigger.

### 3c. Trigger and close primitives' `sm` button box

**A Trigger or Close primitive carries the `sm` button box.** `Dialog.Trigger`, `Dialog.Close`, `Drawer.Trigger`, `Drawer.Close`, `Popover.Trigger`,
`Menu.Trigger` and a bare `Tooltip.Trigger` render `buttonBox({ size: "sm" })` — its height, padding and `focus-ring`, with a transparent border and
none of `resolveButtonClasses`' paint — and merge the caller's `class` through `cn`, so a caller's padding wins while the height holds the 28px
Floor ([`floor.md`][floor-1f] §1f).

<!-- rule:forge-icon-shape-no-size --> `shape` is forwarded to the box; `size-*` replaces the box's width and height but not its `px-3`, which
squeezes the icon. The prop is `InvokerShape`, which has no `square`: that shape's `h-auto` would trade the height for the parent's width. An
unstyled primitive is a button 24px tall, and a box left to every caller is a Floor each caller has to remember. `asChild` is not offered on any of
them except `Tooltip.Trigger`, whose `asChild` keeps its child's box: no forge caller needs one, and a child would hand the Floor back to the
caller's choice of element.

### 3d. Tooltip triggers — naming and the inert state

**Name an icon-only trigger with `kind="label"`, never with a description**: it points `aria-labelledby` at the content and emits no description, so
the tooltip is the name and is read once rather than twice. A label-mode trigger carrying `aria-label` or `aria-labelledby` throws, because
whichever name wins, the other is silently dead ([`ERROR_HANDLING.md`][eh-5a] §5a).

<!-- rule:forge-tooltip-trigger-aria-disabled --> A natively disabled button takes no pointer events or focus, so the tooltip explaining why could
never show. `Tooltip.Trigger` converts `disabled` itself, and the runtime cancels the click
([`UI_CLIENT_RUNTIME.md`][ucr-3c] §3c).

### 3e. Stamp only what the server can keep true

**Stamp no scope on an overlay whose behavior is wholly the platform's.** `Dialog`, `Accordion` and `Collapsible` ship neither scope nor
controller. The one exception is `Dialog`'s `openModal`: a modal has no markup spelling at all, so `showModal()` has to run on resume, and that prop
alone stamps the dialog scope and an eager controller. It also suppresses `open`, which would otherwise render the dialog non-modal and make that
`showModal()` throw. `Menu` and `Tooltip` stamp one because they add a keyboard layer, eager by necessity rather than taste
([`UI_CLIENT_RUNTIME.md`][ucr-3c] §3c). `Popover` stamps an eager scope on `Popover.Content` for one job: its trigger's `aria-expanded`, which the
platform does not keep in step.

**Stamp only what the server can keep true**: placement, fixed at render, yes; **open state, which the platform owns, never** — read it from
`:popover-open` or `[open]`. The one exception is a `Popover` or `Menu` trigger's `aria-expanded`, which ARIA asks of the trigger: it renders
`"false"`, true at first paint because no popover is server-open, and the eager scope keeps it in step, so without `ui/core/client` it stays
`"false"`. Forward an initial `open`, which the server genuinely sets.

### 3f. A popup's side and the reader's direction

**Keep physical and logical spellings in one value space**: `Side` (`src/ui/contracts/types.ts`) carries both, because the Worker stamping it
cannot know the reader's direction, and a separate logical type would let a caller hold a value the attribute cannot express.

**Resolve direction with physical declarations selected by `:dir()`, never with logical CSS** (`src/ui/assets/css/forge-ui.css`):
`anchor(inline-end)` is invalid, and `inset-inline-start: anchor(start)` resolves against a top-layer popup's containing block, the viewport, so an
RTL subtree in an LTR document gets the LTR answer. `flip-inline` applies after the cascade, so `position-try-fallbacks` needs nothing added.

**Project only the subset the stylesheet can render**, so an unrenderable value is unrepresentable rather than silently unstyled: `Popover.Content`
and `Tooltip.Content` take `PhysicalSide`, the named member of `Side` rather than a literal union of their own, so the projection tracks the value
space it is cut from.

### 3g. `Popover.Content` is always named

<!-- rule:forge-popover-content-named --> `role="dialog"` is `nameFrom: author`, so the type requires `label` or `labelledby` — one of them, not
neither — and a nameless panel is a compile error rather than an `aria-dialog-name` failure in a consumer's axe run. `role` is not forwardable for
the matching reason: `Popover.Trigger` emits a fixed `aria-haspopup="dialog"` and has no way to say otherwise, so a re-roled panel would leave the
pair disagreeing. Reach for `Menu.Popup` for a menu-role popup — it brings a trigger that agrees with it. An optional name would leave every
consumer's panel nameless by default, which is the defect rather than a lesser form of it.

### 3h. A derived reference needs the caller's assertion

<!-- rule:forge-derived-reference-asserted --> `Dialog` and `Drawer` take `titled`, and `Menu.Popup` takes `triggered`; each is the caller saying
the `.Title` or the forge trigger exists, and each is the only route to the `${id}-title` or `${id}-trigger` reference. Every one of these roots is
`nameFrom: author`, so a name has to come from somewhere, and the type makes that a choice rather than a default: naming nothing does not compile.
**The assertion is needed because single-pass SSR cannot check it** — a caller's own component may render the `.Title`, and forge's invoker contract
invites any `commandfor` element to open a `Menu.Popup`, so neither a children walk nor a document query can tell a missing element from one forge
cannot see. An unconditional reference was the alternative in both places, and it leaves an IDREF resolving to nothing: inert under AccName, an
`aria-valid-attr-value` violation in a consumer's axe run, and a panel with no name for a reader who enters it. **The assertion also shall be what
the emission reads** — a prop the root destructures and never passes on leaves the derived reference unconditional, so the rule holds only on the
type and evaporates under a spread of a wider object, an `as` cast or a `.js` consumer.

**`Tabs.Content` is the one derived reference emitted unconditionally, because its target is not optional.** A tabpanel names itself from its tab
and from nothing else, and a panel no `Tab` controls is not a panel missing a name — it is one no reader can reach at all, since a tab is the only
thing that reveals it and it renders `hidden` until one selects it. There is no second way to name it and so nothing for an assertion to choose
between; the defect the assertion would catch is already a broken tab set, which a reader meets as an unreachable panel rather than as a dangling
IDREF.

### 3i. Dialog names, descriptions and `closedby`

**Give a `<dialog>` root the caller's name where there is one, and the derived reference only on their word** (`contracts/dialog-contract.ts`):
`label` or `labelledby` suppresses the `${id}-title` reference, which would otherwise name a heading they never wrote. **Point a deliberately
titleless drawer's `labelledby` at its own trigger's id**, React Aria's fallback. **Emit `aria-describedby` only on the same assertion** —
`Dialog`'s `described` — because a dangling one suppresses `aria-description` and `title`. `alert` renders `role="alertdialog"`, APG's Alert and
Message Dialog, so a reader whose focus lands on "Cancel" hears the consequence.

**Emit `closedby` only on a surface that can open modal**: on an open non-modal `<dialog>`, `closedby="any"` closes it on any click or Escape
anywhere, so the reader could never type beside it. Every other root renders `closedby="any"`, except **an `alert` `Dialog`, which renders
`closedby="closerequest"`** so a stray backdrop click cannot discard the message. A dialog rendered `open` and reopened modal carries no `closedby`,
so it takes the platform's `closerequest` default.

### 3j. `Table` rows and wide tables

**A `Table.Row`'s `selected` paints and does not announce, and a wide table is a named tab stop.** `aria-selected` is a supported state of role
`row`, but it is only _meaningful_ inside a `grid` or `treegrid`; a `<tr>` in a plain `<table>` is a `row` in a `table`, which has no selection
model to report it to, so the attribute would be inert while `data-selected` painted. APG's Table pattern is non-interactive by design and
selectable rows are the Grid pattern, which brings a whole keyboard contract forge does not implement — so the state is a visual one and says so,
by a tint and a 2px bar on the row's leading cell, so it is never color alone (`forge-ui-not-color-alone`).
**A caller who needs the selection announced puts a control in the row**: a checkbox in the first cell is announced natively, is operable, and is
what a reader can act on, where an `aria-selected` on the row is neither. The scroll wrapper takes the shape `ScrollArea.Viewport` has — a named
`<section>` that is an unconditional tab stop — because a browser makes an overflowing scroller focusable only when it holds nothing focusable, and
Safari not at all, so a wide table of plain text would otherwise be unscrollable from the keyboard (WCAG 2.1.1). That is why `Table` requires
`label`. `zebra` stripes skip a row carrying `selected` or a tone, so the stripe never hides either. **Under `pinRows` the wrapper inherits the
`max-height` of its direct parent and nothing else**, and that inherited limit is what makes the wrapper the scroller the header sticks to. A
parent sized with `height` alone, or a `max-height` set on a grandparent, leaves the wrapper at `max-height: none`: it grows to the table's height,
never scrolls, and the header scrolls away with the page.

[accessibility-5a]: ../src/ui/design/reference/10-accessibility.md#5a-one-live-region-toast-is-not-one
[accessibility-6]: ../src/ui/design/reference/10-accessibility.md#6-optional-props-that-accessibility-lint-can-see
[cr-1]: ../warden/canon/shared/CODE_RULES.md#1-zero-global-state-rule
[eh-5a]: ../warden/canon/libs/ERROR_HANDLING.md#5a-expected-errors--return-result
[floor-1f]: ../src/ui/design/floor.md#1f-hit-target-and-reduced-motion
[h-7]: ./HTMX.md#7-trust-posture--developers-supply-selectors-and-json-values
[la-1b]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1b-runtime-only-library-constraint
[n-5b]: ./NAMESPACES.md#5b-uicore--ssr-components-only
[sa]: ./STATE_ATTRIBUTES.md
[sh-2d]: ./SECURITY_HARDENING.md#2d-getnonce-and-automatic-url-sanitization
[ucc]: ./UI_CLASS_COMPOSITION.md
[ucc-1e]: ./UI_CLASS_COMPOSITION.md#1e-the-utility-recipe-layer
[ucr]: ./UI_CLIENT_RUNTIME.md
[ucr-2c]: ./UI_CLIENT_RUNTIME.md#2c-the-turnstile-scope--captcha-controller
[ucr-2m]: ./UI_CLIENT_RUNTIME.md#2m-announce--the-pages-one-voice
[ucr-3c]: ./UI_CLIENT_RUNTIME.md#3c-resume-hydrates-registered-scopes-only
[ucr-5]: ./UI_CLIENT_RUNTIME.md#5-never-use-uiclient-in-an-ssr-context
[ui-readme]: ../src/ui/README.md
