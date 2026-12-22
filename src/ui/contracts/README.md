---
title: Shared DOM contract
description: "How to use the attribute names, selectors, labels and helpers that forge's server components and browser controllers both write."
audience: consumer
---

# `@y-core/forge/ui/contracts`

You use the attribute names, labels and state helpers forge's components and controllers share, in a Worker, a browser or a build script.

```ts
import { applyStateToElement, LABEL_DEFAULTS } from "@y-core/forge/ui/contracts";
```

## Getting started

```ts
import { applyStateToElement } from "@y-core/forge/ui/contracts";

applyStateToElement(row, { checked: true });
```

`createStateAttrs` and `createPresentationAttrs` build the same attributes on the server.

## Translate the names forge falls back to

```ts
import { LABEL_DEFAULTS } from "@y-core/forge/ui/contracts";

const fr: Record<keyof typeof LABEL_DEFAULTS, string> = { alertDismiss: "Fermer", breadcrumbs: "Fil d'Ariane" /* … */ };
```

Pass each translation through the component's prop, and key the catalog on the key, never the English text. Name each `<nav>` yourself where a
page has more than one.

## Assert on forge's markup in your own tests

Assert a forge state as `toHaveAttribute("data-selected", "")`, never `"true"`.

## Build controller-ready markup in the browser

Build a menu row with `createMenuItemAttrs` and `MENU_ITEM_CLASS`, and a toolbar item with `TOOLBAR_ITEM_ATTR`. `createScopeAttrs` builds a
scope's `data-on-*` attributes, typed by the same action union as `registerScope`.

## See also

- [`STATE_ATTRIBUTES.md`](../../../docs/STATE_ATTRIBUTES.md) — the state attribute grammar.
