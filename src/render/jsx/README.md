---
title: In-House SSR JSX Runtime
description: "Renders JSX to an HTML string inside the Worker — no virtual DOM, no hydration, no client runtime, and escaping already done for you."
audience: consumer
---

# `@y-core/forge/render/jsx`

Forge's server-side JSX runtime. It is **not** React: a JSX tree is rendered to an HTML string inside the Worker, with no virtual DOM, no hydration
and nothing shipped to the browser.

Reach for it whenever a handler produces HTML — a whole page, a fragment for an htmx swap, or markup that another component embeds.

```ts
import { renderPage, renderToString } from "@y-core/forge/render/jsx";
```

---

## Getting started

The transform is configuration, not an import. Point `tsconfig.json` at the forge runtime and the compiler auto-imports
`@y-core/forge/render/jsx/jsx-runtime` for every file containing JSX:

```json
{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "@y-core/forge/render/jsx" } }
```

Components are then plain functions with no runtime import of their own:

```tsx
function Greeting({ name }: { name: string }) {
  return <p class='greeting'>Hello, {name}!</p>;
}
```

Attributes are spelled the way HTML spells them — `class`, not React's `className`. Set `"jsx": "react-jsxdev"` in a development-only config to get
`@y-core/forge/render/jsx/jsx-dev-runtime` instead; the rendered output is identical either way.

---

## Returning a page from a handler

`renderPage` renders the tree, prepends `<!DOCTYPE html>` and wraps it in an HTML `Response`. Return it straight from a `definePage` view:

```tsx
import { renderPage } from "@y-core/forge/render/jsx";

import { definePage } from "./handlers"; // createHandlerFactory<Bindings, AppConfig>()
import { routes } from "./routes";

function HomePage({ title }: { title: string }) {
  return (
    <html lang='en'>
      <head>
        <title>{title}</title>
      </head>
      <body>
        <Greeting name='world' />
      </body>
    </html>
  );
}

export const homePage = definePage(routes.home, {
  view: () => renderPage(<HomePage title='Home' />),
});
```

The optional second argument sets the response status and adds headers — where an error page declares itself:

```tsx
import { renderPage } from "@y-core/forge/render/jsx";

const response = await renderPage(<NotFoundPage />, { status: 404, headers: { "cache-control": "no-store" } });
```

Do not pass a `content-type`: the HTML one is fixed, and `@y-core/forge/http` throws when a caller supplies its own.

---

## Returning a fragment

When the caller wants markup rather than a whole document — an htmx swap, an out-of-band update, a string another template embeds — use
`renderToString`. It emits no doctype and no `Response`:

```tsx
import { renderToString } from "@y-core/forge/render/jsx";
import { createFragmentResponse } from "@y-core/forge/http";

const rows = await renderToString(<ResultRows items={items} />);
const response = createFragmentResponse(rows, 200);
```

The result is a `SafeHtml` value that is already escaped. The renderer and the response builders pass it through untouched rather than escaping it a
second time.

---

## Awaiting data inside a component

A component may be `async` and `await` whatever it needs. The renderer awaits it in place, so no data has to be threaded down through props:

```tsx
async function User({ id }: { id: string }) {
  const user = await db.getUser(id);
  return <span>{user.name}</span>;
}
```

The renderer awaits any thenable that a component returns, not only the promise of an `async function`, so a component may return a deferred value
of your own.

---

## Typing components and composing them

`FC<P>` types a component that takes props and returns markup; `PropsWithChildren<P>` adds `children` to a props type you already have:

```tsx
import type { FC, PropsWithChildren } from "@y-core/forge/render/jsx";

const Badge: FC<{ label: string }> = ({ label }) => <span class='badge'>{label}</span>;

function Card({ title, children }: PropsWithChildren<{ title: string }>) {
  return (
    <section class='card'>
      <h2>{title}</h2>
      {children}
    </section>
  );
}
```

`JSXNode` is the type of anything renderable — elements, `SafeHtml`, strings, numbers, booleans, `null`, `undefined` and arrays of those. Use it for
a prop that accepts arbitrary markup. Because `false`, `true`, `null` and `undefined` all render to nothing, `{isAdmin && <AdminPanel />}` is safe
as written.

Return siblings without a wrapper element using the shorthand `<>…</>`, which the transform resolves to `Fragment`:

```tsx
function Row() {
  return (
    <>
      <td>A</td>
      <td>B</td>
    </>
  );
}
```

For a component that adapts an element it was handed rather than one it built, `cloneElement` shallow-merges extra props into a copy, and
`isValidElement` narrows an `unknown` to an element this runtime produced — a parsed JSON object cannot pass it.

---

## Embedding HTML you already have

A `SafeHtml` value is written into the output verbatim — the one place escaping stops:

```tsx
import { markSafeHtml } from "@y-core/forge/html";
import type { SafeHtml } from "@y-core/forge/html";

function Icon({ markup }: { markup: SafeHtml }) {
  return <span class='icon'>{markup}</span>;
}

const icon = markSafeHtml(await loadVettedIconSprite());
```

**Only call `markSafeHtml` on markup you control.** Pass request data, database text and anything a user could influence as a plain string, and the
renderer escapes it. Wrapping it in `markSafeHtml` is an XSS hole that no later step catches ([`FORGE_ERRORS.md`][fe-3c] §3c).

---

## Building through esbuild's classic JSX fallback

Some build paths fall back to esbuild's zero-config classic transform, which emits `React.createElement` and `React.Fragment`. Import the register
shim once, at the application entry point, to point that global at forge's runtime:

```ts
import "@y-core/forge/render/jsx/register";
```

Nothing else imports it, and a project whose `jsxImportSource` is configured never needs it.

---

## Gotchas

**A number renders, so `{items.length && <List />}` emits `0` for an empty list.** Compare explicitly — `{items.length > 0 && <List />}`.

**An inline `style` attribute does not type-check, and one that reaches the renderer through an untyped props bag is dropped from the output.**
Style with classes; the ruling is [`UI_SSR_COMPONENTS.md`][usc-1a] §1a's.

**URL-bearing attributes are sanitized for you, and `hx-*` attributes are not.** `href`, `src`, `action` and their kin go through `sanitizeUrl` at
render time, as do the values of an SVG `<set>` or `<animate>` that targets `href` ([`SECURITY_HARDENING.md`][sh-2d] §2d). An htmx request verb
whose value begins `js:` or `javascript:` is dropped instead; why no htmx attribute is collapsed to `"#"` is [`HTMX.md`][h-7a] §7a's.

**Spreading an untrusted props bag renders every well-formed key in it.** A key that is not a well-formed attribute name is dropped rather than
emitted, so `" onmouseover"` never reaches the output, and an event-handler key is dropped as the next gotcha says. Any other well-formed key
renders as written, `hx-trigger` and `hx-vals` included, and htmx evaluates a `js:` value or a trigger filter as script ([`HTMX.md`][h-7b] §7b).
Spread only the keys you chose, and vet their values.

**An event-handler attribute never renders.** An attribute whose name starts with `on`, and every `hx-on` spelling — `hx-on:click`, `hx-on-click`,
`hx-on::load`, `hx-on_click`, `data-hx-on:click` — is dropped in any case, and no prop brings one back. A handler you wrote yourself reaches the
page only inside `markSafeHtml` markup ([`HTMX.md`][h-7b] §7b).

**A computed tag name is checked for its syntax alone.** Rendering an element whose tag is not a well-formed tag name throws rather than emitting
broken markup; any well-formed name renders as written, `script` and `iframe` passed by a variable included.

**`aria-*` booleans are serialized, ordinary booleans are not.** `aria-expanded={false}` emits `aria-expanded="false"`, because an absent one means
"not expandable at all"; `disabled={false}` emits nothing.
An attribute listed in `ENUMERATED_ATTRS` (`src/render/jsx/render-to-string.ts`) spells a boolean as its keyword pair instead:
`spellcheck={false}` emits `spellcheck="false"`.

---

## See also

- [`src/html/README.md`][html-readme] — `markSafeHtml`, the escaping primitives and the `SafeHtml` brand this renderer passes through
- [`src/http/README.md`][http-readme] — the response builders `renderPage` answers through
- [`src/ui/README.md`][ui-readme] — the SSR component library built on this runtime
- [`docs/FORGE_ERRORS.md`][fe-3] §3 — the `html` tag and `escapeHtml`, for building HTML outside JSX
- [`docs/SECURITY_HARDENING.md`][sh-2d] §2d — automatic URL sanitization at render time, and its limits
- [`docs/UI_SSR_COMPONENTS.md`][usc-1a] §1a — dropped and unsanitized pass-through attributes

[fe-3]: ../../../docs/FORGE_ERRORS.md#3-createhtmlresponse-html-tag-and-escapehtml
[fe-3c]: ../../../docs/FORGE_ERRORS.md#3c-escapehtml-where-nothing-auto-escapes
[h-7a]: ../../../docs/HTMX.md#7a-url-valued-hx-attributes-are-never-rewritten
[h-7b]: ../../../docs/HTMX.md#7b-evaluated-htmx-attributes-run-as-script
[html-readme]: ../../html/README.md
[http-readme]: ../../http/README.md
[sh-2d]: ../../../docs/SECURITY_HARDENING.md#2d-getnonce-and-automatic-url-sanitization
[ui-readme]: ../../ui/README.md
[usc-1a]: ../../../docs/UI_SSR_COMPONENTS.md#1a-dropped-and-unsanitized-pass-through-attributes
