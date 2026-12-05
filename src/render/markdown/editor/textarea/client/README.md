---
title: Markdown Textarea
description: "Markdown list continuation, wrap shortcuts and Mod-Enter submit for plain textareas, from one delegated listener and with no CodeMirror."
audience: consumer
---

# `@y-core/forge/render/markdown/editor/textarea/client`

You give a plain `<textarea>` markdown editing keys: Enter continues a list, Mod-B, Mod-I, Mod-E and Mod-K wrap the selection, and Mod-Enter
submits the form. The edits are the commands from `@y-core/forge/render/markdown`, so a list item is whatever the renderer reads as one. It loads
no CodeMirror; for a rendered, decorated editor use the [viewport][client-readme].

```ts
import { mountMarkdownTextarea } from "@y-core/forge/render/markdown/editor/textarea/client";
import type { MarkdownTextareaOptions } from "@y-core/forge/render/markdown/editor/textarea/client";
```

It runs only in the browser.

---

## Getting started

Mark each textarea with `data-markdown` — `<textarea name="body" data-markdown></textarea>` — then mount once on an element that contains them.
One listener serves every marked textarea inside it, including ones swapped in later, so mount the form or the page region rather than each field.

```ts
import { mountMarkdownTextarea } from "@y-core/forge/render/markdown/editor/textarea/client";

const form = document.getElementById("comment");
const dispose = form === null ? null : mountMarkdownTextarea(form, { onSubmit: (textarea) => textarea.form?.requestSubmit() });
```

A textarea without `data-markdown` keeps its plain keys. Mounting the same element again returns the first disposer, so setup that runs twice
does not bind the keys twice.

## Typing lists, formatting and submitting

Enter at the end of a list item starts the next one, and Enter on an empty item ends the list; anywhere else it is a plain line break. The rules
are `continueList`'s, in [Editing markdown as it is typed][editing]. Mod-B, Mod-I, Mod-E and Mod-K write `**`, `*`, a backtick or link brackets
around the selection, or remove them where they already surround it. Mod-K selects `url` so that you can type over it. Mod is Cmd on Apple
platforms and Ctrl elsewhere, as in the viewport, so the other key keeps its native editing.

Mod-Enter calls `onSubmit` with the textarea and inserts nothing. If `onSubmit` is not set, the browser handles the key.

Each edit goes through the browser's own editing, so undo takes it back like typing, and the textarea fires `input` as it does for typing. If the
browser refuses that editing command, the edit is written with `setRangeText` and one `input` event instead, and undo does not take it back.

The textarea keeps the browser's behavior for a key in these cases:

- Shift or Alt is held.
- An input method is composing.
- The textarea is `readonly`.
- Another listener has already called `preventDefault()`, so a handler on the textarea itself wins.

## Tearing it down

Call the disposer when the region goes away. It removes the listener, and mounting again afterwards starts fresh.

## See also

- [`docs/NAMESPACES.md`][n-5j] §5j — why this controller sits beside the viewport rather than in `ui/client`
- [`src/render/markdown/README.md`][markdown-readme] — the editing commands these keys run
- [`src/render/markdown/editor/client/README.md`][client-readme] — the CodeMirror viewport, for a rendered and decorated editor

[client-readme]: ../../client/README.md
[editing]: ../../../README.md#editing-markdown-as-it-is-typed
[markdown-readme]: ../../../README.md
[n-5j]: ../../../../../../docs/NAMESPACES.md#5j-render--one-namespace-per-renderer
