---
title: Browser runtime
description: "How to start forge's browser runtime, resume islands, hold state in signals, write controllers, and load the pinned htmx bundle."
audience: consumer
---

# `@y-core/forge/ui/client`

You resume server-rendered islands in the browser, hold their state in signals, mount controllers and load htmx, from your client esbuild entry.

```ts
import { registerScope, resume } from "@y-core/forge/ui/client";
```

## Getting started

```ts
import "@y-core/forge/ui/core/client";
import { resume } from "@y-core/forge/ui/client";

resume();
```

Call `resume()` after every scope registration. Never call it from server code; set your gate preset's `ssrBoundary` to enforce that
([`src/tooling/gate/README.md`](../../tooling/gate/README.md#starting-from-a-preset)).

## Resume an island

```ts
import { createEffect, registerScope } from "@y-core/forge/ui/client";

registerScope("counter", {
  setup: ({ root, state }) => {
    const out = root.querySelector("[data-ref='out']");
    createEffect(() => {
      if (out) out.textContent = String(state.count.value);
    });
  },
  on: {
    inc: ({ state }) => {
      (state.count.value as number)++;
    },
  },
});
```

The server half is `Resumable` in [`ui/server`](../server/README.md). Set `eager: true` when the markup has no `data-on-*` action. For later
markup: `resume(shadowRoot)`, `resumeScope(root)`, and `disposeScopesIn(el)` before you remove scoped markup yourself.

## Hold state in signals

`createSignal`, `createComputed` and `createEffect` are the primitives; `createSignalRecord` and `writeSignal` hold one signal per key.

## Two-way-bind every control under one root

```ts
import { bindControls, registerScope } from "@y-core/forge/ui/client";

registerScope("chrome", { eager: true, setup: ({ root, state }) => bindControls(root, state) });
```

Seed each signal with the type you want back: `boolean`, `number`, `string[]` or `string`. `bindText` and `bindAttr` bind one way; check a name
with `isBindAttrRefused` from `ui/contracts` first.

## Tell a screen reader something

```ts
import { announce } from "@y-core/forge/ui/client";

announce("Draft saved", { channel: "save-status" });
```

The page needs one `<Announcer />` from `ui/core`. Pass `politeness: "assertive"` to interrupt.

## Write a shadow- and realm-safe controller

Use `readOwnerDocument`, `readOwnerWindow`, `readEventTarget`, `readActiveElement`, `convertToElement`, `findElementInTree`, `queryAcross`,
`findClosestAcross`, `hasDescendant`, `isRtl` and `readLocalStorage` instead of the globals they replace. Return the controller's disposer from
`setup`.

## Empty an overlay's content after it closes

```ts
import { registerAfterTransitions } from "@y-core/forge/ui/client";

let settle = () => {};
menu.addEventListener("toggle", (event) => {
  if (event.newState === "closed") settle = registerAfterTransitions(menu, () => menu.replaceChildren());
});
```

Call `settle()` first when you reopen, so a pending teardown does not empty the new content.

## Open a menu where the pointer landed

```ts
import { openPopoverAt } from "@y-core/forge/ui/client";

target.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  openPopoverAt(menu, event.clientX, event.clientY, { afterPointerUp: event.buttons !== 0 });
});
```

Render the popup with `Menu.Popup coords`.

## Mark what the reader is looking at

```ts
import { mountScrollSpy } from "@y-core/forge/ui/client";

mountScrollSpy({ root: navEl });
```

`mountCarouselDots`, `mountViewportCollapse`, `mountNavDrawer` and `mountRovingFocus` mount the same way; their options are in
[`types.ts`](./types.ts). `mountViewportCollapse` and `mountNavDrawer` want the `<details>` rendered open.

## Defer a module until near the viewport

```ts
import { registerLazyImport } from "@y-core/forge/ui/client";

registerLazyImport({ ref: "map-section", load: () => import("./map"), init: (mod, el) => mod.initMap(el) });
```

## Load htmx in the browser

Add `import "@y-core/forge/ui/client/htmx";` to your client entry, and never load htmx from a CDN. Change a morphed element's look through a class,
never `style`. Answer a refused submission with a `text/html` fragment at 4xx; a 4xx in another content type is announced instead of swapped.

Under Trusted Types, list the policies as [`@y-core/forge/security`](../../security/README.md#enforcing-trusted-types-on-an-htmx-page) shows,
keep `<script src>` in `<head>`, and write no `hx-on:*` handler and no `js:` value.

## See also

- [`UI_CLIENT_RUNTIME.md`](../../../docs/UI_CLIENT_RUNTIME.md) — the runtime contract.
