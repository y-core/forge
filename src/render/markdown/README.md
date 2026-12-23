---
title: Markdown
description: "A linear-time CommonMark and GFM engine that renders only through an allowlist writer, with dialect constructs an app composes into its own syntax."
audience: consumer
---

# `@y-core/forge/render/markdown`

You parse user-written markdown in a Worker or a browser and render it to HTML through an allowlist, with no sanitizing pass. Raw HTML in the source
stays text.

```ts
import { parseMarkdown, renderMarkdownHtml } from "@y-core/forge/render/markdown";
```

## Getting started

Parse the source, then render the tree through a schema. The schema names every element the writer may emit and the policy every URL passes through.
`MARKDOWN_ELEMENTS` allows everything the default handlers write; `ElementRule` documents each field of a rule.

```ts
import { isSafeUrl, MARKDOWN_ELEMENTS, parseMarkdown, renderMarkdownHtml } from "@y-core/forge/render/markdown";
import type { HtmlSchema } from "@y-core/forge/render/markdown";
import { markSafeHtml } from "@y-core/forge/html";

const schema: HtmlSchema = {
  elements: { ...MARKDOWN_ELEMENTS, code: { ...MARKDOWN_ELEMENTS.code, patterns: { class: /^language-[\w-]+$/ } } },
  url: (candidate) => (isSafeUrl(candidate) ? candidate.value : null),
};

const body = markSafeHtml(renderMarkdownHtml(parseMarkdown(source), { schema }));
```

A key you add replaces the preset's rule whole, so spread the preset's rule into yours to extend it, as `code` does. To style the output, import
forge's [`markdown.css`][assets-markdown-css].

## Changing how nodes render

`MarkdownRenderOptions` holds the render options, including `handlers` per node type. A handler can fall back to `DEFAULT_MARKDOWN_HANDLERS`. Allow
in your schema any tag or attribute an option adds, such as `br` for `breaks` or `data-line` for `lineAnchors`.

To write markup of your own under the same schema, call `createHtmlWriter(schema)`. A handler writes through the `context.writer` it is passed.

### Allowing other URL schemes and `rel`

`createUrlPolicy` builds a policy like `isSafeUrl` for the schemes you list, each lowercase and without its colon. `links.rel` writes `rel` on every
link; list `rel` in your schema's `a` rule.

```ts
import { createUrlPolicy, parseMarkdown, renderMarkdownHtml } from "@y-core/forge/render/markdown";
import type { HtmlSchema } from "@y-core/forge/render/markdown";

const allowsUrl = createUrlPolicy({ linkProtocols: ["http", "https"], srcProtocols: [] });
const url: HtmlSchema["url"] = (candidate) => (allowsUrl(candidate) ? candidate.value : null);
const html = renderMarkdownHtml(parseMarkdown(source), { schema: { ...schema, url }, links: { rel: "nofollow noopener" } });
```

## Reading the tree

Nodes use mdast's type names, so a `switch` on `node.type` narrows them. Positions are relative to the node's unit, a top-level block or an item of
a top-level list; add the `base` that `walkMarkdown` passes to get a source offset.

```ts
import { parseMarkdown, walkMarkdown } from "@y-core/forge/render/markdown";

const urls: string[] = [];
walkMarkdown(parseMarkdown(source), (node) => {
  if (node.type === "link") urls.push(node.url);
  return node.type === "inlineCode" ? false : undefined; // false skips the children
});
```

## Reading and ticking tasks

`listTasks` returns every task box the page shows, with its line, offset and state. Pass `tasks: { name }` to render each box as a form field whose
value is its line; allow `label`, and `name` and `value` on `input`, in your schema. `setTasks` takes the posted set of ticked lines and rewrites
the source.

```ts
import { listTasks, parseMarkdown, renderMarkdownHtml, setTasks } from "@y-core/forge/render/markdown";

const form = `<form method="post">${renderMarkdownHtml(parseMarkdown(source), { schema, tasks: { name: "task" } })}<button>Save</button></form>`;

function saveTasks(posted: FormData): Response {
  const next = setTasks(source, parseMarkdown(source), new Set(posted.getAll("task").map(Number)));
  if (!next.ok) return new Response(`Lines ${next.error.join(", ")} no longer hold a task.`, { status: 409 });
  const done = listTasks(parseMarkdown(next.data)).filter((task) => task.checked).length;
  return new Response(next.data, { headers: { "X-Tasks-Done": String(done) } });
}
```

## Composing a dialect

`defineMarkdownSyntax` validates the constructs that a dialect adds, and `parseMarkdown(source, syntax)` runs them. Take the ones your app needs.

```ts
import {
  createCalloutTransform,
  createWikiLinkConstruct,
  defineMarkdownSyntax,
  HIGHLIGHT_DELIMITER,
  TAG_CONSTRUCT,
  TASK_DUE_CONSTRUCT,
} from "@y-core/forge/render/markdown";

const ATTACHMENT = /^att:(.+)$/;

export const SYNTAX = defineMarkdownSyntax({
  inline: [createWikiLinkConstruct({ embedId: (target) => ATTACHMENT.exec(target)?.[1] ?? null }), TAG_CONSTRUCT, TASK_DUE_CONSTRUCT],
  delimiters: [HIGHLIGHT_DELIMITER],
  blocks: [createCalloutTransform(["note", "tip", "warning"])],
});
```

| Construct | Source | Node |
| --- | --- | --- |
| `createWikiLinkConstruct({ embedId })` | `[[target]]`, `[[target\|label]]`, `![[target\|alt]]` | `wikiLink`, `embed` |
| `TAG_CONSTRUCT` | `#tag`, `#area/sub` | `tag` |
| `TASK_DUE_CONSTRUCT` | `due:YYYY-MM-DD` or `📅 YYYY-MM-DD` in a task item's first paragraph | `taskDue` |
| `HIGHLIGHT_DELIMITER` | `==text==` | `highlight` |
| `createCalloutTransform(kinds)` | `> [!kind] Title` opening a blockquote | `callout` |

Give each dialect node a handler: `renderMarkdownHtml` throws on a node that has none. A wiki link's `target` is the raw bracketed text, so resolve
it to a page in your app. To write a construct of your own, implement an `InlineConstruct`, a `DelimiterConstruct` or a `BlockTransform`; each
type's TSDoc states the span it may read.

## Rendering an SVG fence

`sanitizeSvg` reads an ` ```svg ` fence into a cut-down drawing, and `writeSvg` writes it through the writer. Fall back to the default code handler
when it fails, as in the example below. A drawing that costs too much to paint fails too, and `svg-expansion.ts` holds the limits:

- references, such as `<use>`, a pattern or a marker, that add too many painted elements, or that run in a cycle through a second id
- patterns, markers, masks or clip paths nested too deep, or a pattern painted inside another
- a long text, a path of many vertices or a long attribute value that references repeat too often
- too many shapes painted with a gradient, faded groups, texts or markers, or clips by a text or a `<use>`, repeated or written out
- clip paths that each hold several shapes, where those shapes have too many points or curves
- a pattern beside a link, a decorated text, or a `context-fill` or `context-stroke` paint

Some of what a drawing holds is dropped, and the rest still renders:

- its dashes, where they are too many, are listed in too many lengths, or cannot be counted, such as a length in `%`. Text never keeps a dash.
- the `opacity` of its shapes, where they are too many: their fill and stroke are faded instead
- font names past the first few distinct ones of the drawing, by `MAX_FONT_NAMES` in `svg-fonts.ts`, and a whole `font-family` list that holds
  a function, an escape, a comment or a comma inside a name
- an attribute holding a CSS function such as `calc()`, `var()` or `attr()`. A color, a `url(#…)` reference and a transform keep their own.

```ts
import { DEFAULT_MARKDOWN_HANDLERS, readCodeBlockText, sanitizeSvg, SVG_ATTRIBUTES, SVG_TAGS, writeSvg } from "@y-core/forge/render/markdown";
import type { MarkdownNodeHandler } from "@y-core/forge/render/markdown";

const svgCode: MarkdownNodeHandler = {
  enter: (node, context) => {
    const svg = node.type === "code" && node.lang === "svg" ? sanitizeSvg(readCodeBlockText(context.document.source, context.unit.start, node.segments)) : null;
    if (svg?.ok) writeSvg(svg.data, context.writer);
    else DEFAULT_MARKDOWN_HANDLERS.code?.enter(node, context);
  },
};

// One schema rule per tag in SVG_TAGS, with the drawing's links under the rule name `svgA`:
const svgRules = Object.fromEntries(
  SVG_TAGS.map((tag) => [
    tag === "a" ? "svgA" : tag,
    { attributes: ["id", ...(SVG_ATTRIBUTES[tag] ?? [])], urls: ["href", "xlink:href"], ...(tag === "a" ? { tag: "a" } : {}) },
  ]),
);
```

## Re-parsing as a document is edited

Pass one `createUnitCache` cache, per syntax, to every `parseMarkdown` of a document, and an unchanged unit reuses its earlier parse. `scanBlocks`
runs the block phase alone. After an edit replaced `[changedStart, changedEnd)`, `rescanUnitBounds` returns the new unit bounds.

```ts
import { createUnitCache, parseMarkdown, rescanUnitBounds, scanBlocks } from "@y-core/forge/render/markdown";

const cache = createUnitCache(512);
const document = parseMarkdown(draft, SYNTAX, cache);
const before = scanBlocks(draft).units;
const bounds = rescanUnitBounds(draft.slice(0, changedStart) + inserted + draft.slice(changedEnd), before, changedStart, changedEnd);
```

## Editing markdown as it is typed

`continueList`, `wrapSelection` and `toggleTask` are the commands behind an editor's Enter key, its Mod-B, Mod-I, Mod-E and Mod-K shortcuts, and its
task boxes. Each returns one `MarkdownEdit`, or `null` when the key keeps its default. They touch no DOM. For a `<textarea>`, mount
[`mountMarkdownTextarea`][client-textarea] instead of binding them yourself.

```ts
import { continueList, createMarkdownDraft, MARKDOWN_WRAP_KEYS, reviseMarkdownDraft, wrapSelection } from "@y-core/forge/render/markdown";

let draft = createMarkdownDraft(textarea.value);

textarea.addEventListener("keydown", (event) => {
  draft = reviseMarkdownDraft(draft, textarea.value);
  const selection = { from: textarea.selectionStart, to: textarea.selectionEnd };
  const wrap = event.ctrlKey || event.metaKey ? MARKDOWN_WRAP_KEYS[event.key.toLowerCase()] : undefined;
  const edit = event.key === "Enter" ? continueList(draft, selection) : wrap ? wrapSelection(draft.text, selection, wrap) : null;
  if (edit === null) return;
  event.preventDefault();
  textarea.setRangeText(edit.insert, edit.from, edit.to, "end");
  if (edit.selection !== null) textarea.setSelectionRange(edit.selection.from, edit.selection.to);
});
```

## Gotchas

- If your `url` policy lacks `http`, a bare `www.example.com` renders as text, because GFM links it as `http://`. Write `https://` or allow `http`.
- If an edit moves lines after a page rendered its task boxes, a posted box lands on whatever box is on that line now. `setTasks` matches by line.
- If a footnote is never called, its label was already defined, or the text calls hundreds of footnotes before it, it does not render: `listTasks`
  leaves its boxes out and `setTasks` keeps them.
- If an SVG rule lacks `urls: ["href", "xlink:href"]`, your URL policy never sees the drawing's links.
- If a custom `UnitCache` keys entries by a hash, two texts can share a parse. Key by the unit's exact text.
- If a labeled wiki link sits in a table cell, escape its pipe: `| [[target\|label]] |`.

## See also

- [`docs/NAMESPACES.md`][n-5j] §5j — what `render/markdown` holds and what it leaves to an app
- [`docs/NAMESPACES.md`][n-5m] §5m — why `render/markdown` keeps its own escaper and URL policy
- [`docs/SECURITY_HARDENING.md`][sh-2g] §2g — the `forge-markdown` Trusted Types policy, `MARKDOWN_TRUSTED_TYPES_POLICY`
- [`src/render/markdown/editor/client/README.md`][client-editor] — the CodeMirror viewport for the same markdown

[assets-markdown-css]: ../../ui/assets/README.md#style-rendered-markdown
[client-editor]: ./editor/client/README.md
[client-textarea]: ./editor/textarea/client/README.md
[n-5j]: ../../../docs/NAMESPACES.md#5j-render--one-namespace-per-renderer
[n-5m]: ../../../docs/NAMESPACES.md#5m-html--safe-markup-primitives
[sh-2g]: ../../../docs/SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy
