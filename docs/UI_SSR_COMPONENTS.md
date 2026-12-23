---
title: UI SSR Components
description: "The ui/core server-rendered component surface, its attribute pass-through contract, the ui/controls bound variants, and the server-side half of the signal-binding seam."
audience: consumer
defers:
  - src/ui/core/README.md
  - src/ui/conformance.test.tsx
  - docs/UI_CLASS_COMPOSITION.md
  - docs/UI_CLIENT_RUNTIME.md
  - docs/STATE_ATTRIBUTES.md
  - docs/NAMESPACES.md
  - src/ui/design/reference/10-accessibility.md
---

# UI SSR components

## 1. ui/core component contract

<!-- rule:forge-labels-from-contracts --> Forge ships no i18n surface, so a name a consumer cannot reach cannot be translated, and a default spelled
at its call site is a second home for the string. `LABEL_DEFAULTS` is `@public` so a translating consumer keys a catalog on it, typed
`Record<keyof typeof LABEL_DEFAULTS, string>`, and a key forge adds is a compile error. A call site imports `../contracts/labels`, never
`../contracts/mod`, so the barrel does not pull every contract table into the Worker graph.

**`Navbar` holds no label key, and its name is not required at the type level.** An unnamed `<nav>` already announces as "navigation", so a constant
default would replace a correct platform name with a guess and give two Navbars one name. `Dock` keeps `LABEL_DEFAULTS.dock`, because a page renders
one Dock and it is that page's primary navigation.

### 1a. Dropped and unsanitized pass-through attributes

**`style` is dropped.** Forge's CSP carries no `style-src 'unsafe-inline'`, so an inline style could never take effect.

**The renderer escapes forwarded values and sanitizes URL-bearing attributes itself**, so a component never calls `sanitizeUrl`
([`SECURITY_HARDENING.md` §2d](./SECURITY_HARDENING.md#2d-getnonce-and-automatic-url-sanitization)). Selector and JSON attributes for htmx are not
sanitized; [`HTMX.md` §7](./HTMX.md#7-trust-posture--developers-supply-selectors-and-json-values) owns that trust obligation.

### 1c. Button and the `asChild` invariant

**`asChild` takes exactly one JSX element child, and anything else throws** as a programming error
([`ERROR_HANDLING.md` §5a](../warden/canon/libs/ERROR_HANDLING.md#5a-expected-errors--return-result)). Every `asChild` compound passes through
`cloneAsChild`, which refuses a `Fragment` and owns the intrinsic-element and `href` normalization. A non-intrinsic child gets no default `type`, or
a component rendering an `<input>` would stop being a form control. A compound's prop that is `undefined` leaves the child's own attribute in place;
what a compound must strip from the child, such as a loading button's `command`, it names in `remove`.

**An anchor that is `aria-disabled` renders no `href`** in `Link`, `Breadcrumbs.Link`, `Toolbar.Link` and the `Pagination` parts, because the
platform follows an `href` regardless. It keeps `role="link"` and `tabindex="0"`, so a reader still reaches it.

<!-- rule:forge-data-slot-merged --> `<Tooltip.Trigger asChild><Menu.Trigger/></Tooltip.Trigger>` renders one button that is both, carrying
`data-slot="menu-trigger tooltip-trigger"`. Overwriting would silently unmake the inner compound, and every rule keyed on its slot would stop
matching.

<!-- rule:forge-idref-merged --> Each is an IDREF list, so `mergeIdRefs` in `src/ui/core/utils/id-refs.ts` keeps each id once. Under `asChild`, the
`cloneAsChild` merges the child's list before the compound's.

<!-- rule:forge-data-slot-token-select --> `~=` and `=` have the same specificity, so nothing in the cascade shifts, and `=` misses a composed
element. A consumer keying on an exact `[data-slot="…"]` makes the same change.

<!-- rule:forge-ui-one-anchor-name --> `anchor-name` does not union across rules, so a composed element named twice leaves the cascade to pick one.
Forge's one named anchor is on the tooltip trigger slot, and `Tooltip.Trigger` is the only trigger compound offering `asChild`, so it is always the
outer wrapper.

<!-- rule:forge-data-slot-before-spread --> A component writes `data-slot={slotToken("own-token", inherited)}` in place, own token first, so the
attribute keeps its position. A computed spread such as `{...createStateAttrs({ selected })}` is outside the lint, because the component controls
every value in it.

### 1e. Switch and slider — painted native inputs

<!-- rule:forge-ui-peer-from-sibling --> `peer-*` compiles to a general-sibling combinator, so on the thumb, a child of the track, it silently
matches nothing. The thumb keys off a `data-slot`-anchored descendant selector instead.

**`Slider`'s `output` shows the sanitized value, never the raw `value` prop**, because the sanitized string positions the thumb. After first paint
the lazy `slider` scope keeps an unbound readout true, and `bindControls` a bound one (§2c).

**`output` stays a boolean, and the readout stays unformatted.** A consumer wanting `"50%"` composes an `<output aria-live="off">`, since a bare
`<output>` is an implicit live region.

### 1f. Turnstile — server-rendered mount point

**`Turnstile` omits Cloudflare's `cf-turnstile` auto-render class**, so the client controller owns the widget's lifecycle
([`UI_CLIENT_RUNTIME.md` §2c](./UI_CLIENT_RUNTIME.md#2c-the-turnstile-scope--captcha-controller)). An option is stamped only where it differs from
its default, so a new option changes no existing markup.

<!-- rule:forge-turnstile-sitekey-from-env --> The key is the deployment's, so the Worker injects it server-side.

### 1g. Composite widgets share one tab stop

**A composite declares its items in markup, and the roving-focus controller never guesses.** `Toolbar` marks items with a public
`data-toolbar-item`, because `Toolbar.Group` and `Toolbar.Separator` are slots that are not stops. `Menu` finds items by ARIA role, so a correctly
roled row built in the browser is navigable at once. `ToggleGroup` emits no `role`, because a `<fieldset>` is already a `group` and `role="toolbar"`
would announce the wrong interaction model.

### 1h. A container's name is required

**A container role takes its name as a required `label` or `labelledby` (`ContainerNaming`), never as an optional `aria-label`.** A `toolbar`, a
`tablist` and a legend-less `<fieldset>` take no name from their items, so unnamed they announce only their role, and a page holding two gives a
reader nothing to tell them apart. A prop the caller may forget would leave that to memory; a required one makes it a compile error.

**`Toolbar.Group` is the exception, because grouping can be visual only.** With a non-blank `aria-label` or `aria-labelledby` it is a `<fieldset>`;
without one it is a plain `<div>` that announces nothing. Its type refuses `disabled` on an unnamed group, because a `<div>` disables nothing.

### 1i. Native-input primitive decisions

**`Switch`'s `labelPlacement` is not an orientation**: orientation is the widget's own axis, and a switch is always horizontal (§1m).

**`ScrollArea` adds nothing to the platform's scrolling**: no hijacking, no synthetic thumb and no wheel listener.

**`ToggleGroup` does not compose `Join`.** `Join` joins its children through child-combinator rules in the `utilities` layer, which no class on a
child can see. `ToggleGroup` therefore shapes its items through `cn`-resolved classes a caller's class can override.

**`Textarea` sizes to its content between a floor and a cap.** With no floor, a caller passing `rows` gets a one-line box, and with no cap the
control grows without bound. `src/ui/core/textarea.tsx` owns the utilities.

<!-- rule:forge-otp-frame-clip --> The editor overhangs the frame's interior to leave the caret room after the last glyph. Under `overflow: hidden`
the frame is also a scroll container, so revealing the caret scrolls the whole grid a pad's width off its cells for good. `clip` forbids scrolling
and clips the same overhang.

### 1j. Derived ids are id tokens

**A field derives an id, `for` and `aria-describedby` only from a `name` or non-blank `scope` that is a single id token**, because HTML splits
every IDREF list on ASCII whitespace. `src/ui/core/field.tsx` owns the predicate.

<!-- rule:forge-idref-ascii-whitespace --> `\s` also matches U+00A0 and the Unicode spaces, which are legal id characters no parser treats as a
separator. Splitting on one breaks a resolvable id and manufactures the dangling reference the rule prevents.

**Suppress rather than sanitize, and rather than throw.** Collapsing whitespace would rewrite caller input and could map two names onto one id, and
a throw (§1c) is for a component that cannot render. A non-blank scope that is not a token does not fall back to the unscoped id, which is the
collision the scope exists to avoid.

**Never name a field `<group>-<value>` after a checkable group in the same form**, because no derivation can tell the two ids apart.

### 1k. One consumption path, not two

**JSX is the only component surface**: there is no Custom Element mirror, whose global registry would be cross-request state
([`CODE_RULES.md` §1](../warden/canon/shared/CODE_RULES.md#1-zero-global-state-rule)). A consumer without forge's JSX runtime hand-writes the DOM
contract, which reaches markup inside an open shadow root. Every control wraps a real `<input>`, so it submits and validates with no script.

### 1l. Chrome navigation announces only what it implements

<!-- rule:forge-navbar-no-menubar --> A menubar owes its triggers a roving tab stop, and forge ships no menubar controller, so claiming the role
would announce a keyboard interface that is not there. A flyout's title action is not a rail stop either, because roving focus queries the whole
rail subtree (§1g).

<!-- rule:forge-navbar-group-label-p --> `Navbar` cannot know which heading level it is nested under, and picking one for its type size is what
`forge-ui-heading-order` forbids. The `role="group"` pairing therefore names the group without asserting a level.

<!-- rule:forge-navbar-details-not-drawer --> A `Drawer` is a `<dialog>` with top layer, backdrop, inertness and a focus trap. The collapsed nav is
a disclosure the platform opens with no script, and rewiring it onto a modal would change behavior, not extract code.

### 1m. The prop vocabulary

**Every presentational prop comes from one vocabulary**, `src/ui/contracts/vocabulary.ts` and `types.ts`. `src/ui/conformance.test.tsx` fails a prop
outside it and owns each exemption with its reason.

<!-- rule:forge-no-variant-prop --> One name answering two questions, which color and how much emphasis, would let `secondary` mean an outlined
button and a filled chip at once. Asked separately as `tone` and `appearance`, the pair reads the same everywhere.

**`orientation` carries the two layout axes and nothing else**, because a stylesheet matches `data-orientation` on exactly that.

**Where a native attribute collides with the vocabulary, the vocabulary wins.** `Select` omits the DOM's `size` and takes `rows`, the name
`<textarea>` uses, because `size` is the `Size` token everywhere else.

### 1n. Optional input props carry an explicit `| undefined`

`forge-ui-optional-prop-undefined` and its accessibility reason are
[`10-accessibility.md` §6](../src/ui/design/reference/10-accessibility.md#6-optional-props-that-accessibility-lint-can-see)'s.

<!-- rule:forge-no-guard-form-spread --> A guard-form spread, `{...(x !== undefined ? { "aria-label": x } : {})}`, hides the attribute from
`jsx-a11y`, and widening the declaration costs nothing: `renderToString` skips an undefined value, so absent and `undefined` are one state. A
truthiness spread, `{...(open ? { open: true } : {})}`, stays, since it encodes an omit-when-false HTML boolean attribute.

### 1o. `Announcer` — the one live region

**`createPageShell` cannot stamp `<Announcer />`**, because `app` has no edge to `ui` and one element does not earn one, so the application's layout
stamps it, a single time ([`10-accessibility.md` §5a](../src/ui/design/reference/10-accessibility.md#5a-one-live-region-toast-is-not-one)). It is a
scope, so it needs the client import of §2d.

## 2. The signal-binding seam

### 2a. The binding ownership boundary

**Forge owns the binding in both directions; the app supplies the signal record.** Value parsing and pressed-state reconciliation are forge's, or
every consumer would hand-write the write-back.

**The signal is the state, and the DOM is a paint of it.** Nothing is read back out of `aria-pressed`, so a repaint restores a group after its
markup was replaced. Each paint is guarded by a differs-check, because assigning `value` mid-drag resets a range input.

### 2c. `ui/controls` — bound variants

**The static `ui/controls` barrel is the only bound-control API**, with no runtime factory. Each group compound has its own `.Item`, because the
binding lives on the item.

<!-- rule:forge-bound-control-no-data-on --> `bindControls` listens once on the scope root, which makes a bound-control scope eager, as
[`UI_CLIENT_RUNTIME.md` §3c](./UI_CLIENT_RUNTIME.md#3c-resume-hydrates-registered-scopes-only) requires of markup with no action of its own.

**`Toggle` has no resumable scope**: it is a native checkbox whose `:checked` the CSS keys on. The name collision with `ui/core` is intentional, and
[`NAMESPACES.md` §5b](./NAMESPACES.md#5b-uicore--ssr-components-only) owns the one-barrel import rule.

### 2d. Scoped components require the client scope import

**A resumable scope wakes only once `@y-core/forge/ui/core/client` is imported in the client entry, before `resume()`.** A `resume()` warning about
an unregistered `data-scope` means a missing import or a misspelled scope name, never an expected condition.

## 3. Overlays and disclosures

### 3a. Platform overlays, never re-created in JavaScript

<!-- rule:forge-overlay-native --> The top layer, light-dismiss, Escape, exclusive-open and the disclosure toggle are then the platform's and cost
nothing. `<details>` owns open and closed, so a component styles `[open]` and mirrors neither. `Menu` opens and dismisses through invoker commands
with no script; its client adds only ARIA's keyboard layer.

**`Tooltip` is `popover="hint"`**: `auto` would join the exclusive-open stack, so opening a tooltip would close the menu beneath it, and `manual`
loses light dismissal. `Accordion` is not a composite: each item is its own disclosure and tab stop.

### 3b. An `Accordion` header is not a heading

A native `<summary>` cannot take APG's heading wrapper, so `H` navigation skips an accordion, and that cost buys §3a. A caller who needs `H`
navigation renders a heading before each `Accordion.Item`, never inside its trigger.

### 3c. Trigger and close primitives' `sm` button box

**Every Trigger and Close primitive renders the `sm` button box** with no button paint, and merges the caller's `class` through `cn`. The 28px
Floor ([`floor.md` §1f](../src/ui/design/floor.md#1f-hit-target-and-reduced-motion)) therefore holds without each caller remembering it.

<!-- rule:forge-icon-shape-no-size --> A `size-*` class replaces the box's width and height but not its `px-3`, which squeezes the icon.
`InvokerShape` has no `square`, whose `h-auto` would trade the height for the parent's width. Only `Tooltip.Trigger` offers `asChild`, because a
child would hand the Floor back to the caller's choice of element.

### 3d. Tooltip triggers — naming and the inert state

**An icon-only trigger is named with `kind="label"`**, which points `aria-labelledby` at the content, so the tooltip is read once as the name. A
label-mode trigger that also carries `aria-label` or `aria-labelledby` throws, because whichever name loses would be silently dead.

<!-- rule:forge-tooltip-trigger-aria-disabled --> A natively disabled button takes no pointer events or focus, so the tooltip explaining why could
never show. `Tooltip.Trigger` converts `disabled` itself, and the runtime cancels the click
([`UI_CLIENT_RUNTIME.md` §3c](./UI_CLIENT_RUNTIME.md#3c-resume-hydrates-registered-scopes-only)).

### 3e. Stamp only what the server can keep true

**An overlay whose behavior is wholly the platform's stamps no scope**: `Dialog`, `Accordion` and `Collapsible`. `Dialog`'s `openModal` is the
exception, because a modal has no markup spelling and `showModal()` runs on resume. `Menu` and `Tooltip` stamp an eager scope for their keyboard
layer, and `Popover.Content` one for its trigger's `aria-expanded`.

**Placement is stamped, because it is fixed at render; open state never is**, because the platform owns it. Read it from `:popover-open` or
`[open]`. A trigger's `aria-expanded` renders `"false"`, true at first paint, and the eager scope keeps it in step.

### 3f. A popup's side and the reader's direction

**`Side` carries physical and logical spellings in one value space**, because the Worker cannot know the reader's direction. `forge-ui.css` resolves
direction with physical declarations under `:dir()`, since anchor positioning resolves logical insets against the viewport, so an RTL subtree in an
LTR document would get the LTR answer. `Popover.Content` and `Tooltip.Content` take `PhysicalSide`, the subset the stylesheet renders.

### 3g. `Popover.Content` is always named

<!-- rule:forge-popover-content-named --> `role="dialog"` takes its name from the author, so a nameless panel is a compile error rather than an
`aria-dialog-name` failure in a consumer's axe run. `Popover.Trigger` emits a fixed `aria-haspopup="dialog"`, so a re-roled panel would leave the
pair disagreeing; a menu-role popup is `Menu.Popup`.

### 3h. A derived reference needs the caller's assertion

<!-- rule:forge-derived-reference-asserted --> `Dialog` and `Drawer` take `titled`, and `Menu.Popup` takes `triggered`. Single-pass SSR cannot see
whether the caller's own component renders the `.Title`, or whether a `commandfor` element opens the popup, and an unconditional reference would
dangle. The emission reads the assertion, not only the type, so the rule survives a spread, a cast or a `.js` consumer.

**`Tabs.Content` emits its reference unconditionally**, because a tabpanel is named only by its tab, and a panel with no tab is unreachable rather
than unnamed.

### 3i. Dialog names, descriptions and `closedby`

**A `<dialog>` root takes the caller's name first**: `label` or `labelledby` suppresses the derived `${id}-title` reference. `aria-describedby` is
emitted only on `described`, because a dangling one suppresses `aria-description` and `title`. `alert` renders `role="alertdialog"`, so focus on
"Cancel" still hears the consequence.

**`closedby` is emitted only where a surface can open modal**: on an open non-modal `<dialog>`, `closedby="any"` closes it on any click, so the
reader could never type beside it. An `alert` dialog renders `closedby="closerequest"`, so a stray backdrop click cannot discard the message.

### 3j. `Table` rows and wide tables

**A `Table.Row`'s `selected` paints and does not announce**, because `aria-selected` means something only in a `grid`, and forge does not implement
the Grid pattern's keyboard contract. A caller who needs the selection announced puts a checkbox in the row.

**A wide table is a named tab stop, so `Table` requires `label`.** A browser makes an overflowing scroller focusable only when it holds nothing
focusable, and Safari never does. A wide table of text would then be unscrollable from the keyboard (WCAG 2.1.1).

**Under `pinRows`, the scroller inherits only its direct parent's `max-height`.** A parent sized with `height`, or a `max-height` on a grandparent,
leaves the scroller unbounded, so the header scrolls away with the page.
