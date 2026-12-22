---
title: The UI component surface
description: "Routes a reader to the README of each published ui subpath: components, browser runtime, chrome, contracts, stylesheets and glyphs."
audience: consumer
---

# `@y-core/forge/ui`

There is no `ui` barrel: import from the subpath for the part you need, and read its README.

- [`src/ui/core/README.md`](./core/README.md) — `ui/core` and `ui/core/client`: server-rendered components, and the scopes that activate them.
- [`src/ui/controls/README.md`](./controls/README.md) — `ui/controls`: form controls bound to client signals.
- [`src/ui/client/README.md`](./client/README.md) — `ui/client` and `ui/client/htmx`: the browser runtime, signals, controllers and htmx.
- [`src/ui/server/README.md`](./server/README.md) — `ui/server`: flash messages and island roots.
- [`src/ui/chrome/README.md`](./chrome/README.md) — `ui/chrome` and `ui/chrome/client`: navigation bar, toolbar, dock and theme toggle.
- [`src/ui/contracts/README.md`](./contracts/README.md) — `ui/contracts`: the DOM names, labels and state helpers both halves share.
- [`src/ui/contracts/theme/README.md`](./contracts/theme/README.md) — `ui/contracts/theme`: scheme generation and contrast measurement.
- [`src/ui/assets/README.md`](./assets/README.md) — `ui/assets` and `ui/assets/css/*.css`: stylesheets, schemes and glyphs.
- [`src/ui/assets/build/README.md`](./assets/build/README.md) — `ui/assets/build`: sprite and cursor builders for a build script.
- [`src/ui/design/index.md`](./design/index.md) — `ui/design/*.md`: the design corpus, which says which component to choose.

## See also

- [`UI_SSR_COMPONENTS.md`](../../docs/UI_SSR_COMPONENTS.md) — the component contract.
