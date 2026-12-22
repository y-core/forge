---
title: Forms
description: "Labels, help text, validation timing and error placement — what a form owes the person filling it in."
---

# Forms

An unlabeled input still submits, so these rules cover the parts of a form that do not announce their absence.

## 1. Which field primitive

| Given | Choose |
| --- | --- |
| A submitted control that can be rejected | `FormField`, whose members derive every id and `aria-*` link from one `name` |
| A settings row with no validation and no error | `Field`, a layout row whose caption labels the control it wraps |
| Several checkboxes or radios answering one question | `CheckboxGroup` or `RadioGroup` |
| A one-time code | `OtpInput` inside `FormField` (`forge-ui-form-otp-one-field`, in [`floor.md`](../floor.md) §2i) |
| A `<label>` you place beside a control you wired yourself | `Label`, which wires nothing |

- <!-- rule:forge-ui-form-formfield-default --> `Field` is not a lighter `FormField`: it has no error slot, so a validated control in it has nowhere
  to show its error.
- <!-- rule:forge-ui-form-bare-label --> `Field` and `FormField` each replace `Label`, so a `Label` inside either gives one control two labels.
- <!-- rule:forge-ui-form-group-primitive --> The group primitives wrap the whole set in one description and error, and derive each item's id from
  the group's `name` and the item's `value`.
- <!-- rule:forge-ui-form-legend-variant --> `legend` renders at `text-base` and `label` at `text-sm`, so choosing by size yields a legend that
  outranks the form's heading.

## 2. `Toggle`, `Switch` and `ToggleGroup`

All three submit, and the value's meaning picks one (`forge-ui-form-toggle-by-submission`, in [`floor.md`](../floor.md) §2j):

| Given | Choose |
| --- | --- |
| An on/off setting | `Switch` |
| A mode the reader presses on and off | `Toggle` |
| One or several choices from a small visible set | `ToggleGroup` with `type="single"` or `type="multiple"` |

<!-- rule:forge-ui-form-filter-when --> `Filter` hides the unchosen chips and shows a reset, so the narrowed facet stays visible and clearable.

## 3. Never hand-write the wiring

- <!-- rule:forge-ui-form-id-helpers --> A hand-written `for` that disagrees with its `id` fails silently: clicking the label stops focusing the
  control.
- <!-- rule:forge-ui-form-control-props --> Given `field`, the control merges its own wiring, so attributes spread beside it are a second writer.
- <!-- rule:forge-ui-form-scope-collision --> Without a `scope`, a sign-in and a sign-up form that both hold `email` emit one id twice, and the
  second label points at the first control. `forge-ui-form-scope-consistent` ([`floor.md`](../floor.md) §1h) then holds every member to that
  `scope`.

### 3a. Before / after — hand-written field ids

A hand-written `aria-describedby='email-err'` beside a `<p id='email-error'>` is a dangling IDREF, so the message is never announced. One `name`
derives every id, and the icon meets `forge-ui-form-invalid-triple`:

```tsx
import { createIcon, FormField, Input } from "@y-core/forge/ui/core";

const AppIcon = createIcon(assets.path("sprites/ui.svg"));

<FormField invalid={Boolean(error)}>
  <FormField.Label name='email'>Email</FormField.Label>
  <Input name='email' type='email' field={{ name: "email", error }} />
  <FormField.Error name='email'>
    {error ? (
      <>
        <AppIcon name='close' aria-hidden='true' />
        {error}
      </>
    ) : null}
  </FormField.Error>
</FormField>;
```

## 4. `ui/core` bases versus `ui/controls` bound variants

`@y-core/forge/ui/controls` exports bound variants of the `ui/core` controls under the same names, each taking `bind`.

| Given | Import from |
| --- | --- |
| The server reads the value on submit | `@y-core/forge/ui/core` |
| A browser signal reads the value as it changes | `@y-core/forge/ui/controls` |
| Both | `@y-core/forge/ui/controls`, with a `field` descriptor |

- <!-- rule:forge-ui-form-bind-when-client --> `bind` without a registered scope is an inert `data-field` attribute.
- <!-- rule:forge-ui-form-bind-and-field --> `field` wires accessibility and `bind` wires the signal, so a bound control that drops `field` loses
  its label.

One module that needs a name from both barrels is `forge-ui-catalog-bound-controls`'s case
([`catalog.md`](../catalog.md#2d-choosing-an-input-control) §2d).

## 5. Showing form errors and their summary

A field's error renders at the field (`forge-ui-form-error-inline`, in [`floor.md`](../floor.md) §1j).

- <!-- rule:forge-ui-form-error-summary --> The summary is a `destructive` `Alert` above the `Form` that names the count and links to the first
  failure.
- <!-- rule:forge-ui-form-validate-timing --> Tabbing through an empty form should not paint it red.

A class alone, such as `<FormField class='border-destructive'>`, reaches no assistive technology; set `invalid` and the control's `field` error
as §3a does.

## 6. Placing form-level parts like `Turnstile`

<!-- rule:forge-ui-form-turnstile-placement --> Inside the form, the token input Cloudflare injects is submitted; above submit, a challenge does not
push away the button the user is reaching for.

<!-- rule:forge-ui-form-one-primary --> A cancel or secondary path takes the looks of
[`01-hierarchy.md`](./01-hierarchy.md#1-the-action-pyramid-is-buttons-three-looks) §1.

```tsx
import { Button, Form, Turnstile } from "@y-core/forge/ui/core";

<Form method='post' action='/contact'>
  {/* fields */}
  <Turnstile siteKey={turnstileSiteKey} />
  <Button type='submit'>Send message</Button>
</Form>;
```

<!-- rule:forge-ui-form-mark-smaller-set --> Marking the larger set repeats a marker on most fields and hides the exceptions; mark them in a
`FormField.Description`.
