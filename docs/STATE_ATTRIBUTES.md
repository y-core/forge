---
title: State and Presentational Attributes
description: "The data-* vocabulary a forge element emits: the state hooks both tiers share, the presentational enums and the island payload, each held to one declaration."
audience: consumer
defers:
  - src/ui/contracts/state-attrs.ts
  - src/ui/conformance.test.tsx
  - docs/UI_SSR_COMPONENTS.md
  - docs/UI_CLASS_COMPOSITION.md
  - src/ui/contracts/README.md
---

# State and presentational attributes

## 1. State attribute contract

**A state attribute is declared once, in `src/ui/contracts/state-attrs.ts`, which both tiers import**, because the server component and the browser
controller cannot see each other. Drift between them is silent: the selector stops matching and the component looks unstyled. A new styling hook
goes into that declaration first; `src/ui/conformance.test.tsx` fails an emitted `data-*` name no declaration carries.

<!-- rule:forge-state-attr-has-producer --> A hook that nothing emits misleads a consumer into styling against a selector that can never match. A
hook for a state no selector reaches gets a controller; a hook that a selector already reaches, such as `:has()` on a popup's own `:popover-open`,
is deleted.

**`data-selected` is not `data-checked`**, because ARIA models tab selection as `aria-selected`, and reusing `data-checked` would describe a tab as
a radio.

### 1a. Presence, not value

<!-- rule:forge-state-presence-empty --> `[data-selected]` is a cheaper and more honest selector, and a false state then emits nothing at all. The
few valued attributes carry a choice rather than a flag, and the declaration marks them. `data-state` is a component's own enum, never a serialized
payload (§3).

**A state the platform already exposes is not in the table**
([`UI_SSR_COMPONENTS.md` §3e](./UI_SSR_COMPONENTS.md#3e-stamp-only-what-the-server-can-keep-true)): a `data-` copy would be a second home for a fact
forge does not own.

### 1b. ARIA states are not a widget's styling hooks

**A component emits both halves, `aria-pressed="true"` beside `data-pressed`.** A selector on `[aria-pressed="true"]` couples presentation to an
accessibility contract, so a correction to the widget's ARIA would break its styling.

**`state-invalid`, `state-busy` and `state-disabled` also match `aria-invalid`, `aria-busy` and `aria-disabled`**, because a state can arrive with
only its ARIA half, as a `field` descriptor's `aria-invalid` does. Each of those ARIA attributes means the same on every role. A state whose
ARIA spelling depends on the widget (`selected`, `pressed`, `current`) is styled from its `data-` hook alone.

**The controller writes the ARIA half itself.** `applyStateToElement` reconciles the `data-` half only, because which ARIA attribute a state maps to
is the widget's question: `selected` is `aria-selected` on a tab and `aria-current` on a carousel dot.

<!-- rule:forge-client-repaint-pinned --> Two pieces of code write the two halves, so a repaint that drifts on one half alone passes any test that
reads only the other.

**A `data-` hook that no controller updates and no stylesheet reads is deleted**, which is why `Toggle` and `ToggleGroup.Item` emit no
`data-pressed`.

**`aria-orientation` is emitted on both axes**, the default included, so a test asserts it one way and a reader needs no role table. `Slider`'s
native range input is horizontal without it, so `Slider` emits it only when vertical.

### 1c. The caller is authoritative

<!-- rule:forge-state-attrs-before-caller-props --> A caller who passes a state attribute has decided it, so the caller wins over state attributes
on the same terms as over classes
([`UI_CLASS_COMPOSITION.md` §1a](./UI_CLASS_COMPOSITION.md#1a-conflict-resolution-the-fail-open-boundary-and-the-memo)). The ARIA state a field
control sets for `invalid` and `busy` gives way too, so `aria-invalid="grammar"` stands beside `invalid`. One passed as `undefined` counts as unset.

### 1d. Busy is server-stamped; requests are not

**`data-busy` and `aria-busy` describe the markup, not a network**: `Button`'s `loading` marks work that has started, and a field control's `busy` a
control that cannot accept a value yet. A request in flight is htmx's to show through `htmx-indicator`, because a server stamps only what it can
keep true.

## 2. Presentational attributes are declared too

<!-- rule:forge-attr-vocabulary-via-helper --> The enum hooks, `data-tone` and `data-size` among them, would otherwise recreate §1's problem. A
component would hold a string literal and a stylesheet a name, with nothing holding one to the other. They mirror the prop vocabulary
([`UI_SSR_COMPONENTS.md` §1m](./UI_SSR_COMPONENTS.md#1m-the-prop-vocabulary)), so a ratified prop name and its attribute come from one list.

<!-- rule:forge-attr-table-no-dynamic-key --> A runtime member access on the declaration table keeps the whole table in every consumer bundle, so
each name is reached through a frozen module-scope constant.

## 3. Island payload is not a state enum

<!-- rule:forge-island-state-attr --> One shared name would carry two grammars, a component's enum and a JSON object, that the reader cannot tell
apart. `hydrateState` throws unless the value parses to a JSON object, so markup that type-checks would make `resume()` throw.
