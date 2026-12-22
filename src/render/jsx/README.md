---
title: In-House SSR JSX Runtime
description: "Renders JSX to an HTML string inside the Worker — no virtual DOM, no hydration, no client runtime, and escaping already done for you."
audience: consumer
---

# `@y-core/forge/render/jsx`

You render JSX to an escaped HTML string inside the Worker: a whole page, an htmx fragment or embedded markup. It is not React, and it ships nothing
to the browser.

```ts
import { renderPage, renderToString } from "@y-core/forge/render/jsx";
```

## Getting started

Point `tsconfig.json` at the runtime; the compiler then imports it for every file that contains JSX. Use `react-jsxdev` in a development config.
Components are plain functions that use HTML attribute names, such as `class`.

```json
{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "@y-core/forge/render/jsx" } }
```

## Returning a page from a handler

`renderPage` adds `<!DOCTYPE html>` and returns an HTML `Response`. The optional second argument sets the status and adds headers. A
`content-type` among them throws, because the HTML type is fixed.

```tsx
import { renderPage } from "@y-core/forge/render/jsx";

import { definePage } from "./handlers"; // createHandlerFactory<Bindings, AppConfig>()
import { routes } from "./routes";

export const homePage = definePage(routes.home, {
  view: () => renderPage(<HomePage title='Home' />),
});

const notFound = await renderPage(<NotFoundPage />, { status: 404, headers: { "cache-control": "no-store" } });
```

## Returning a fragment

`renderToString` returns a `SafeHtml` value with no doctype, for an htmx swap or markup another template embeds:

```tsx
import { renderToString } from "@y-core/forge/render/jsx";
import { createFragmentResponse } from "@y-core/forge/http";

const rows = await renderToString(<ResultRows items={items} />);
const response = createFragmentResponse(rows, 200);
```

## Typing and composing components

`FC<P>` types a component, `PropsWithChildren<P>` adds `children`, and `JSXNode` types a prop that takes any markup. A component may be `async`; the
renderer awaits it in place. `<>…</>` returns siblings without a wrapper, and `cloneElement` and `isValidElement` adapt an element that a component
was handed.

```tsx
import type { FC, PropsWithChildren } from "@y-core/forge/render/jsx";

const Card: FC<PropsWithChildren<{ title: string }>> = ({ title, children }) => (
  <section class='card'>
    <h2>{title}</h2>
    {children}
  </section>
);

async function User({ id }: { id: string }) {
  const user = await db.getUser(id);
  return <span>{user.name}</span>;
}
```

## Embedding HTML you already have

The renderer writes a `SafeHtml` value unescaped. Call `markSafeHtml` only on markup you control; pass anything else as a plain string
([`FORGE_ERRORS.md` §3c](../../../docs/FORGE_ERRORS.md#3c-escapehtml-where-nothing-auto-escapes)).

```tsx
import { markSafeHtml } from "@y-core/forge/html";

const icon = markSafeHtml(await loadVettedIconSprite());
const markup = <span class='icon'>{icon}</span>;
```

## Building through esbuild's classic JSX fallback

If a build path falls back to esbuild's classic transform, which emits `React.createElement`, import the register shim once at the entry point:

```ts
import "@y-core/forge/render/jsx/register";
```

## Gotchas

- If you write `{items.length && <List />}`, an empty list renders `0`. Compare with `> 0`.
- If you need a `style` attribute, use classes instead. `style` does not type-check, and the renderer drops it
  ([`UI_SSR_COMPONENTS.md` §1a](../../../docs/UI_SSR_COMPONENTS.md#1a-dropped-and-unsanitized-pass-through-attributes)).
- If you spread a props bag you did not build, every well-formed key renders, `hx-*` included. Spread only keys you chose
  ([`HTMX.md` §7b](../../../docs/HTMX.md#7b-evaluated-htmx-attributes-run-as-script)).
- If you write an `on*` or `hx-on` attribute, it does not render. Put a handler you wrote inside `markSafeHtml` markup.
- If a tag name comes from a variable, any well-formed name renders, `script` included. Never take it from request data.
- If you pass `aria-*` or an enumerated attribute such as `spellcheck` a boolean, it renders as a keyword, `"true"` or `"false"` for most. Other
  boolean attributes render only when `true`.
- If a URL attribute such as `href` or `src` is unsafe, the renderer sanitizes it
  ([`SECURITY_HARDENING.md` §2d](../../../docs/SECURITY_HARDENING.md#2d-getnonce-and-automatic-url-sanitization)). It leaves `hx-*` URLs as
  written, except a script URL on a request verb, which it drops ([`HTMX.md` §7a](../../../docs/HTMX.md#7a-url-valued-hx-attributes-are-never-rewritten)).

## See also

- [`src/html/README.md`](../../html/README.md) — `markSafeHtml`, the escaping primitives and `SafeHtml`
- [`src/ui/README.md`](../../ui/README.md) — the SSR component library built on this runtime
- [`docs/FORGE_ERRORS.md` §3](../../../docs/FORGE_ERRORS.md#3-createhtmlresponse-html-tag-and-escapehtml) — the `html` tag and `escapeHtml`, for
  HTML outside JSX
