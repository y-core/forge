---
title: Forms
description: "Labels, help text, validation timing and error placement — what a form owes the person filling it in."
---

# Forms

This reference sets how a forge form chooses its field primitives, wires its ids and places its errors, for an author who builds a form. Every
rule here is a **Default**, which only an explicit written brief may rebut. The Floor rules it cites are not rebuttable.

A form is where craft is easily skipped, because every part of it already works: an unlabeled input still submits. The rules below cover the
parts that do not announce their absence.

---

## 0. Quick Reference

- §1 Which field primitive: `FormField`, `Field`, the group primitives and `OtpInput`, and what separates them
- §2 `Toggle`, `Switch` and `ToggleGroup`: the two-state controls, picked by what the value means
- §3 Never hand-write the wiring: the id helpers, the `field` descriptor, and when a `scope` is owed
- §3a Before / after — hand-written field ids: a dangling IDREF from hand-written ids, against one derived `name`
- §4 `ui/core` bases versus `ui/controls` bound variants: which barrel a control comes from, and why never both
- §5 Showing form errors and their summary: where the message renders, when validation runs, and the invalid triple
- §6 Placing form-level parts like `Turnstile`: challenge placement, one primary, and which set to mark

---

## 1. Which field primitive

These primitives look interchangeable and are not.

| Given | Choose | Why |
| --- | --- | --- |
| A control that is validated, can be wrong, and has a server-side `name` | `FormField` | A `<fieldset>` whose members and the control's `field` descriptor derive `id` / `for` / `aria-describedby` / `aria-invalid` from one shared `name` |
| A settings row — a labeled control with no validation and no error | `Field` | A layout row whose caption names the one control it wraps through `aria-labelledby`; no fieldset and no error slot |
| Several checkboxes or radios answering one question | `CheckboxGroup` / `RadioGroup` | Real `<input type="checkbox">` / `<input type="radio">`; radio grouping and roving focus are the platform's |
| A one-time code the reader types or pastes | `OtpInput` inside `FormField` | One `<input autocomplete="one-time-code">` painted as cells; the value is the platform's, not assembled |
| A `<label>` you place yourself, beside a control you have already wired | `Label` | A real `<label for>` with a `required` marker and nothing else — no row, no fieldset, no id derivation |

<!-- rule:forge-ui-form-formfield-default --> `Field` is not a lighter `FormField`. It has no error slot, so a validated control inside a `Field`
has nowhere to render its error.

<!-- rule:forge-ui-form-bare-label --> `Label` is the one primitive that wires nothing: its `for` is yours to get right. `Field` and `FormField`
each replace it, so a `Label` inside either gives one control two labels.

<!-- rule:forge-ui-form-group-primitive --> `CheckboxGroup` and `RadioGroup` put the description and error wiring of a `FormField` around
the whole set, and derive each item's id from the group's `name` and the item's `value`. Their props and statics are in
`src/ui/core/checkable-group.tsx`.

<!-- rule:forge-ui-form-legend-variant --> `legend` renders at `text-base`, `label` at `text-sm` — a section heading versus a field label. Choosing
by size instead of by role produces a legend that outranks the form's own heading.

The Floor rule `forge-ui-form-otp-one-field`, in [`floor.md`][floor], makes a one-time code one field.

## 2. `Toggle`, `Switch` and `ToggleGroup`

All three are two-state controls, and all three submit. What separates them is what the value means.

| Given | Choose | What it renders |
| --- | --- | --- |
| An on/off setting | `Switch` | `<input type="checkbox" role="switch">` — it has a `name` and a value |
| A mode the reader presses on and off | `Toggle` | A `<label>` around a native checkbox, styled through `:has(:checked)` |
| One choice out of a small visible set | `ToggleGroup` | A `<fieldset>` of labels over native radios (`type="single"`) or checkboxes (`type="multiple"`) |

The Floor rule `forge-ui-form-toggle-by-submission`, in [`floor.md`][floor], decides which of them a value takes.

<!-- rule:forge-ui-form-filter-when --> `Filter` is a different shape: a row of chips where choosing one hides the others and shows a reset, so the
narrowed facet stays visible and clearable.

---

## 3. Never hand-write the wiring

<!-- rule:forge-ui-form-id-helpers --> Forge exports the id derivation as functions so that two places cannot disagree about an id. A
hand-written `for="email"` beside an `id="field-email"` is silent: nothing errors, nothing warns, and clicking the label stops focusing the control.
Each helper that the `ui/core` barrel exports from `src/ui/core/field.tsx` states what it derives on its export.

<!-- rule:forge-ui-form-control-props --> `Input`, `Select` and `Textarea` call `mergeFieldControlProps` internally when given `field`.

<!-- rule:forge-ui-form-label-classes --> A second label class string is how "field label" comes to mean two sizes.

<!-- rule:forge-ui-form-scope-collision --> Without a `scope`, a sign-in form and a sign-up form that both hold `email` emit one id twice, and the
second label points at the first control.

The Floor rule `forge-ui-form-scope-consistent`, in [`floor.md`][floor], holds the control and every compound member to one `scope`.

### 3a. Before / after — hand-written field ids

```tsx
// Wrong — ids written by hand in three places.
import { Input } from "@y-core/forge/ui/core";

<div>
  <label for='email'>Email</label>
  <Input id='email' name='email' type='email' aria-describedby='email-err' />
  <p id='email-error'>Enter a valid address.</p>
</div>;
```

Costs: `aria-describedby` names `email-err` while the paragraph is `email-error`, so assistive technology reports a dangling IDREF and never
announces the message.

```tsx
// Right — one `name`, every id derived.
import { FormField, Input } from "@y-core/forge/ui/core";

<FormField invalid={Boolean(error)}>
  <FormField.Label name='email'>Email</FormField.Label>
  <Input name='email' type='email' field={{ name: "email", error }} />
  <FormField.Error name='email'>{error}</FormField.Error>
</FormField>;
```

`FormField.Error` renders nothing for a blank message, so it needs no `{error && …}` guard. The control's `field` takes the same `error`; the root's
`invalid` reaches no control (§5).

---

## 4. `ui/core` bases versus `ui/controls` bound variants

`@y-core/forge/ui/controls` exports bound variants of `@y-core/forge/ui/core` controls under the _same names_; its barrel,
`src/ui/controls/mod.ts`, lists them. Each variant adds a required `bind` prop that stamps `data-field` for the client signal runtime; on a
compound group the prop is on its `.Item`, not on the root.

| Given | Import from |
| --- | --- |
| The value is read by the server on submit | `@y-core/forge/ui/core` |
| A browser signal reads the value as it changes | `@y-core/forge/ui/controls` |
| Both — a bound control inside a submitted form | `@y-core/forge/ui/controls`, plus a `field` descriptor |

<!-- rule:forge-ui-form-bind-when-client --> `bind` without a registered scope is an inert `data-field` attribute.

<!-- rule:forge-ui-form-one-barrel --> Both barrels export the same names, so two unaliased `Input` imports in one module are a duplicate
declaration, and the module fails to parse. An explicit alias at the import makes the pair legal and shows at each use which control is bound:

```tsx
import { Switch } from "@y-core/forge/ui/controls";
import { Switch as SwitchPrimitive } from "@y-core/forge/ui/core";
```

<!-- rule:forge-ui-form-bind-and-field --> `field` wires accessibility; `bind` wires the signal. If an author drops `field` because a control is
bound, the control loses its label.

---

## 5. Showing form errors and their summary

The Floor rule `forge-ui-form-error-inline`, in [`floor.md`][floor], decides where a field's error renders.

<!-- rule:forge-ui-form-error-summary --> The summary is a `destructive` `Alert` above the `Form`. It names the count and links to the first
failure.

<!-- rule:forge-ui-form-validate-timing --> Do not validate on the first blur of a field the user has not filled: tabbing through a form should not
paint it red.

The Floor rule `forge-ui-form-invalid-triple`, in [`floor.md`][floor], decides how an invalid field is marked.

```tsx
import { FormField, Input } from "@y-core/forge/ui/core";

// Wrong — invalid signaled by a class alone.
<FormField class='border-destructive'>
  <FormField.Label name='card'>Card number</FormField.Label>
  <Input name='card' />
</FormField>
```

Costs: nothing reaches the accessibility tree, and a user who cannot distinguish the border color sees an ordinary field.

```tsx
// Right — state, semantics and a glyph, from one prop plus one icon.
import { createIcon, FormField, Input } from "@y-core/forge/ui/core";

const AppIcon = createIcon("/assets/icons.svg");
const error = "That card number is not valid.";

<FormField invalid>
  <FormField.Label name='card'>Card number</FormField.Label>
  <Input name='card' field={{ name: "card", error }} />
  <FormField.Error name='card'>
    <AppIcon name='close' aria-hidden='true' />
    {error}
  </FormField.Error>
</FormField>;
```

---

## 6. Placing form-level parts like `Turnstile`

<!-- rule:forge-ui-form-turnstile-placement --> The `Turnstile` widget goes inside the form so that the token input Cloudflare injects is
submitted with it. It goes above submit so that a challenge, when it appears, does not push away the button the user is reaching for.

The widget loads eagerly, which is right for a form the page exists for. With `load='focus'` it loads when the form first takes focus, which
suits a form that is incidental to its page — a footer contact form, a demo — where loading eagerly issues a challenge to every reader who scrolls
past rather than to the ones who submit.

<!-- rule:forge-ui-form-one-primary --> The look a cancel or secondary path takes is [`01-hierarchy.md`][hierarchy-1] §1's
(`forge-ui-hierarchy-secondary-alternative`, `forge-ui-hierarchy-ghost-remainder`).

```tsx
import { Button, Form, Turnstile } from "@y-core/forge/ui/core";

<Form method='post' action='/contact'>
  {/* fields */}
  <Turnstile siteKey={turnstileSiteKey} />
  <Button type='submit'>Send message</Button>
</Form>;
```

<!-- rule:forge-ui-form-mark-smaller-set --> When most fields are required, mark the optional ones in a `FormField.Description`; when most are
optional, mark the required ones.

[floor]: ../floor.md
[hierarchy-1]: ./01-hierarchy.md#1-the-action-pyramid-is-buttons-three-looks
