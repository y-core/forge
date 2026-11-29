---
title: Terminal Measurement and Output
description: "How wide a string is, how wide the window is, how to lay text out in columns, and how much color the stream can carry."
audience: internal
---

# `@y-core/forge/tooling/term`

Printing a table to a terminal is measurement, not string concatenation: a CJK character is two columns wide, an ANSI escape is zero, and an emoji
built from four code points is one cell. This namespace holds the measuring and the laying out, so nothing else in forge has to own a padding
expression.

Reach for it when output has to line up, fit a window, or carry color. An application's own `config/commands.config.ts` renders with the same
primitives forge does.

```ts
import { createColorize, definitionList, renderGrid, resolveColorLevel, stringWidth } from "@y-core/forge/tooling/term";
```

---

## Getting started

`renderGrid` takes rows as plain records and returns lines. Columns are derived from the first row's key order unless you declare them.

```ts
import { BORDERS, renderGrid, terminalWidth } from "@y-core/forge/tooling/term";

const lines = renderGrid(
  [
    { step: "typecheck", result: "pass", detail: "1.4s" },
    { step: "lint", result: "fail", detail: "3 findings in src/ui" },
  ],
  { border: BORDERS.single, maxWidth: terminalWidth(), columns: [{ key: "step" }, { key: "result" }, { key: "detail", wrap: true }] },
);

for (const line of lines) process.stderr.write(`${line}\n`);
```

Everything here returns strings. Nothing writes, and nothing throws — where the output goes is the caller's decision.

---

## Fitting a grid into a narrow window

These options decide what happens when the content is wider than the window, in the order they take effect:

- **`maxWidth`** — omit it and the grid is as wide as its content, which is right for a file and wrong for a terminal. Pass `terminalWidth()` for a
  grid a person will read.
- **`wrap` on a column** — marks the column that gives up width first and wraps rather than truncating. This is usually the one free-text
  column. If no column wraps, every column truncates.
- **`border`** — `none`, `ascii`, `single` or `markdown`. `none` is not "spaces instead of lines": it is a border whose every slot is zero width,
  and a zero-width slot is skipped rather than drawn.

If the grid still does not fit, `renderGrid` repeatedly takes width from the **widest** column that is still above its floor. The floor of a
wrapping column is about one word, and the floor of a truncating column is `abc…`. When every column is at its floor, the grid overflows.

---

## Laying out a two-column list

`definitionList` is the borderless shape `--help` needs — terms on the left, wrapping descriptions on the right.

```ts
import { definitionList, terminalWidth } from "@y-core/forge/tooling/term";

const lines = definitionList(
  [
    { term: "--only <step>", description: "Run one step. Any step label works." },
    { term: "--list", description: "Print the steps of the selected tier and run none." },
  ],
  { width: terminalWidth(), indent: 2 },
);
```

---

## Measuring a string yourself

`stringWidth` counts terminal columns: ANSI escapes and combining marks are zero, East-Asian wide characters two, a tab eight, and an emoji
sequence is one cell two columns wide. Box-drawing characters and the horizontal ellipsis stay at one, which is what lets a grid measure its own
borders.

```ts
import { stringWidth } from "@y-core/forge/tooling/term";

stringWidth("日本語"); // 6
stringWidth("[31mred[39m"); // 3
```

`truncate` returns the width alongside the text, so a caller laying out a column never measures the same string twice.

---

## Adding color

Resolve what the stream can carry, then build a styler for that level.

```ts
import process from "node:process";
import { createColorize, resolveColorLevel } from "@y-core/forge/tooling/term";

const level = resolveColorLevel({ env: process.env, isTTY: process.stderr.isTTY === true, argv: process.argv });
const c = createColorize(level);

process.stderr.write(c.red.bold("failed") + c.dim(` (${count} findings)`) + "\n");
```

A style written for a richer level degrades to what `level` allows, so `hex` and `rgb` are safe to use unconditionally. `PLAIN` is the styler that
returns its input — the right default for a renderer whose caller has not resolved a level.

---

## Gotchas

**`RE_ANSI` is for replacement only — never scan with it.** It carries `g`, and a `g`-flagged `.test()` with a manually assigned `lastIndex`
searches _from_ that offset rather than anchoring _at_ it, so a later match is consumed together with every visible character in between. Scan with
a `"y"`-flagged clone instead.

**Color is threaded, never ambient.** One level could not express what forge needs: `forge verify > log.txt` still colors progress on the
attached stderr while the redirected stdout stays clean, so `execute()` resolves two. Renderers take a `Colorize` defaulting to `PLAIN`.

**Nesting restores the outer style rather than resetting**, so `red(green(x) + "y")` comes back red. A style is also closed at every newline and
reopened after it, so a background color cannot bleed to the right edge and a multi-line cell cannot break the grid drawn around it. `wrapLines`
reopens on each line whatever was still open when the previous one ended, for the same reason.

**Grids are rectangular.** A grid supports no row or column spanning, and no junction selection beyond the corners.

**This namespace is a sink.** Other tooling namespaces render through it, so it imports none of them: `config/namespaces.ts` declares
`tooling/term` a leaf, and the namespace graph step fails an edge out of it.

---

## Attribution

The table lists the vendored and adapted logic. All of it is MIT-licensed unless noted, and all of it is reproduced under the licence text below.

| What | Upstream | Source |
| --- | --- | --- |
| ANSI pattern, East-Asian and combining range tables, the OSC 8 measuring rule, the sticky-regex discipline | [`@visulima/string`](https://github.com/visulima/visulima) | `packages/data-manipulation/string/src/{constants,get-string-truncated-width}.ts` |
| Border slot record and the zero-width-means-skip convention; `padAlign` | [`@visulima/tabular`](https://github.com/visulima/visulima) | `packages/terminal/tabular/src/style.ts`, `src/utils/pad-and-align-content.ts` |
| Color-support precedence order | [`@visulima/is-ansi-color-supported`](https://github.com/visulima/visulima), after [`chalk/supports-color`](https://github.com/chalk/supports-color) | `packages/terminal/is-ansi-color-supported/src/is-color-supported.server.ts` |
| SGR code table, level degradation, the chainable engine's nesting and multi-line rewrites | [`@visulima/colorize`](https://github.com/visulima/visulima), after [`ansis`](https://github.com/webdiscus/ansis) (ISC, © 2023 webdiscus) | `packages/terminal/colorize/src/{ansi-codes,colorize.server}.ts` |
| RGB → 256 → 16 conversions | [`color-convert`](https://github.com/Qix-/color-convert) (© 2011–2016 Heather Arthur, 2016–2021 Josh Junon) | `conversions.js` |

These parts are written fresh and adopt only the upstream structure: the width scanner, the capability resolver and the code factory.

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in the
Software without restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the
Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN
AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

---

## See also

- [`docs/SOURCE_OF_TRUTH.md`][sot-2f] §2f — why this README, and not a `docs/` document, owns the rulings above
- [`src/tooling/cli/README.md`][cli-readme] — the command layer that renders with these primitives

[cli-readme]: ../cli/README.md
[sot-2f]: ../../../docs/SOURCE_OF_TRUTH.md#2f-the-prose-rows
