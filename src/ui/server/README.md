---
title: Flash messages and islands
description: "How to show a flash message after a redirect and mark a server-rendered island for the browser runtime to resume."
audience: consumer
---

# `@y-core/forge/ui/server`

You show a message after a redirect and mark the islands the browser runtime resumes, on the server only.

```ts
import { createFlash, Resumable } from "@y-core/forge/ui/server";
```

## Getting started

```tsx
import { Resumable } from "@y-core/forge/ui/server";

<Resumable name='counter' state={{ count: 0 }}>
  <button type='button' data-on-click='inc'>
    Add one
  </button>
</Resumable>;
```

`name` is the scope [`ui/client`](../client/README.md) registers.

## Show a message after a redirect

```tsx
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createFlash, FlashContainer } from "@y-core/forge/ui/server";

const flash = createFlash<Env>({ ring: (env) => importKeyRing(appKeys.get(env).appKey) });

await flash.success(c, "Profile saved.");
const messages = await flash.get(c);

<FlashContainer messages={messages} position='bottom-right' />;
```

Build the flasher at module scope. Render `FlashOob` for an htmx fragment, or `Flash` inside your own container. The toasts need
`ui/core/client`.

## Mark an island the client will resume

`Resumable`'s `id` makes the root a `commandfor` target. `createFieldAttr(name)` stamps the `data-field` that `bindControls` reads.

## Route an invoker command into a scope

Spread `createCommandAttrs({ action: "reset", target: "editor" })` on a button outside the scope to run the `reset` action of the scope whose root
has `id='editor'`.

## See also

- [`UI_CLIENT_RUNTIME.md`](../../../docs/UI_CLIENT_RUNTIME.md) — the resume contract.
