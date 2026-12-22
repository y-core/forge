---
title: Bound controls
description: "How to render ui/core's form controls pre-bound to client signals, for a settings panel or any control whose value is island state."
audience: consumer
---

# `@y-core/forge/ui/controls`

You bind a form control's value to a client signal through a required `bind` prop on the `ui/core` control of the same name.

```ts
import { Slider, Switch } from "@y-core/forge/ui/controls";
```

## Getting started

```tsx
import { Switch } from "@y-core/forge/ui/controls";
import { Resumable } from "@y-core/forge/ui/server";

<Resumable name='chrome' state={settings}>
  <Switch bind='gridVisible' checked={settings.gridVisible}>
    Grid
  </Switch>
</Resumable>;
```

Register the scope `eager: true` and call `bindControls` in its `setup`
([`ui/client`](../client/README.md#two-way-bind-every-control-under-one-root)). Import controls as
[`NAMESPACES.md` §5b](../../../docs/NAMESPACES.md#5b-uicore--ssr-components-only) rules.

## Bind a group or a number field

Put `bind` on the part each control's TSDoc names. Add `field` too when the control also posts.

## See also

- [`UI_SSR_COMPONENTS.md` §2c](../../../docs/UI_SSR_COMPONENTS.md#2c-uicontrols--bound-variants) — the bound-control ruling.
