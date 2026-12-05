---
title: Markdown Editor
description: "A browser-only CodeMirror viewport for one markdown document, driven through one controller, decorating the dialect an app injects."
audience: consumer
---

# `@y-core/forge/render/markdown/editor/client`

You give a browser page a markdown viewport for one document, and drive it through one controller. Mount the viewport on a host element once.
Then switch it between editing and viewing, and between raw markdown, styled markdown and your dialect's HTML. Apart from a dialect's `theme`,
nothing else on the page imports CodeMirror.

```ts
import { createAutosave, mountMarkdownViewport } from "@y-core/forge/render/markdown/editor/client";
import type { ViewportController, ViewportDialect } from "@y-core/forge/render/markdown/editor/client";
```

The viewport runs only in the browser. CodeMirror is an optional peer: install the `@codemirror/*` packages that forge's `package.json` lists
under `peerDependencies` in the app that mounts the viewport.

---

## Getting started

Mount the viewport on an empty host. Give it the markdown, the state to open in, an accessible name, the element that scrolls it, and the
function to call when the text changes. Drive the viewport only through the controller that it returns.

```ts
import { mountMarkdownViewport } from "@y-core/forge/render/markdown/editor/client";

const viewport = mountMarkdownViewport(host, {
  markdown: page.markdown,
  mode: "edit",
  rendering: "styled",
  label: "Page body",
  scroller,
  onChange: () => autosave.touch(),
  dialect: APP_DIALECT,
});
```

The controller is the viewport's whole surface: it does not expose the editor underneath, so hand the controller to the code that drives the
viewport. `getMarkdown()` returns the text exactly as typed, byte for byte.

## Decorating your dialect

With no `dialect`, the viewport decorates CommonMark and GFM alone. To draw your own constructs, pass a `ViewportDialect`:

- `spans(text)` returns where your constructs sit in one top-level block's text, with offsets relative to that text. A `wikilink` with a
  `chip` is replaced by an atomic chip showing its label; one without is marked unresolved. An `embed` becomes a chip showing its alt text,
  and a `tag`, `highlight` or `due` is marked. Nothing the viewport would otherwise decorate inside a span is decorated.
- `calloutKinds` names the kinds a `> [!kind]` blockquote may open with; each line of one gets `cm-md-callout cm-md-callout-<kind>`.
- `theme` is a CodeMirror extension for styling those classes per kind. Where it and the viewport's own theme style the same thing, yours wins.
- `html(markdown)` returns the whole document as HTML, for the `html` rendering. See [Showing the HTML](#showing-the-html).

Build `spans` on the same constructs you parse with, so the editor and your rendered page agree:

```ts
import { parseMarkdown, walkMarkdown } from "@y-core/forge/render/markdown";
import type { DialectSpan, ViewportDialect } from "@y-core/forge/render/markdown/editor/client";
import { EditorView } from "@codemirror/view";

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
  theme: EditorView.theme({ ".cm-md-callout-warning": { borderInlineStartColor: "var(--foreground)" } }),
};
```

The viewport keeps each block's spans between passes while its text is unchanged, so `spans` may parse.

## Switching mode and rendering

Call `setMode` to let the reader type (`"edit"`) or to make the text read-only (`"view"`). Call `setRendering` to choose what the reader sees:
`"styled"` hides the markdown marks except on the lines the cursor touches while editing, `"raw"` shows every mark, and `"html"` shows your
dialect's HTML in place of the editor.

Every combination shares one editor, which is never re-created, so undo history and the selection survive every switch. Switching never moves
focus. A call that names the current state does nothing.

## Showing the HTML

The `html` rendering is always read-only. A `setMode` call made while it shows is remembered and applies when you switch to `raw` or `styled`.
It needs `dialect.html`. If `dialect.html` is missing, mounting in `html` or calling `setRendering("html")` throws a `TypeError`.

Render with `renderMarkdownHtml` under an allowlist schema, and pass `lineAnchors: true` so the viewport can keep the reader's place:

```ts
import { parseMarkdown, renderMarkdownHtml } from "@y-core/forge/render/markdown";
import type { ViewportDialect } from "@y-core/forge/render/markdown/editor/client";

const APP_DIALECT: ViewportDialect = {
  spans,
  calloutKinds,
  html: (markdown) => renderMarkdownHtml(parseMarkdown(markdown, SYNTAX), { schema: APP_SCHEMA, lineAnchors: true }),
};
```

The viewport never imports the renderer. A page that never shows `html` never loads it, so keep `html` in a module you load lazily.

The HTML is one whole document, written into `<div class="markdown" data-viewport-html>`. That element is a light-DOM child of the host,
slotted beside the editor, so your page's stylesheets and event delegation reach it. The viewport writes it when `html` is first shown.
While `html` shows, it writes again on each `replace`, but only when the text has changed since the last write. After each write, it calls
`onHtml(container)`. Use `onHtml` to wire up the new markup, for example by handing it to `htmx.process`.

Under Trusted Types, the write goes through a policy named `forge-markdown`, exported as `MARKDOWN_TRUSTED_TYPES_POLICY` from
`@y-core/forge/render/markdown`. List it in your CSP's `trusted-types` directive. If the browser refuses the policy, the viewport logs a
`console.error` that names that fix. It then writes nothing and sets `data-viewport-html="refused"` on the container.

## Typing lists and formatting

Enter at the end of a list item starts the next one, numbered on, with the same bullet or delimiter, any `>` and indentation, and `[ ]` after a
task. Enter on an empty item ends the list. Anywhere else, Enter is a plain line break.

Mod-B, Mod-I, Mod-E and Mod-K write `**`, `*`, a backtick or link brackets around the selection. When a key wraps the selection, it keeps the
selection selected, except Mod-K, which selects `url`, ready to type over. If the key's markers already surround the selection, the key removes
them and keeps the selection selected, Mod-K included. To unwrap a link, select its label, not its `url`.
These keys read lists and markers with [the parser the renderer uses][editing], and do nothing in view mode or while an input method is composing.

A task's checkbox ticks the task in an editable viewport wherever the renderer reads a box, and is disabled in a read-only one.

## Keeping the reader's place

`topAnchor()` returns the source line at the top of `scroller` and the client Y its top sits at; `scrollTo(anchor)` scrolls `scroller` until that
line sits there again. In `html`, both read the top-level elements carrying `data-line`. While the host is shown, `setMode` and `setRendering`
keep the viewport's own place, `html` included; while it is hidden they only reconfigure, and your page keeps the place.

When you swap the viewport for another surface or back, follow this order:

1. Read the anchor from whatever is showing.
2. Switch.
3. Show the other surface.
4. Place the anchor on it.

Only the latest `scrollTo` lands, and none lands once the host is hidden. A placement gives way to the reader: a wheel, a touch or a press on
`scroller`, or a scrolling key anywhere on the page, ends it where the reader took over.

```ts
const anchor = viewport.topAnchor();
viewport.setMode("view");
showArticle();
scrollArticleTo(anchor);
```

## Replacing the text from outside

When the text changes somewhere other than the viewport — a merge with another device's edit, a refresh from the server — hand the new text
to `replace`. It lands as one change, so the reader's own undo history skips it and never brings the old text back.

```ts
viewport.replace(merged.markdown, { preserveSelection: true });
```

With `preserveSelection`, the cursor and selection stay on the text they were on: only the lines that differ are replaced, so a cursor on a line
both versions share keeps its place, and one inside a changed span moves to that span's start. A wholesale rewrite is replaced as one span.
Without it, the cursor returns to the start of the text. `replace` works in either mode. It does not call `onChange`, because the text you just
handed in is not an edit to save.

## Saving as the reader types

`createAutosave` decides when to save; you decide how. Touch it from `onChange`, which runs on every change to the text. Flush it before the
page goes away.

```ts
import { createAutosave } from "@y-core/forge/render/markdown/editor/client";

const autosave = createAutosave({
  save: () => queueSave(viewport.getMarkdown()),
  timers: { setTimeout: (fn, ms) => window.setTimeout(fn, ms), clearTimeout: (id) => window.clearTimeout(id) },
});
window.addEventListener("pagehide", () => autosave.flush());
```

It saves once the reader pauses for `AUTOSAVE_DEBOUNCE_MS`, and at the latest `AUTOSAVE_MAX_WAIT_MS` after the first unsaved touch. Pass
`debounceMs` or `maxWaitMs` to change either. `timers` is required; pass fake timers in a test. `dirty()` returns whether a touch is not saved yet.

## Styling it

The viewport renders inside the host's open shadow root, so page classes and utilities do not reach it. It takes the page's CSS custom
properties, which cross the shadow boundary. To restyle it, set forge's theme variables (`--foreground`, `--primary`, `--border` and the rest)
on the host or an ancestor. Dark mode follows on its own. Headings and code read `--md-h1-size` to `--md-h6-size`, `--md-h1-weight` to
`--md-h6-weight` and `--md-code-font`. Size and space the host itself from the page. The `html` container is in the page's own DOM, so style it
with `markdown.css` from `@y-core/forge/ui/assets/css` and your own rules for your dialect's classes.

## Tearing it down

Call `destroy()` when the page goes away. It empties the shadow root and removes the `html` container, so the same host can mount again.
Flush the autosave first: `dispose()` drops a touch still waiting out its debounce, and an in-app navigation fires no `pagehide`.

```ts
autosave.flush();
autosave.dispose();
viewport.destroy();
```

---

## See also

- [`docs/NAMESPACES.md`][n-5j] §5j — why the viewport sits under `render/markdown` and not `ui`
- [`docs/SECURITY_HARDENING.md`][sh-2g] §2g — the `forge-markdown` Trusted Types policy the `html` rendering writes through
- [`docs/FORGE_STRUCTURE.md`][fs-3c] §3c — why this subpath imports its CodeMirror peer statically
- [`src/render/markdown/README.md`][markdown-readme] — the parser, the renderer and the editing commands the viewport is built on
- [`src/render/markdown/editor/textarea/client/README.md`][client-readme] — the same editing keys on a plain `<textarea>`, with no CodeMirror

[client-readme]: ../textarea/client/README.md
[editing]: ../../README.md#editing-markdown-as-it-is-typed
[fs-3c]: ../../../../../docs/FORGE_STRUCTURE.md#3c-peer-dependencies-for-build-tools
[markdown-readme]: ../../README.md
[n-5j]: ../../../../../docs/NAMESPACES.md#5j-render--one-namespace-per-renderer
[sh-2g]: ../../../../../docs/SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy
