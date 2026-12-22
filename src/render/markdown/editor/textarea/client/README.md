---
title: Markdown Textarea
description: "Markdown list continuation, wrap shortcuts and Mod-Enter submit for plain textareas, from one delegated listener and with no CodeMirror."
audience: consumer
---

# `@y-core/forge/render/markdown/editor/textarea/client`

You give a plain `<textarea>` markdown keys with no CodeMirror: Enter continues a list, Mod-B/I/E/K wrap, and Mod-Enter calls `onSubmit`.

```ts
import { mountMarkdownTextarea } from "@y-core/forge/render/markdown/editor/textarea/client";
```

## Getting started

Mark each textarea with `data-markdown`, then mount once on an element that contains them, including textareas swapped in later. Call the
disposer when the region goes away.

```ts
import { mountMarkdownTextarea } from "@y-core/forge/render/markdown/editor/textarea/client";

const form = document.getElementById("comment");
const dispose = form === null ? null : mountMarkdownTextarea(form, { onSubmit: (textarea) => textarea.form?.requestSubmit() });
```

## Gotchas

- If you mount the same element twice, the second call returns the first disposer and keeps the first options. Dispose before you remount.

## See also

- [`src/render/markdown/README.md`](../../../README.md#editing-markdown-as-it-is-typed) — the editing commands these keys run
