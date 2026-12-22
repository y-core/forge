---
title: Renderers
description: "Pick the renderer for what a Worker is producing — an HTML page or fragment, an htmx answer, rendered markdown, or a PDF document."
audience: consumer
---

# `@y-core/forge/render`

You pick a renderer by what your Worker produces. There is no top-level `render` import; import from the child's subpath.

- [`@y-core/forge/render/jsx`](./jsx/README.md) — server-side HTML from JSX, as a page or a fragment
- [`@y-core/forge/render/htmx`](./htmx/README.md) — `HX-*` headers, `hx-*` attributes and status banners for htmx routes
- [`@y-core/forge/render/markdown`](./markdown/README.md) — CommonMark and GFM to HTML, [dialects](./markdown/README.md#composing-a-dialect), editors
- [`@y-core/forge/render/qr`](./qr/README.md) — a QR Code symbol's module matrix
- [`@y-core/forge/render/pdf`](./pdf/README.md) — a PDF document, built from components and written in the Worker

## See also

- [`src/http/README.md`](../http/README.md) — the builders that send what a renderer produced
- [`docs/NAMESPACES.md` §5j](../../docs/NAMESPACES.md#5j-render--one-namespace-per-renderer) — why each renderer is a child of this container
