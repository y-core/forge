---
title: Renderers
description: "Pick the renderer for what a Worker is producing — an HTML page or fragment, an htmx answer, rendered markdown, or a PDF document."
audience: consumer
---

# `@y-core/forge/render`

Pick a renderer by what your Worker produces: everything that turns data into a document lives under `render`, one renderer per subpath. **There
is no top-level `render` barrel.** Import from the subpath for what you are producing:

- [`@y-core/forge/render/jsx`][jsx-readme] — renders server-side HTML from JSX components: a whole page or a fragment
- [`@y-core/forge/render/htmx`][htmx-readme] — the htmx half of a route: it reads `HX-*` request headers, emits `hx-*` attributes, and builds the
  `HX-*` response directives and the status banners that a swap answers with
- [`@y-core/forge/render/markdown`][markdown-readme] — parses CommonMark and GFM to a tree and renders the tree to HTML; it also ships the
  constructs that an app picks from to [compose its own markdown dialect][markdown-dialect], and an editor for that markdown
- [`@y-core/forge/render/pdf`][pdf-readme] — builds a PDF document from components in the same style, then measures, paginates and writes it in the
  Worker

Each renderer's README teaches its use. To send what a renderer produced, use [`@y-core/forge/http`][http-readme]: `createHtmlResponse`,
`createFragmentResponse` and `createPdfResponse` take the result without knowing which renderer made it.

---

## Gotchas

**The htmx status banners render Tailwind classes that `forge.css` does not scan.** If you keep the default classes and import
nothing, the banners render without forge's status-token styling. To keep the defaults, import `@y-core/forge/render/htmx/sources.css` into your
own stylesheet: its `@source` lines cover those classes. To skip the import, pass your own `class` and `ulClass`.
[`src/render/htmx/README.md`][htmx-styling] shows both.

---

## See also

- [`docs/NAMESPACES.md`][n-5j] §5j — why every renderer is a child of this container, and the bare-component carve-out that `render/pdf`
  takes
- [`src/http/README.md`][http-readme] — the response builders that send what each renderer produces
- [`src/html/README.md`][html-readme] — the escaping primitives every renderer writes through

[html-readme]: ../html/README.md
[htmx-readme]: ./htmx/README.md
[htmx-styling]: ./htmx/README.md#choosing-how-the-banners-are-styled
[http-readme]: ../http/README.md
[jsx-readme]: ./jsx/README.md
[markdown-dialect]: ./markdown/README.md#composing-a-dialect
[markdown-readme]: ./markdown/README.md
[n-5j]: ../../docs/NAMESPACES.md#5j-render--one-namespace-per-renderer
[pdf-readme]: ./pdf/README.md
