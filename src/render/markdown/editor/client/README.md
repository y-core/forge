---
title: Markdown Editor
description: "A browser-only CodeMirror viewport for one markdown document, driven through one controller, decorating the dialect an app injects."
audience: consumer
---

# `@y-core/forge/render/markdown/editor/client`

You give a browser page a CodeMirror viewport for one markdown document, and drive it through one controller. Install the `@codemirror/*`
packages that forge lists under `peerDependencies`.

```ts
import { createAutosave, mountMarkdownViewport } from "@y-core/forge/render/markdown/editor/client";
```

## Getting started

Mount the viewport once on an empty host, and keep the controller it returns.

```ts
import { mountMarkdownViewport } from "@y-core/forge/render/markdown/editor/client";

const viewport = mountMarkdownViewport(host, { markdown, mode: "edit", rendering: "styled", label: "Page body", scroller, onChange, dialect });
```

Call `setMode("edit" | "view")` and `setRendering("styled" | "raw" | "html")` to switch, and `getMarkdown()` to read the text.

## Decorating your dialect

Pass a `ViewportDialect` to draw your own constructs. `spans` locates them in one block's text, `calloutKinds` names the callout kinds, `theme`
styles their classes, and `html` renders the document for the `html` rendering. Build `spans` on the syntax you parse with:

```ts
import { parseMarkdown, renderMarkdownHtml, walkMarkdown } from "@y-core/forge/render/markdown";
import type { DialectSpan, ViewportDialect } from "@y-core/forge/render/markdown/editor/client";

export const APP_DIALECT: ViewportDialect = {
  spans: (text) => {
    const spans: DialectSpan[] = [];
    walkMarkdown(parseMarkdown(text, SYNTAX), (node, { base }) => {
      if (node.type === "tag") spans.push({ kind: "tag", from: base + node.start, to: base + node.end });
      return undefined;
    });
    return spans;
  },
  calloutKinds: ["note", "warning"],
  theme: { ".cm-md-callout-warning": { borderInlineStartColor: "var(--foreground)" } },
  html: (markdown) => renderMarkdownHtml(parseMarkdown(markdown, SYNTAX), { schema: APP_SCHEMA, lineAnchors: true }),
};
```

## Showing the HTML

The `html` rendering shows `dialect.html`'s output, read-only, in a light-DOM `<div class="markdown" data-viewport-html>` that your page's
styles reach. Pass `lineAnchors: true` so the viewport keeps the reader's place. Load `html`'s module lazily, because the viewport does not import
the renderer. Use `onHtml(container)` to wire up new markup after each write, for example with `htmx.process`.

Under Trusted Types, list `MARKDOWN_TRUSTED_TYPES_POLICY` from `@y-core/forge/render/markdown` in your CSP's `trusted-types` directive. If the
browser refuses the policy, the container gets `data-viewport-html="refused"`.

## Keeping the reader's place

To swap the viewport for another surface, read `viewport.topAnchor()`, switch, show the other surface, and then place the anchor on it.
`scrollTo(anchor)` places an anchor on the viewport.

## Replacing the text from outside

Hand text that changed elsewhere, such as a merge, to `viewport.replace(markdown, { preserveSelection: true })`. It is not added to the reader's
undo history and does not call `onChange`.

## Saving as the reader types

`createAutosave` decides when to save, and you decide how. Touch it from `onChange`, and flush it before the page goes away.

```ts
import { createAutosave } from "@y-core/forge/render/markdown/editor/client";

const autosave = createAutosave({
  save: () => queueSave(viewport.getMarkdown()),
  timers: { setTimeout: (fn, ms) => window.setTimeout(fn, ms), clearTimeout: (id) => window.clearTimeout(id) },
});
window.addEventListener("pagehide", () => autosave.flush());
```

## Styling it

The viewport renders in the host's shadow root, so page classes do not reach it. Set forge's theme variables, such as `--foreground`, and
`--md-h1-size` to `--md-h6-size`, `--md-h1-weight` to `--md-h6-weight` and `--md-code-font`, on the host or an ancestor.

## Tearing it down

Call `autosave.flush()`, then `autosave.dispose()` and `viewport.destroy()`. Flush first: `dispose()` drops a pending save, and an in-app
navigation fires no `pagehide`.

## Gotchas

- If `dialect.html` is missing, mounting in `html` or calling `setRendering("html")` throws a `TypeError`.
- If the host is hidden, `setMode`, `setRendering` and `scrollTo` do not keep the reader's place. Your page keeps it.

## See also

- [`src/render/markdown/README.md`](../../README.md#editing-markdown-as-it-is-typed) — the editing commands behind Enter and the wrap shortcuts
- [`docs/SECURITY_HARDENING.md` §2g](../../../../../docs/SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy) — the
  `forge-markdown` Trusted Types policy
