---
title: Server-rendered components
description: "How to render forge's JSX components on the server and activate the keyboard-driven ones in the browser with ui/core/client."
audience: consumer
---

# `@y-core/forge/ui/core`

You render forms, overlays and controls as server-side JSX, styled by forge's stylesheet and activated in the browser by `ui/core/client`.

```ts
import { Button, Form, FormField, Input } from "@y-core/forge/ui/core";
```

## Getting started

Set `"jsxImportSource": "@y-core/forge/render/jsx"` with `"jsx": "react-jsx"`, import the stylesheet as
[`ui/assets`](../assets/README.md#getting-started) shows, and render:

```tsx
import { createFragmentResponse } from "@y-core/forge/http";
import { renderToString } from "@y-core/forge/render/jsx";
import { Button } from "@y-core/forge/ui/core";

const response = createFragmentResponse(await renderToString(<Button type='submit'>Save</Button>));
```

Choose components with the design corpus: start at [`src/ui/design/index.md`](../design/index.md).

## Activate components in the browser

Put `import "@y-core/forge/ui/core/client";` in your client esbuild entry before `resume()` ([`ui/client`](../client/README.md)). Without it, scoped
components such as `Menu`, `Tabs`, `Tooltip`, a modal `Dialog` and `CopyButton` render but do not respond.

## Build a form

```tsx
import { Button, Form, FormField, Input } from "@y-core/forge/ui/core";

<Form hx-post='/api/contact' hx-target='#contact-result' csrfToken={token}>
  <FormField invalid={Boolean(errors.name)}>
    <FormField.Label name='name'>Your name</FormField.Label>
    <Input name='name' field={{ name: "name", error: errors.name }} required />
    <FormField.Error name='name'>{errors.name}</FormField.Error>
  </FormField>
  <Button type='submit'>Send message</Button>
</Form>;
```

- Pass `csrfField={csrfFieldCtx.getOptional(c)}` and `csrfHeader={csrfHeaderCtx.getOptional(c)}`: `Form` cannot see a policy that renamed them.
- If a submit button's `formmethod` is GET, do not pass `csrfToken`: the token would land in the URL.
- For a DELETE that also works without JavaScript, keep a POST `Form` and put `hx-delete` and the CSRF `hx-headers` on the submit `Button`. That
  route needs a POST handler too.

## Wire a field's label, description and error

Pass one `name` to every `FormField` member and to the control's `field`, and pass the message as `field={{ name, error }}`. Add `scope` on every
member when two fields share a `name`, and `description` when a `.Description` renders. A `CheckboxGroup` or `RadioGroup` takes the message as
`error`. For a settings row with no form semantics, use `Field`, with a `scope` on each row when two rows hold a control of the same `name`.

## Choose tone, appearance and size

Color is `tone` and emphasis is `appearance`; the values are `TONES` and `APPEARANCES` in [`ui/contracts`](../contracts/README.md). `Select`'s
native row count is `rows`, four when it is `multiple`. For destructive text on a page, use `text-destructive-text`, not the fill. On a `loading`
submit button, pass `disabled` too, or Enter submits again.

## Set a shared prop on the root

Set `orientation`, `type` or `size` on a compound root and it reaches the parts written directly in its children. A part inside your own component
does not get it; pass the prop to that part.

## Attach your own `data-*` and `aria-*` attributes

Unrecognized props land on the root element. `style` is dropped, so set runtime position or color through a class or a CSSOM custom property.

## Open overlays and tab panels without JavaScript

Pair a trigger's `for` with the surface's `id`. Name every `Dialog` and `Drawer` with `titled` (and a `.Title`), `label` or `labelledby`.
`openModal` opens a modal; `open` is non-modal and closes only through a control you render. In tests, assert `[open]` and `:popover-open`. A
`Tabs.Content` wrapped in your own element needs the `tabs` scope awake
([`UI_SSR_COMPONENTS.md` §2d](../../../docs/UI_SSR_COMPONENTS.md#2d-scoped-components-require-the-client-scope-import)).

## Put a popover or menu in running text

```tsx
import { Popover } from "@y-core/forge/ui/core";

<>
  <p>
    Rates change monthly. <Popover.Trigger for='rates'>Why?</Popover.Trigger>
  </p>
  <Popover.Content id='rates' label='Why rates change'>
    …
  </Popover.Content>
</>;
```

`Popover.Content` needs `label` or `labelledby`. `Menu.Trigger` and `Menu.Popup` split the same way.

## Render a button as another element

```tsx
import { Button } from "@y-core/forge/ui/core";

<Button asChild tone='neutral' appearance='ghost'>
  <a href='/docs'>Docs</a>
</Button>;
```

For a button's classes on other markup, call `resolveButtonClasses`. For an icon-only close, pass `shape='icon'` and `aria-label`, never `size-8`.

## Name an icon-only button with a tooltip

```tsx
import { Toolbar, Tooltip } from "@y-core/forge/ui/core";

<Tooltip>
  <Tooltip.Trigger for='bold-tip' kind='label' asChild>
    <Toolbar.Button>
      <UiIcon name='bold' />
    </Toolbar.Button>
  </Tooltip.Trigger>
  <Tooltip.Content id='bold-tip'>Bold</Tooltip.Content>
</Tooltip>;
```

Give a `kind='label'` trigger no `aria-label`. To disable a trigger in the browser, set `aria-disabled` and call `applyStateToElement`, never
`disabled`.

## Bind the icon sprite once

Pass every component the `UiIcon` the asset build generates in `@assets`
([`src/tooling/assets/README.md`](../../tooling/assets/README.md#using-the-generated-module)). If you call `createIcon` yourself, pass
`assets.path("sprites/ui.svg")`, never a literal path.

## Compose classes so the caller's class wins

```tsx
import { cn, resolveButtonClasses } from "@y-core/forge/ui/core";

<button class={resolveButtonClasses({ tone: "primary", class: cn(isLoading && "cursor-wait", cls) })}>Save</button>;
```

Put the caller's `class` last. `resolveToneClasses` and `resolveToneSurfaceClasses` paint your own markup in forge's palette. Choosing `const`,
`cva` or `cn` is [`UI_CLASS_COMPOSITION.md` §1f](../../../docs/UI_CLASS_COMPOSITION.md#1f-choosing-const-cva-or-cn-and-argument-order).

## Lay out tables, files and formatted input

- `Table` `pinRows` pins the header when the table's direct parent has a `max-h-*`.
- `FileInput` takes no children; overlay a glyph as an `aria-hidden`, `pointer-events-none` sibling over a `pe-10` gutter.
- `Input` `format='#### #### #### ####'` groups a value on blur. The form posts the grouped string, so parse it with `createFormDigits()` or
  `stripFormat`. A bound `ui/controls` `Input` takes no `format`.

## Take a one-time code

```tsx
import { FormField, OtpInput } from "@y-core/forge/ui/core";
import { createFormDigits, v } from "@y-core/forge/validation";

<FormField>
  <FormField.Label name='code'>Verification code</FormField.Label>
  <OtpInput length={6} field={{ name: "code", error: errors.code }} />
</FormField>;

const schema = v.object({ code: v.pipe(createFormDigits(), v.length(6)) });
```

## Show a QR code

`<QrCode value={otpauthUri} label='Authenticator setup code' />` draws the code as server-side SVG. The encoder is
[`render/qr`](../../render/qr/README.md).

A value too long for the error-correction level throws a `RangeError` while rendering. When the value carries user input, pass `fallback`,
which renders in its place.

## Copy, download or print a value

```tsx
import { Announcer, CopyButton, DownloadButton, PrintButton } from "@y-core/forge/ui/core";

<Announcer />;
<CopyButton value={codes}>Copy codes</CopyButton>;
<DownloadButton value={codes} filename='recovery-codes.txt'>
  Download codes
</DownloadButton>;
<PrintButton>Print codes</PrintButton>;
```

They need `ui/core/client` and an `<Announcer />`. `CopyButton` also shows its outcome on the button itself. Copy fails on plain `http:`,
so keep the value on the page as text too.

## Put a CAPTCHA on a form

```tsx
import { Form, Turnstile } from "@y-core/forge/ui/core";

<Form hx-post='/signup' csrfToken={token}>
  <Turnstile siteKey={env.TURNSTILE_SITE_KEY} action='signup' />
</Form>;
```

Add `<link rel="preconnect" href="https://challenges.cloudflare.com" />` to your page head. Set `load='focus'` for a form incidental to its page,
and `challenge='submit'` for a long form that submits through htmx; Cloudflare pairs it with `appearance='interaction-only'`. `action` and `cData`
pair with `verifyTurnstile`'s `expectedAction` and `expectedCData`. A submit-mode hold that sends no request dispatches `TURNSTILE_ABANDONED_EVENT`
from `ui/contracts` on the form. A "Save draft" submit button with its own `hx-post` is held too, and its success keeps the fields when the form
has an `hx-post` of its own.

## See also

- [`UI_SSR_COMPONENTS.md`](../../../docs/UI_SSR_COMPONENTS.md) — the component contract.
